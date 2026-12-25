/*
 * renderer.js — WebGL2 plumbing for the ray tracer.
 *
 * Four passes per frame:
 *   1. trace     one photon path per pixel into a half-float target
 *   2. bright    bright-pass + 4x downsample for glare
 *   3. blur      separable gaussian, horizontal then vertical
 *   4. composite accumulate (progressive), add glare, tonemap, dither
 *
 * When the camera or any physics setting changes the accumulation resets and
 * the first sample replaces the buffer; while the view is still, samples keep
 * averaging with weight 1/n, which is what removes the noise from the star
 * field and the photon ring.
 */

import { FRAG_TRACE, VERT_QUAD, FRAG_BRIGHT, FRAG_BLUR, FRAG_COMPOSITE } from './shaders.js';

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`shader compile failed: ${log}`);
  }
  return shader;
}

function program(gl, fragSource) {
  const vs = compile(gl, gl.VERTEX_SHADER, VERT_QUAD);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragSource);
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`program link failed: ${gl.getProgramInfoLog(p)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return p;
}

function target(gl, w, h, internalFormat, format, type, filter) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
}

// Halton(2,3) jitter keeps successive samples from landing on the same spot.
function halton(index, base) {
  let f = 1, r = 0, i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.canvas = canvas;

    this.floatOK = !!gl.getExtension('EXT_color_buffer_float');
    this.progTrace = program(gl, FRAG_TRACE);
    this.progBright = program(gl, FRAG_BRIGHT);
    this.progBlur = program(gl, FRAG_BLUR);
    this.progComposite = program(gl, FRAG_COMPOSITE);
    this.vao = gl.createVertexArray();

    this.hdrFormat = this.floatOK ? [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT] : [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE];
    this.lutTex = null;
    this.skyTex = null;
    this.scale = 1;
    this.renderW = 0;
    this.renderH = 0;
    this.accumCount = 0;
    this.lastKey = '';
    this.sampleIndex = 0;
    this._locs = new Map();
  }

  /** Cached uniform location: the lookup is not free on every driver. */
  loc(prog, name) {
    let m = this._locs.get(prog);
    if (!m) { m = new Map(); this._locs.set(prog, m); }
    let l = m.get(name);
    if (l === undefined) { l = this.gl.getUniformLocation(prog, name); m.set(name, l); }
    return l;
  }

  setBlackbodyLUT(lut) {
    const gl = this.gl;
    if (this.lutTex) gl.deleteTexture(this.lutTex);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, lut.size, 1, 0, gl.RGBA, gl.FLOAT, lut.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.lutTex = tex;
    this.lutMeta = { min: lut.tMin, max: lut.tMax };
  }

  /** Upload the baked sky (six square faces) as a cube map with mipmaps. */
  setSky(cubemap) {
    const gl = this.gl;
    if (this.skyTex) gl.deleteTexture(this.skyTex);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
    for (let face = 0; face < 6; face++) {
      gl.texImage2D(
        gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, 0, gl.RGBA8,
        cubemap.size, cubemap.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, cubemap.faces[face]
      );
    }
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.skyTex = tex;
    this.lastKey = '';
  }

  resize(cssWidth, cssHeight, dpr, scale) {
    const gl = this.gl;
    this.scale = scale;
    const w = Math.max(2, Math.floor(cssWidth * dpr));
    const h = Math.max(2, Math.floor(cssHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const rw = Math.max(2, Math.floor(w * scale));
    const rh = Math.max(2, Math.floor(h * scale));
    if (rw === this.renderW && rh === this.renderH) return;
    this.renderW = rw;
    this.renderH = rh;

    for (const t of [this.hdr, this.accum, this.bloomA, this.bloomB]) {
      if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
    }
    const [ifmt, fmt, type] = this.hdrFormat;
    this.hdr = target(gl, rw, rh, ifmt, fmt, type, gl.LINEAR);
    this.accum = target(gl, rw, rh, ifmt, fmt, type, gl.LINEAR);
    const bw = Math.max(2, rw >> 1);
    const bh = Math.max(2, rh >> 1);
    this.bloomA = target(gl, bw, bh, ifmt, fmt, type, gl.LINEAR);
    this.bloomB = target(gl, bw, bh, ifmt, fmt, type, gl.LINEAR);
    this.accumCount = 0;
    this.lastKey = '';
  }

  /** Draw the scene. `state` carries camera and physics settings. */
  render(state) {
    const gl = this.gl;
    const key = this.stateKey(state);
    if (key !== this.lastKey) {
      this.accumCount = 0;
      this.lastKey = key;
    }

    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    /* ---- pass 1: trace ---- */
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdr.fbo);
    gl.viewport(0, 0, this.renderW, this.renderH);
    gl.useProgram(this.progTrace);
    this.setCameraUniforms(this.progTrace, state);
    const u = (n) => this.loc(this.progTrace, n);
    gl.uniform2f(u('uResolution'), this.renderW, this.renderH);
    const jx = halton(this.sampleIndex + 1, 2) - 0.5;
    const jy = halton(this.sampleIndex + 1, 3) - 0.5;
    gl.uniform2f(u('uJitter'), jx, jy);
    // The interface works in Schwarzschild radii; the shader works in M.
    gl.uniform1f(u('uDiskInner'), state.diskInner * 2.0);
    gl.uniform1f(u('uDiskOuter'), state.diskOuter * 2.0);
    gl.uniform1f(u('uSpin'), state.spin || 0);
    gl.uniform1f(u('uDiskTemp'), state.diskTemp);
    gl.uniform1f(u('uDiskBrightness'), state.diskBrightness);
    gl.uniform1f(u('uTurbulence'), state.turbulence);
    gl.uniform1f(u('uTime'), state.time);
    gl.uniform1i(u('uBeaming'), state.beaming ? 1 : 0);
    gl.uniform1i(u('uLensing'), state.lensing ? 1 : 0);
    gl.uniform1i(u('uDiskOn'), state.diskOn ? 1 : 0);
    gl.uniform1f(u('uStarBrightness'), state.starBrightness);
    gl.uniform1f(u('uNebula'), state.nebula);
    gl.uniform1f(u('uMaxSteps'), state.maxSteps);
    gl.uniform1i(u('uDebug'), state.debug || 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1i(u('uBB'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.skyTex);
    gl.uniform1i(u('uSky'), 1);
    gl.uniform1i(u('uSkyReady'), this.skyTex ? 1 : 0);
    gl.uniform1f(u('uBBMin'), this.lutMeta.min);
    gl.uniform1f(u('uBBMax'), this.lutMeta.max);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    /* ---- pass 2: bright pass at half resolution ---- */
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomA.fbo);
    gl.viewport(0, 0, this.bloomA.w, this.bloomA.h);
    gl.useProgram(this.progBright);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.accum.tex);
    gl.uniform1i(this.loc(this.progBright, 'uSrc'), 0);
    gl.uniform2f(this.loc(this.progBright, 'uTexel'), 1 / this.renderW, 1 / this.renderH);
    gl.uniform1f(this.loc(this.progBright, 'uThreshold'), 1.6);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    /* ---- pass 3: blur (two directions) ---- */
    gl.useProgram(this.progBlur);
    const blur = (src, dst, dir) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(this.loc(this.progBlur, 'uSrc'), 0);
      gl.uniform2f(this.loc(this.progBlur, 'uTexel'), 1 / dst.w, 1 / dst.h);
      gl.uniform2f(this.loc(this.progBlur, 'uDirection'), dir[0], dir[1]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    blur(this.bloomA, this.bloomB, [1, 0]);
    blur(this.bloomB, this.bloomA, [0, 1]);

    /* ---- pass 4: accumulate into the history buffer ---- */
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.accum.fbo);
    gl.viewport(0, 0, this.renderW, this.renderH);
    gl.enable(gl.BLEND);
    // While the disk animates or the camera moves, keep a short running
    // average instead of a full history: no ghosting, still some smoothing.
    const weight = state.moving ? 0.34 : 1 / (this.accumCount + 1);
    gl.blendColor(0, 0, 0, weight);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    gl.useProgram(this.progBright);          // pass-through with threshold 0
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hdr.tex);
    gl.uniform1i(this.loc(this.progBright, 'uSrc'), 0);
    gl.uniform2f(this.loc(this.progBright, 'uTexel'), 1 / this.renderW, 1 / this.renderH);
    gl.uniform1f(this.loc(this.progBright, 'uThreshold'), 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    this.accumCount++;
    this.sampleIndex++;

    /* ---- pass 5: composite to the canvas ---- */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.progComposite);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.accum.tex);
    gl.uniform1i(this.loc(this.progComposite, 'uHdr'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
    gl.uniform1i(this.loc(this.progComposite, 'uBloom'), 1);
    gl.uniform1f(this.loc(this.progComposite, 'uBloomStrength'), state.bloom);
    gl.uniform1f(this.loc(this.progComposite, 'uExposure'), state.exposure);
    gl.uniform1f(this.loc(this.progComposite, 'uSeed'), (this.sampleIndex % 97) * 13.7);
    gl.uniform2f(this.loc(this.progComposite, 'uResolution'), this.canvas.width, this.canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  setCameraUniforms(prog, state) {
    const gl = this.gl;
    const p = [state.camPos[0] * 2, state.camPos[1] * 2, state.camPos[2] * 2];
    const fwd = normalize([-p[0], -p[1], -p[2]]);
    let upRef = [0, 1, 0];
    if (Math.abs(dot(fwd, upRef)) > 0.999) upRef = [0, 0, 1];
    const right = normalize(cross(fwd, upRef));
    const up = cross(right, fwd);
    gl.uniform3f(this.loc(prog, 'uCamPos'), p[0], p[1], p[2]);
    gl.uniform3f(this.loc(prog, 'uCamRight'), right[0], right[1], right[2]);
    gl.uniform3f(this.loc(prog, 'uCamUp'), up[0], up[1], up[2]);
    gl.uniform3f(this.loc(prog, 'uCamFwd'), fwd[0], fwd[1], fwd[2]);
    gl.uniform1f(this.loc(prog, 'uTanHalfFov'), Math.tan((state.fov * Math.PI) / 360));
  }

  stateKey(state) {
    return [
      state.camPos.join(','), state.fov, state.diskInner, state.diskOuter, state.spin || 0,
      state.diskTemp, state.diskBrightness, state.turbulence,
      state.beaming, state.lensing, state.diskOn, state.starBrightness,
      state.nebula, state.maxSteps, this.renderW, this.renderH, this.skyTex ? 'sky' : 'analytic',
    ].join('|');
  }

  /** Release every GPU object this renderer owns. */
  dispose() {
    const gl = this.gl;
    for (const prog of [this.progTrace, this.progBright, this.progBlur, this.progComposite]) {
      if (prog) gl.deleteProgram(prog);
    }
    for (const t of [this.hdr, this.accum, this.bloomA, this.bloomB]) {
      if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
    }
    if (this.lutTex) gl.deleteTexture(this.lutTex);
    if (this.skyTex) gl.deleteTexture(this.skyTex);
    if (this.vao) gl.deleteVertexArray(this.vao);
    this._locs.clear();
  }

  /** Pixels of the composited canvas, for tests and measurements. */
  readFinal() {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const out = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return { data: out, width: w, height: h };
  }
}

/* ---- small vector helpers (camera basis only) ---- */
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(a) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
