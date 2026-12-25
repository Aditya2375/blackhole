# Patch notes — v2.2

## Fixed

- **The sky.** The page had been drawing the analytic star field, whose stars
  read as blocks and dashes at verification resolutions, while the README and
  `WALKTHROUGH.md` both described the baked catalogue and `starfield.js` sat
  in the repository unused. The baked cube map is wired back in through
  `Renderer.setSky`, sampled along each photon's asymptotic direction. The
  analytic field stays in the shader as the pre-bake and failure fallback, so a
  device that cannot build the texture still gets a sky.

## Changed

- **Catalogue.** Rebuilt at 24,000 stars with a slightly brighter faint end, so
  the field reads as a sky rather than a scatter of points. The bake runs after
  the first frame, in about 240 ms at 1024 square, and the still re-converges
  once it lands.
- **Galactic band.** Kept analytic, on top of the baked stars, so the Nebula
  slider still does something.

## Added

- **Content-Security-Policy.** The page now sends `default-src 'none'` with
  `script-src 'self'`, `style-src 'self'`, `img-src 'self' data:`,
  `connect-src 'none'`, `base-uri 'none'` and `form-action 'none'`. The page
  makes no network requests at all; the policy makes that structural.

---

# Patch notes — v2.1

## Fixed

- **ZAMO photon normalisation.** The initial `p^t` carried a spurious
  `ω n_φ/√g_φφ` term; for a unit-energy photon it is exactly `1/α`. The old
  form shifted the conserved `E` and `L` by about 4% at 3.2M from the hole,
  moving the redshift and the shadow edge. Fixed in the shader and the CPU
  twin, with the existing checks still green.
- **Step budget.** The integrator loop was capped at 2048 steps while the
  slider went to 3000; the ceiling is now 4096 and the slider matches it.
- **Photon-ring resolution.** The step control now limits `dφ` as well as
  `dr` and `dθ`, so rays that wind around the photon sphere are resolved.

## Changed

- **Tone curve.** The ACES fit clipped the beamed inner disk to white. A
  log-domain filmic curve maps about ten stops, keeps the approaching side's
  colour and filaments, and leaves the receding side visible.
- **Disk texture.** Two turbulence scales plus a spiral arm, advected at the
  Kerr orbital rate, so the disk reads as sheared gas instead of a gradient.
- **Sky.** The baked cube map is replaced by an analytic star field generated
  from the direction itself (one hashed star per spherical cell), with a
  procedural galactic band and dust. No texture, no load stall, and the stars
  lens exactly. (A first attempt with a float lattice hash produced blocks;
  the cause was the star's angular size, not the hash, and the current
  version ties it to the pixel size.)

## Added

- Bardeen's closed-form shadow outline and the ISCO radiative efficiency.
- Kerr clock rates for the hover and orbit modes.
- Pinch zoom, two-finger orbit, double-tap reset, validated URL parameters,
  adaptive resolution, a WebGL 2 fallback page, GPU context-loss recovery and
  `Renderer.dispose()`.
- `WALKTHROUGH.md`.

---

# Patch notes — v2.0 "Spin"

Version 1 went up on 12 December and stopped there: a non-spinning
(Schwarzschild) ray tracer with a thin disk. This is the version it was meant to
be.

## Added

**A spinning black hole.** The renderer now integrates Kerr null geodesics in
Boyer-Lindquist coordinates, in full 3D, instead of a single orbit equation in
one plane. That is the whole difference between a still hole and a real one:
Schwarzschild photon paths lie in a plane and can be reduced to a two-variable
equation, Kerr paths cannot, because the hole drags them around in azimuth as
they fall in. Spin runs from −0.998 to 0.998, prograde or retrograde.

**The spin slider changes the shape of the hole.** At a = 0 you get the old
picture back exactly. At a = 0.9 the shadow goes lopsided, the photon ring
thickens on one side, and the ergosphere — the region where nothing can stand
still — reaches out to twice the horizon radius.

**A disk that sits on the ISCO.** The inner edge of the disk now follows the
innermost stable circular orbit for the current spin: 6 M for a still hole,
1.24 M for a maximally spinning one, 8.99 M if the disk runs against the spin.
That single number is the most visible consequence of spin: a fast hole lets gas
orbit almost at the horizon, and the disk gets hotter and brighter because of it.

**Honest redshift for a spinning hole.** The old redshift factor was the
Schwarzschild formula. It is now derived from the Kerr metric for an emitter on
a circular geodesic and a camera on a zero-angular-momentum frame, including the
frame-dragging term. The Schwarzschild case is checked to fall out of the new
formula exactly.

**A physics panel that reports the new quantities.** Horizon radius,
ergosphere, ISCO, the prograde and retrograde photon orbits, the horizon's own
angular velocity, the orbital speed at the ISCO, the shadow's width in
Schwarzschild radii and in degrees from the camera, and the disk's inner edge in
real units.

**Four presets.** Sagittarius A*, M87*, Gargantua and Cygnus X-1 set mass, spin,
inclination and disk temperature together, so you can compare the shape of a
real object against the picture.

**40 new tests.** `kerr.test.mjs` checks the rotating geometry against
closed-form and published values: horizons at every spin, the ergosphere, the
ISCO at a = 0, 0.5, 0.9 and ±0.998, the photon circular orbits, the horizon's
angular velocity, orbital energy and angular momentum at the ISCO, orbital speed
(0.5 c at a = 0, 0.625 c at a = 0.9), the Schwarzschild limit of the redshift
factor, and the shadow edges from the integrator itself (±5.196 M at a = 0,
−7 M / +2 M at a = 1).

## Changed

- The camera is now a zero-angular-momentum observer. Far from the hole this is
  the same as the old static camera; close in it is the only frame that exists
  all the way to the horizon.
- Disk advection uses the Kerr orbital rate, so the shear pattern is right for
  the spin.
- The interface works in Schwarzschild radii and converts to geometric mass
  units at the boundary, where the shader needs them.
- The default integration step is finer and the step limit is higher, because a
  spinning hole winds light around it more.

## Fixed

- Rays that turned around exactly on a turning point used to stop dead: the
  radius and its rate both read zero and the ray never moved again. They are now
  nudged off the turning point.
- Rays launched from far away could be reported as captured when they had merely
  run out of steps. Capture is now decided by the radius, not the step budget.

## Known rough edges

- The photon ring shows step-quantisation banding if you lower the integration
  steps a long way below the default. Raise the steps and it resolves.
- The sky is still procedural. A real star catalogue is the next thing in.
- The clocks panel is still Schwarzschild only.
