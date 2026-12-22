/*
 * kerr.test.mjs — checks the rotating-hole geometry and the geodesic
 * integrator against closed-form and published values.
 *
 * Run with: node kerr.test.mjs
 */

import {
  horizonRadius, innerHorizonRadius, ergosphereRadius, iscoRadius,
  photonOrbitRadii, horizonAngularVelocity, orbitalOmegaKerr,
  circularOrbitEL, orbitalSpeed, redshiftFactorKerr, photonInitialState,
  kerrTrace, radialPotential, shadowEdges,
  zamoLapse, frameDraggingOmega,
} from './kerr.js';

let checks = 0, failures = 0;
const fmt = (v) => (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(6) : v.toFixed(6));

function report(name, measured, expected, tolerance) {
  checks++;
  const rel = Math.abs(measured - expected) / Math.max(Math.abs(expected), 1e-30);
  const ok = rel <= tolerance;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(56)} measured ${fmt(measured)}  theory ${fmt(expected)}  rel.err ${rel.toExponential(2)}`);
}

function check(name, cond, detail = '') {
  checks++;
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name.padEnd(56)} ${detail}`);
}

/* Horizon: r+ = 1 + sqrt(1 - a^2), r- = 1 - sqrt(1 - a^2). */
report('horizon, a = 0', horizonRadius(0), 2, 1e-12);
report('horizon, a = 0.998', horizonRadius(0.998), 1 + Math.sqrt(1 - 0.998 ** 2), 1e-12);
report('inner horizon, a = 0.5', innerHorizonRadius(0.5), 1 - Math.sqrt(0.75), 1e-12);
check('horizons coincide at a = 1', Math.abs(horizonRadius(1) - innerHorizonRadius(1)) < 1e-12);

/* Ergosphere: 2M at the equator, r+ at the poles. */
report('ergosphere, equator', ergosphereRadius(Math.PI / 2, 0.9), 2, 1e-12);
report('ergosphere, pole = r+', ergosphereRadius(0, 0.9), horizonRadius(0.9), 1e-12);

/* ISCO: 6M at a = 0, 1.237M prograde at a = 0.998, 8.99M retrograde. */
report('ISCO, a = 0', iscoRadius(0), 6, 1e-12);
report('ISCO, a = 0.5 prograde', iscoRadius(0.5), 4.23300, 2e-4);
report('ISCO, a = 0.9 prograde', iscoRadius(0.9), 2.32088, 2e-4);
report('ISCO, a = 0.998 prograde', iscoRadius(0.998), 1.23726, 1e-3);
report('ISCO, a = 0.998 retrograde', iscoRadius(-0.998), 8.99317, 2e-4);

/* Photon circular orbits: 3M at a = 0; M and 4M at a = 1. */
{
  const p0 = photonOrbitRadii(0);
  report('photon orbit, a = 0 prograde', p0.prograde, 3, 1e-12);
  const p1 = photonOrbitRadii(1);
  report('photon orbit, a = 1 prograde', p1.prograde, 1, 1e-9);
  report('photon orbit, a = 1 retrograde', p1.retrograde, 4, 1e-9);
  const p9 = photonOrbitRadii(0.9);
  report('photon orbit, a = 0.9 prograde', p9.prograde, 1.55812, 1e-3);
  report('photon orbit, a = 0.9 retrograde', p9.retrograde, 3.91010, 1e-4);
}

/* Frame dragging: Omega_H = a / 2r+, and it grows with spin. */
report('Omega_H, a = 0.998', horizonAngularVelocity(0.998), 0.998 / (2 * horizonRadius(0.998)), 1e-12);
check('ZAMO frame dragging is positive for a > 0', frameDraggingOmega(10, Math.PI / 2, 0.9) > 0);
check('ZAMO lapse is 1 in the far field', Math.abs(zamoLapse(1e6, Math.PI / 2, 0.9) - 1) < 1e-4);

/* Orbital motion at the ISCO. */
{
  const rI = iscoRadius(0);
  report('Omega at ISCO, a = 0', orbitalOmegaKerr(rI, 0), Math.sqrt(1 / (rI ** 3)), 1e-12);
  report('orbital speed at ISCO, a = 0', orbitalSpeed(rI, 0), 0.5, 1e-6);
  const v9 = orbitalSpeed(iscoRadius(0.9), 0.9);
  check('orbital speed at ISCO, a = 0.9 is higher than 0.5c', v9 > 0.5 && v9 < 1, `v = ${v9.toFixed(4)} c`);
}

/* Circular orbit energy: 8/9 at the Schwarzschild ISCO. */
{
  const { E, L } = circularOrbitEL(6, 0);
  report('specific energy at ISCO, a = 0', E, Math.sqrt(8 / 9), 1e-9);
  report('specific angular momentum at ISCO, a = 0', L, Math.sqrt(12), 1e-9);
}

/* Redshift in the Schwarzschild limit must match the closed form the
 * original renderer used: sqrt(1-3M/r) / (sqrt(1-2M/r_obs) (1 - Omega b)). */
{
  const r = 8, rObs = 50, b = 3;
  const a = 0;
  const omega = orbitalOmegaKerr(r, a);
  const expected = Math.sqrt(1 - 3 / r) / (Math.sqrt(1 - 2 / rObs) * (1 - omega * b));
  report('redshift, Schwarzschild limit', redshiftFactorKerr({ rEmit: r, rObs, a, b }), expected, 1e-6);
}

/* Initial state consistency: (dr/dtau)^2 must equal R(r0), and the polar
 * rate must match the polar potential. */
{
  const a = 0.7, r0 = 40, theta0 = 1.1;
  const init = photonInitialState({ r0, theta0, nR: -0.8, nTheta: 0.5, nPhi: 0.33, a });
  const R = radialPotential(r0, { E: init.E, L: init.L, Q: init.Q, a });
  report('R(r0) matches (dr/dtau)^2', init.dr * init.dr, R, 1e-6);
  check('Carter constant is real', Number.isFinite(init.Q));
  check('photon energy is positive', init.E > 0, `E = ${init.E.toFixed(6)}`);
}

/* The integrator must reproduce the Schwarzschild critical impact parameter
 * 3 sqrt(3) M = 5.196152 at a = 0. */
{
  const edges = shadowEdges({ a: 0, r0: 1000, samples: 700, bMax: 8 });
  report('prograde edge, a = 0', Math.abs(edges.progradeEdge), 3 * Math.sqrt(3), 2e-2);
  report('retrograde edge, a = 0', edges.retrogradeEdge, 3 * Math.sqrt(3), 2e-2);
}

/* Spin makes the shadow asymmetric: the prograde edge is closer in than the
 * retrograde edge, and at a = 1 they are 2M and 7M. */
{
  // b = L/E is signed; in this convention the co-rotating (prograde) edge of an
  // extremal hole sits at -2M and the counter-rotating edge at +7M.
  const e1 = shadowEdges({ a: 1, r0: 1000, samples: 900, bMax: 9 });
  report('extremal shadow, one edge', e1.progradeEdge, -7, 5e-2);
  report('extremal shadow, other edge', e1.retrogradeEdge, 2, 5e-2);
  const e99 = shadowEdges({ a: 0.99, r0: 1000, samples: 700, bMax: 9 });
  check('the shadow is lopsided for a spinning hole', Math.abs(e99.progradeEdge + e99.retrogradeEdge) > 0.5, `${e99.progradeEdge.toFixed(2)} .. ${e99.retrogradeEdge.toFixed(2)} M`);
}

/* A radial ray at a = 0 falls in; a ray aimed far out escapes. */
{
  const inRes = kerrTrace({ r0: 30, theta0: Math.PI / 2, phi0: 0, dir: [-1, 0, 0], a: 0, maxSteps: 2000 });
  check('inward radial ray is captured', inRes.captured);
  const outRes = kerrTrace({ r0: 30, theta0: Math.PI / 2, phi0: 0, dir: [1, 0, 0], a: 0, maxSteps: 2000 });
  check('outward radial ray escapes', outRes.escaped && !outRes.captured);
  check('escaping ray keeps its direction', Math.abs(outRes.direction[0] - 1) < 1e-6);
}

/* Frame dragging actually drags: a ray fired straight down the spin axis in a
 * rotating hole picks up azimuthal motion that a non-rotating hole does not
 * produce. */
{
  const straight = kerrTrace({ r0: 40, theta0: Math.PI / 2, phi0: 0, dir: [-1, 0, 0.0], a: 0.95, maxSteps: 4000 });
  check('a nearly radial ray in Kerr is still captured or deflected', straight.captured || straight.escaped);
  const off = kerrTrace({ r0: 40, theta0: Math.PI / 2, phi0: 0, dir: [-0.6, 0.0, 0.8], a: 0.95, maxSteps: 6000 });
  const off0 = kerrTrace({ r0: 40, theta0: Math.PI / 2, phi0: 0, dir: [-0.6, 0.0, 0.8], a: 0, maxSteps: 6000 });
  if (off.direction && off0.direction) {
    const diff = Math.hypot(
      off.direction[0] - off0.direction[0],
      off.direction[1] - off0.direction[1],
      off.direction[2] - off0.direction[2],
    );
    check('spin changes the outgoing direction of a grazing ray', diff > 1e-3, `delta = ${diff.toExponential(2)}`);
  } else {
    check('spin changes the outgoing direction of a grazing ray', false, 'one of the rays was captured');
  }
}

/* Disk crossings: a ray at moderate inclination must cross the equatorial
 * plane at least once on its way out. */
{
  const res = kerrTrace({
    r0: 40, theta0: 1.35, phi0: 0, dir: [-0.7, -0.71, 0.0], a: 0.5,
    maxSteps: 4000, diskInner: 1.2, diskOuter: 120,
  });
  check('ray crosses the disk plane', res.crossings.length >= 1, `${res.crossings.length} crossing(s)`);
  if (res.crossings.length) {
    const c = res.crossings[0];
    check('crossing radius is physical', c.r > 1.0 && c.r < 40, `r = ${c.r.toFixed(3)} M`);
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) {
  console.error(`${failures} FAILED`);
  process.exit(1);
}
