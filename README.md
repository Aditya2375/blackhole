# Event Horizon

A black hole rendered from the equations, in the browser. Every pixel is a
photon path integrated through curved spacetime around a **spinning** hole; the
disk is a thin accretion disk at its own temperature, sitting on the innermost
stable orbit for that spin, with the Doppler beaming and gravitational redshift
that most film renders leave out.

Live: **https://blackhole-one-sigma.vercel.app**
Repo: https://github.com/Aditya2375/blackhole
Tests: `node kerr.test.mjs && node physics.test.mjs` — closed-form checks on both
the Schwarzschild and the Kerr geometry.

## What is actually being computed

**The geometry.** Kerr spacetime in Boyer-Lindquist coordinates, units where
G = c = M = 1. The spin a = J/M² runs from −0.998 to 0.998. The horizon is at
r+ = 1 + √(1 − a²), the ergosphere reaches r = 2 at the equator, and the
innermost stable circular orbit moves from 6 M for a still hole to 1.24 M for a
maximally spinning one (8.99 M if the disk runs against the spin).

**The light.** Schwarzschild photon paths are planar, which is why a
non-spinning renderer can reduce each ray to a single orbit equation in one
plane. Kerr paths are not planar: frame dragging drags them in azimuth, and the
shadow goes lopsided. So each ray is integrated in full 3D from the separated
Kerr equations in Mino time τ (dλ = Σ dτ):

    (dr/dτ)² = R(r) = (E(r²+a²) − aL)² − Δ((L−aE)² + Q)
    (dθ/dτ)² = Θ(θ) = Q + cos²θ (a²E² − L²/sin²θ)

with RK4 and the signs tracked through the turning points. The constants E, L
and the Carter constant Q come from the camera's own frame: the ray is launched
in the orthonormal frame of a zero-angular-momentum observer at the camera's
radius, which is the sky a hovering observer actually sees and is well defined
all the way down to the horizon.

Because the path is real, the shadow, the photon ring, the Einstein ring and the
disk's secondary image under the hole are not drawn: they fall out of the
integration. The shadow's equatorial edges are checked against closed-form
values — ±3√3 M at a = 0, and −7 M / +2 M at a = 1, the D-shape the Event
Horizon Telescope would see.

**The disk.** A steady thin disk in the equatorial plane, from the ISCO out. Its
surface temperature follows the Novikov-Thorne / Shakura-Sunyaev profile

    T(r) = T_peak · [ (r_in/r)³ (1 − √(r_in/r)) / f_max ]^(1/4)

which peaks at r = (49/36) r_in, so the inner edge is not the brightest ring.
Gas is advected at the local orbital rate Ω = 1/(r^{3/2} + a), so the inner disk
laps the outer disk instead of turning as one rigid sheet.

**The redshift.** For an emitter on a circular equatorial geodesic and a ZAMO
camera,

    g = (1 − ω_obs b) / [ α_obs (1 − Ω b) / √(−(g_tt + 2Ω g_tφ + Ω² g_φφ)) ]

with b = L/E of the photon, ω the frame-dragging rate and α the camera's lapse.
Observed intensity scales as g⁴ and the observed blackbody temperature as g·T,
both from the invariance of I_ν/ν³. The approaching side comes out far brighter
than the receding side, and near a fast spin the whole inner disk is dragged
around with the hole.

**The colour.** A Planck spectrum integrated against the CIE 1931 colour
matching functions (Wyman, Sloan & Shirley 2013 analytic fits), converted to
linear sRGB. The same table is built on the CPU at load and sampled by the
shader, so screen colour and computed colour cannot drift apart.

**The clocks.** Three observers, all closed form for the non-spinning case: a
static observer, a circular orbit, and a radial free fall from rest at 50 rs,
where the probe's own clock stays finite while the distant clock reading runs
away logarithmically at the horizon.

**The sky.** A baked cube map of 24,000 stars with a magnitude power law and
blackbody colours, plus a galactic band with dust. It is sampled along each
photon's asymptotic direction, so the same stars appear smeared into arcs and
duplicated inside the Einstein ring. The catalogue is generated once, after the
first frame, so the page paints before the bake; until it lands the shader falls
back to an analytic star field, which is sharper and blockier, and that fallback
is also what a device gets if the bake ever fails.

## Using it

Drag to orbit, scroll to zoom, `space` pauses the disk, `H` hides the interface.
The panel reports the horizon, ergosphere, ISCO, photon orbits, the horizon's
angular velocity, the orbital speed at the ISCO, the shadow width in Schwarzschild
radii and in degrees from the camera, and the disk's inner edge in real units.

Four presets set the mass, spin and viewing angle of real objects: Sagittarius
A*, M87*, Gargantua and Cygnus X-1. Changing the spin moves the disk's inner edge
onto the new ISCO, which is the most visible consequence of spin: a fast hole's
disk reaches almost to the horizon.

Settings can be put in the URL (`?spin=0.9&inclination=30`), so a view is
shareable.

## Stack, and why

No framework and no build step. Plain ES modules loaded straight by the browser:

| File | Role |
| --- | --- |
| `index.html` | shell: canvas, panel, readouts |
| `styles.css` | interface, dark instrument panel |
| `shaders.js` | GLSL: the Kerr ray tracer, bright pass, blur, tonemap |
| `renderer.js` | WebGL2 plumbing: targets, programs, accumulation, resize |
| `kerr.js` | Kerr geometry, circular orbits, redshift, CPU geodesic integrator |
| `physics.js` | Schwarzschild geometry, blackbody colour, formatting |
| `app.js` | interface, camera, touch input, render loop |
| `kerr.test.mjs` | 40 checks of the rotating-hole geometry and integrator |
| `physics.test.mjs` | 35 checks of the non-spinning geometry |

The shader and `kerr.js` carry the same integrator: the CPU copy is what the
tests run against, so a green test run means the equations on screen are the
equations in the paper.

## What it does not do

- The disk is geometrically thin and optically thick, not a radiative
  magnetohydrodynamic simulation. No jets, no corona.
- The sky is procedural (magnitude distribution and blackbody colours), not a
  real star catalogue.
- The free-fall clock is the closed-form Schwarzschild solution; the hover and
  orbit clocks use the Kerr formulas.

## The maths, written out

`WALKTHROUGH.md` derives every equation this program uses — the Kerr metric,
the geodesic equations, the Carter constant, the ZAMO initial conditions, the
redshift factor, the Novikov–Thorne profile, the colour pipeline and the tone
curve — and maps each one to the function that implements it. It is written so
the project can be explained end to end without reading the code first.

## Licence

MIT. See `LICENSE`.
