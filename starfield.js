/*
 * starfield.js — builds the sky as a cube map.
 *
 * The sky is baked once at load: a deterministic catalogue of stars with a
 * realistic magnitude distribution (many faint, few bright), blackbody colours,
 * and a faint galactic band with dust lanes. The renderer samples this cube map
 * along each photon's asymptotic direction, so gravitational lensing bends and
 * duplicates the same stars the way it would bend a real sky.
 *
 * Channels are stored as sqrt(radiance) in 8 bits and squared again in the
 * shader, which keeps a 1000:1 brightness range in a plain RGBA texture.
 */

const FACE_SIZE = 1024;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Direction <-> cube face mapping must match the shader's sampling exactly.
function faceDirection(face, u, v) {
  switch (face) {
    case 0: return [1, v, u];
    case 1: return [-1, v, u];
    case 2: return [u, 1, v];
    case 3: return [u, -1, v];
    case 4: return [u, v, 1];
    default: return [u, v, -1];
  }
}

function dirToFaceUV(d) {
  const [x, y, z] = d;
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax >= ay && ax >= az) return x > 0 ? [0, z / ax, y / ax] : [1, z / ax, y / ax];
  if (ay >= az) return y > 0 ? [2, x / ay, z / ay] : [3, x / ay, z / ay];
  return z > 0 ? [4, x / az, y / az] : [5, x / az, y / az];
}

function blackbodyApprox(temperature) {
  // Cheap blackbody colour for baking only: the renderer's LUT is the accurate
  // one; this only needs the right hue trend for stars.
  const t = temperature / 100;
  let r, g, b;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  return [
    Math.min(255, Math.max(0, r)) / 255,
    Math.min(255, Math.max(0, g)) / 255,
    Math.min(255, Math.max(0, b)) / 255,
  ];
}

export function buildStarCubemap({ size = FACE_SIZE, stars = 24000, seed = 20261211, nebula = 1 } = {}) {
  const faces = [];
  for (let f = 0; f < 6; f++) faces.push(new Float32Array(size * size * 3));

  const rand = mulberry32(seed);

  // --- stars ---------------------------------------------------------------
  for (let i = 0; i < stars; i++) {
    // Uniform on the sphere.
    const z = 2 * rand() - 1;
    const theta = 2 * Math.PI * rand();
    const s = Math.sqrt(1 - z * z);
    const dir = [s * Math.cos(theta), z, s * Math.sin(theta)];

    // Magnitude distribution: N(m) ~ 10^(0.5 m), i.e. most stars are faint.
    const u = rand();
    const flux = Math.pow(10, -0.4 * (-1.6 + 4.8 * Math.pow(u, 0.55)));
    const temperature = 2600 + 12000 * Math.pow(rand(), 2.1);
    const [r, g, b] = blackbodyApprox(temperature);

    const [face, fu, fv] = dirToFaceUV(dir);
    const cx = ((fu + 1) * 0.5) * size;
    const cy = ((fv + 1) * 0.5) * size;
    const sigma = 1.35;                  // texels: a star is a small disc, not a single texel, so it survives mipmapping and the per-sample jitter as a round point instead of a dash
    const reach = Math.ceil(sigma * 3);
    const data = faces[face];

    for (let y = Math.floor(cy) - reach; y <= Math.floor(cy) + reach; y++) {
      if (y < 0 || y >= size) continue;
      for (let x = Math.floor(cx) - reach; x <= Math.floor(cx) + reach; x++) {
        if (x < 0 || x >= size) continue;
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const w = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
        const idx = (y * size + x) * 3;
        data[idx] += r * flux * w;
        data[idx + 1] += g * flux * w;
        data[idx + 2] += b * flux * w;
      }
    }
  }

  // --- galactic band + dust ------------------------------------------------
  if (nebula > 0) {
    const pole = [0.31, 0.78, -0.54];
    const pl = Math.hypot(...pole);
    const p = pole.map((v) => v / pl);
    const noise = (x, y, z) => {
      // three octaves of value noise, enough for a soft band
      const f = (a, b, c) => {
        const v = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
        return v - Math.floor(v);
      };
      return 0.6 * f(x * 3, y * 3, z * 3) + 0.3 * f(x * 7, y * 7, z * 7) + 0.1 * f(x * 15, y * 15, z * 15);
    };
    for (let f = 0; f < 6; f++) {
      const data = faces[f];
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const u = ((x + 0.5) / size) * 2 - 1;
          const v = ((y + 0.5) / size) * 2 - 1;
          const d = faceDirection(f, u, v);
          const l = Math.hypot(d[0], d[1], d[2]);
          const dx = d[0] / l, dy = d[1] / l, dz = d[2] / l;
          const lat = dx * p[0] + dy * p[1] + dz * p[2];
          const band = Math.exp(-Math.pow(lat * 2.6, 2));
          if (band < 0.01) continue;
          const n = noise(dx, dy, dz);
          const dust = Math.max(0, Math.min(1, (noise(dx * 2.3, dy * 2.3, dz * 2.3) - 0.45) * 2));
          const amp = band * (0.004 + 0.016 * n) * (1 - 0.6 * dust) * nebula;
          const idx = (y * size + x) * 3;
          data[idx] += amp * 0.55;
          data[idx + 1] += amp * 0.62;
          data[idx + 2] += amp * 0.85;
        }
      }
    }
  }

  // --- encode as sqrt(radiance) in 8 bits ----------------------------------
  const encoded = [];
  for (let f = 0; f < 6; f++) {
    const src = faces[f];
    const out = new Uint8Array(size * size * 4);
    for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
      out[j] = Math.round(Math.sqrt(Math.min(1, src[i])) * 255);
      out[j + 1] = Math.round(Math.sqrt(Math.min(1, src[i + 1])) * 255);
      out[j + 2] = Math.round(Math.sqrt(Math.min(1, src[i + 2])) * 255);
      out[j + 3] = 255;
    }
    encoded.push(out);
  }
  return { faces: encoded, size };
}
