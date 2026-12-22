/**
 * Projective perspective warp engine using exact 3x3 inverse homography.
 * Uses WebGL offscreen rendering with smooth anti-aliased edge feathering
 * and retail support shading modes, with a Canvas2D fallback.
 */

const SUPPORT_MODE_IDS = {
  neutral: 0,
  lightbox: 1,
  matte: 2,
  led: 3,
  glass: 4,
};

/**
 * Solve A * x = b using Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(M[row][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = row;
      }
    }
    if (maxVal < 1e-12) return null;
    if (pivotRow !== col) {
      [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Compute 3x3 homography H mapping srcPts[0..3] -> dstPts[0..3].
 * Returned as row-major Float32Array(9) or null if degenerate.
 */
export function computeHomography(srcPts, dstPts) {
  const A = [];
  const b = [];

  for (let i = 0; i < 4; i++) {
    const { x, y } = srcPts[i];
    const { x: u, y: v } = dstPts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinearSystem(A, b);
  if (!h) return null;
  return new Float32Array([
    h[0], h[1], h[2],
    h[3], h[4], h[5],
    h[6], h[7], 1,
  ]);
}

/**
 * Compute 3x3 inverse homography mapping canvas quad [TL, TR, BR, BL]
 * to normalized UV square [(0,0), (1,0), (1,1), (0,1)].
 */
export function computeInverseHomography(quadPts) {
  const dstUV = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  return computeHomography(quadPts, dstUV);
}

/**
 * Compute average width, average height, aspect ratio and bounding box of a quad.
 */
export function computeQuadMetrics(quadPts) {
  const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const topW = dist(quadPts[0], quadPts[1]);
  const bottomW = dist(quadPts[3], quadPts[2]);
  const leftH = dist(quadPts[0], quadPts[3]);
  const rightH = dist(quadPts[1], quadPts[2]);
  const avgWidth = Math.max(1, (topW + bottomW) * 0.5);
  const avgHeight = Math.max(1, (leftH + rightH) * 0.5);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of quadPts) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  return {
    avgWidth,
    avgHeight,
    aspect: avgWidth / avgHeight,
    bounds: { minX, minY, maxX, maxY },
  };
}

/**
 * Point-in-polygon test using ray casting.
 */
export function isPointInQuad(px, py, quadPts) {
  let inside = false;
  for (let i = 0, j = quadPts.length - 1; i < quadPts.length; j = i++) {
    const xi = quadPts[i].x;
    const yi = quadPts[i].y;
    const xj = quadPts[j].x;
    const yj = quadPts[j].y;

    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Transpose a row-major 3x3 matrix to column-major for GLSL uniformMatrix3fv.
 */
function rowMajorToColMajor(m) {
  return new Float32Array([
    m[0], m[3], m[6],
    m[1], m[4], m[7],
    m[2], m[5], m[8],
  ]);
}

// Persistent offscreen WebGL renderer singleton
class WebGLWarper {
  constructor() {
    this.canvas = document.createElement("canvas");
    const opts = {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    };
    this.gl =
      this.canvas.getContext("webgl", opts) ||
      this.canvas.getContext("experimental-webgl", opts);
    this.available = false;
    this.textureCache = new WeakMap();

    if (this.gl) {
      this._init();
    }
  }

  _compileShader(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn("Shader compile error:", gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  _init() {
    const gl = this.gl;

    const vertSrc = `
      attribute vec2 aPos;
      uniform vec2 uViewport;
      varying vec2 vPixelPos;
      void main() {
        vPixelPos = aPos;
        vec2 clip = (aPos / uViewport) * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      }
    `;

    const fragSrc = `
      precision highp float;
      varying vec2 vPixelPos;
      uniform sampler2D uImage;
      uniform mat3 uInvH;
      uniform vec2 uScale;
      uniform vec2 uPan;
      uniform float uBrightness;
      uniform int uMode;
      uniform vec2 uFeather;

      float rand(vec2 co) {
        return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
      }

      void main() {
        vec3 q = uInvH * vec3(vPixelPos, 1.0);
        if (abs(q.z) < 1e-6) {
          discard;
        }
        vec2 uv = q.xy / q.z;

        // Smooth anti-aliased edge feathering ("Contours lissés")
        float alphaX = smoothstep(0.0, uFeather.x, uv.x) * (1.0 - smoothstep(1.0 - uFeather.x, 1.0, uv.x));
        float alphaY = smoothstep(0.0, uFeather.y, uv.y) * (1.0 - smoothstep(1.0 - uFeather.y, 1.0, uv.y));
        float edgeAlpha = alphaX * alphaY;
        if (edgeAlpha <= 0.001) {
          discard;
        }

        // Aspect-ratio-aware cover fit + zoom + pan
        vec2 imgUV = (uv - 0.5) * uScale + 0.5 - uPan;

        vec3 color;
        if (imgUV.x < 0.0 || imgUV.x > 1.0 || imgUV.y < 0.0 || imgUV.y > 1.0) {
          // Neutral backing when zoomed out below 100%
          color = (uMode == 1 || uMode == 2) ? vec3(0.95, 0.94, 0.92) : vec3(0.08, 0.08, 0.09);
        } else {
          color = texture2D(uImage, imgUV).rgb;
        }

        // Apply base brightness
        color *= uBrightness;

        // Retail support shading modes
        if (uMode == 1) {
          // Caisson lumineux (backlit lightbox)
          vec2 d = uv - 0.5;
          float vig = 1.0 - dot(d, d) * 0.24;
          color = mix(color, pow(max(color, vec3(0.0)), vec3(0.92)) * 1.06 + vec3(0.03, 0.025, 0.02), 0.72);
          color *= vig;
        } else if (uMode == 2) {
          // Papier mat (matte print)
          float grain = (rand(floor(uv * 520.0)) - 0.5) * 0.018;
          color = mix(vec3(0.5), color, 0.90) * 0.97 + vec3(0.025, 0.024, 0.022) + grain;
        } else if (uMode == 3) {
          // Écran LED (LED screen)
          float luma = dot(color, vec3(0.299, 0.587, 0.114));
          color = mix(vec3(luma), color, 1.12);
          color = (color - 0.5) * 1.06 + 0.5;
          float scan = 0.985 + 0.015 * sin(uv.y * 520.0);
          color *= scan * 1.04;
        } else if (uMode == 4) {
          // Vitrine / Verre (storefront glass reflection)
          float sheen1 = smoothstep(0.32, 0.48, uv.x * 0.75 + uv.y * 0.55) *
                         (1.0 - smoothstep(0.48, 0.64, uv.x * 0.75 + uv.y * 0.55));
          float sheen2 = smoothstep(0.05, 0.18, uv.x * 0.8 + uv.y * 0.45) *
                         (1.0 - smoothstep(0.18, 0.30, uv.x * 0.8 + uv.y * 0.45));
          float refl = sheen1 * 0.12 + sheen2 * 0.05;
          color = mix(color, vec3(0.92, 0.95, 1.0), refl);
          color += vec3(0.01, 0.015, 0.02) * (1.0 - uv.y);
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), edgeAlpha);
      }
    `;

    const vs = this._compileShader(gl.VERTEX_SHADER, vertSrc);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn("Program link error:", gl.getProgramInfoLog(program));
      return;
    }

    this.program = program;
    this.posBuffer = gl.createBuffer();
    this.locs = {
      aPos: gl.getAttribLocation(program, "aPos"),
      uViewport: gl.getUniformLocation(program, "uViewport"),
      uImage: gl.getUniformLocation(program, "uImage"),
      uInvH: gl.getUniformLocation(program, "uInvH"),
      uScale: gl.getUniformLocation(program, "uScale"),
      uPan: gl.getUniformLocation(program, "uPan"),
      uBrightness: gl.getUniformLocation(program, "uBrightness"),
      uMode: gl.getUniformLocation(program, "uMode"),
      uFeather: gl.getUniformLocation(program, "uFeather"),
    };
    this.available = true;
  }

  _getTexture(image) {
    const gl = this.gl;
    let tex = this.textureCache.get(image);
    if (tex) return tex;

    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.textureCache.set(image, tex);
    return tex;
  }

  render(targetCtx, image, quadPts, options, outputWidth, outputHeight) {
    const gl = this.gl;
    const invH = computeInverseHomography(quadPts);
    if (!invH) return false;

    const metrics = computeQuadMetrics(quadPts);
    const pad = 4;
    const minX = Math.max(0, Math.floor(metrics.bounds.minX - pad));
    const minY = Math.max(0, Math.floor(metrics.bounds.minY - pad));
    const maxX = Math.min(outputWidth, Math.ceil(metrics.bounds.maxX + pad));
    const maxY = Math.min(outputHeight, Math.ceil(metrics.bounds.maxY + pad));
    const boxW = Math.max(1, maxX - minX);
    const boxH = Math.max(1, maxY - minY);

    if (this.canvas.width !== boxW || this.canvas.height !== boxH) {
      this.canvas.width = boxW;
      this.canvas.height = boxH;
    }

    // Shift quad coordinates into local bounding-box space
    const localQuad = quadPts.map((p) => ({ x: p.x - minX, y: p.y - minY }));
    const localInvH = computeInverseHomography(localQuad);
    if (!localInvH) return false;

    const imgW = image.naturalWidth || image.width;
    const imgH = image.naturalHeight || image.height;
    const imgAspect = imgW / Math.max(1, imgH);
    const quadAspect = metrics.aspect;

    let scaleX = 1;
    let scaleY = 1;
    if (imgAspect > quadAspect) {
      scaleX = quadAspect / imgAspect;
    } else {
      scaleY = imgAspect / quadAspect;
    }

    const zoom = Math.max(0.5, (options.zoom ?? 100) / 100);
    scaleX /= zoom;
    scaleY /= zoom;

    const panX = ((options.panX ?? 0) / 100) * 0.5;
    const panY = ((options.panY ?? 0) / 100) * 0.5;
    const brightness = (options.brightness ?? 100) / 100;
    const modeId = SUPPORT_MODE_IDS[options.supportMode] ?? 0;

    // Anti-aliased feather width (~1.5 px) in UV units
    const featherU = Math.min(0.03, 1.5 / Math.max(10, metrics.avgWidth));
    const featherV = Math.min(0.03, 1.5 / Math.max(10, metrics.avgHeight));

    gl.viewport(0, 0, boxW, boxH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    const tex = this._getTexture(image);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.locs.uImage, 0);

    gl.uniform2f(this.locs.uViewport, boxW, boxH);
    gl.uniformMatrix3fv(this.locs.uInvH, false, rowMajorToColMajor(localInvH));
    gl.uniform2f(this.locs.uScale, scaleX, scaleY);
    gl.uniform2f(this.locs.uPan, panX, panY);
    gl.uniform1f(this.locs.uBrightness, brightness);
    gl.uniform1i(this.locs.uMode, modeId);
    gl.uniform2f(this.locs.uFeather, featherU, featherV);

    const verts = new Float32Array([
      0, 0,
      boxW, 0,
      0, boxH,
      boxW, boxH,
    ]);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STREAM_DRAW);
    gl.enableVertexAttribArray(this.locs.aPos);
    gl.vertexAttribPointer(this.locs.aPos, 2, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    targetCtx.drawImage(this.canvas, minX, minY, boxW, boxH);
    return true;
  }
}

let sharedWarper = null;

function getWebGLWarper() {
  if (!sharedWarper) {
    sharedWarper = new WebGLWarper();
  }
  return sharedWarper;
}

/**
 * Canvas2D subdivided mesh fallback when WebGL is unavailable.
 */
function warpImageToQuadCanvas2D(ctx, image, quadPts, options) {
  const metrics = computeQuadMetrics(quadPts);
  const imgW = image.naturalWidth || image.width;
  const imgH = image.naturalHeight || image.height;
  const imgAspect = imgW / Math.max(1, imgH);
  const quadAspect = metrics.aspect;

  let sxW = imgW;
  let sxH = imgH;
  if (imgAspect > quadAspect) {
    sxW = imgH * quadAspect;
  } else {
    sxH = imgW / quadAspect;
  }

  const zoom = Math.max(0.5, (options.zoom ?? 100) / 100);
  sxW /= zoom;
  sxH /= zoom;

  const panX = ((options.panX ?? 0) / 100) * 0.5 * imgW;
  const panY = ((options.panY ?? 0) / 100) * 0.5 * imgH;
  const sx0 = (imgW - sxW) * 0.5 - panX;
  const sy0 = (imgH - sxH) * 0.5 - panY;

  const bilerp = (u, v) => ({
    x:
      (1 - u) * (1 - v) * quadPts[0].x +
      u * (1 - v) * quadPts[1].x +
      u * v * quadPts[2].x +
      (1 - u) * v * quadPts[3].x,
    y:
      (1 - u) * (1 - v) * quadPts[0].y +
      u * (1 - v) * quadPts[1].y +
      u * v * quadPts[2].y +
      (1 - u) * v * quadPts[3].y,
  });

  const drawTexturedTri = (s0, s1, s2, d0, d1, d2) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(d0.x, d0.y);
    ctx.lineTo(d1.x, d1.y);
    ctx.lineTo(d2.x, d2.y);
    ctx.closePath();
    ctx.clip();

    const denom = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y);
    if (Math.abs(denom) > 1e-6) {
      const m11 = -(s0.y * (d2.x - d1.x) - s1.y * d2.x + s2.y * d1.x + (s1.y - s2.y) * d0.x) / denom;
      const m12 = (s1.y * d2.y + s0.y * (d1.y - d2.y) - s2.y * d1.y + (s2.y - s1.y) * d0.y) / denom;
      const m21 = (s0.x * (d2.x - d1.x) - s1.x * d2.x + s2.x * d1.x + (s1.x - s2.x) * d0.x) / denom;
      const m22 = -(s1.x * d2.y + s0.x * (d1.y - d2.y) - s2.x * d1.y + (s2.x - s1.x) * d0.y) / denom;
      const dx = (s0.x * (s2.y * d1.x - s1.y * d2.x) + s0.y * (s1.x * d2.x - s2.x * d1.x) + (s2.x * s1.y - s1.x * s2.y) * d0.x) / denom;
      const dy = (s0.x * (s2.y * d1.y - s1.y * d2.y) + s0.y * (s1.x * d2.y - s2.x * d1.y) + (s2.x * s1.y - s1.x * s2.y) * d0.y) / denom;
      ctx.transform(m11, m12, m21, m22, dx, dy);
      ctx.drawImage(image, 0, 0);
    }
    ctx.restore();
  };

  ctx.save();
  ctx.filter = `brightness(${options.brightness ?? 100}%)`;
  const steps = 10;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < steps; j++) {
      const u0 = i / steps;
      const u1 = (i + 1) / steps;
      const v0 = j / steps;
      const v1 = (j + 1) / steps;

      const s00 = { x: sx0 + u0 * sxW, y: sy0 + v0 * sxH };
      const s10 = { x: sx0 + u1 * sxW, y: sy0 + v0 * sxH };
      const s11 = { x: sx0 + u1 * sxW, y: sy0 + v1 * sxH };
      const s01 = { x: sx0 + u0 * sxW, y: sy0 + v1 * sxH };

      const d00 = bilerp(u0, v0);
      const d10 = bilerp(u1, v0);
      const d11 = bilerp(u1, v1);
      const d01 = bilerp(u0, v1);

      drawTexturedTri(s00, s10, s11, d00, d10, d11);
      drawTexturedTri(s00, s11, s01, d00, d11, d01);
    }
  }
  ctx.restore();
}

/**
 * Main entry point: draw `image` perspective-warped into `quadPts` on `ctx`.
 */
export function warpImageToQuad(ctx, image, quadPts, options, outputWidth, outputHeight) {
  const warper = getWebGLWarper();
  if (warper.available) {
    const ok = warper.render(ctx, image, quadPts, options, outputWidth, outputHeight);
    if (ok) return;
  }
  warpImageToQuadCanvas2D(ctx, image, quadPts, options);
}
