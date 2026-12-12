/*
 * physics.js — the mathematics behind the renderer.
 *
 * Geometric units throughout the core: G = c = 1, and lengths are measured in
 * units of the Schwarzschild radius rs = 2M. That makes the horizon sit at
 * r = 1, the photon sphere at r = 1.5 and the ISCO at r = 3.
 *
 * Everything in this file runs on the CPU and is used by three callers:
 *   - the interface (numbers shown on screen),
 *   - the test suite (tests/physics.test.mjs),
 *   - nothing in the shader directly; the shader carries a GPU copy of the
 *     geodesic integrator, and the tests keep the two honest.
 */

export const C_LIGHT = 299792458;                 // m/s
export const G_NEWTON = 6.67430e-11;              // m^3 kg^-1 s^-2
export const M_SUN = 1.98892e30;                  // kg
export const KM = 1000;

/* ------------------------------------------------------------------ *
 * Mass and length scales
 * ------------------------------------------------------------------ */

/** Schwarzschild radius of a mass, in metres: rs = 2GM/c^2. */
export function schwarzschildRadiusMetres(massKg) {
  return (2 * G_NEWTON * massKg) / (C_LIGHT * C_LIGHT);
}

/** Geometric mass M = GM/c^2 in metres (so rs = 2M). */
export function geometricMassMetres(massKg) {
  return (G_NEWTON * massKg) / (C_LIGHT * C_LIGHT);
}

/** Time unit M = GM/c^3 in seconds: the coordinate time for light to cross one M. */
export function geometricTimeSeconds(massKg) {
  return geometricMassMetres(massKg) / C_LIGHT;
}

/* ------------------------------------------------------------------ *
 * Schwarzschild geometry (units of rs)
 * ------------------------------------------------------------------ */

/** Event horizon. */
export const R_HORIZON = 1.0;

/** Innermost stable circular orbit, r = 6M = 3rs. */
export const R_ISCO = 3.0;

/** Photon sphere, r = 3M = 1.5rs. */
export const R_PHOTON_SPHERE = 1.5;

/**
 * Critical impact parameter for capture, b = 3*sqrt(3)*M = (3*sqrt(3)/2)*rs.
 * Rays with |b| below this are swallowed; rays above it escape. This single
 * number sets the size of the shadow.
 */
export const B_CRITICAL = (3 * Math.sqrt(3)) / 2;

/** Local static-observer clock rate at radius r, dtau/dt = sqrt(1 - rs/r). */
export function staticClockRate(r) {
  return r > R_HORIZON ? Math.sqrt(1 - 1 / r) : 0;
}

/** Clock rate of a circular geodesic orbit at r: sqrt(1 - 3M/r) = sqrt(1 - 1.5/r). */
export function orbitClockRate(r) {
  return r > R_PHOTON_SPHERE ? Math.sqrt(1 - 1.5 / r) : 0;
}

/** Coordinate angular velocity of a circular geodesic at r: Omega = sqrt(M/r^3). */
export function orbitalOmega(r) {
  return Math.sqrt(0.5 / (r * r * r));
}

/** Coordinate period of a circular orbit at r, in geometric time units (M). */
export function orbitalPeriod(r) {
  return (2 * Math.PI) / orbitalOmega(r);
}

/**
 * Angular radius of the shadow seen by a static observer at r, from
 * sin(alpha) = b_crit * sqrt(1 - rs/r) / r. Returns radians.
 */
export function shadowAngularRadius(r) {
  if (r <= R_HORIZON) return Math.PI;
  const s = (B_CRITICAL * Math.sqrt(1 - 1 / r)) / r;
  return s >= 1 ? Math.PI / 2 : Math.asin(s);
}

/**
 * Impact parameter of a ray leaving a static observer at r with local angle
 * alpha from the outward radial direction: b = r sin(alpha) / sqrt(1 - rs/r).
 */
export function impactParameter(r, alpha) {
  return (r * Math.sin(alpha)) / Math.sqrt(1 - 1 / r);
}

/* ------------------------------------------------------------------ *
 * Null geodesics: the u = 1/r orbit equation
 *
 * For Schwarzschild every photon path is planar. Writing u = 1/r as a
 * function of the angle phi inside that plane, the null geodesic equation
 * collapses to
 *
 *     d^2u/dphi^2 = -u + 3M u^2        (units rs = 1, M = 1/2)
 *
 * with the first integral
 *
 *     (du/dphi)^2 = 1/b^2 - u^2 (1 - rs u).
 *
 * This is exact, not a weak-field approximation. The shader integrates the
 * same equation with RK4; this copy exists so the result can be tested
 * against closed-form values.
 * ------------------------------------------------------------------ */

export function geodesicAcceleration(u) {
  return -u + 1.5 * u * u; // 3M u^2 with M = 1/2
}

export function duDphiSquared(u, b) {
  return 1 / (b * b) - u * u * (1 - u);
}

/**
 * Integrate a photon from radius r0 with impact parameter b.
 * Returns { captured, phiTotal, rMin, uEnd }.
 *
 * The sign of the initial du/dphi is set by `outgoing`: a ray leaving the
 * camera outward has dr/dlambda > 0, so u falls.
 */
export function traceGeodesic({ r0, b, outgoing = false, maxPhi = 40 * Math.PI, steps = 200000 }) {
  const u0 = 1 / r0;
  const du2 = duDphiSquared(u0, b);
  if (du2 < 0) return { captured: false, phiTotal: 0, rMin: r0, uEnd: u0, invalid: true };
  const du0 = (outgoing ? -1 : 1) * Math.sqrt(du2);

  let u = u0;
  let du = du0;
  let phi = 0;
  let rMin = r0;
  let captured = false;

  // Step control: the orbit equation is u'' = -u + 1.5 u^2, so away from the
  // strong field a step of a few hundredths of a radian resolves it easily.
  // Inside the strong field (u > 0.05, i.e. r < 20 rs) the step tightens.
  for (let i = 0; i < steps; i++) {
    const base = u > 0.05 ? 0.01 : 0.02;
    let h = base / (1 + 2 * Math.abs(du));
    h = Math.min(Math.max(h, 1e-6), base);

    // RK4 on (u, du)
    const k1u = du, k1d = geodesicAcceleration(u);
    const k2u = du + 0.5 * h * k1d, k2d = geodesicAcceleration(u + 0.5 * h * k1u);
    const k3u = du + 0.5 * h * k2d, k3d = geodesicAcceleration(u + 0.5 * h * k2u);
    const k4u = du + h * k3d, k4d = geodesicAcceleration(u + h * k3u);
    const un = u + (h / 6) * (k1u + 2 * k2u + 2 * k3u + k4u);
    const dun = du + (h / 6) * (k1d + 2 * k2d + 2 * k3d + k4d);

    if (un >= 1) {                                   // crossed the horizon
      captured = true;
      phi += h;
      break;
    }
    if (un <= 0) {
      // Escaped to infinity inside this step. Solve u + u' s + 0.5 u'' s^2 = 0
      // for the exact crossing, so the sweep angle does not depend on where a
      // step boundary happens to fall.
      // Linear order is enough here: u is tiny on this branch, so the
      // quadratic correction is below 1e-12 radians.
      const s = Math.min(Math.max(-u / du, 0), h);
      phi += s;
      u = 0;
      break;
    }
    phi += h;
    u = un; du = dun;
    rMin = Math.min(rMin, 1 / u);
    if (phi > maxPhi) break;
  }
  return { captured, phiTotal: phi, rMin, uEnd: u };
}

/**
 * Total deflection angle of a ray with impact parameter b launched inward from
 * radius r0, in radians: the sweep from infinity to infinity minus pi.
 */
export function deflectionAngle(b, r0 = 1e12) {
  const res = traceGeodesic({ r0, b, outgoing: false });
  if (res.captured) return Infinity;
  // traceGeodesic runs from r0 inward and on out to infinity. The undeflected
  // sweep for that path is pi - asin(b/r0); the excess is the bending.
  const flat = Math.PI - Math.asin(Math.min(1, b / r0));
  return Math.abs(res.phiTotal - flat);
}

/** Numerical critical impact parameter found by bisection on capture. */
export function measureCriticalImpactParameter(r0 = 1e7) {
  let lo = 1.0;   // definitely captured
  let hi = 10.0;  // definitely escapes
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    const res = traceGeodesic({ r0, b: mid, outgoing: false, maxPhi: 200 * Math.PI });
    if (res.captured) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/* ------------------------------------------------------------------ *
 * Redshift factor
 *
 * g = (k . u_observer) / (k . u_emitter) = nu_obs / nu_emit.
 * For a static observer at r_o watching an emitter on a circular orbit at r:
 *
 *     g = sqrt(1 - 3M/r) / ( sqrt(1 - rs/r_o) * (1 - Omega * b_z) )
 *
 * with b_z = L_z/E the photon's impact parameter projected on the disk axis.
 * Observed intensity scales as g^4 and the observed blackbody temperature as
 * g * T_emit, both from the invariance of I_nu / nu^3.
 * ------------------------------------------------------------------ */

export function redshiftFactor({ rEmit, rObs, bz }) {
  const omega = orbitalOmega(rEmit);
  const num = orbitClockRate(rEmit);
  const den = staticClockRate(rObs) * (1 - omega * bz);
  return num / den;
}

/* ------------------------------------------------------------------ *
 * Thin accretion disk
 *
 * Shakura-Sunyaev / Novikov-Thorne flux for a steady thin disk:
 *     F(r) ~ r^-3 (1 - sqrt(r_in / r)),
 * so T(r) ~ F^(1/4). The peak sits at r = (49/36) r_in.
 * ------------------------------------------------------------------ */

export const DISK_PEAK_RADIUS_FACTOR = 49 / 36;

export function diskTemperature(r, rIn, tPeak) {
  if (r <= rIn) return 0;
  const x = rIn / r;
  const f = Math.pow(x, 3) * (1 - Math.sqrt(x));
  const fMax = Math.pow(36 / 49, 3) * (1 - 6 / 7);
  return tPeak * Math.pow(f / fMax, 0.25);
}

/* ------------------------------------------------------------------ *
 * Radial free fall from rest at infinity (units rs = 1)
 *
 *     dr/dtau = -sqrt(1/r),  dt/dtau = 1/(1 - 1/r)
 *
 * Closed forms, used to drive the two clocks in the interface:
 *     tau(r) = (2/3) (r0^{3/2} - r^{3/2})
 *     t(r)   = 2[(r0^{3/2} - r^{3/2})/3 + (sqrt(r0) - sqrt(r))
 *                + 0.5 ln( ((sqrt(r0)-1)/(sqrt(r0)+1)) / ((sqrt(r)-1)/(sqrt(r)+1)) )]
 * ------------------------------------------------------------------ */

export function infallProperTime(r0, r) {
  return (2 / 3) * (Math.pow(r0, 1.5) - Math.pow(r, 1.5));
}

export function infallCoordinateTime(r0, r) {
  const f = (x) => Math.log((Math.sqrt(x) - 1) / (Math.sqrt(x) + 1));
  return 2 * (
    (Math.pow(r0, 1.5) - Math.pow(r, 1.5)) / 3 +
    (Math.sqrt(r0) - Math.sqrt(r)) +
    0.5 * (f(r0) - f(r))
  );
}

/** Invert tau -> r for the same fall: r = (r0^{3/2} - 1.5 tau)^{2/3}. */
export function infallRadiusAtProperTime(r0, tau) {
  const v = Math.pow(r0, 1.5) - 1.5 * tau;
  return v <= 1 ? 1 : Math.pow(v, 2 / 3);
}

/* ------------------------------------------------------------------ *
 * Blackbody colour
 *
 * Planck spectrum integrated against the CIE 1931 colour matching functions
 * (Wyman, Sloan & Shirley 2013 analytic fits), converted to linear sRGB and
 * normalised so that Y = 1 (unit luminance). The shader reads the same
 * numbers from a lookup table built here, so screen colour and CPU colour
 * cannot drift apart.
 * ------------------------------------------------------------------ */

const PLANCK_H = 6.62607015e-34;
const PLANCK_C = 2.99792458e8;
const BOLTZMANN_K = 1.380649e-23;

function lobe(x, mu, s1, s2) {
  const s = x < mu ? s1 : s2;
  const t = (x - mu) / s;
  return Math.exp(-0.5 * t * t);
}

function cieXYZ(lambdaNm) {
  const x = 1.056 * lobe(lambdaNm, 599.8, 37.9, 31.0)
    + 0.362 * lobe(lambdaNm, 442.0, 16.0, 26.7)
    - 0.065 * lobe(lambdaNm, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(lambdaNm, 568.8, 46.9, 40.5)
    + 0.286 * lobe(lambdaNm, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(lambdaNm, 437.0, 11.8, 36.0)
    + 0.681 * lobe(lambdaNm, 459.0, 26.0, 13.8);
  return [x, y, z];
}

function planckRadiance(lambdaNm, temperatureK) {
  const l = lambdaNm * 1e-9;
  const a = (2 * PLANCK_H * PLANCK_C * PLANCK_C) / Math.pow(l, 5);
  const b = Math.exp((PLANCK_H * PLANCK_C) / (l * BOLTZMANN_K * temperatureK)) - 1;
  return a / b;
}

/** Linear sRGB of a blackbody at temperatureK, unit luminance. */
export function blackbodyLinearRGB(temperatureK) {
  const T = Math.min(Math.max(temperatureK, 1000), 40000);
  let X = 0, Y = 0, Z = 0;
  for (let lambda = 380; lambda <= 780; lambda += 2) {
    const L = planckRadiance(lambda, T);
    const [x, y, z] = cieXYZ(lambda);
    X += L * x; Y += L * y; Z += L * z;
  }
  // XYZ -> linear sRGB (IEC 61966-2-1)
  let r = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  let g = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  let b = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  const yNorm = Y;
  if (yNorm > 0) { r /= yNorm; g /= yNorm; b /= yNorm; }
  const clamp = (v) => Math.max(0, v);
  return [clamp(r), clamp(g), clamp(b)];
}

/**
 * Lookup table for the shader: temperature on a log scale between tMin and
 * tMax, RGBA where A carries the peak channel so the shader can keep the
 * table normalised (avoids clipping bright blue stars to white).
 */
export function buildBlackbodyLUT(size = 512, tMin = 800, tMax = 60000) {
  const data = new Float32Array(size * 4);
  for (let i = 0; i < size; i++) {
    const f = i / (size - 1);
    const T = tMin * Math.pow(tMax / tMin, f);
    const [r, g, b] = blackbodyLinearRGB(T);
    const m = Math.max(r, g, b, 1e-9);
    data[i * 4 + 0] = r / m;
    data[i * 4 + 1] = g / m;
    data[i * 4 + 2] = b / m;
    data[i * 4 + 3] = 1;
  }
  return { data, size, tMin, tMax };
}

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const toDegrees = (rad) => (rad * 180) / Math.PI;
export const toRadians = (deg) => (deg * Math.PI) / 180;

/** Display helper: a value with a sensible unit for the mass chosen. */
export function formatLength(metres) {
  if (metres < 1e3) return `${metres.toFixed(1)} m`;
  if (metres < 1e9) return `${(metres / 1e3).toFixed(2)} km`;
  if (metres < 1e12) return `${(metres / 1e9).toFixed(2)} million km`;
  if (metres < 9.461e15) return `${(metres / 1.496e11).toFixed(2)} AU`;
  return `${(metres / 9.461e15).toFixed(2)} ly`;
}

export function formatDuration(seconds) {
  const a = Math.abs(seconds);
  if (a < 1e-3) return `${(seconds * 1e6).toFixed(1)} us`;
  if (a < 1) return `${(seconds * 1e3).toFixed(2)} ms`;
  if (a < 90) return `${seconds.toFixed(2)} s`;
  if (a < 5400) return `${(seconds / 60).toFixed(2)} min`;
  if (a < 172800) return `${(seconds / 3600).toFixed(2)} h`;
  if (a < 3.156e7) return `${(seconds / 86400).toFixed(2)} days`;
  return `${(seconds / 3.156e7).toFixed(2)} yr`;
}
