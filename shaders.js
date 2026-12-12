/*
 * shaders.js — GLSL for the relativistic ray tracer.
 *
 * Pass 1 integrates one photon path per pixel through Schwarzschild spacetime
 * with RK4 on the orbit equation
 *
 *     u'' = -u + 3M u^2          u = 1/r, M = 1/2 in units of rs
 *
 * shades the thin disk at every equatorial crossing using the redshift factor
 * g = nu_obs / nu_emit taken from the photon's conserved quantities, and
 * samples the sky along the asymptotic direction. Pass 2 isolates the bright
 * parts for glare, pass 3 blurs them, pass 4 accumulates, tonemaps and dithers.
 */

export const VERT_QUAD = /* glsl */ `#version 300 es
precision highp float;
const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(P[gl_VertexID], 0.0, 1.0);
}
`;

const TRACE_COMMON = /* glsl */ `
precision highp float;
precision highp sampler2D;
out vec4 fragColor;

uniform vec2  uResolution;
uniform vec2  uJitter;
uniform vec3  uCamPos;
uniform vec3  uCamRight;
uniform vec3  uCamUp;
uniform vec3  uCamFwd;
uniform float uTanHalfFov;

uniform float uDiskInner;      // rs
uniform float uDiskOuter;      // rs
uniform float uDiskTemp;       // peak temperature, kelvin
uniform float uDiskBrightness;
uniform float uTurbulence;
uniform float uTime;

uniform int   uBeaming;        // 1 = apply g^4 intensity and colour shift
uniform int   uLensing;        // 1 = integrate geodesics, 0 = straight rays
uniform int   uDiskOn;

uniform float uStarBrightness;
uniform float uNebula;
uniform float uMaxSteps;
uniform int   uDebug;

uniform samplerCube uSky;      // baked star field, sqrt-encoded radiance
uniform sampler2D uBB;         // blackbody lookup, log-spaced in temperature
uniform float uBBMin;
uniform float uBBMax;

const float RS = 1.0;
const float MM = 0.5;          // geometric mass in units of rs
const float PI = 3.14159265359;
const vec3  AXIS = vec3(0.0, 1.0, 0.0);

/* ---------------------------------------------------------------- hash noise */

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

vec3 hash33(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)),
           dot(p, vec3(269.5, 183.3, 246.1)),
           dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}

float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}

float fbm(vec3 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 6; i++) {
    if (i >= octaves) break;
    sum += amp * vnoise(p);
    p *= 2.02;
    amp *= 0.5;
  }
  return sum;
}

/* -------------------------------------------------------------- colour table */

vec3 blackbody(float temperature) {
  float t = clamp((log(max(temperature, 1.0)) - log(uBBMin)) / (log(uBBMax) - log(uBBMin)), 0.0, 1.0);
  return texture(uBB, vec2(t, 0.5)).rgb;
}

/* ------------------------------------------------------------------ star sky */

vec3 sky(vec3 dir) {
  vec3 c = texture(uSky, dir).rgb;
  return c * c * uStarBrightness;   // stored as sqrt(radiance)
}

/* ---------------------------------------------------------------------- disk */

// Novikov-Thorne / Shakura-Sunyaev thin-disk temperature:
//   T(r) = T_peak * [ (r_in/r)^3 (1 - sqrt(r_in/r)) / f_max ]^(1/4),
// peaking at r = (49/36) r_in.
float diskTemperature(float r, float rIn, float tPeak) {
  if (r <= rIn) return 0.0;
  float x = rIn / r;
  float f = x * x * x * (1.0 - sqrt(x));
  const float fMax = 0.0566667;
  return tPeak * pow(f / fMax, 0.25);
}

// Differential rotation shears the gas into spirals, so the pattern is
// advected at the local Keplerian angular velocity instead of spinning rigidly.
float diskTexture(float r, float phi) {
  float omega = sqrt(MM / (r * r * r));
  float swirl = phi - omega * uTime * 9.0;
  vec3 q = vec3(cos(swirl) * 2.0, sin(swirl) * 2.0, log(r) * 6.0);
  float n = fbm(q, 4);
  float n2 = fbm(q * 3.1 + 5.0, 3);
  return mix(1.0, (0.55 + 0.9 * n) * (0.75 + 0.5 * n2), uTurbulence);
}

vec3 diskRadiance(float r, float azim, float bz, float camLapse) {
  float T = diskTemperature(r, uDiskInner, uDiskTemp);
  if (T <= 0.0) return vec3(0.0);

  float edgeIn = smoothstep(0.0, 0.05, (r - uDiskInner) / uDiskInner);
  float edgeOut = 1.0 - smoothstep(0.45, 1.0, r / uDiskOuter);
  float density = diskTexture(r, azim) * edgeIn * edgeOut;

  // g = nu_obs / nu_emit for a circular geodesic emitter seen by a static
  // observer at the camera:
  //   g = sqrt(1 - 3M/r) / ( sqrt(1 - rs/r_cam) * (1 - Omega * b_z) )
  float omega = sqrt(MM / (r * r * r));
  float g = sqrt(max(1.0 - 3.0 * MM / r, 1e-6)) / (camLapse * max(1.0 - omega * bz, 1e-4));

  float boost = 1.0;
  float tObs = T;
  if (uBeaming == 1) {
    boost = g * g * g * g;          // I_obs = g^4 I_emit (bolometric)
    tObs = g * T;                   // colour shift of the blackbody
  }
  // Absolute scale: a blackbody at T_ref renders at unit radiance, so the disk
  // sits in a usable exposure range and g^4 beaming keeps its dynamic range
  // instead of clipping.
  const float T_REF = 6500.0;
  const float SCALE = 0.09;
  float radiance = pow(T / T_REF, 4.0) * boost * uDiskBrightness * density * SCALE;
  return blackbody(tObs) * radiance;
}

/* ---------------------------------------------------------------------- main */

void rk4(inout float u, inout float du, float h) {
  float a = -u + 3.0 * MM * u * u;
  float u2 = u + 0.5 * h * du;
  float d2 = du + 0.5 * h * a;
  float a2 = -u2 + 3.0 * MM * u2 * u2;
  float u3 = u + 0.5 * h * d2;
  float d3 = du + 0.5 * h * a2;
  float a3 = -u3 + 3.0 * MM * u3 * u3;
  float u4 = u + h * d3;
  float d4 = du + h * a3;
  float a4 = -u4 + 3.0 * MM * u4 * u4;
  u += (h / 6.0) * (du + 2.0 * d2 + 2.0 * d3 + d4);
  du += (h / 6.0) * (a + 2.0 * a2 + 2.0 * a3 + a4);
}

void main() {
  vec2 frag = gl_FragCoord.xy + uJitter;
  vec2 ndc = (frag / uResolution) * 2.0 - 1.0;
  float aspect = uResolution.x / uResolution.y;

  vec3 dir = normalize(uCamFwd
    + uCamRight * (ndc.x * aspect * uTanHalfFov)
    + uCamUp * (ndc.y * uTanHalfFov));

  vec3 ro = uCamPos;
  float r0 = length(ro);
  vec3 e1 = ro / r0;
  float cosA = dot(dir, e1);
  float sinA = length(cross(dir, e1));
  float camLapse = sqrt(max(1.0 - RS / r0, 1e-6));

  vec3 colour = vec3(0.0);
  float transmittance = 1.0;
  bool captured = false;
  vec3 escapeDir = dir;

  // Radial rays and the lensing-off reference both follow a straight line,
  // which is exact for a radial null geodesic in Schwarzschild coordinates.
  if (uLensing == 0 || sinA < 1e-4) {
    if (abs(dir.y) > 1e-6) {
      float tc = -ro.y / dir.y;
      if (tc > 0.0) {
        vec3 p = ro + dir * tc;
        float r = length(p);
        if (uDiskOn == 1 && r > uDiskInner && r < uDiskOuter) {
          colour += diskRadiance(r, atan(p.z, p.x), 0.0, camLapse) * transmittance;
          transmittance = 0.0;
        }
      }
    }
    if (cosA < 0.0 && r0 * (1.0 - 1.0 / r0) > 0.0) {
      // a ray aimed straight at the hole is swallowed
      float tHorizon = (r0 - RS) / max(-cosA, 1e-6);
      if (transmittance > 0.0 && tHorizon > 0.0) captured = true;
    }
    escapeDir = dir;
  } else {
    vec3 e2 = normalize(dir - cosA * e1);
    float b = r0 * sinA / sqrt(max(1.0 - RS / r0, 1e-6));
    // L/E = b * (e1 x e2); its projection on the disk axis drives the Doppler term.
    float bz = b * dot(cross(e1, e2), AXIS);

    float u = 1.0 / r0;
    float duSq = max(1.0 / (b * b) - u * u * (1.0 - RS * u), 0.0);
    float du = (cosA >= 0.0 ? -1.0 : 1.0) * sqrt(duSq);

    float phi = 0.0;
    float yPrev = ro.y;
    float uPrev = u;
    vec3 pPrev = ro;
    bool exhausted = true;

    for (float i = 0.0; i < 4096.0; i += 1.0) {
      if (i >= uMaxSteps) break;
      // Fixed step in the sweep angle: the orbit equation's own scale is of
      // order one radian, so this resolves the strong field without tying the
      // step to how fast u happens to be moving.
      float h = u > 0.08 ? 0.014 : 0.026;

      float uOld = u, duOld = du;
      rk4(u, du, h);

      if (u >= 1.0) { captured = true; exhausted = false; break; }

      if (u <= 0.0) {
        // Escaped inside this step; solve for the exact sweep to infinity.
        phi += clamp(-uOld / duOld, 0.0, h);
        escapeDir = normalize(cos(phi) * e1 + sin(phi) * e2);
        exhausted = false;
        break;
      }

      phi += h;
      vec3 p = (cos(phi) * e1 + sin(phi) * e2) / u;
      float y = p.y;

      if (uDiskOn == 1 && yPrev * y < 0.0) {
        float t = yPrev / (yPrev - y);
        float uCross = mix(uPrev, u, t);
        float rCross = 1.0 / max(uCross, 1e-9);
        if (rCross > uDiskInner && rCross < uDiskOuter) {
          float phiCross = phi - h + t * h;
          vec3 pCross = (cos(phiCross) * e1 + sin(phiCross) * e2) * rCross;
          colour += diskRadiance(rCross, atan(pCross.z, pCross.x), bz, camLapse);
          if (uDebug == 1) { colour = vec3(rCross / 12.0, 0.0, 0.0); transmittance = 0.0; break; }
          if (uDebug == 2) { colour = vec3(0.0, 0.0, bz * 0.5 + 0.5); transmittance = 0.0; break; }
          transmittance = 0.0;
          break;                       // optically thick: nothing shows through
        }
      }
      yPrev = y;
      uPrev = u;
      pPrev = p;
    }

    if (exhausted) {
      // Step budget ran out. Inside r = 2 rs the ray is on its way in, so it is
      // swallowed; further out, keep going along the direction it has.
      if (u > 0.5) {
        captured = true;
      } else {
        escapeDir = normalize((cos(phi) * e1 + sin(phi) * e2) / u - pPrev + dir * 1e-9);
      }
    }
  }

  if (!captured && transmittance > 0.0) {
    colour += sky(escapeDir) * transmittance;
  }

  fragColor = vec4(colour, 1.0);
}
`;

export const FRAG_TRACE = /* glsl */ `#version 300 es
${TRACE_COMMON}`;

export const FRAG_BRIGHT = /* glsl */ `#version 300 es
precision highp float;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uThreshold;

void main() {
  vec2 uv = gl_FragCoord.xy * uTexel;
  vec3 c = vec3(0.0);
  c += texture(uSrc, uv + uTexel * vec2(-1.0, -1.0)).rgb;
  c += texture(uSrc, uv + uTexel * vec2( 1.0, -1.0)).rgb;
  c += texture(uSrc, uv + uTexel * vec2(-1.0,  1.0)).rgb;
  c += texture(uSrc, uv + uTexel * vec2( 1.0,  1.0)).rgb;
  c *= 0.25;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = max(luma - uThreshold, 0.0);
  fragColor = vec4(c * (knee / max(luma, 1e-4)), 1.0);
}
`;

export const FRAG_BLUR = /* glsl */ `#version 300 es
precision highp float;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform vec2 uDirection;

void main() {
  vec2 uv = gl_FragCoord.xy * uTexel;
  vec2 step = uDirection * uTexel;
  // 9-tap gaussian (sigma ~ 2 texels), symmetric taps folded together
  const float w0 = 0.2270270270;
  const float w1 = 0.1945945946;
  const float w2 = 0.1216216216;
  const float w3 = 0.0540540541;
  const float w4 = 0.0162162162;
  vec3 c = texture(uSrc, uv).rgb * w0;
  c += texture(uSrc, uv + step * 1.0).rgb * w1;
  c += texture(uSrc, uv - step * 1.0).rgb * w1;
  c += texture(uSrc, uv + step * 2.0).rgb * w2;
  c += texture(uSrc, uv - step * 2.0).rgb * w2;
  c += texture(uSrc, uv + step * 3.0).rgb * w3;
  c += texture(uSrc, uv - step * 3.0).rgb * w3;
  c += texture(uSrc, uv + step * 4.0).rgb * w4;
  c += texture(uSrc, uv - step * 4.0).rgb * w4;
  fragColor = vec4(c, 1.0);
}
`;

export const FRAG_COMPOSITE = /* glsl */ `#version 300 es
precision highp float;
out vec4 fragColor;

uniform sampler2D uHdr;
uniform sampler2D uBloom;
uniform float uBloomStrength;
uniform float uExposure;
uniform float uSeed;
uniform vec2 uResolution;

// ACES filmic curve (Narkowicz fit), then sRGB transfer.
vec3 aces(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec3 c = texture(uHdr, uv).rgb;
  vec3 bloom = texture(uBloom, uv).rgb;
  c += bloom * uBloomStrength;
  c *= uExposure;
  c = aces(c);
  c = toSRGB(c);
  // 8-bit output dithering: removes banding in the dark sky gradient
  float n = hash12(gl_FragCoord.xy + uSeed) - 0.5;
  c += n / 255.0;
  fragColor = vec4(c, 1.0);
}
`;
