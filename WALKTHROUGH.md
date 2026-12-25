# Event Horizon — the walkthrough

This is the document to read before you explain the project to anyone. It
derives every equation the renderer uses, says where each one lives in the
code, and lists the independent numbers each one is checked against. Nothing
here is hand-waved: if a formula appears on screen, its derivation and its test
are below.

Read it in order. Sections 1–3 are the geometry, 4–7 are the light, 8–11 are
the disk and the colour, 12–14 are the picture, 15–17 are the interface and the
code map, and 18–19 are the checks and the honest limits.

---

## 1. What the program does

Every pixel is a photon. The program launches one ray per pixel from a camera
hovering near a spinning black hole, integrates that ray backwards through
curved spacetime with the Kerr geodesic equations, and records what the ray
hits: the accretion disk, the event horizon, or the sky. Nothing is painted.
The shadow, the photon ring, the Einstein ring, the disk's secondary image
under the hole and the Doppler brightening of the approaching side are all
consequences of the integration.

Files:

| File | What it owns |
| --- | --- |
| `kerr.js` | Kerr geometry, orbits, redshift, the CPU geodesic integrator, the analytic shadow |
| `physics.js` | Schwarzschild geometry, the orbit equation, blackbody colour, time dilation, formatting |
| `shaders.js` | GLSL: the per-pixel Kerr integrator, the disk, the sky, glare, tone mapping |
| `renderer.js` | WebGL 2 plumbing: programs, render targets, accumulation, resize, cleanup |
| `app.js` | Interface, camera, presets, clocks, readouts, touch input, adaptive quality |
| `styles.css` | The instrument-panel interface |
| `index.html` | The shell |
| `kerr.test.mjs` | 40 checks of the rotating-hole geometry and integrator |
| `physics.test.mjs` | 35 checks of the non-spinning geometry and colour |

Run it: `python3 -m http.server 8080`, then open `http://localhost:8080`.
Tests: `node kerr.test.mjs && node physics.test.mjs`.

---

## 2. Units and conventions

Throughout the physics code `G = c = M = 1`. The mass sets every scale:

- length unit: `M = GM/c²` (metres)
- time unit: `M = GM/c³` (seconds)
- the Schwarzschild radius is `rs = 2M`, so the horizon of a still hole is at
  `r = 2` in these units.

The interface works in Schwarzschild radii because that is the number a person
can picture; `renderer.js` multiplies by 2 at the boundary into the shader,
which works in `M`. `physics.js` converts to metres and seconds with
`geometricMassMetres`, `geometricTimeSeconds` and `schwarzschildRadiusMetres`.

Coordinates are Boyer–Lindquist `(t, r, θ, φ)`. The spin axis is the `y` axis
in the renderer's Cartesian frame, so `θ` is measured from `+y` and the disk
lies in the `y = 0` plane at `θ = π/2`.

The spin parameter is `a = J/M²`, dimensionless, `|a| ≤ 1`. The interface
allows `±0.998`, the Thorne limit, because `a = 1` is unphysical (zero
temperature, and the horizon becomes singular).

---

## 3. The metric

The Kerr line element in Boyer–Lindquist coordinates (Wald, *General
Relativity*, eq. 12.3.1; Wikipedia "Kerr metric") is

```
ds² = −(1 − 2r/Σ) dt² − (4 a r sin²θ / Σ) dt dφ
      + (Σ/Δ) dr² + Σ dθ²
      + (r² + a² + 2 a² r sin²θ / Σ) sin²θ dφ²
```

with

```
Σ = r² + a² cos²θ
Δ = r² − 2r + a²
A = (r² + a²)² − a² Δ sin²θ
```

The functions in `kerr.js` that come straight out of this:

- `horizonRadius(a) = 1 + √(1 − a²)`: the larger root of `Δ = 0`.
- `innerHorizonRadius(a) = 1 − √(1 − a²)`: the Cauchy horizon.
- `ergosphereRadius(θ, a) = 1 + √(1 − a² cos²θ)`: where `g_tt = 0`. At the
  equator it is `2M` for every spin; at the poles it touches the horizon.
- `frameCoefficient(r, θ, a) = A`.
- `frameDraggingOmega(r, θ, a) = 2 a r / A`: the angular velocity of the
  zero-angular-momentum observer (ZAMO), `ω = −g_tφ / g_φφ`.
- `zamoLapse(r, θ, a) = √(Σ Δ / A)`: the ZAMO's lapse `α`.

The event horizon is not where `g_tt` changes sign — that is the ergosphere.
The horizon is where `Δ = 0`, i.e. where the radial coordinate turns around.

---

## 4. Why a spinning hole needs a full 3D integrator

For a non-spinning hole every photon path lies in a plane through the centre,
so the path reduces to one orbit equation in `u = 1/r` as a function of the
angle inside that plane:

```
d²u/dφ² = −u + 3M u²
```

That is what `physics.js` integrates in `traceGeodesic`, and it is exact. It is
also why a Schwarzschild renderer can get away with a two-dimensional
calculation per ray.

Kerr has no such reduction. The hole drags light in azimuth, so a ray that
starts in a plane leaves it. The path is genuinely three-dimensional and has to
be integrated in `r`, `θ` and `φ` at once. That is the single biggest
difference between this renderer and the one it grew from.

---

## 5. The geodesic equations

Kerr is separable (Carter 1968). With the conserved energy `E = −p_t`, angular
momentum `L = p_φ` and Carter constant `Q`, a null geodesic obeys

```
Σ² (dr/dλ)² = R(r) = [E(r² + a²) − aL]² − Δ[(L − aE)² + Q]
Σ² (dθ/dλ)² = Θ(θ) = Q + cos²θ (a²E² − L²/sin²θ)
Σ dφ/dλ = [(Δ − a² sin²θ) L + 2 a r E] / (Δ sin²θ)
Σ dt/dλ = [A E − 2 a r L] / Δ
```

The last two come directly from the inverse metric: `dφ/dλ = g^φφ p_φ + g^tφ p_t`
and `dt/dλ = −g^tt E + g^tφ L`.

The code integrates in **Mino time** `τ`, defined by `dλ = Σ dτ`, which removes
`Σ` from the left-hand sides. `radialPotential`, `polarPotential` and
`dPhiDtau` in `kerr.js` and in `shaders.js` are these four equations.

Why the first-integral form and not `r'' = ½ dR/dr`? Both are correct. The
first-integral form keeps the ray exactly on its own constraint surface: the
speed is recomputed from `R(r)` at every step, so numerical error cannot drift
the ray onto a neighbouring geodesic. Only the **signs** need tracking, and
they flip at the turning points. The shader and the CPU twin use this form.

### Turning points

`R(r)` and `Θ(θ)` go negative where the ray would have to reverse. At a
sign change the code bisects for the exact turning point (24 iterations in the
shader, 40 on the CPU), reflects the sign, and nudges the coordinate off the
turning point by `10⁻⁵` relative. Without the nudge a ray that lands exactly on
a turning point has both position and speed at zero and never moves again —
this was a real bug, fixed in the first version.

For `θ` the code also reflects at the poles (`θ < 0` or `θ > π`), because the
polar equation is symmetric about the equator and the coordinate must stay in
range.

### Step control

The step in Mino time is

```
h = min(0.04,
        0.012 r / |dr/dτ|,
        0.012 / |dθ/dτ|,
        0.05 / |dφ/dτ|)
```

Each term limits the change in one coordinate. The azimuthal term matters near
the photon sphere: there the radial speed goes to zero while the ray still
sweeps a long way around, and a purely radial control under-resolves the
photon ring. The shader allows up to 4096 steps per ray; the interface's
"Integration steps" slider sets the budget.

### Capture and escape

A ray is captured when `r ≤ 1.02 r₊` or `Δ ≤ 0`. It escapes when `r > escapeR`
and moving outward, where `escapeR = max(220, 4 r_camera)`. If the step budget
runs out the ray is treated as unresolved: it is not counted as captured, and
the sky is sampled along the direction it had reached. The capture decision is
by radius, never by running out of steps — that was the second real bug fixed
in v1.

### Disk crossings

The disk is the plane `θ = π/2`. A crossing is a sign change of `θ − π/2`
between two steps. The code interpolates the crossing radius and azimuth
linearly, and shades the disk there. The first crossing stops the ray: the disk
is optically thick, so nothing behind it is visible.

---

## 6. The camera: a ZAMO

The camera is a zero-angular-momentum observer. It is the observer that is not
rotating with respect to the distant stars, and it exists all the way down to
the horizon — unlike a static observer, who cannot hold station inside the
ergosphere.

Its orthonormal frame is

```
e_(t) = (∂_t + ω ∂_φ) / α
e_(r) = √(Δ/Σ) ∂_r
e_(θ) = (1/√Σ) ∂_θ
e_(φ) = (1/√g_φφ) ∂_φ
```

A photon of unit local energy leaving the camera in local direction
`n = (n_r, n_θ, n_φ)` has

```
p^t = 1/α
p^φ = ω/α + n_φ / √g_φφ
p^θ = n_θ / √Σ
```

and the conserved quantities follow from `p_t` and `p_φ`:

```
E = −(g_tt p^t + g_tφ p^φ)
L =  g_tφ p^t + g_φφ p^φ
Q = p_θ² + cos²θ (−a²E² + L²/sin²θ)
b = L/E
```

This is `photonInitialState` in `kerr.js` and the block starting at
`float Sigma0` in `shaders.js`.

**A bug worth knowing about.** The first version used
`p^t = (1 + ω n_φ/√g_φφ)/α`. The correct value is `1/α`: the basis vector
`e_(t)` has no `φ` component, so `p^φ` cannot feed back into `p^t`. The extra
term shifted `E` and `L` by an amount that grew close to the hole (about 4% at
`r = 3.2M`), which quietly moved the redshift and the shadow edge. It is fixed
in both the shader and the CPU twin, and it is the reason the two copies exist:
the CPU copy is what the tests run against.

---

## 7. The shadow, and the independent check

A photon that passes the hole with impact parameter below a critical value is
captured. For a still hole the critical value is `b = 3√3 M = 5.196 M`, which is
`B_CRITICAL` in `physics.js` and the source of the familiar shadow radius.

For a spinning hole the shadow is not a circle. The boundary is the set of
spherical photon orbits, which satisfy `R = 0` and `dR/dr = 0` simultaneously.
Solving those two equations for `ξ = L/E` and `η = Q/E²` gives (Bardeen 1973)

```
ξ(r)  = [r² + a² − 2rΔ/(r−1)] / a
η(r)  = 2r(r² + a² − aξ)/(r−1) − (ξ − a)²
```

and the image coordinates seen by an observer at inclination `θ` are

```
α = −ξ / sinθ
β = ±√(η + a²cos²θ − ξ²cot²θ)
```

Sweeping `r` between the prograde and retrograde photon-orbit radii
(`photonOrbitRadii`) traces the D-shaped outline. `shadowOutline` and
`shadowOutlineWidth` implement this. It is the **independent closed form** the
ray tracer is checked against, not a second copy of the same integration.

At `a = 0` the formula is `0/0`; the code returns the exact circle of radius
`3√3 M`. At `a = 1`, `θ = 90°` the two branches meet and the shadow degenerates
to the segment `α ∈ [−7M, +2M]`, the extreme D-shape.

---

## 8. The accretion disk

The disk is geometrically thin and optically thick, in the equatorial plane,
from the ISCO outward. It is not a magnetohydrodynamic simulation: no jets, no
corona, no vertical structure.

### The inner edge

The inner edge is the innermost stable circular orbit for the current spin
(Bardeen, Press & Teukolsky 1972):

```
z1 = 1 + (1 − a²)^(1/3) [(1 + a)^(1/3) + (1 − a)^(1/3)]
z2 = √(3a² + z1²)
r_isco = 3 + z2 ∓ √((3 − z1)(3 + z1 + 2z2))
```

with `−` for prograde and `+` for retrograde. `iscoRadius` implements it.

- `a = 0`: `6M` (the familiar `3 rs`)
- `a = 0.9`: `2.32M`
- `a = 0.998`: `1.237M`
- `a = 0.998`, retrograde: `8.99M`

The single most visible consequence of spin is this number: a fast hole lets
gas orbit almost at the horizon, so the disk reaches in and gets hotter.

### The temperature profile

A steady thin disk with zero torque at the inner edge has the
Novikov–Thorne / Shakura–Sunyaev flux

```
F(r) ∝ r⁻³ (1 − √(r_in/r))
```

so the surface temperature is

```
T(r) = T_peak [ (r_in/r)³ (1 − √(r_in/r)) / f_max ]^(1/4)
f_max = (36/49)³ (1 − 6/7) = 0.0567
```

`diskTemperature` implements it. The peak is at `r = (49/36) r_in`, **not** at
the inner edge: the inner edge has zero flux because the torque there is zero.
That is why a good disk render has a dark inner lip and a bright ring just
outside it.

### The gas motion

Gas on a circular equatorial geodesic has coordinate angular velocity

```
Ω(r) = 1 / (r^{3/2} + a)
```

(`orbitalOmegaKerr`). The shader advects the turbulence pattern at this rate,
so the inner gas laps the outer gas instead of the disk turning as one rigid
sheet. The pattern is two octaves of value noise in a sheared `(cos φ, sin φ,
log r)` space plus a broad spiral arm, which is what gives the filaments their
arc shape.

### Density

`diskTexture` returns a density multiplier around 1. It is multiplied by a
smooth inner edge and an outer taper, so the disk fades rather than ending on a
hard circle. The `turbulence` slider mixes between a smooth disk and the full
pattern.

---

## 9. Redshift and beaming

This is the part most film renders leave out, and the reason the disk looks
wrong when they do.

For an emitter on a circular geodesic with four-velocity
`u^μ = u^t (1, 0, 0, Ω)` and a photon with `k_μ = (−E, 0, 0, L)`, the observed
frequency is `ν = −k·u`. For the ZAMO observer,

```
ν_obs = (E − ωL) / α
```

and for the emitter,

```
ν_emit = u^t (E − ΩL),   u^t = 1/√(−(g_tt + 2Ω g_tφ + Ω² g_φφ))
```

so the redshift factor is

```
g = ν_obs / ν_emit
  = (1 − ω b) / [ α (1 − Ω b) / √(−(g_tt + 2Ω g_tφ + Ω² g_φφ)) ]
```

with `b = L/E`. This is `redshiftFactorKerr` in `kerr.js` and `diskRadiance` in
the shader. At `a = 0`, `ω = 0`, `α = √(1 − 2/r_obs)` and the expression
reduces to the Schwarzschild form

```
g = √(1 − 3M/r) / [ √(1 − 2M/r_obs) (1 − Ω b) ]
```

which the test suite checks against the closed form.

### What it does to the picture

Two invariances follow from `I_ν/ν³`:

- observed intensity scales as `g⁴`
- observed blackbody temperature scales as `g·T`

The approaching side of the disk has `g > 1` and is brighter and bluer; the
receding side has `g < 1` and is dimmer and redder. At the ISCO of a still hole
the test suite measures `g = 1.414` on the approaching side and `0.471` on the
receding side, an intensity ratio of `81:1`. That asymmetry is real, and it is
why the picture cannot be symmetric.

---

## 10. Colour

The disk colour is a Planck spectrum at the **observed** temperature `gT`. The
spectrum is integrated against the CIE 1931 colour matching functions, using
the Wyman–Sloan–Shirley (2013) multi-lobe analytic fits, then converted to
linear sRGB with the standard matrix and normalised to unit luminance.

`buildBlackbodyLUT` bakes that into a 512-entry texture on a log temperature
scale from 800 K to 60000 K. The shader samples the same table, so the colour
on screen and the colour computed on the CPU cannot drift apart. The LUT stores
each colour divided by its largest channel, and the shader multiplies by the
bolometric radiance separately, which is what keeps a bright blue star from
clipping to white.

Checks: 6500 K is neutral to within 6%, 3000 K is red-dominant by 6.5:1, 12000 K
is blue-dominant by 1.9:1, and 5772 K matches the solar spectrum.

---

## 11. The sky

The sky is baked once into a cube map (`starfield.js`): 24 000 stars with a
magnitude power law `N(m) ∝ 10^{0.5m}` (many faint, few bright), blackbody
colours, and a galactic band with dust lanes. Channels are stored as
`√radiance` in 8 bits and squared in the shader, which keeps a 1000:1 brightness
range in a plain RGBA texture. The shader samples it along each photon's
asymptotic direction, so lensing bends and duplicates the same stars.

An analytic star field (one star per cell of a spherical grid, hashed) exists
in the shader and is what the page draws before the bake lands, and what a
device falls back to if the bake fails. It is not the shipped sky: at the
resolutions used for verification its stars read as small blocks, because a
star whose angular size is tied to the pixel size is only one or two pixels
across. The cube map is the sky the page shows.

---

## 12. The render pipeline

Five passes per frame (`renderer.js`):

1. **trace** — one photon path per pixel into an `RGBA16F` target. Rays are
   jittered by a Halton(2,3) sequence so successive samples land on different
   sub-pixel positions.
2. **bright** — a bright-pass at half resolution isolates the glare.
3. **blur** — a separable 9-tap Gaussian, horizontal then vertical.
4. **accumulate** — the frame is blended into a history buffer. While the
   camera or disk moves the weight is 0.34 (a short running average, no
   ghosting); while the view is still the weight is `1/(n+1)`, which is a
   progressive average that removes the jitter noise.
5. **composite** — history plus glare, exposure, tone curve, dither, sRGB.

If `EXT_color_buffer_float` is unavailable the targets fall back to `RGBA8`,
which clips highlights; the shader still runs, and the page says so in the
console. A browser without WebGL 2 gets the static frame and an explanation
instead of a blank canvas.

---

## 13. Tone mapping

The scene spans about ten stops between the receding outer disk and the beamed
inner edge. A display-referred curve has to compress that without turning the
approaching side into a white smear, which is what the original ACES fit did.

The composite uses a log-domain filmic curve:

```
L = luminance(c)
t = smoothstep(0, 1, clamp((log2(L) + 7) / 13, 0, 1))
out = c · (t / L)
out = mix(out, vec3(t), smoothstep(0.72, 1, t) · 0.35)
```

The `t/L` factor keeps the chromaticity; the final mix desaturates only the
brightest cores, the way film does. The result is a picture where the
approaching side is clearly brighter but still shows its colour and its
filaments, and the receding side is visible rather than black.

Exposure is a multiplier before the curve. The `Exposure` slider is a
photographic stop, not a physics parameter.

---

## 14. The interface

- Drag to orbit, wheel or pinch to zoom, two fingers to orbit, double tap to
  reset.
- `space` pauses the disk, `H` hides the interface, `R` resets.
- The panel reports horizon, ergosphere, ISCO, photon orbits, the horizon's
  angular velocity, the orbital speed at the ISCO, the disk's radiative
  efficiency, the shadow width in `rs` and in degrees, and the disk's inner
  edge in real units.
- Four presets set mass, spin, inclination and disk temperature together:
  Sagittarius A*, M87*, Gargantua and Cygnus X-1.
- Settings can be put in the URL (`?spin=0.9&inclination=30`), so a view is
  shareable. Every numeric parameter is validated and clamped, so a hostile
  link cannot ask for a million integration steps.
- The clocks panel computes the rate for a hovering ZAMO, a circular orbit, and
  a radial free fall from rest at 50 rs. The first two use the Kerr formulas;
  the third is the closed-form Schwarzschild solution.
- Adaptive quality: if the frame rate stays below 26 fps the render scale and
  step count come down; if it stays above 52 fps the scale goes back up. It
  never changes the physics.

---

## 15. Code map

| Function | File | What it computes |
| --- | --- | --- |
| `horizonRadius`, `ergosphereRadius` | kerr.js | `r₊`, `r_E(θ)` |
| `iscoRadius` | kerr.js | Bardeen ISCO |
| `photonOrbitRadii` | kerr.js | prograde/retrograde photon orbits |
| `frameDraggingOmega`, `zamoLapse` | kerr.js | `ω`, `α` |
| `circularOrbitEL` | kerr.js | `E`, `L` of a circular geodesic |
| `orbitalSpeed` | kerr.js | local speed relative to the ZAMO |
| `redshiftFactorKerr` | kerr.js | `g = ν_obs/ν_emit` |
| `photonInitialState` | kerr.js | `E, L, Q` from a camera direction |
| `kerrTrace` | kerr.js | one photon to capture/escape, with disk crossings |
| `shadowEdges` | kerr.js | capture boundary by scanning `b` |
| `shadowOutline` | kerr.js | Bardeen's closed-form shadow |
| `hoverClockRate`, `orbitClockRateKerr` | kerr.js | `dτ/dt` for the two observers |
| `iscoEfficiency` | kerr.js | `1 − E_isco` |
| `traceGeodesic`, `deflectionAngle` | physics.js | Schwarzschild orbit equation |
| `staticClockRate`, `orbitClockRate` | physics.js | Schwarzschild `dτ/dt` |
| `infallProperTime`, `infallCoordinateTime` | physics.js | radial free fall |
| `blackbodyLinearRGB`, `buildBlackbodyLUT` | physics.js | Planck → CIE → sRGB |
| `FRAG_TRACE` | shaders.js | the per-pixel integrator and shading |
| `tonemap` | shaders.js | the log filmic curve |
| `Renderer` | renderer.js | programs, targets, passes, accumulation, cleanup |
| `frame` | app.js | camera, animation, adaptive quality, stats |

---

## 16. Validation: what is checked, and against what

Every number below is an independent closed form or a published value, not a
second run of the same code.

| Quantity | Measured | Reference |
| --- | --- | --- |
| Horizon, `a = 0` / `0.998` | 2.000000 / 1.063214 | `1 + √(1−a²)` |
| ISCO, `a = 0` | 6.000000 | `6M` |
| ISCO, `a = 0.9` | 2.320883 | 2.320880 |
| ISCO, `a = 0.998` retrograde | 8.994374 | 8.993170 |
| Photon orbit, `a = 0` | 3.000000 | `3M` |
| Photon orbits, `a = 1` | 1.000000 / 4.000000 | `M`, `4M` |
| `Ω_H`, `a = 0.998` | 0.469332 | `a/(2r₊)` |
| Orbital speed at ISCO, `a = 0` | 0.500000 c | `√(M/(r−2M))` |
| Orbital speed at ISCO, `a = 0.9` | 0.6245 c | 0.6245 c |
| `E_isco`, `a = 0` | 0.942809 | `2√2/3` |
| Radiative efficiency, `a = 0` | 5.719% | `1 − 2√2/3` |
| Shadow edge, `a = 0` | ±5.188571 M | `±3√3 = ±5.196152 M` |
| Shadow edge, `a = 1` | −6.98 / +2.00 M | −7 / +2 M |
| Shadow width, analytic `a = 0` | 10.392305 M | `6√3 M` |
| Deflection, `b = 50 rs` | 0.041223 rad | `2/b + 15π/16b²` |
| Critical impact parameter | 2.598076 M | `3√3/2 rs` |
| Shadow angular radius, `r = 10 rs` | 0.249042 rad | `asin(b_c√(1−1/r)/r)` |
| Disk temperature peak radius | 1.361000 r_in | `49/36 r_in` |
| Clock rate at ISCO | 0.707107 | `1/√2` |
| Orbital period at ISCO | 46.171794 rs/c | `2π/Ω` |
| Redshift at ISCO, from infinity | 0.707107 | `√(1−3M/r)` |
| Doppler ratio at ISCO | 81.000 | `g⁴` |
| Free-fall proper time, 50→1.05 rs | 234.984990 M | closed form |
| Blackbody 5772 K | (1.110, 0.976, 0.912) | solar white |

External scale checks: the model's shadow diameter gives about **40 µas** for
M87* (6.5×10⁹ M☉ at 16.8 Mpc) and about **54 µas** for Sagittarius A*
(4.3×10⁶ M☉ at 8.15 kpc). The Event Horizon Telescope measured 42 ± 3 µas and
~52 µas respectively. The remaining difference is the spin and inclination
spread, which is exactly what the spin slider explores.

---

## 17. What the interface reports, and why

- **Horizon** and **ergosphere** are geometry, not fit parameters.
- **ISCO** moves with spin; the disk's inner edge follows it.
- **Photon orbits** bracket the shadow.
- **Ω_H** is the angular velocity of the horizon itself.
- **Speed at ISCO** is the local orbital speed relative to a ZAMO.
- **Disk efficiency** is `1 − E_isco`: the fraction of rest mass the gas can
  surrender before it plunges. 5.7% for a still hole, about 32% at `a = 0.998`.
- **Shadow width** is in `rs` and in degrees from the current camera.
- **Disk inner edge** is converted to metres using the chosen mass.

---

## 18. Limits, stated honestly

- The disk is thin and optically thick, not radiative MHD. No jets, no corona,
  no vertical structure, no self-illumination.
- The sky is procedural. It is not a real star catalogue.
- The disk turbulence is a visual model with the right shear, not a solution of
  the magnetorotational instability.
- The free-fall clock is Schwarzschild only. The Kerr clock formulas exist in
  `kerr.js` and are used for the hover and orbit modes.
- Rays that exhaust the step budget are unresolved; at low step counts the
  photon ring shows banding. Raise the step count and it resolves.
- The colour pipeline is CIE 1931 through sRGB, not a spectral renderer: no
  absorption lines, no relativistic colour shift beyond the blackbody
  temperature.

---

## 19. The one-paragraph version

A camera made of a zero-angular-momentum observer fires one ray per pixel into
a spinning black hole. Each ray is integrated through the Kerr metric with the
separated geodesic equations in Mino time, using RK4 and sign-tracked turning
points, until it hits the horizon, crosses the accretion disk, or escapes to
the sky. The disk sits on the ISCO for the current spin, has a
Novikov–Thorne temperature profile, and is shaded with the exact Kerr redshift
factor for a circular emitter seen by a ZAMO, so its approaching side is
brighter by `g⁴` and bluer by `g`. The colour is a Planck spectrum through the
CIE colour matching functions. The frame is accumulated, glare-separated,
tone-mapped with a log filmic curve and dithered. Everything the panel reports
is computed from the same equations, and every equation is checked against a
closed form or a published value in the two test files.
