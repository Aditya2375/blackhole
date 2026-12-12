# Event Horizon

A black hole rendered from the equations, in the browser. Every pixel is a
photon path integrated through curved spacetime; the disk is a thin accretion
disk at its own temperature, with the Doppler beaming and gravitational
redshift that most film renders leave out.

Live: **https://event-horizon.surge.sh**
Repo: https://github.com/Aditya2375/blackhole
Tests: `node physics.test.mjs` — 35 checks against closed-form results.

## What is actually being computed

**The geometry.** Schwarzschild spacetime, in units where the Schwarzschild
radius rs = 2GM/c² is 1. The horizon sits at r = 1, the photon sphere at
r = 1.5, the innermost stable circular orbit at r = 3.

**The light.** Every photon path in Schwarzschild spacetime is planar, so for
each pixel the renderer builds the plane containing the camera and the ray, and
integrates the null-geodesic orbit equation in that plane:

    u'' = -u + 3M u²        with u = 1/r,  M = 1/2

with RK4 and a fixed step in the sweep angle. This is exact, not a small-angle
approximation: it is the same equation that puts the photon sphere at 1.5 rs and
the critical impact parameter at 3√3 M = 2.598 rs. The ray is followed until it
crosses the horizon (the pixel is black), crosses the equatorial plane (the disk
is shaded there), or reaches infinity (the sky is sampled along the final
direction).

Because the path is real, the shadow, the photon ring and the Einstein ring are
not drawn: they fall out of the integration. The shadow's angular radius for a
static observer at r is asin(b_crit √(1 - rs/r) / r), and the test suite checks
the renderer's geometry against that to within 0.3%.

**The disk.** A steady thin disk in the equatorial plane. Its surface
temperature follows the Novikov-Thorne / Shakura-Sunyaev profile

    T(r) = T_peak · [ (r_in/r)³ (1 - √(r_in/r)) / f_max ]^(1/4)

which peaks at r = (49/36) r_in, so the inner edge is not the brightest ring.

**The redshift.** Each disk crossing carries the photon's conserved angular
momentum, so the observed-to-emitted frequency ratio comes straight from the
four-velocities:

    g = √(1 - 3M/r) / ( √(1 - rs/r_obs) · (1 - Ω·b_z) ),   Ω = √(M/r³)

The numerator is the time dilation of a circular orbit, the denominator's first
factor is the camera's own time dilation, and the second factor is the Doppler
shift from the orbital motion. Observed intensity scales as g⁴ and the observed
blackbody temperature as g·T, both from the invariance of I_ν/ν³. At the ISCO
the approaching side comes out 81× brighter than the receding side, which is the
asymmetry that makes the render look unlike a symmetric ring.

**The colour.** A Planck spectrum integrated against the CIE 1931 colour
matching functions (Wyman, Sloan & Shirley 2013 analytic fits), converted to
linear sRGB. The same table is built on the CPU at load and sampled by the
shader, so screen colour and computed colour cannot drift apart.

**The clocks.** Three observers, all closed form: a static observer
(dτ/dt = √(1 - rs/r)), a circular orbit (√(1 - 3M/r)), and a radial free fall
from rest at 50 rs, where the probe's own clock stays finite while the distant
clock reading runs away logarithmically at the horizon.

**The sky.** A baked cube map of 12,000 stars with a magnitude power law and
blackbody colours, plus a galactic band with dust. It is sampled along each
photon's asymptotic direction, so the same stars appear smeared into arcs and
duplicated inside the Einstein ring.

## Stack, and why

No framework and no build step. Plain ES modules loaded straight by the browser:

| File | Role |
| --- | --- |
| `index.html` | shell: canvas, panel, readouts |
| `styles.css` | interface, dark instrument panel |
| `shaders.js` | GLSL: the ray tracer, bright pass, blur, tonemap |
| `renderer.js` | WebGL2 plumbing: targets, programs, accumulation, resize |
| `physics.js` | all the mathematics, shared by interface, tests and shader |
| `starfield.js` | bakes the star cube map once at load |
| `app.js` | controls, camera, readouts, render loop |
| `tests/physics.test.mjs` | node test suite, no dependencies |

Rendering is four passes: trace into a half-float target, a bright pass at half
resolution, a separable blur for glare, then accumulate and tonemap. While the
camera is still, samples keep averaging with weight 1/n, which removes the noise
from the star field and the photon ring without any denoiser.

WebGL2 with `EXT_color_buffer_float` gives half-float targets; without the
extension it falls back to 8-bit and the image loses highlight range but still
renders.

## Controls

- Drag to orbit, scroll to zoom, space pauses the disk, `H` hides the interface.
- **Observer**: distance, inclination above the disk, azimuth, field of view.
- **Black hole**: mass from 5 M☉ to 6.5 × 10⁹ M☉ (M87*), which rescales every
  length and time in the readout.
- **Disk**: inner and outer edge, peak temperature, brightness, turbulence.
- **Physics**: lensing off renders straight rays (a useful reference), beaming
  off reproduces the look of film renders that suppress the asymmetry.
- **Render**: exposure, glare, stars, nebula, resolution scale, integration steps.
- **Run physics checks** re-runs the closed-form comparisons in the browser.

## Verification

`node physics.test.mjs`:

- deflection angle at b = 50, 200, 500 rs against the series to third order
- critical impact parameter by bisection against 3√3 M
- photon sphere convergence at 1.5 rs
- shadow angular radius at r = 10, 20, 50 rs against asin(b_crit√(1-1/r)/r)
- disk temperature peak at (49/36) r_in
- clock rates at the horizon, the ISCO and in orbit
- orbital period at the ISCO
- redshift factors, including the 81× beaming ratio at the ISCO
- free-fall proper and coordinate times against closed forms
- blackbody colours at 3000 K, 5772 K, 6500 K and 12000 K

## Measured against the equations

Run on the deployed build, not a local copy: with the disk off and the sky lit,
the black shadow's edge was located along 360 directions from the image centre
and converted back to an angle. The tenth percentile of those radii (the
directions where a star or the band sits right at the edge) gives **5.67°**
against the analytic **5.62°** for a camera at 26 rs, an error of **0.9%**,
which is inside the pixel resolution of the render.

## Limits, stated plainly

- Schwarzschild only in this version: no spin, so no frame dragging and no
  ergosphere. Kerr is the next piece.
- The disk is infinitesimally thin and optically thick, with no vertical
  structure and no radiative transfer beyond the blackbody approximation.
- No secondary emission (returning radiation) and no relativistic jet.
- Integration steps are capped per ray, so the innermost photon ring is
  slightly undersampled at low step counts; raise the step slider to refine it.

## Licence

MIT.
