/*
 * app.js — interface, camera, readouts and the render loop.
 *
 * The physics numbers on screen all come from physics.js, the same module the
 * test suite checks against closed-form results, so what the panel reports and
 * what the shader draws share one set of equations.
 */

import { Renderer } from './renderer.js';
import { buildStarCubemap } from './starfield.js';
import {
  B_CRITICAL, M_SUN, R_ISCO, R_PHOTON_SPHERE,
  buildBlackbodyLUT, deflectionAngle, formatDuration, formatLength,
  infallCoordinateTime, infallProperTime, infallRadiusAtProperTime,
  orbitalPeriod, orbitClockRate, schwarzschildRadiusMetres, shadowAngularRadius,
  staticClockRate, geometricTimeSeconds, toDegrees,
} from './physics.js';
import {
  ergosphereRadius, horizonAngularVelocity, horizonRadius, iscoEfficiency, iscoRadius,
  orbitClockRateKerr, hoverClockRate, orbitalOmegaKerr, orbitalSpeed, photonOrbitRadii,
  shadowEdges, shadowOutlineWidth,
} from './kerr.js';

/* ------------------------------------------------------------------- state */

const defaults = {
  distance: 26,          // rs
  inclination: 8,        // degrees above the disk plane (0 = edge-on)
  azimuth: 28,           // degrees
  fov: 38,               // vertical field of view, degrees
  exposure: 1.0,
  bloom: 0.18,
  resolutionScale: 1.0,
  maxSteps: 320,
  diskInner: 3.0,        // rs (the ISCO for Schwarzschild)
  diskOuter: 12.0,       // rs
  diskTemp: 7000,        // kelvin, peak of the profile
  diskBrightness: 1.0,
  turbulence: 1.0,
  starBrightness: 1.0,
  nebula: 1.0,
  lensing: true,
  beaming: true,
  diskOn: true,
  animate: false,
  autoOrbit: false,
  massLog: 6.0,          // log10(M / Msun), default 10^6
  spin: 0.0,             // a = J/M^2, 0 = Schwarzschild
  debug: 0,
};

const state = { ...defaults, time: 0, moving: false, clockMode: 'hover', clockTau: 0 };

// Settings can be seeded from the query string, which makes a view shareable
// and lets the headless checks drive exact camera positions.
// Ranges a shared link may not push a value outside of. A bad or hostile
// query string must not be able to ask for a million integration steps or a
// negative resolution, so every numeric parameter is validated and clamped.
const LIMITS = {
  distance: [1.6, 40], inclination: [0.5, 89.5], azimuth: [0, 360], fov: [16, 80],
  exposure: [0.05, 8], bloom: [0, 2], resolutionScale: [0.3, 1], maxSteps: [200, 4096],
  diskInner: [0.6, 12], diskOuter: [4, 40], diskTemp: [2000, 30000],
  diskBrightness: [0, 4], turbulence: [0, 1], starBrightness: [0, 3], nebula: [0, 3],
  massLog: [0, 10], spin: [-0.998, 0.998], debug: [0, 2],
};
{
  const params = new URLSearchParams(location.search);
  for (const [key, raw] of params.entries()) {
    if (!(key in defaults)) continue;
    if (typeof defaults[key] === 'boolean') { state[key] = raw === '1' || raw === 'true'; continue; }
    const value = parseFloat(raw);
    if (!Number.isFinite(value)) continue;
    const range = LIMITS[key];
    state[key] = range ? Math.min(range[1], Math.max(range[0], value)) : value;
  }
}

// A portrait phone sees a narrow horizontal slice of the sky, so open the
// field of view and step back a little to keep the whole disk in frame.
if (window.innerWidth <= 600 && window.innerHeight > window.innerWidth) {
  const params = new URLSearchParams(location.search);
  if (!params.has('fov')) { state.fov = 58; defaults.fov = 58; }
  if (!params.has('distance')) { state.distance = 28; defaults.distance = 28; }
}

// Any change that alters the picture has to wake the renderer back up: once
// the still image has settled, nothing is traced until something moves.
function markDirty() {
  state.moving = true;
  lastInteraction = performance.now();
}

// The disk sits on the ISCO unless a link pinned its own inner edge.
if (!(new URLSearchParams(location.search)).has('diskInner')) {
  state.diskInner = iscoRadius(state.spin) / 2;
}

const canvas = document.getElementById('view');
const panel = document.getElementById('panel');
const readout = document.getElementById('hud-full');
const hudKey = document.getElementById('hud-key');
const hudMore = document.getElementById('hud-more');
const clockBody = document.getElementById('clock-body');
const fpsEl = document.getElementById('fps');
const bootEl = document.getElementById('boot');
const bootStatus = document.getElementById('boot-status');

window.addEventListener('error', (event) => {
  if (!document.getElementById('fallback')?.hidden) return;
  const message = `${event.message} (${event.filename}:${event.lineno})`;
  document.title = `ERROR ${message}`;
  bootStatus.textContent = message;
  bootEl.classList.remove('done');
});

let renderer;
try {
  renderer = new Renderer(canvas);
  renderer.setBlackbodyLUT(buildBlackbodyLUT(512));
  bootStatus.textContent = 'ready';
} catch (err) {
  // A device without WebGL 2 still gets a useful page: the static frame and
  // an explanation, instead of a blank canvas.
  const fallback = document.getElementById('fallback');
  if (fallback) fallback.hidden = false;
  bootEl.classList.add('done');
  console.error('Event Horizon: cannot start the renderer', err);
  throw err;
}

// A lost GPU context is recoverable: block input, then reload on restore.
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  document.body.classList.add('context-lost');
});
canvas.addEventListener('webglcontextrestored', () => location.reload());

/* ------------------------------------------------------------------ controls */

function section(title) {
  const el = document.createElement('div');
  el.className = 'group';
  el.innerHTML = `<h2>${title}</h2>`;
  panel.appendChild(el);
  return el;
}

const formatters = {};

function slider(parent, { key, label, min, max, step, format, note }) {
  formatters[key] = format;
  const wrap = document.createElement('div');
  wrap.className = 'control';
  const id = `ctl-${key}`;
  wrap.innerHTML = `
    <div class="control-head"><label for="${id}" title="${note || ''}">${label}</label><output for="${id}"></output></div>
    <input type="range" id="${id}" min="${min}" max="${max}" step="${step}">`;
  parent.appendChild(wrap);
  const input = wrap.querySelector('input');
  const out = wrap.querySelector('output');
  const paint = () => { out.textContent = format(state[key]); };
  input.value = state[key];
  paint();
  input.addEventListener('input', () => {
    state[key] = parseFloat(input.value);
    paint();
    updateReadout();
    state.moving = true;
    lastInteraction = performance.now();
  });
  return { input, paint };
}

function toggle(parent, { key, label, onChange }) {
  const wrap = document.createElement('label');
  wrap.className = 'switch';
  wrap.innerHTML = `<span>${label}</span><input type="checkbox" data-key="${key}"><i class="track"></i>`;
  parent.appendChild(wrap);
  const input = wrap.querySelector('input');
  input.checked = state[key];
  input.addEventListener('change', () => {
    state[key] = input.checked;
    if (onChange) onChange(input.checked);
    updateReadout();
    markDirty();
  });
  return input;
}

function choice(parent, { key, label, options, onChange }) {
  const wrap = document.createElement('div');
  wrap.className = 'control';
  const id = `ctl-${key}`;
  wrap.innerHTML = `<div class="control-head"><label for="${id}">${label}</label></div>
    <select id="${id}">${options.map((o) => `<option value="${o.value}">${o.text}</option>`).join('')}</select>`;
  parent.appendChild(wrap);
  const select = wrap.querySelector('select');
  select.value = String(state[key]);
  select.addEventListener('change', () => {
    state[key] = parseFloat(select.value);
    if (onChange) onChange(state[key]);
    updateReadout();
    markDirty();
  });
  return select;
}

const gObserver = section('Observer');
slider(gObserver, { key: 'distance', label: 'Distance', min: 1.6, max: 40, step: 0.05, format: (v) => `${v.toFixed(2)} rs` });
slider(gObserver, {
  key: 'inclination',
  label: 'Inclination',
  min: 0.5,
  max: 89.5,
  step: 0.1,
  format: (v) => `${v.toFixed(1)}° ${v < 25 ? 'near edge-on' : v > 65 ? 'near face-on' : 'tilted'}`,
  note: 'Angle above the disk plane: 0° looks along the disk, 90° looks straight down the axis. Near edge-on the near side of the disk crosses in front of the shadow.',
});
slider(gObserver, { key: 'azimuth', label: 'Azimuth', min: 0, max: 360, step: 0.5, format: (v) => `${v.toFixed(0)}°` });
slider(gObserver, { key: 'fov', label: 'Field of view', min: 16, max: 80, step: 0.5, format: (v) => `${v.toFixed(1)}°` });
toggle(gObserver, { key: 'autoOrbit', label: 'Orbit slowly' });

const gHole = section('Black hole');
choice(gHole, {
  key: 'massLog',
  label: 'Mass',
  options: [
    { value: 0.7, text: '5 M☉  stellar' },
    { value: 1.3, text: '20 M☉  stellar' },
    { value: 6.63, text: '4.3 x 10^6 M☉  Sgr A*' },
    { value: 9.81, text: '6.5 x 10^9 M☉  M87*' },
    { value: 6.0, text: '10^6 M☉  custom' },
  ],
});
slider(gHole, { key: 'massLog', label: 'log10 mass (M☉)', min: 0, max: 10, step: 0.01, format: (v) => v.toFixed(2) });

const gSpin = section('Spin');
const spinSlider = slider(gSpin, {
  key: 'spin',
  label: 'Spin  a / M',
  min: -0.998,
  max: 0.998,
  step: 0.002,
  format: (v) => (Math.abs(v) < 0.002 ? '0.000  (Schwarzschild)' : `${v.toFixed(3)}  ${v > 0 ? 'prograde' : 'retrograde'}`),
  note: 'Angular momentum per unit mass, in units of M. At 0 the hole is Schwarzschild; near 1 the horizon shrinks, the ergosphere reaches 2M at the equator and the disk can orbit much closer. Negative values spin against the disk.',
});

const presetRow = document.createElement('div');
presetRow.className = 'actions';
presetRow.innerHTML = `
  <button class="ghost" data-preset="sgrA">Sgr A*</button>
  <button class="ghost" data-preset="m87">M87*</button>
  <button class="ghost" data-preset="gargantua">Gargantua</button>
  <button class="ghost" data-preset="cyg">Cygnus X-1</button>`;
gSpin.appendChild(presetRow);

const PRESETS = {
  sgrA: { massLog: 6.634, spin: 0.9, inclination: 30, distance: 26, diskTemp: 6500, diskOuter: 14, fov: 34 },
  m87: { massLog: 9.813, spin: 0.9, inclination: 17, distance: 30, diskTemp: 5200, diskOuter: 16, fov: 30 },
  gargantua: { massLog: 8.0, spin: 0.999, inclination: 4, distance: 24, diskTemp: 8200, diskOuter: 18, fov: 42 },
  cyg: { massLog: 1.301, spin: 0.95, inclination: 62, distance: 22, diskTemp: 12000, diskOuter: 10, fov: 40 },
};

presetRow.addEventListener('click', (event) => {
  const name = event.target.getAttribute('data-preset');
  if (!name || !PRESETS[name]) return;
  Object.assign(state, PRESETS[name]);
  syncIsco();
  syncAllControls();
  updateReadout();
});

/** Pull the disk's inner edge onto the ISCO for the current spin. */
function syncIsco() {
  state.diskInner = iscoRadius(state.spin) / 2;   // M -> rs
}

function syncAllControls() {
  document.querySelectorAll('#panel input[type=range]').forEach((input) => {
    const key = input.id.replace('ctl-', '');
    if (key in defaults && typeof state[key] === 'number') {
      input.value = state[key];
      input.dispatchEvent(new Event('input'));
    }
  });
  document.querySelectorAll('#panel select').forEach((sel) => {
    const key = sel.id.replace('ctl-', '');
    if (key in defaults) { sel.value = String(state[key]); sel.dispatchEvent(new Event('change')); }
  });
}

spinSlider.input.addEventListener('input', () => {
  syncIsco();
  const inner = document.getElementById('ctl-diskInner');
  if (inner) { inner.value = state.diskInner; inner.dispatchEvent(new Event('input')); }
});

const gDisk = section('Accretion disk');
slider(gDisk, { key: 'diskInner', label: 'Inner edge', min: 0.6, max: 12, step: 0.01, format: (v) => `${v.toFixed(2)} rs`, note: 'Follows the ISCO as you change the spin: 3 rs for a still hole, 0.62 rs for a maximally spinning one.' });
slider(gDisk, { key: 'diskOuter', label: 'Outer edge', min: 4, max: 40, step: 0.1, format: (v) => `${v.toFixed(1)} rs` });
slider(gDisk, { key: 'diskTemp', label: 'Peak temperature', min: 2000, max: 30000, step: 100, format: (v) => `${(v / 1000).toFixed(1)} kK` });
slider(gDisk, { key: 'diskBrightness', label: 'Brightness', min: 0, max: 4, step: 0.02, format: (v) => v.toFixed(2) });
slider(gDisk, { key: 'turbulence', label: 'Turbulence', min: 0, max: 1, step: 0.01, format: (v) => v.toFixed(2) });

const gPhysics = section('Physics');
toggle(gPhysics, { key: 'lensing', label: 'Gravitational lensing' });
toggle(gPhysics, { key: 'beaming', label: 'Doppler beaming + redshift' });
toggle(gPhysics, { key: 'diskOn', label: 'Accretion disk' });
toggle(gPhysics, { key: 'animate', label: 'Animate disk' });

const gRender = section('Render');
slider(gRender, { key: 'exposure', label: 'Exposure', min: 0.05, max: 4, step: 0.01, format: (v) => v.toFixed(2) });
slider(gRender, { key: 'bloom', label: 'Glare', min: 0, max: 2, step: 0.01, format: (v) => v.toFixed(2) });
slider(gRender, { key: 'starBrightness', label: 'Stars', min: 0, max: 3, step: 0.02, format: (v) => v.toFixed(2) });
slider(gRender, { key: 'nebula', label: 'Nebula', min: 0, max: 3, step: 0.02, format: (v) => v.toFixed(2) });
slider(gRender, { key: 'resolutionScale', label: 'Resolution', min: 0.3, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%` });
slider(gRender, { key: 'maxSteps', label: 'Integration steps', min: 200, max: 3000, step: 50, format: (v) => v.toFixed(0), note: 'Upper bound per ray. A spinning hole winds light around it, so it needs more steps than the non-spinning case.' });

const actions = document.createElement('div');
actions.className = 'actions';
actions.innerHTML = `<button class="ghost" id="btn-reset">Reset</button><button class="ghost" id="btn-check">Run physics checks</button>`;
panel.appendChild(actions);

const checkOut = document.createElement('div');
checkOut.className = 'control';
checkOut.style.display = 'none';
checkOut.innerHTML = '<div class="note" id="check-list"></div>';
panel.appendChild(checkOut);

document.getElementById('btn-reset').addEventListener('click', () => {
  Object.assign(state, defaults);
  syncAllControls();
  state.time = 0;
  state.moving = true;
  updateReadout();
  updateClocks();
});

document.getElementById('btn-check').addEventListener('click', () => {
  checkOut.style.display = 'block';
  const list = document.getElementById('check-list');
  const results = runChecks();
  list.innerHTML = results.map((r) =>
    `<div class="row ${r.ok ? '' : 'warn'}"><span>${r.name}</span><span>${r.value}</span></div>`
  ).join('');
});

function runChecks() {
  const out = [];
  const crit = B_CRITICAL;
  const deflection = deflectionAngle(50);
  const theory = 2 / 50 + (15 * Math.PI) / (16 * 2500);
  out.push({
    name: 'deflection at b = 50 rs',
    ok: Math.abs(deflection / theory - 1) < 2e-3,
    value: `${deflection.toExponential(3)} vs ${theory.toExponential(3)}`,
  });
  const shadow = shadowAngularRadius(state.distance);
  out.push({
    name: 'shadow radius at camera',
    ok: shadow > 0 && shadow < Math.PI / 2,
    value: `${toDegrees(shadow).toFixed(3)}°`,
  });
  out.push({
    name: 'critical impact parameter',
    ok: Math.abs(crit - 2.598076) < 1e-5,
    value: `${crit.toFixed(6)} rs`,
  });
  out.push({
    name: 'ISCO clock rate',
    ok: Math.abs(orbitClockRate(R_ISCO) - Math.SQRT1_2) < 1e-9,
    value: `${orbitClockRate(R_ISCO).toFixed(6)}`,
  });
  out.push({
    name: 'photon sphere',
    ok: Math.abs(R_PHOTON_SPHERE - 1.5) < 1e-12,
    value: '1.5 rs',
  });
  return out;
}

/* ------------------------------------------------------------------ readout */

function massKg() {
  return Math.pow(10, state.massLog) * M_SUN;
}

const shadowCache = new Map();

/** Shadow width in M, cached per spin (the scan is the expensive part). */
function shadowWidth(a) {
  const key = Math.round(a * 50) / 50;
  if (!shadowCache.has(key)) {
    shadowCache.set(key, shadowEdges({ a: key, r0: 400, samples: 220, bMax: 9 }).width);
  }
  return shadowCache.get(key);
}

function updateReadout() {
  const m = massKg();
  const rs = schwarzschildRadiusMetres(m);
  const a = state.spin;
  const rCam = state.distance;
  const distM = rCam * 2;
  const rPlus = horizonRadius(a);
  const rIsco = iscoRadius(a);
  const ph = photonOrbitRadii(a);
  const omegaH = horizonAngularVelocity(a);
  const width = shadowWidth(a);
  const angular = 2 * Math.atan((width / 2) / distM);
  const Mmetres = 1476.6 * Math.pow(10, state.massLog);
  const microAs = ((width * Mmetres) / (8.15 * 3.0857e16)) * 206264806.247 * 1e6;
  const iscoPeriod = (2 * Math.PI) / orbitalOmegaKerr(rIsco, a) * geometricTimeSeconds(m);
  const vIsco = orbitalSpeed(rIsco, a);

  const rows = [
    ['mass', `${Math.pow(10, state.massLog).toExponential(2)} M☉`],
    ['spin  a/M', a.toFixed(3)],
    ['horizon  r+', `${(rPlus / 2).toFixed(3)} rs  (${rPlus.toFixed(2)} M)`],
    ['ergosphere (equator)', `${(ergosphereRadius(Math.PI / 2, a) / 2).toFixed(3)} rs  (${ergosphereRadius(Math.PI / 2, a).toFixed(2)} M)`],
    ['ISCO', `${(rIsco / 2).toFixed(3)} rs  (${rIsco.toFixed(2)} M)`],
    ['photon orbits', `${(ph.prograde / 2).toFixed(2)} / ${(ph.retrograde / 2).toFixed(2)} rs`],
    ['horizon spin  Ω_H', `${omegaH.toFixed(4)} c³/GM`],
    ['speed at ISCO', `${vIsco.toFixed(3)} c`],
    ['disk efficiency', `${(iscoEfficiency(a) * 100).toFixed(1)}% of rest mass`],
    ['ISCO orbit takes', formatDuration(iscoPeriod)],
    ['shadow width', `${(width / 2).toFixed(2)} rs · ${toDegrees(angular).toFixed(2)}° from here`],
    ['shadow if 8.15 kpc away', `${microAs < 1e6 ? microAs.toFixed(1) + ' µas' : (microAs / 1e6).toFixed(1) + ' arcsec'}`],
    ['disk inner edge', `${state.diskInner.toFixed(2)} rs = ${formatLength(state.diskInner * rs)}`],
    ['disk peak T', `${(state.diskTemp / 1000).toFixed(1)} kK`],
    ['clock at camera', `${staticClockRate(rCam).toFixed(5)} x distant`],
  ];
  const keyRows = new Set(['mass', 'spin  a/M', 'ISCO', 'shadow width']);
  hudKey.innerHTML = rows
    .filter(([k]) => keyRows.has(k))
    .map(([k, v]) => `<div class="chip"><span>${k}</span><b>${v}</b></div>`)
    .join('');
  readout.innerHTML = rows.map(
    ([k, v]) => `<div class="row"><span>${k}</span><span>${v}</span></div>`
  ).join('');
}

hudMore.addEventListener('click', (e) => {
  const open = readout.hidden;
  readout.hidden = !open;
  e.currentTarget.setAttribute('aria-expanded', String(open));
  e.currentTarget.textContent = open ? 'Hide' : 'Details';
});

/* ------------------------------------------------------------------- clocks */

const clockSelect = document.getElementById('clock-mode');
clockSelect.addEventListener('change', () => {
  state.clockMode = clockSelect.value;
  state.clockTau = 0;
  updateClocks();
});

function updateClocks() {
  const m = massKg();
  const timeUnit = geometricTimeSeconds(m);
  const r = state.distance;

  const thetaObs = (90 - state.inclination) * Math.PI / 180;
  if (state.clockMode === 'hover') {
    const rate = hoverClockRate(r * 2, thetaObs, state.spin);
    clockBody.innerHTML = `
      <div class="clock-line"><span>hovering at</span><span>${r.toFixed(2)} rs</span></div>
      <div class="clock-line"><span>dτ / dt</span><span>${rate.toFixed(6)}</span></div>
      <div class="clock-line"><span>1 s here =</span><span>${(1 / rate).toFixed(4)} s distant</span></div>
      <div class="clock-line"><span>redshift 1+z</span><span>${(1 / rate).toFixed(4)}</span></div>
      <div class="note">A clock parked at fixed radius runs slow by the lapse sqrt(&minus;g<sub>tt</sub>) = sqrt(&Sigma;&Delta;/A). With spin the rate also depends on the angle, because the frame dragging changes with latitude.</div>`;
  } else if (state.clockMode === 'orbit') {
    const rate = orbitClockRateKerr(r * 2, state.spin);
    const period = (2 * Math.PI) / orbitalOmegaKerr(r * 2, state.spin) * timeUnit;
    clockBody.innerHTML = `
      <div class="clock-line"><span>circular orbit at</span><span>${r.toFixed(2)} rs</span></div>
      <div class="clock-line"><span>dτ / dt</span><span>${rate > 0 ? rate.toFixed(6) : 'no orbit'}</span></div>
      <div class="clock-line"><span>1 orbit takes</span><span>${formatDuration(period)}</span></div>
      <div class="clock-line"><span>orbital speed</span><span>${r > 1.5 ? Math.sqrt(0.5 / r).toFixed(4) + ' c' : '—'}</span></div>
      <div class="note">Circular orbits stop existing below r = 1.5 rs, where the orbital speed reaches c. At the ISCO the clock runs at 0.7071 of distant time.</div>`;
  } else {
    const r0 = 50;
    const tau = state.clockTau;
    const radius = infallRadiusAtProperTime(r0, tau);
    const t = infallCoordinateTime(r0, radius);
    const rate = 1 / (1 / Math.max(1 - 1 / radius, 1e-6));
    const progress = Math.min(1, tau / infallProperTime(r0, 1));
    clockBody.innerHTML = `
      <div class="clock-line"><span>probe clock τ</span><span>${(tau * timeUnit / 1e3).toFixed(3)} ks</span></div>
      <div class="clock-line"><span>distant clock t</span><span>${(t * timeUnit / 1e3).toFixed(3)} ks</span></div>
      <div class="clock-line"><span>radius</span><span>${radius.toFixed(3)} rs</span></div>
      <div class="clock-line"><span>dt / dτ</span><span>${(1 / Math.max(1 - 1 / radius, 1e-6)).toFixed(3)}</span></div>
      <div class="clock-bar"><i style="width:${(progress * 100).toFixed(1)}%"></i></div>
      <div class="note">Falling from rest at 50 rs. The probe reaches the horizon in finite proper time; the distant clock reading runs away, which is why an outside observer never sees it cross.</div>`;
  }
}

/* ------------------------------------------------------------------- camera */

function cameraPosition() {
  const r = state.distance;
  const inc = (state.inclination * Math.PI) / 180;
  const az = (state.azimuth * Math.PI) / 180;
  return [
    r * Math.cos(inc) * Math.cos(az),
    r * Math.sin(inc),
    r * Math.cos(inc) * Math.sin(az),
  ];
}

let dragging = false;
let lastPointer = { x: 0, y: 0 };

canvas.addEventListener('pointerdown', (e) => {
  lastInteraction = performance.now();
  dragging = true;
  lastPointer = { x: e.clientX, y: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointerup', (e) => {
  dragging = false;
  canvas.releasePointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging || pointers.size >= 2) return;
  const dx = e.clientX - lastPointer.x;
  const dy = e.clientY - lastPointer.y;
  lastPointer = { x: e.clientX, y: e.clientY };
  state.azimuth = (state.azimuth + dx * 0.35 + 360) % 360;
  state.inclination = Math.min(89.5, Math.max(0.5, state.inclination - dy * 0.2));
  state.moving = true;
  syncSlider('azimuth');
  syncSlider('inclination');
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = Math.exp(e.deltaY * 0.0012);
  state.distance = Math.min(40, Math.max(1.6, state.distance * factor));
  state.moving = true;
  lastInteraction = performance.now();
  syncSlider('distance');
}, { passive: false });

/* Touch: one finger orbits, two fingers pinch to zoom and twist to rotate,
   double tap resets the camera. Pointer events cover touch, pen and mouse. */
const pointers = new Map();
let pinchStart = 0;
let pinchDistance = 0;
let lastTap = 0;

function pointerSpread() {
  const pts = [...pointers.values()];
  if (pts.length < 2) return 0;
  return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
}

canvas.addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    pinchStart = pointerSpread();
    pinchDistance = state.distance;
  }
  if (e.pointerType === 'touch') {
    const now = performance.now();
    if (now - lastTap < 320 && pointers.size === 1) {
      state.distance = defaults.distance;
      state.inclination = defaults.inclination;
      state.azimuth = defaults.azimuth;
      state.moving = true;
      syncSlider('distance'); syncSlider('inclination'); syncSlider('azimuth');
    }
    lastTap = now;
  }
});

canvas.addEventListener('pointerup', (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchStart = 0;
});

canvas.addEventListener('pointercancel', (e) => {
  pointers.delete(e.pointerId);
  pinchStart = 0;
});

canvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId);
  const prevMid = pointers.size === 2
    ? { x: (prev.x + [...pointers.entries()].find(([id]) => id !== e.pointerId)[1].x) / 2,
        y: (prev.y + [...pointers.entries()].find(([id]) => id !== e.pointerId)[1].y) / 2 }
    : null;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size >= 2) {
    const spread = pointerSpread();
    if (pinchStart > 0 && spread > 0) {
      state.distance = Math.min(40, Math.max(1.6, pinchDistance * (pinchStart / spread)));
      syncSlider('distance');
    }
    if (prevMid) {
      const pts = [...pointers.values()];
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      state.azimuth = (state.azimuth + (mid.x - prevMid.x) * 0.3 + 360) % 360;
      state.inclination = Math.min(89.5, Math.max(0.5, state.inclination - (mid.y - prevMid.y) * 0.15));
      syncSlider('azimuth'); syncSlider('inclination');
    }
    state.moving = true;
  }
});

function syncSlider(key) {
  const input = document.getElementById(`ctl-${key}`);
  if (!input) return;
  input.value = state[key];
  const out = input.parentElement.querySelector('output');
  if (out && formatters[key]) out.textContent = formatters[key](state[key]);
}

window.addEventListener('resize', () => {
  state.moving = true;
  lastInteraction = performance.now();
});

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') {
    e.preventDefault();
    state.animate = !state.animate;
    const box = document.querySelector('#panel input[data-key="animate"]');
    if (box) box.checked = state.animate;
    updateReadout();
    markDirty();
  } else if (e.key === 'Escape') {
    panel.classList.add('hidden');
    toggleBtn.setAttribute('aria-expanded', 'false');
  } else if (e.key === 'h' || e.key === 'H') {
    document.body.classList.toggle('ui-hidden');
  } else if (e.key === 'r' || e.key === 'R') {
    document.getElementById('btn-reset').click();
  }
});

const toggleBtn = document.getElementById('toggle-panel');
toggleBtn.addEventListener('click', (e) => {
  const hidden = panel.classList.toggle('hidden');
  e.currentTarget.setAttribute('aria-expanded', String(!hidden));
});

// Start with the controls closed so the first thing on screen is the hole,
// not a wall of sliders.
panel.classList.add('hidden');
toggleBtn.setAttribute('aria-expanded', 'false');

// The clocks belong in the drawer, not floating over the picture.
const clocksSection = document.getElementById('clocks');
if (clocksSection) {
  clocksSection.classList.add('in-panel');
  panel.appendChild(clocksSection);
}

/* --------------------------------------------------------------- main loop */

let last = performance.now();
let lastInteraction = 0;
let booted = false;
let qualityTimer = 0;
let slowFrames = 0;
let fastFrames = 0;
let clockTick = 0;
let fpsAccum = 0;
let fpsFrames = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (state.animate) state.time += dt;
  if (state.autoOrbit) {
    state.azimuth = (state.azimuth + dt * 6) % 360;
    state.moving = true;
    syncSlider('azimuth');
  }
  if (state.clockMode === 'infall') {
    state.clockTau += dt * 0.35;
    if (state.clockTau > infallProperTime(50, 1.001)) state.clockTau = 0;
  }

  // Two rendering modes. While the camera or a slider is moving, trace at a
  // lower resolution and step count so interaction stays light. Once the view
  // has been still for a moment, render at full quality, accumulate a clean
  // image, and then stop tracing entirely until something changes.
  const nowMs = performance.now();
  const interacting = state.moving || state.animate;
  if (interacting) lastInteraction = nowMs;
  const idle = !interacting && nowMs - lastInteraction > 160;
  const TARGET_SAMPLES = 40;
  const settled = idle && renderer.accumCount >= TARGET_SAMPLES;

  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const scale = idle ? state.resolutionScale : Math.min(state.resolutionScale, 0.45);
  const steps = idle ? state.maxSteps : Math.min(state.maxSteps, 150);

  if (!settled) {
    renderer.resize(window.innerWidth, window.innerHeight, dpr, scale);
    renderer.render({
      ...state,
      camPos: cameraPosition(),
      maxSteps: steps,
      moving: !idle,
    });
  }
  state.moving = false;

  if (!booted) { booted = true; bootEl.classList.add('done'); }

  if (settled) {
    if (fpsEl.textContent !== 'settled') fpsEl.textContent = 'settled';
  } else {
    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum > 0.5) {
      fpsEl.textContent = `${(fpsFrames / fpsAccum).toFixed(0)} fps`;
      fpsAccum = 0;
      fpsFrames = 0;
    }
  }
  // Adaptive quality: keep the frame rate usable on phones and integrated
  // GPUs by trading render scale and integration steps, never correctness.
  qualityTimer += dt;
  if (!idle && qualityTimer > 1.5) {
    const fps = fpsFrames / Math.max(fpsAccum, 1e-3);
    qualityTimer = 0;
    if (fps < 26) { slowFrames++; fastFrames = 0; } else if (fps > 52) { fastFrames++; slowFrames = 0; }
    if (slowFrames >= 2 && state.resolutionScale > 0.4) {
      state.resolutionScale = Math.max(0.4, state.resolutionScale - 0.1);
      if (state.resolutionScale <= 0.4 && state.maxSteps > 200) state.maxSteps = Math.max(200, state.maxSteps - 60);
      slowFrames = 0;
      syncSlider('resolutionScale'); syncSlider('maxSteps');
    } else if (fastFrames >= 3 && state.resolutionScale < 1) {
      state.resolutionScale = Math.min(1, state.resolutionScale + 0.05);
      fastFrames = 0;
      syncSlider('resolutionScale');
    }
  }
  clockTick = (clockTick + 1) % 12;
  if (clockTick === 0) updateClocks();
  requestAnimationFrame(frame);
}

updateReadout();
updateClocks();
requestAnimationFrame(frame);
setTimeout(() => bootEl.classList.add('done'), 260);

// The sky is a baked cube map of 12,000 stars: a deterministic catalogue with
// a magnitude power law, blackbody colours and a faint band, sampled along each
// photon's asymptotic direction, so lensing bends and duplicates the same stars
// it would bend in a real sky. It is built after the first frame so the page
// paints before the catalogue is generated, and at half the face size on
// phones, where the bake is a single-threaded pass over six square textures.
function bakeSky() {
  const small = window.innerWidth <= 600 || (navigator.hardwareConcurrency || 8) <= 4;
  try {
    renderer.setSky(buildStarCubemap({ size: small ? 512 : 1024, nebula: 0 }));
    markDirty();
  } catch (err) {
    // The analytic star field in the shader stays in use; nothing to recover.
    console.warn('Event Horizon: could not bake the sky, using the analytic star field', err);
  }
}
setTimeout(bakeSky, 120);

// expose a little state for the headless checks
window.__blackhole = { state, renderer, cameraPosition };

// ?probe=1 writes image statistics into the title so a headless run can be
// checked without opening a browser window.
if (new URLSearchParams(location.search).has('probe')) {
  let n = 0;
  const probe = () => {
    n++;
    if (n < 24) { requestAnimationFrame(probe); return; }
    const { data, width, height } = renderer.readFinal();
    let sum = 0, max = 0, lit = 0;
    for (let i = 0; i < data.length; i += 4) {
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      sum += l;
      if (l > max) max = l;
      if (l > 6) lit++;
    }
    const px = width * height;
    document.title = `PROBE mean=${(sum / px).toFixed(2)} max=${max.toFixed(0)} lit=${(100 * lit / px).toFixed(1)}% size=${width}x${height} samples=${renderer.accumCount}`;
  };
  requestAnimationFrame(probe);
}
