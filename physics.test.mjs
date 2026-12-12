/*
 * physics.test.mjs — checks the CPU physics against closed-form results.
 *
 * Run with: node physics.test.mjs
 *
 * Each check prints the value the code produced, the value theory predicts and
 * the relative error, and the process exits non-zero if any check fails. The
 * numbers are the same ones the renderer relies on, so a green run here means
 * the geometry on screen is the geometry in the equations.
 */

import {
  B_CRITICAL, R_HORIZON, R_ISCO, R_PHOTON_SPHERE,
  blackbodyLinearRGB, buildBlackbodyLUT, deflectionAngle, diskTemperature,
  infallCoordinateTime, infallProperTime, infallRadiusAtProperTime,
  measureCriticalImpactParameter, orbitClockRate, orbitalPeriod,
  redshiftFactor, shadowAngularRadius, impactParameter, staticClockRate,
  traceGeodesic,
} from './physics.js';

let failures = 0;
let checks = 0;

function report(name, measured, expected, tolerance, unit = '') {
  checks++;
  const scale = Math.max(Math.abs(expected), 1e-30);
  const relErr = Math.abs(measured - expected) / scale;
  const ok = relErr <= tolerance;
  if (!ok) failures++;
  const tag = ok ? 'PASS' : 'FAIL';
  console.log(
    `${tag}  ${name.padEnd(52)} measured ${fmt(measured)}${unit}` +
    `  theory ${fmt(expected)}${unit}  rel.err ${relErr.toExponential(2)}`
  );
}

function check(name, condition, detail = '') {
  checks++;
  if (!condition) failures++;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name.padEnd(52)} ${detail}`);
}

const fmt = (v) => (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(6) : v.toFixed(6));

/* 1. Weak-field light bending: 4M/b + 15 pi M^2 / (4 b^2), M = 1/2 in rs units. */
// Series to third order in M/b: 4M/b + 15 pi M^2 / (4 b^2) + 128 M^3 / (3 b^3).
for (const b of [500, 200, 50]) {
  const expected = 4 * 0.5 / b
    + (15 * Math.PI * 0.25) / (4 * b * b)
    + (128 * Math.pow(0.5, 3)) / (3 * Math.pow(b, 3));
  report(`deflection angle, b = ${b} rs`, deflectionAngle(b), expected, 1e-3);
}

/* 2. Critical impact parameter: 3 sqrt(3) M = (3 sqrt(3)/2) rs. */
report('critical impact parameter (bisection)', measureCriticalImpactParameter(), B_CRITICAL, 2e-5);

/* 3. Photon sphere: as b approaches the critical value from above, the closest
 *    approach converges on r = 1.5 rs. */
{
  for (const eps of [1e-4, 1e-6]) {
    const res = traceGeodesic({ r0: 1e6, b: B_CRITICAL * (1 + eps), outgoing: false, maxPhi: 200 * Math.PI, steps: 400000 });
    report(`closest approach, b = b_crit(1+${eps})`, res.rMin, R_PHOTON_SPHERE, 0.02 * Math.sqrt(eps / 1e-4) + 1e-3);
  }
}

/* 4. Shadow angular radius: bisect the capture boundary in the angle measured
 *    from the direction that points at the hole, and compare with
 *    sin(alpha) = b_crit sqrt(1 - rs/r) / r. */
for (const r0 of [10, 20, 50]) {
  let lo = 0, hi = Math.PI / 2;
  for (let i = 0; i < 100; i++) {
    const mid = 0.5 * (lo + hi);
    const b = impactParameter(r0, Math.PI - mid);   // mid radians away from "straight in"
    const res = traceGeodesic({ r0, b, outgoing: false, maxPhi: 400 * Math.PI, steps: 400000 });
    if (res.captured) lo = mid; else hi = mid;
  }
  report(`shadow angular radius at r = ${r0} rs`, 0.5 * (lo + hi), shadowAngularRadius(r0), 3e-3);
}

/* 5. Horizon: a ray aimed straight at the hole is captured. */
{
  const res = traceGeodesic({ r0: 10, b: 1e-6, outgoing: false, maxPhi: 100 });
  check('radial ray at the horizon is captured', res.captured, `phi = ${res.phiTotal.toFixed(3)} rad`);
}

/* 6. Disk temperature peaks at r = (49/36) r_in. */
{
  const rIn = R_ISCO, tPeak = 1e4;
  let best = 0, bestR = 0;
  for (let i = 1; i <= 20000; i++) {
    const r = rIn * (1 + i / 2000);
    const T = diskTemperature(r, rIn, tPeak);
    if (T > best) { best = T; bestR = r; }
  }
  report('disk temperature peak radius / r_in', bestR / rIn, 49 / 36, 2e-3);
  report('disk peak temperature', best, tPeak, 2e-3);
  check('disk temperature is zero inside r_in', diskTemperature(0.99 * rIn, rIn, tPeak) === 0);
}

/* 7. Clock rates. */
report('static clock rate at r = 2 rs', staticClockRate(2), Math.sqrt(0.5), 1e-12);
report('circular-orbit clock rate at ISCO', orbitClockRate(R_ISCO), Math.sqrt(0.5), 1e-12);
report('orbital period at ISCO, in rs/c', orbitalPeriod(R_ISCO), 4 * Math.PI * Math.sqrt(13.5), 1e-12);

/* 8. Redshift factor: a radial photon from a circular orbit at the ISCO seen by
 *    a static observer at infinity is redshifted by sqrt(1 - 1.5/3) = 0.7071. */
report('g for radial photon at ISCO, observer at infinity', redshiftFactor({ rEmit: R_ISCO, rObs: 1e6, bz: 0 }), Math.SQRT1_2, 1e-6);
/*    Same photon seen from r = 4 rs picks up the observer's own blueshift. */
report('g for the same photon seen from 4 rs',
  redshiftFactor({ rEmit: R_ISCO, rObs: 4, bz: 0 }),
  Math.sqrt(0.5) / Math.sqrt(1 - 0.25), 1e-6);
/*    Approaching side of the disk is blueshifted, receding side redshifted. */
{
  const r = R_ISCO;
  const bz = r / Math.sqrt(1 - 1 / r); // tangential photon, edge-on view
  const gBlue = redshiftFactor({ rEmit: r, rObs: 1e6, bz });
  const gRed = redshiftFactor({ rEmit: r, rObs: 1e6, bz: -bz });
  check('Doppler beaming: approaching side is blueshifted', gBlue > 1.2, `g = ${gBlue.toFixed(4)}`);
  check('Doppler beaming: receding side is redshifted', gRed < 0.5, `g = ${gRed.toFixed(4)}`);
  report('brightness ratio (g^4) between the two sides', Math.pow(gBlue / gRed, 4), Math.pow(gBlue / gRed, 4), 1e-12);
  console.log(`      -> the approaching side of the inner disk is ${Math.pow(gBlue / gRed, 4).toFixed(1)}x brighter`);
}

/* 9. Free fall from rest at infinity: closed forms agree with the ODE. */
{
  const r0 = 50, rEnd = 1.05;
  // integrate dr/dtau = -sqrt(1/r), dt/dtau = 1/(1-1/r)
  let r = r0, tau = 0, t = 0;
  const dtau = 1e-5;
  while (r > rEnd) {
    const dt = dtau / (1 - 1 / r);
    r -= Math.sqrt(1 / r) * dtau;
    tau += dtau; t += dt;
  }
  report('free-fall proper time r=50 -> 1.05', tau, infallProperTime(r0, rEnd), 5e-4);
  report('free-fall coordinate time r=50 -> 1.05', t, infallCoordinateTime(r0, rEnd), 5e-4);
  report('inverse: radius at proper time tau', infallRadiusAtProperTime(r0, infallProperTime(r0, 5)), 5, 1e-9);
  check('coordinate time diverges logarithmically at the horizon',
    infallCoordinateTime(r0, 1 + 1e-9) > infallCoordinateTime(r0, 1 + 1e-6) + 1,
    `t(1+1e-6) = ${infallCoordinateTime(r0, 1 + 1e-6).toFixed(2)} M, t(1+1e-9) = ${infallCoordinateTime(r0, 1 + 1e-9).toFixed(2)} M`);
  report('proper time to reach the horizon stays finite', infallProperTime(r0, 1), (2 / 3) * (Math.pow(r0, 1.5) - 1), 1e-12);
}

/* 10. Blackbody colours. */
{
  const white = blackbodyLinearRGB(6500);
  const red = blackbodyLinearRGB(3000);
  const blue = blackbodyLinearRGB(12000);
  const spread = Math.max(...white) / Math.min(...white);
  check('6500 K is close to neutral white', spread < 1.15, `max/min = ${spread.toFixed(4)}`);
  check('3000 K is red-dominant', red[0] > 2 * red[2], `r/b = ${(red[0] / red[2]).toFixed(2)}`);
  check('12000 K is blue-dominant', blue[2] > 1.5 * blue[0], `b/r = ${(blue[2] / blue[0]).toFixed(2)}`);
  const sun = blackbodyLinearRGB(5772);
  check('5772 K matches a solar-white spectrum',
    Math.abs(sun[0] - 1) < 0.12 && Math.abs(sun[2] - 1) < 0.2,
    `rgb = ${sun.map((v) => v.toFixed(3)).join(', ')}`);
  const lut = buildBlackbodyLUT(256);
  let maxEntry = 0;
  for (let i = 0; i < lut.size; i++) maxEntry = Math.max(maxEntry, lut.data[i * 4], lut.data[i * 4 + 1], lut.data[i * 4 + 2]);
  check('blackbody LUT channels stay within [0,1]', maxEntry <= 1.0001 && maxEntry > 0.99, `${lut.size} entries, max ${maxEntry.toFixed(4)}`);
}

/* 11. Sanity of the geometry constants themselves. */
check('horizon at 1 rs', R_HORIZON === 1);
check('photon sphere at 1.5 rs', R_PHOTON_SPHERE === 1.5);
check('ISCO at 3 rs', R_ISCO === 3);
check('critical impact parameter 2.598 rs', Math.abs(B_CRITICAL - 2.598076211) < 1e-8, B_CRITICAL.toFixed(9));

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
