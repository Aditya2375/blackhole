/*
 * shaders.js — GLSL for the relativistic ray tracer.
 *
 * Pass 1 integrates one photon path per pixel through Kerr spacetime in
 * Boyer-Lindquist coordinates (units G = c = M = 1) with RK4 on the separated
 * geodesic equations
 *
 *     (dr/dtau)^2     = R(r),     (dtheta/dtau)^2 = Theta(theta)
 *     R     = (E(r^2+a^2) - aL)^2 - Delta((L - aE)^2 + Q)
 *     Theta = Q + cos^2(theta) (a^2 E^2 - L^2/sin^2(theta))
 *
 * with the signs tracked through the turning points, so a spinning hole's
 * frame dragging, its D-shaped shadow and its ISCO all come out of the same
 * integrator. At a = 0 it reduces to the Schwarzschild renderer it grew from.
 *
 * Shades the thin disk at every equatorial crossing using the redshift factor
 * g = nu_obs / nu_emit for a circular Kerr geodesic, and samples the sky along
 * the asymptotic direction. Pass 2 isolates the bright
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
uniform vec3  uCamPos;          // world position, units of M
uniform vec3  uCamRight;
uniform vec3  uCamUp;
uniform vec3  uCamFwd;
uniform float uTanHalfFov;

uniform float uSpin;           // a = J/M^2, |a| <= 0.998
uniform float uDiskInner;      // M
uniform float uDiskOuter;      // M
uniform float uDiskTemp;       // peak temperature, kelvin
uniform float uDiskBrightness;
uniform float uTurbulence;
uniform float uTime;

uniform int   uBeaming;
uniform int   uLensing;
uniform int   uDiskOn;

uniform float uStarBrightness;
uniform float uNebula;
uniform float uMaxSteps;
uniform int   uDebug;

uniform samplerCube uSky;
uniform sampler2D uBB;
uniform float uBBMin;
uniform float uBBMax;

const float PI = 3.14159265359;
const float HALF_PI = 1.57079632679;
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
  return c * c * uStarBrightness;
}

/* ---------------------------------------------------------------------- disk */

// Novikov-Thorne / Shakura-Sunyaev thin-disk temperature:
//   T(r) = T_peak * [ (r_in/r)^3 (1 - sqrt(r_in/r)) / f_max ]^(1/4)
// peaking at r = (49/36) r_in, so the inner edge is never the brightest ring.
float diskTemperature(float r, float rIn, float tPeak) {
  if (r <= rIn) return 0.0;
  float x = rIn / r;
  float f = x * x * x * (1.0 - sqrt(x));
  const float fMax = 0.0566667;
  return tPeak * pow(f / fMax, 0.25);
}

// Keplerian shear in Kerr: Omega = 1 / (r^{3/2} + a), so the pattern is
// advected at the local orbital rate and the inner gas laps the outer gas.
float diskTexture(float r, float phi, float a) {
  float omega = 1.0 / (pow(r, 1.5) + a);
  float swirl = phi - omega * uTime * 9.0;
  vec3 q = vec3(cos(swirl) * 2.0, sin(swirl) * 2.0, log(max(r, 1e-3)) * 6.0);
  float n = fbm(q, 4);
  float n2 = fbm(q * 3.1 + 5.0, 3);
  return mix(1.0, (0.55 + 0.9 * n) * (0.75 + 0.5 * n2), uTurbulence);
}

// Observed-to-emitted frequency ratio for a circular geodesic emitter at the
// equator, seen by the ZAMO camera:
//     g = (1 - omega_obs b) / ( alpha_obs (1 - Omega b) / sqrt(-(g_tt + 2 Omega g_tphi + Omega^2 g_phiphi)) )
// with b = L/E of the photon. In the Schwarzschild limit this is the familiar
// sqrt(1 - 3M/r) / (sqrt(1 - 2M/r_obs)(1 - Omega b)).
vec3 diskRadiance(float r, float azim, float b, float alphaCam, float omegaCam, float a) {
  float T = diskTemperature(r, uDiskInner, uDiskTemp);
  if (T <= 0.0) return vec3(0.0);

  float edgeIn = smoothstep(0.0, 0.05, (r - uDiskInner) / max(uDiskInner, 1e-3));
  float edgeOut = 1.0 - smoothstep(0.45, 1.0, r / uDiskOuter);
  float density = diskTexture(r, azim, a) * edgeIn * edgeOut;

  float omegaEmit = 1.0 / (pow(r, 1.5) + a);
  float gttE = -(1.0 - 2.0 / r);
  float gtpE = -2.0 * a / r;
  float gppE = r * r + a * a + 2.0 * a * a / r;
  float emitNorm = -(gttE + 2.0 * omegaEmit * gtpE + omegaEmit * omegaEmit * gppE);
  float g = (1.0 - omegaCam * b)
          / (alphaCam * max(1.0 - omegaEmit * b, 1e-4) / sqrt(max(emitNorm, 1e-6)));

  float boost = 1.0;
  float tObs = T;
  if (uBeaming == 1) {
    boost = g * g * g * g;
    tObs = g * T;
  }
  const float T_REF = 6500.0;
  const float SCALE = 0.8;
  float radiance = pow(T / T_REF, 4.0) * boost * uDiskBrightness * density * SCALE;
  return blackbody(max(tObs, 1.0)) * radiance;
}

/* ------------------------------------------------------- Kerr geodesic pieces */

// R(r) for the separated radial equation (M = 1).
float radialPotential(float r, float E, float L, float Q, float a) {
  float delta = r * r - 2.0 * r + a * a;
  float first = E * (r * r + a * a) - a * L;
  return first * first - delta * ((L - a * E) * (L - a * E) + Q);
}

// Theta(theta) for the separated polar equation.
float polarPotential(float th, float E, float L, float Q, float a) {
  float s = sin(th);
  float c = cos(th);
  return Q + c * c * (a * a * E * E - (L * L) / max(s * s, 1e-9));
}

float dPhiDtau(float r, float th, float E, float L, float a) {
  float s = sin(th);
  float delta = r * r - 2.0 * r + a * a;
  return ((delta - a * a * s * s) * L + 2.0 * a * r * E) / (delta * max(s * s, 1e-9));
}

/* ---------------------------------------------------------------------- main */

void main() {
  vec2 frag = gl_FragCoord.xy + uJitter;
  vec2 ndc = (frag / uResolution) * 2.0 - 1.0;
  float aspect = uResolution.x / uResolution.y;

  vec3 dir = normalize(uCamFwd
    + uCamRight * (ndc.x * aspect * uTanHalfFov)
    + uCamUp * (ndc.y * uTanHalfFov));

  float a = uSpin;
  vec3 pos = uCamPos;
  float r0 = max(length(pos), 1e-3);
  float cosT0 = clamp(pos.y / r0, -1.0, 1.0);
  float th0 = acos(cosT0);
  float ph0 = atan(pos.z, pos.x);
  float sinT0 = sin(th0);

  // Local sky frame at the camera: radial, polar and azimuthal unit vectors.
  vec3 rhat = vec3(sinT0 * cos(ph0), cosT0, sinT0 * sin(ph0));
  vec3 that = vec3(cosT0 * cos(ph0), -sinT0, cosT0 * sin(ph0));
  vec3 phat = vec3(-sin(ph0), 0.0, cos(ph0));
  float nR = dot(dir, rhat);
  float nT = dot(dir, that);
  float nP = dot(dir, phat);

  // ZAMO frame: the observer that is not rotating with respect to the distant
  // stars. It exists all the way down to the horizon, so the camera can be
  // placed anywhere outside it.
  float Sigma0 = r0 * r0 + a * a * cosT0 * cosT0;
  float Delta0 = r0 * r0 - 2.0 * r0 + a * a;
  float A0 = (r0 * r0 + a * a) * (r0 * r0 + a * a) - a * a * Delta0 * sinT0 * sinT0;
  float alphaCam = sqrt(max(Sigma0 * Delta0 / max(A0, 1e-9), 1e-8));
  float omegaCam = 2.0 * a * r0 / max(A0, 1e-9);
  float gpp0 = A0 * sinT0 * sinT0 / max(Sigma0, 1e-9);
  float gtt0 = -(1.0 - 2.0 * r0 / max(Sigma0, 1e-9));
  float gtp0 = -2.0 * a * r0 * sinT0 * sinT0 / max(Sigma0, 1e-9);
  float sqgpp0 = sqrt(max(gpp0, 1e-9));
  float pT = (1.0 + omegaCam * nP / sqgpp0) / alphaCam;
  float pP = omegaCam / alphaCam + nP / sqgpp0;
  float E = -(gtt0 * pT + gtp0 * pP);
  float L = gtp0 * pT + gpp0 * pP;
  float pTheta = sqrt(max(Sigma0, 1e-9)) * nT;
  float Q = pTheta * pTheta + cosT0 * cosT0 * (-a * a * E * E + L * L / max(sinT0 * sinT0, 1e-9));
  float bImpact = L / max(E, 1e-6);

  float rPlus = 1.0 + sqrt(max(0.0, 1.0 - a * a));
  float escapeR = max(220.0, 4.0 * r0);

  vec3 colour = vec3(0.0);
  bool captured = false;
  bool done = false;

  if (uLensing == 0) {
    // Reference view: straight rays, flat disk. Exact only when the hole is
    // switched off, which is the point of the comparison.
    if (uDiskOn == 1 && abs(dir.y) > 1e-6) {
      float tc = -pos.y / dir.y;
      if (tc > 0.0) {
        vec3 p = pos + dir * tc;
        float rr = length(p);
        if (rr > uDiskInner && rr < uDiskOuter) {
          colour = diskRadiance(rr, atan(p.z, p.x), 0.0, 1.0, 0.0, a);
          done = true;
        }
      }
    }
    if (!done) colour = sky(dir);
    fragColor = vec4(colour, 1.0);
    return;
  }

  float r = r0;
  float th = th0;
  float ph = ph0;
  float sR = nR >= 0.0 ? 1.0 : -1.0;
  float sT = nT >= 0.0 ? 1.0 : -1.0;
  int stepsTaken = 0;

  for (int i = 0; i < 2048; i++) {
    if (float(i) >= uMaxSteps) break;
    stepsTaken = i;

    float Rv = max(radialPotential(r, E, L, Q, a), 0.0);
    float Tv = max(polarPotential(th, E, L, Q, a), 0.0);
    float vR = sR * sqrt(Rv);
    float vT = sT * sqrt(Tv);
    float h = max(1e-7, min(0.06, min(0.012 * r / max(abs(vR), 1e-9), 0.012 / max(abs(vT), 1e-9))));

    // RK4 on (r, theta, phi); the speeds come from the first integrals so the
    // ray stays on its own constraint surface.
    float k1r = sR * sqrt(max(radialPotential(r, E, L, Q, a), 0.0));
    float k1t = sT * sqrt(max(polarPotential(th, E, L, Q, a), 0.0));
    float k1p = dPhiDtau(r, th, E, L, a);
    float r2 = r + 0.5 * h * k1r, t2 = th + 0.5 * h * k1t;
    float k2r = sR * sqrt(max(radialPotential(r2, E, L, Q, a), 0.0));
    float k2t = sT * sqrt(max(polarPotential(t2, E, L, Q, a), 0.0));
    float k2p = dPhiDtau(r2, t2, E, L, a);
    float r3 = r + 0.5 * h * k2r, t3 = th + 0.5 * h * k2t;
    float k3r = sR * sqrt(max(radialPotential(r3, E, L, Q, a), 0.0));
    float k3t = sT * sqrt(max(polarPotential(t3, E, L, Q, a), 0.0));
    float k3p = dPhiDtau(r3, t3, E, L, a);
    float r4 = r + h * k3r, t4 = th + h * k3t;
    float k4r = sR * sqrt(max(radialPotential(r4, E, L, Q, a), 0.0));
    float k4t = sT * sqrt(max(polarPotential(t4, E, L, Q, a), 0.0));
    float k4p = dPhiDtau(r4, t4, E, L, a);

    float rn = r + (h / 6.0) * (k1r + 2.0 * k2r + 2.0 * k3r + k4r);
    float tn = th + (h / 6.0) * (k1t + 2.0 * k2t + 2.0 * k3t + k4t);
    float pn = ph + (h / 6.0) * (k1p + 2.0 * k2p + 2.0 * k3p + k4p);

    // Turning points: bisect onto the potential zero and reflect the direction.
    if (radialPotential(rn, E, L, Q, a) < 0.0 && radialPotential(r, E, L, Q, a) > 0.0) {
      float lo = r, hi = rn;
      for (int k = 0; k < 24; k++) {
        float mid = 0.5 * (lo + hi);
        if (radialPotential(mid, E, L, Q, a) > 0.0) lo = mid; else hi = mid;
      }
      rn = 0.5 * (lo + hi);
      sR = -sR;
      rn += sR * 1e-5 * max(1.0, abs(rn));
    }
    if (polarPotential(tn, E, L, Q, a) < 0.0 && polarPotential(th, E, L, Q, a) > 0.0) {
      float lo = th, hi = tn;
      for (int k = 0; k < 24; k++) {
        float mid = 0.5 * (lo + hi);
        if (polarPotential(mid, E, L, Q, a) > 0.0) lo = mid; else hi = mid;
      }
      tn = 0.5 * (lo + hi);
      sT = -sT;
      tn += sT * 1e-5;
    }

    if (tn < 0.0) { tn = -tn; sT = -sT; }
    if (tn > PI) { tn = 2.0 * PI - tn; sT = -sT; }

    // Equatorial crossing = accretion disk.
    if (uDiskOn == 1 && (th - HALF_PI) * (tn - HALF_PI) < 0.0) {
      float u = (HALF_PI - th) / (tn - th);
      float rc = r + (rn - r) * u;
      float pc = ph + (pn - ph) * u;
      if (rc > uDiskInner && rc < uDiskOuter) {
        colour += diskRadiance(rc, pc, bImpact, alphaCam, omegaCam, a);
        done = true;
        break;
      }
    }

    r = rn; th = tn; ph = pn;

    // In Mino time r approaches r+ asymptotically, so a ray that has fallen
    // within 2% of the horizon has been swallowed.
    if (r <= rPlus * 1.02 || (r * r - 2.0 * r + a * a) <= 0.0) { captured = true; break; }
    if (r > escapeR && sR > 0.0) { break; }
  }

  if (uDebug == 1) {
    fragColor = vec4(float(stepsTaken) / 200.0, captured ? 1.0 : 0.0, done ? 1.0 : 0.0, 1.0);
    return;
  }

  if (!captured && !done) {
    float vR = sR * sqrt(max(radialPotential(r, E, L, Q, a), 0.0));
    float vT = sT * sqrt(max(polarPotential(th, E, L, Q, a), 0.0));
    float dp = dPhiDtau(r, th, E, L, a);
    float sT2 = sin(th), cT2 = cos(th);
    float sP2 = sin(ph), cP2 = cos(ph);
    vec3 esc = vec3(
      sT2 * cP2 * vR + r * cT2 * cP2 * vT - r * sT2 * sP2 * dp,
      cT2 * vR - r * sT2 * vT,
      sT2 * sP2 * vR + r * cT2 * sP2 * vT + r * sT2 * cP2 * dp
    );
    colour += sky(normalize(esc + vec3(1e-9)));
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
