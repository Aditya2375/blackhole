/*
 * kerr.js — rotating (Kerr) black hole geometry and null geodesics.
 *
 * Units: G = c = 1 and M = 1, which is the convention the Kerr literature
 * uses. The Schwarzschild radius is therefore 2, the horizon sits at
 * r+ = 1 + sqrt(1 - a^2), and the spin parameter a = J/M^2 is dimensionless
 * with |a| <= 1.
 *
 * Boyer-Lindquist coordinates (t, r, theta, phi) with the spin axis along y.
 *
 * The geodesic integrator here is the CPU twin of the one in the shader. It
 * integrates the separated Kerr equations in Mino time tau (d lambda = Sigma d
 * tau) as second-order equations,
 *
 *     d2r/dtau2     = 1/2 dR/dr
 *     d2theta/dtau2 = 1/2 dTheta/dtheta
 *
 * with
 *
 *     R(r)     = (E (r^2 + a^2) - a L)^2 - Delta ((L - a E)^2 + Q)
 *     Theta(th) = Q + cos^2 th (a^2 E^2 - L^2 / sin^2 th)
 *
 * which are smooth through the turning points (where the square-root form
 * would need sign tracking), and integrates phi and t alongside from their
 * exact expressions. Writing the second-order form is what makes the same
 * code work for a spinning hole: unlike Schwarzschild, Kerr photon paths are
 * not planar, so there is no single orbit plane to reduce to.
 */

/* ------------------------------------------------------------------ *
 * Geometry
 * ------------------------------------------------------------------ */

/** Outer horizon r+ / M. */
export function horizonRadius(a) {
  const s = Math.max(0, 1 - a * a);
  return 1 + Math.sqrt(s);
}

/** Cauchy (inner) horizon r- / M. */
export function innerHorizonRadius(a) {
  const s = Math.max(0, 1 - a * a);
  return 1 - Math.sqrt(s);
}

/** Ergosphere at polar angle theta: r_E = M + sqrt(M^2 - a^2 cos^2 theta). */
export function ergosphereRadius(theta, a) {
  const c = Math.cos(theta);
  const s = Math.max(0, 1 - a * a * c * c);
  return 1 + Math.sqrt(s);
}

/**
 * Innermost stable circular orbit (Bardeen, Press & Teukolsky 1972), in M.
 * Prograde orbits (a > 0) can get closer; retrograde ones are pushed out.
 *   a = 0      -> 6      (Schwarzschild)
 *   a = 0.998  -> 1.237  (prograde) / 8.99 (retrograde)
 */
export function iscoRadius(a) {
  const A = Math.min(Math.abs(a), 1);
  const z1 = 1 + Math.cbrt(1 - A * A) * (Math.cbrt(1 + A) + Math.cbrt(1 - A));
  const z2 = Math.sqrt(3 * A * A + z1 * z1);
  const prograde = a >= 0;
  const root = Math.sqrt(Math.max(0, (3 - z1) * (3 + z1 + 2 * z2)));
  return prograde ? 3 + z2 - root : 3 + z2 + root;
}

/** Circular photon orbit radii, prograde and retrograde, in M. */
export function photonOrbitRadii(a) {
  const A = Math.min(Math.abs(a), 1);
  const prograde = 2 * (1 + Math.cos((2 / 3) * Math.acos(-A)));
  const retrograde = 2 * (1 + Math.cos((2 / 3) * Math.acos(A)));
  return { prograde, retrograde };
}

/** Angular velocity of the hole itself, as seen from infinity: Omega_H = a / (2 M r+). */
export function horizonAngularVelocity(a) {
  return a / (2 * horizonRadius(a));
}

/** Frame dragging (ZAMO angular velocity) at (r, theta): omega = 2 M a r / A. */
export function frameDraggingOmega(r, theta, a) {
  const A = frameCoefficient(r, theta, a);
  return (2 * a * r) / A;
}

/** A = (r^2 + a^2)^2 - a^2 Delta sin^2 theta. */
export function frameCoefficient(r, theta, a) {
  const s = Math.sin(theta);
  const delta = r * r - 2 * r + a * a;
  return Math.pow(r * r + a * a, 2) - a * a * delta * s * s;
}

/** Lapse of the ZAMO observer at (r, theta): alpha = sqrt(Sigma Delta / A). */
export function zamoLapse(r, theta, a) {
  const c = Math.cos(theta);
  const sigma = r * r + a * a * c * c;
  const delta = r * r - 2 * r + a * a;
  return Math.sqrt(Math.max(1e-12, (sigma * delta) / frameCoefficient(r, theta, a)));
}

/* ------------------------------------------------------------------ *
 * Circular orbits in the equatorial plane
 * ------------------------------------------------------------------ */

/** Coordinate angular velocity of a circular equatorial orbit: Omega = 1 / (r^{3/2} + a). */
export function orbitalOmegaKerr(r, a) {
  return 1 / (Math.pow(r, 1.5) + a);
}

/**
 * Specific energy and angular momentum of a circular equatorial geodesic
 * (Bardeen, Press & Teukolsky). Returns { E, L }.
 */
export function circularOrbitEL(r, a) {
  const r2 = Math.sqrt(r);
  const r32 = Math.pow(r, 1.5);
  const denom = Math.pow(r, 0.75) * Math.sqrt(Math.max(1e-12, r32 - 3 * r2 + 2 * a));
  const E = (r32 - 2 * r2 + a) / denom;
  const L = (r * r - 2 * a * r2 + a * a) / denom;
  return { E, L };
}

/** Orbital speed measured by a local static observer, in units of c. */
export function orbitalSpeed(r, a) {
  const omega = orbitalOmegaKerr(r, a);
  const sigma = r * r;
  const delta = r * r - 2 * r + a * a;
  const gpp = (r * r + a * a + (2 * a * a) / r);
  const gtp = -2 * a / r;
  const gtt = -(1 - 2 / r);
  const norm = -(gtt + 2 * omega * gtp + omega * omega * gpp);
  if (norm <= 0) return 1;
  const omegaZ = (-gtp) / gpp;
  const alpha = Math.sqrt(Math.max(1e-12, (sigma * delta) / (Math.pow(r * r + a * a, 2) - a * a * delta)));
  const v = Math.abs(omega - omegaZ) * Math.sqrt(gpp) / alpha;
  return Math.min(1, v);
}

/**
 * Redshift factor g = nu_obs / nu_emit for an emitter on a circular equatorial
 * orbit at r, seen by a ZAMO observer at (rObs, thetaObs).
 *
 *   g = [ (E - omega L) / alpha ]_obs  /  [ u^t (E - Omega L) ]_emit
 *
 * with b = L/E of the photon. In the Schwarzschild limit (a = 0, omega = 0)
 * this reduces to sqrt(1 - 3M/r) / (sqrt(1 - 2M/r_obs) (1 - Omega b)).
 */
export function redshiftFactorKerr({ rEmit, rObs, thetaObs = Math.PI / 2, a, b }) {
  const omega = orbitalOmegaKerr(rEmit, a);
  const gtt = -(1 - 2 / rEmit);
  const gtp = -2 * a / rEmit;
  const gpp = rEmit * rEmit + a * a + (2 * a * a) / rEmit;
  const emitNorm = -(gtt + 2 * omega * gtp + omega * omega * gpp);
  if (emitNorm <= 0) return 0;
  const emitTerm = (1 - omega * b) / Math.sqrt(emitNorm);
  const alphaObs = zamoLapse(rObs, thetaObs, a);
  const omegaObs = frameDraggingOmega(rObs, thetaObs, a);
  return (1 - omegaObs * b) / (alphaObs * emitTerm);
}

/* ------------------------------------------------------------------ *
 * Null geodesics
 * ------------------------------------------------------------------ */

/** R(r) for the separated radial equation. */
export function radialPotential(r, { E, L, Q, a }) {
  const delta = r * r - 2 * r + a * a;
  const first = E * (r * r + a * a) - a * L;
  return first * first - delta * ((L - a * E) * (L - a * E) + Q);
}

/** Theta(theta) for the separated polar equation. */
export function polarPotential(theta, { E, L, Q, a }) {
  const s = Math.sin(theta);
  const c = Math.cos(theta);
  return Q + c * c * (a * a * E * E - (L * L) / Math.max(s * s, 1e-12));
}

/**
 * Conserved quantities and initial rates for a photon leaving a ZAMO camera at
 * (r0, theta0) in local direction (n_r, n_theta, n_phi), all in the camera's
 * orthonormal frame.
 */
export function photonInitialState({ r0, theta0, nR, nTheta, nPhi, a }) {
  const sinT = Math.sin(theta0);
  const cosT = Math.cos(theta0);
  const sigma = r0 * r0 + a * a * cosT * cosT;
  const delta = r0 * r0 - 2 * r0 + a * a;
  const A = frameCoefficient(r0, theta0, a);
  const alpha = Math.sqrt(Math.max(1e-12, (sigma * delta) / A));
  const omega = (2 * a * r0) / A;
  const gpp = (A * sinT * sinT) / sigma;
  const gtt = -(1 - (2 * r0) / sigma);
  const gtp = (-2 * a * r0 * sinT * sinT) / sigma;

  const sqrtGpp = Math.sqrt(Math.max(gpp, 1e-12));
  // p^t = 1/alpha for unit local energy: the ZAMO basis vector e_(t) has no
  // phi component. p^phi = omega/alpha + n_phi/sqrt(g_phiphi).
  const pT = 1 / alpha;
  const pPhi = omega / alpha + nPhi / sqrtGpp;

  const E = -(gtt * pT + gtp * pPhi);
  const L = gtp * pT + gpp * pPhi;
  const pTheta = Math.sqrt(sigma) * nTheta;
  const Q = pTheta * pTheta + cosT * cosT * (-a * a * E * E + (L * L) / Math.max(sinT * sinT, 1e-12));

  const R = radialPotential(r0, { E, L, Q, a });
  const dr = (nR >= 0 ? 1 : -1) * Math.sqrt(Math.max(0, R));
  return { E, L, Q, dr, dTheta: pTheta, alpha, omega, sigma, delta };
}

/**
 * Trace one photon from the camera to its fate.
 *
 * Returns { captured, escaped, direction, crossings } where crossings is a
 * list of { r, phi, t } equatorial disk hits in order along the path.
 */
export function kerrTrace({
  r0,
  theta0,
  phi0,
  dir,
  a = 0,
  maxSteps = 800,
  escapeR = 1000,
  diskInner = 0,
  diskOuter = Infinity,
}) {
  const sinT = Math.sin(theta0), cosT = Math.cos(theta0);
  const sinP = Math.sin(phi0), cosP = Math.cos(phi0);

  // Orthonormal frame at the camera, spin axis along +y.
  const rhat = [sinT * cosP, cosT, sinT * sinP];
  const that = [cosT * cosP, -sinT, cosT * sinP];
  const phat = [-sinP, 0, cosP];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];

  const init = photonInitialState({
    r0, theta0, nR: dot(dir, rhat), nTheta: dot(dir, that), nPhi: dot(dir, phat), a,
  });
  const { E, L, Q } = init;

  const cons = { E, L, Q, a };
  const Rof = (rr) => Math.max(0, radialPotential(rr, cons));
  const Tof = (tt) => Math.max(0, polarPotential(tt, cons));
  const dPhi = (rr, tt) => {
    const s = Math.sin(tt);
    const delta = rr * rr - 2 * rr + a * a;
    return ((delta - a * a * s * s) * L + 2 * a * rr * E) / (delta * Math.max(s * s, 1e-12));
  };

  let r = r0;
  let th = theta0;
  let ph = phi0;
  let t = 0;
  // The radial and polar speeds come straight from the first integrals, so the
  // ray stays on its own constraint surface instead of drifting off it the way
  // a second-order integration of r'' and theta'' does. Only the signs need
  // tracking, and they flip at the turning points.
  let sR = init.dr >= 0 ? 1 : -1;
  let sT = init.dTheta >= 0 ? 1 : -1;

  const rPlus = horizonRadius(a);
  const crossings = [];
  let captured = false;
  let escaped = false;

  for (let i = 0; i < maxSteps; i++) {
    let vR = sR * Math.sqrt(Rof(r));
    let vT = sT * Math.sqrt(Tof(th));

    const h = Math.max(
      1e-6,
      Math.min(
        0.25,
        (0.04 * r) / Math.max(Math.abs(vR), 1e-9),
        0.04 / Math.max(Math.abs(vT), 1e-9),
      ),
    );

    const f = (rr, tt) => [sR * Math.sqrt(Rof(rr)), sT * Math.sqrt(Tof(tt)), dPhi(rr, tt)];
    const k1 = f(r, th);
    const k2 = f(r + 0.5 * h * k1[0], th + 0.5 * h * k1[1]);
    const k3 = f(r + 0.5 * h * k2[0], th + 0.5 * h * k2[1]);
    const k4 = f(r + h * k3[0], th + h * k3[1]);
    let rn = r + (h / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    let tn = th + (h / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    const pn = ph + (h / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);

    // Turning points: the potential changes sign, so bisect for the exact
    // radius and reflect the direction of travel there.
    if (radialPotential(rn, cons) < 0 && radialPotential(r, cons) > 0) {
      let lo = r, hi = rn;
      for (let k = 0; k < 40; k++) {
        const mid = 0.5 * (lo + hi);
        if (radialPotential(mid, cons) > 0) lo = mid; else hi = mid;
      }
      // Nudge off the turning point: sitting exactly on it leaves both the
      // radius and its rate at zero, and the ray would never move again.
      rn = 0.5 * (lo + hi);
      sR = -sR;
      rn += sR * 1e-6 * Math.max(1, Math.abs(rn));
    }
    if (polarPotential(tn, cons) < 0 && polarPotential(th, cons) > 0) {
      let lo = th, hi = tn;
      for (let k = 0; k < 40; k++) {
        const mid = 0.5 * (lo + hi);
        if (polarPotential(mid, cons) > 0) lo = mid; else hi = mid;
      }
      tn = 0.5 * (lo + hi);
      sT = -sT;
      tn += sT * 1e-6;
    }

    // Reflect at the poles so theta stays in [0, pi].
    if (tn < 0) { tn = -tn; sT = -sT; }
    if (tn > Math.PI) { tn = 2 * Math.PI - tn; sT = -sT; }

    // Equatorial crossing: the disk lives at theta = pi/2.
    if ((th - Math.PI / 2) * (tn - Math.PI / 2) < 0) {
      const u = (Math.PI / 2 - th) / (tn - th);
      const rc = r + (rn - r) * u;
      const pc = ph + (pn - ph) * u;
      if (rc > diskInner && rc < diskOuter) crossings.push({ r: rc, phi: pc, t: t + u * h });
    }

    t += h;
    r = rn; th = tn; ph = pn;
    vR = sR * Math.sqrt(Rof(r));
    vT = sT * Math.sqrt(Tof(th));

    if (r <= rPlus * 1.02 || (r * r - 2 * r + a * a) <= 0) { captured = true; break; }
    if (r > escapeR && vR > 0) { escaped = true; break; }
    if (!Number.isFinite(r) || !Number.isFinite(th)) break;
  }

  let direction = null;
  if (escaped || (!captured && r > 20)) {
    const sT2 = Math.sin(th), cT2 = Math.cos(th);
    const sP2 = Math.sin(ph), cP2 = Math.cos(ph);
    const vR = sR * Math.sqrt(Rof(r));
    const vT = sT * Math.sqrt(Tof(th));
    const dp = dPhi(r, th);
    const dx = sT2 * cP2 * vR + r * cT2 * cP2 * vT - r * sT2 * sP2 * dp;
    const dy = cT2 * vR - r * sT2 * vT;
    const dz = sT2 * sP2 * vR + r * cT2 * sP2 * vT + r * sT2 * cP2 * dp;
    const n = Math.hypot(dx, dy, dz) || 1;
    direction = [dx / n, dy / n, dz / n];
    escaped = true;
  }

  return { captured, escaped, direction, crossings, E, L, Q };
}

/**
 * The two equatorial edges of the shadow, found by scanning the impact
 * parameter b = L/E from far away and recording which rays are captured.
 *
 * Returns { progradeEdge, retrogradeEdge, width } in units of M. For a = 0 the
 * two edges are symmetric at +-3 sqrt(3); for a = 1 they sit at -2 and +7, the
 * D-shape the Event Horizon Telescope would see from the equatorial plane.
 */
export function shadowEdges({ a = 0, r0 = 1000, samples = 900, bMax = 10 } = {}) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i <= samples; i++) {
    const b = -bMax + (2 * bMax * i) / samples;
    const alpha = Math.asin(Math.min(1, Math.abs(b) / r0)) * Math.sign(b);
    const dir = [-Math.cos(alpha), 0, Math.sin(alpha)];
    const res = kerrTrace({
      r0, theta0: Math.PI / 2, phi0: 0, dir, a,
      maxSteps: 5000, escapeR: 3 * r0, diskInner: 1e9, diskOuter: -1e9,
    });
    if (res.captured) { lo = Math.min(lo, b); hi = Math.max(hi, b); }
  }
  if (!Number.isFinite(lo)) return { progradeEdge: NaN, retrogradeEdge: NaN, width: NaN };
  return { progradeEdge: lo, retrogradeEdge: hi, width: hi - lo };
}

/** Apparent shadow diameter in units of M for a distant observer (mean of the two edges). */
export function shadowDiameterM(a, r0 = 1000) {
  return shadowEdges({ a, r0 }).width;
}

/**
 * Angular diameter of the shadow for a black hole of a given mass at a given
 * distance, in microarcseconds. b is in units of M, so the apparent size is
 * 2 b M / D.
 */
export function shadowAngularDiameterMicroArcsec({ massSolar, distanceParsec, a = 0 }) {
  const M = 1.4766e3 * massSolar;           // GM/c^2 in metres for one solar mass
  const b = shadowDiameterM(a);
  const D = distanceParsec * 3.0857e16;     // parsec in metres
  const radians = (b * M) / D;
  return (radians * 206264806.247) * 1e6;
}

/* ------------------------------------------------------------------ *
 * Clocks and energetics
 * ------------------------------------------------------------------ */

/** dtau/dt for a ZAMO hovering at (r, theta): the lapse alpha. */
export function hoverClockRate(r, theta, a) {
  return zamoLapse(r, theta, a);
}

/** dtau/dt for a circular equatorial geodesic at r. */
export function orbitClockRateKerr(r, a) {
  const omega = orbitalOmegaKerr(r, a);
  const gtt = -(1 - 2 / r);
  const gtp = -2 * a / r;
  const gpp = r * r + a * a + (2 * a * a) / r;
  const norm = -(gtt + 2 * omega * gtp + omega * omega * gpp);
  return norm > 0 ? Math.sqrt(norm) : 0;
}

/**
 * Radiative efficiency of a thin disk that stops at the ISCO: 1 - E_isco,
 * the fraction of rest mass the gas can give up before it plunges.
 * 5.72% for a still hole and about 32% at a = 0.998, approaching 42% as a -> 1.
 */
export function iscoEfficiency(a) {
  const r = iscoRadius(a);
  return 1 - circularOrbitEL(r, a).E;
}

/* ------------------------------------------------------------------ *
 * Analytic shadow outline (Bardeen 1973)
 *
 * Spherical photon orbits satisfy R = 0 and dR/dr = 0 at once. Solving the
 * two for xi = L/E and eta = Q/E^2 gives the closed-form curve the shadow
 * must have on the observer's sky:
 *
 *   xi(r)  = [r^2 + a^2 - 2 r Delta/(r-1)] / a
 *   eta(r) = 2r(r^2+a^2-a xi)/(r-1) - (xi-a)^2
 *
 * and the image coordinates for an observer at inclination theta are
 *
 *   alpha = -xi / sin theta,
 *   beta  = +-sqrt(eta + a^2 cos^2 theta - xi^2 cot^2 theta).
 *
 * Sweeping r between the prograde and retrograde photon-orbit radii traces
 * the D-shaped shadow. This is the independent closed form the ray tracer is
 * checked against.
 */
export function sphericalPhotonOrbit(a, r) {
  const delta = r * r - 2 * r + a * a;
  const xi = (r * r + a * a - (2 * r * delta) / (r - 1)) / a;
  const eta = (2 * r * (r * r + a * a - a * xi)) / (r - 1) - (xi - a) * (xi - a);
  return { xi, eta };
}

/** Points [alpha, beta] of the shadow outline in units of M, both branches. */
export function shadowOutline({ a = 0, thetaObs = Math.PI / 2, samples = 240 } = {}) {
  const points = [];
  const sinT = Math.sin(thetaObs);
  const cosT = Math.cos(thetaObs);
  if (Math.abs(a) < 1e-5) {
    // A still hole's shadow is a circle of radius 3 sqrt(3) M at any
    // inclination; the xi(r) form is 0/0 in that limit.
    for (let i = 0; i <= samples; i++) {
      const psi = (2 * Math.PI * i) / samples;
      points.push([3 * Math.sqrt(3) * Math.cos(psi), 3 * Math.sqrt(3) * Math.sin(psi)]);
    }
    return points;
  }
  const ph = photonOrbitRadii(a);
  const branch = (sign) => {
    for (let i = 0; i <= samples; i++) {
      const r = ph.prograde + ((ph.retrograde - ph.prograde) * i) / samples;
      const { xi, eta } = sphericalPhotonOrbit(a, r);
      const alpha = -xi / sinT;
      const beta2 = eta + a * a * cosT * cosT - xi * xi * (cosT * cosT) / (sinT * sinT);
      points.push([alpha, sign * Math.sqrt(Math.max(0, beta2))]);
    }
  };
  branch(1);
  branch(-1);
  return points;
}

/** Width of the analytic shadow along the alpha axis, in M. */
export function shadowOutlineWidth({ a = 0, thetaObs = Math.PI / 2, samples = 240 } = {}) {
  const pts = shadowOutline({ a, thetaObs, samples });
  let lo = Infinity, hi = -Infinity;
  for (const [al] of pts) { lo = Math.min(lo, al); hi = Math.max(hi, al); }
  return hi - lo;
}
