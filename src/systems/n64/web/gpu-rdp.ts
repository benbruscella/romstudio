import { N64Texture, type N64Tile } from '../texture.js';
import {
  GPU_OP_COMMAND,
  GPU_OP_LOAD,
  GPU_OP_TRIANGLES,
  GPU_TRI_DEPTH,
  GPU_TRI_PERSPECTIVE,
  GPU_TRI_PROJECTION_3D,
  GPU_TRI_SHADE,
  GPU_TRI_TEXTURE,
  GPU_VERTEX_FLOATS,
  type GpuFrame,
} from '../gpu-stream.js';
import {
  computeGpuViewport,
  decodeBlenderState,
  decodeCombinerMux,
  isFullScreenRect,
  unpackFillColor16,
  unpackRgba32,
  type GpuDisplaySettings,
} from '../gpu-rdp-state.js';

/**
 * Play tier (GPU): pure-TypeScript WebGL2 "RT64-lite" N64 hardware renderer.
 *
 * Executes serialized `GpuFrame` packets from `Fast3dTasks` directly on the
 * GPU at 1x–4x HD internal resolution with optional true 16:9 widescreen
 * (expanded 3D projection frustum, unstretched 4:3 HUD), authentic N64 3-point
 * texture filtering, full 2-cycle color combiner, cycle-0 fog, alpha compare,
 * alpha-cutout foliage, and 24-bit hardware depth buffering with decal offset.
 *
 * Zero Emscripten, zero external dependencies. Falls back cleanly to software
 * band-workers if WebGL2 is unavailable.
 */

const VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec4 aPosInvW;   // px, py, pz, invW
layout(location = 1) in vec4 aColor;     // r, g, b, a (0..255)
layout(location = 2) in vec2 aST;        // s, t (N64 10.5 fixed point)

uniform vec2 uFbSize;                    // logical N64 width, height (e.g. 320, 240)
uniform float uXScale;                   // 1.0 full canvas, 0.75 centered 4:3 in 16:9
uniform int uUseDepth;
uniform int uPerspective;
uniform int uUseShade;

out vec4 vColor;
out vec3 vSTW;

void main() {
  float xNdc = ((aPosInvW.x / (uFbSize.x * 0.5)) - 1.0) * uXScale;
  float yNdc = 1.0 - (aPosInvW.y / (uFbSize.y * 0.5));
  float zNdc = uUseDepth != 0 ? clamp((aPosInvW.z / 32768.0) * 2.0 - 1.0, -1.0, 1.0) : 0.0;
  gl_Position = vec4(xNdc, yNdc, zNdc, 1.0);
  vColor = uUseShade != 0 ? (aColor / 255.0) : vec4(0.0);
  float w = uPerspective != 0 ? aPosInvW.w : 1.0;
  vSTW = vec3(aST * w, w);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec4 vColor;
in vec3 vSTW;

uniform sampler2D uTex0;
uniform sampler2D uTex1;

// Tile parameters packed as ivec4s:
//   Geo: [sl*8, tl*8, limitS, limitT]
//   Wrap: [maskS, maskT, flags (bit0:mirrorS, bit1:clampS, bit2:mirrorT, bit3:clampT), 0]
//   ShiftSize: [shiftS, shiftT, texW, texH]
uniform ivec4 uTile0Geo;
uniform ivec4 uTile0Wrap;
uniform ivec4 uTile0ShiftSize;
uniform ivec4 uTile1Geo;
uniform ivec4 uTile1Wrap;
uniform ivec4 uTile1ShiftSize;

uniform int uCycleType;     // 0=1-cycle, 1=2-cycle, 2=copy, 3=fill
uniform int uUseTex0;
uniform int uUseTex1;
uniform int uFilterMode;    // 0=N64 3-point, 1=smooth 4-tap, 2=crisp nearest
uniform int uBilerp;
uniform int uAlphaCompare;
uniform int uAlphaCutout;
uniform int uFogEnabled;
uniform int uUseNoise;

uniform ivec4 uRgb0;
uniform ivec4 uAlpha0;
uniform ivec4 uRgb1;
uniform ivec4 uAlpha1;

uniform vec4 uPrimColor;
uniform vec4 uEnvColor;
uniform vec4 uFogColor;
uniform vec4 uBlendColor;
uniform vec4 uFillColor;
uniform float uPrimLodFrac;

out vec4 fragColor;

int tileCoord(int v, int limit, int mask, bool mirror, bool doClamp) {
  if (doClamp || mask == 0) {
    v = clamp(v, 0, limit);
  }
  if (mask > 0) {
    int width = 1 << mask;
    int period = mirror ? (width * 2) : width;
    v = v & (period - 1);
    if (mirror && v >= width) {
      v = period - 1 - v;
    }
  }
  return v;
}

float applyShift(float v, int shift) {
  if (shift <= 10) {
    return v / float(1 << shift);
  }
  return v * float(1 << (16 - shift));
}

vec4 sampleTile(
  sampler2D tex,
  vec2 st,
  ivec4 geo,
  ivec4 wrap,
  ivec4 shiftSize,
  bool filtered
) {
  int texW = max(1, shiftSize.z);
  int texH = max(1, shiftSize.w);
  float ss = applyShift(st.x, shiftSize.x) - float(geo.x);
  float tt = applyShift(st.y, shiftSize.y) - float(geo.y);
  int maskS = wrap.x;
  int maskT = wrap.y;
  bool mirrorS = (wrap.z & 1) != 0;
  bool clampS = (wrap.z & 2) != 0;
  bool mirrorT = (wrap.z & 4) != 0;
  bool clampT = (wrap.z & 8) != 0;

  if (!filtered || uFilterMode == 2) {
    int ix = tileCoord(int(floor(ss / 32.0)), geo.z, maskS, mirrorS, clampS);
    int iy = tileCoord(int(floor(tt / 32.0)), geo.w, maskT, mirrorT, clampT);
    return texelFetch(tex, ivec2(clamp(ix, 0, texW - 1), clamp(iy, 0, texH - 1)), 0);
  }

  float fxFull = ss / 32.0;
  float fyFull = tt / 32.0;
  int xBase = int(floor(fxFull));
  int yBase = int(floor(fyFull));
  float fx = fxFull - float(xBase);
  float fy = fyFull - float(yBase);

  int x0 = clamp(tileCoord(xBase, geo.z, maskS, mirrorS, clampS), 0, texW - 1);
  int x1 = clamp(tileCoord(xBase + 1, geo.z, maskS, mirrorS, clampS), 0, texW - 1);
  int y0 = clamp(tileCoord(yBase, geo.w, maskT, mirrorT, clampT), 0, texH - 1);
  int y1 = clamp(tileCoord(yBase + 1, geo.w, maskT, mirrorT, clampT), 0, texH - 1);

  if (uFilterMode == 1) {
    // 4-tap smooth bilinear
    vec4 c00 = texelFetch(tex, ivec2(x0, y0), 0);
    vec4 c10 = texelFetch(tex, ivec2(x1, y0), 0);
    vec4 c01 = texelFetch(tex, ivec2(x0, y1), 0);
    vec4 c11 = texelFetch(tex, ivec2(x1, y1), 0);
    return mix(mix(c00, c10, fx), mix(c01, c11, fx), fy);
  }

  // Authentic N64 3-point bilinear filter (interpolates one diagonal triangle).
  bool lower = (fx + fy) < 1.0;
  vec4 a = texelFetch(tex, ivec2(lower ? x0 : x1, lower ? y0 : y1), 0);
  vec4 b = texelFetch(tex, ivec2(x1, y0), 0);
  vec4 c = texelFetch(tex, ivec2(x0, y1), 0);
  float wb = lower ? fx : (1.0 - fy);
  float wc = lower ? fy : (1.0 - fx);
  return clamp(a + (b - a) * wb + (c - a) * wc, 0.0, 1.0);
}

float evalNoise() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  uint h = uint(p.x) * 0x9e3779b1u ^ (uint(p.y) + 0x632be5abu) * 0x85ebca77u;
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  return float((h ^ (h >> 12u)) & 255u) / 255.0;
}

vec3 rgbInput(int sel, vec4 combined, vec4 tex0, vec4 tex1, float noiseVal) {
  switch (sel) {
    case 0: return combined.rgb;
    case 1: return tex0.rgb;
    case 2: return tex1.rgb;
    case 3: return uPrimColor.rgb;
    case 4: return vColor.rgb;
    case 5: return uEnvColor.rgb;
    case 6: return vec3(1.0);
    case 7: return vec3(0.0);
    case 8: return vec3(noiseVal);
    case 9: return vec3(uPrimLodFrac);
    case 10: return vec3(combined.a);
    case 11: return vec3(tex0.a);
    case 12: return vec3(tex1.a);
    case 13: return vec3(uPrimColor.a);
    case 14: return vec3(vColor.a);
    case 15: return vec3(uEnvColor.a);
    default: return vec3(0.0);
  }
}

float alphaInput(int sel, vec4 combined, vec4 tex0, vec4 tex1) {
  switch (sel) {
    case 0: return combined.a;
    case 1: return tex0.a;
    case 2: return tex1.a;
    case 3: return uPrimColor.a;
    case 4: return vColor.a;
    case 5: return uEnvColor.a;
    case 6: return 1.0;
    case 7: return 0.0;
    case 9: return uPrimLodFrac;
    default: return 0.0;
  }
}

vec4 evalCombinerCycle(ivec4 rMux, ivec4 aMux, vec4 combined, vec4 tex0, vec4 tex1, float noiseVal) {
  vec3 r = (rgbInput(rMux.x, combined, tex0, tex1, noiseVal) -
            rgbInput(rMux.y, combined, tex0, tex1, noiseVal)) *
           rgbInput(rMux.z, combined, tex0, tex1, noiseVal) +
           rgbInput(rMux.w, combined, tex0, tex1, noiseVal);
  float a = (alphaInput(aMux.x, combined, tex0, tex1) -
             alphaInput(aMux.y, combined, tex0, tex1)) *
            alphaInput(aMux.z, combined, tex0, tex1) +
            alphaInput(aMux.w, combined, tex0, tex1);
  return clamp(vec4(r, a), 0.0, 1.0);
}

void main() {
  if (uCycleType == 3) {
    fragColor = uFillColor;
    return;
  }

  vec2 st = vSTW.xy / max(abs(vSTW.z), 1e-6);
  bool filtered = uBilerp != 0 && uCycleType != 2;
  vec4 tex0 = uUseTex0 != 0 ? sampleTile(uTex0, st, uTile0Geo, uTile0Wrap, uTile0ShiftSize, filtered) : vec4(0.0);
  vec4 tex1 = uUseTex1 != 0 ? sampleTile(uTex1, st, uTile1Geo, uTile1Wrap, uTile1ShiftSize, filtered) : vec4(0.0);

  vec4 outColor;
  if (uCycleType == 2) {
    outColor = tex0;
  } else {
    float noiseVal = uUseNoise != 0 ? evalNoise() : 0.0;
    vec4 combined = vec4(0.0);
    if (uCycleType == 1) {
      combined = evalCombinerCycle(uRgb0, uAlpha0, combined, tex0, tex1, noiseVal);
    }
    outColor = evalCombinerCycle(uRgb1, uAlpha1, combined, tex0, tex1, noiseVal);
  }

  if (uAlphaCompare != 0 && outColor.a < uBlendColor.a) {
    discard;
  }
  if (uAlphaCutout != 0 && outColor.a < 0.08) {
    discard;
  }
  if (uFogEnabled != 0) {
    outColor.rgb = mix(outColor.rgb, uFogColor.rgb, clamp(vColor.a, 0.0, 1.0));
  }
  fragColor = outColor;
}
`;

interface CachedTexture {
  texture: WebGLTexture;
  width: number;
  height: number;
  lastUsed: number;
}

const MAX_CACHED_TEXTURES = 256;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Could not create WebGL2 shader.');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile failed: ${info}`);
  }
  return shader;
}

/** Fast FNV-1a hash of TMEM bytes touched by a tile + its descriptor metadata. */
function tileCacheKey(texture: N64Texture, index: number): string {
  const tile = texture.tiles[index & 7]!;
  let hash = 0x811c9dc5;
  const mix = (v: number) => {
    hash ^= v;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  };
  mix(tile.format);
  mix(tile.size);
  mix(tile.line);
  mix(tile.tmem);
  mix(tile.palette);
  mix(texture.tlut);
  const limitS = Math.max(0, (tile.sh - tile.sl) >> 2);
  const limitT = Math.max(0, (tile.th - tile.tl) >> 2);
  const w = tile.maskS ? Math.min(1024, 1 << tile.maskS) : Math.max(1, Math.min(1024, limitS + 1));
  const h = tile.maskT ? Math.min(1024, 1 << tile.maskT) : Math.max(1, Math.min(1024, limitT + 1));
  mix(w);
  mix(h);
  // Hash the TMEM byte span used by this tile (stride = line * 8 bytes per row).
  const bytes = texture.bytes;
  const rowStride = Math.max(1, tile.line) * 8;
  const spanBytes = Math.min(4096, h * rowStride);
  const base = (tile.tmem * 8) & 4095;
  for (let i = 0; i < spanBytes; i += 2) {
    mix(bytes[(base + i) & 4095]!);
    mix(bytes[(base + i + 1) & 4095]!);
  }
  // If CI format with TLUT, also hash the palette bank in upper TMEM.
  if (texture.tlut & 2 && tile.size <= 1) {
    const palStart = tile.size === 0 ? 2048 + (tile.palette << 4) * 8 : 2048;
    const palEntries = tile.size === 0 ? 16 : 256;
    for (let e = 0; e < palEntries; e++) {
      const at = (palStart + e * 8) & 4095;
      mix(bytes[at]!);
      mix(bytes[(at + 1) & 4095]!);
    }
  }
  return `${tile.format}:${tile.size}:${w}x${h}:${hash.toString(16)}`;
}

export class N64GpuRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly quadVbo: WebGLBuffer;
  private readonly quadVao: WebGLVertexArrayObject;
  private readonly whiteTexture: WebGLTexture;
  private fbo: WebGLFramebuffer | null = null;
  private fboColor: WebGLTexture | null = null;
  private fboDepth: WebGLRenderbuffer | null = null;
  private fboWidth = 0;
  private fboHeight = 0;
  private readonly uniforms: Record<string, WebGLUniformLocation | null> = {};

  // Private RDRAM + TMEM mirror for texture loads (identical to rdp-worker.ts).
  private ram = new Uint8Array(0);
  private ramView = new DataView(new ArrayBuffer(0));
  private readonly texture = new N64Texture(() => {
    throw new Error('Unsupported GPU texture operation.');
  });
  private readonly textureCache = new Map<string, CachedTexture>();
  private useClock = 0;

  // RDP state registers.
  private modeHigh = 0;
  private modeLow = 0;
  private combineHigh = 0;
  private combineLow = 0;
  private primColor: [number, number, number, number] = [1, 1, 1, 1];
  private primLodFrac = 0;
  private envColor: [number, number, number, number] = [1, 1, 1, 1];
  private fogColor: [number, number, number, number] = [0, 0, 0, 1];
  private blendColor: [number, number, number, number] = [0, 0, 0, 0];
  private fillColorWord = 0;
  private colorImage = { format: 0, size: 2, width: 320, address: 0 };
  private depthImageAddress = -1;
  private scissor = { left: 0, top: 0, right: 320, bottom: 240 };
  private fbWidth = 320;
  private fbHeight = 240;

  private settings: GpuDisplaySettings;
  private readonly quadScratch = new Float32Array(6 * GPU_VERTEX_FLOATS);
  private vboCapacityBytes = 0;
  private presentedFrames = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    settings: GpuDisplaySettings,
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 context is unavailable.');
    }
    this.gl = gl;
    this.settings = { ...settings };

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) {
      throw new Error('Could not create WebGL2 program.');
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) ?? 'unknown link error';
      gl.deleteProgram(program);
      throw new Error(`WebGL2 program link failed: ${info}`);
    }
    this.program = program;
    gl.useProgram(program);

    for (const name of [
      'uFbSize',
      'uXScale',
      'uUseDepth',
      'uPerspective',
      'uUseShade',
      'uTex0',
      'uTex1',
      'uTile0Geo',
      'uTile0Wrap',
      'uTile0ShiftSize',
      'uTile1Geo',
      'uTile1Wrap',
      'uTile1ShiftSize',
      'uCycleType',
      'uUseTex0',
      'uUseTex1',
      'uFilterMode',
      'uBilerp',
      'uAlphaCompare',
      'uAlphaCutout',
      'uFogEnabled',
      'uUseNoise',
      'uRgb0',
      'uAlpha0',
      'uRgb1',
      'uAlpha1',
      'uPrimColor',
      'uEnvColor',
      'uFogColor',
      'uBlendColor',
      'uFillColor',
      'uPrimLodFrac',
    ]) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    gl.uniform1i(this.uniforms.uTex0!, 0);
    gl.uniform1i(this.uniforms.uTex1!, 1);

    const makeVao = () => {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      if (!vao || !vbo) {
        throw new Error('Could not create WebGL2 vertex array.');
      }
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const stride = GPU_VERTEX_FLOATS * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 16);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 32);
      return { vao, vbo };
    };
    ({ vao: this.vao, vbo: this.vbo } = makeVao());
    ({ vao: this.quadVao, vbo: this.quadVbo } = makeVao());

    // 1x1 fallback white texture.
    const white = gl.createTexture();
    if (!white) {
      throw new Error('Could not create fallback texture.');
    }
    this.whiteTexture = white;
    gl.bindTexture(gl.TEXTURE_2D, white);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    gl.enable(gl.SCISSOR_TEST);
    this.ensureFramebuffer();
  }

  /** Seed RDRAM mirror and display dimensions when loading/resetting a game. */
  init(ramBytes: number, fbWidth: number, fbHeight: number): void {
    this.ram = new Uint8Array(ramBytes);
    this.ramView = new DataView(this.ram.buffer, this.ram.byteOffset, this.ram.byteLength);
    this.fbWidth = Math.max(1, fbWidth);
    this.fbHeight = Math.max(1, fbHeight);
    this.scissor = { left: 0, top: 0, right: this.fbWidth, bottom: this.fbHeight };
    this.colorImage = { format: 0, size: 2, width: this.fbWidth, address: 0 };
    this.depthImageAddress = -1;
    this.presentedFrames = 0;
    this.clearTextureCache();
    this.ensureFramebuffer();
    this.clearAll();
  }

  updateSettings(next: GpuDisplaySettings): void {
    const resized =
      next.scale !== this.settings.scale || next.widescreen !== this.settings.widescreen;
    this.settings = { ...next };
    if (resized) {
      this.ensureFramebuffer();
    }
  }

  get framesPresented(): number {
    return this.presentedFrames;
  }

  private clearAll(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
  }

  private ensureFramebuffer(): void {
    const gl = this.gl;
    const { width, height } = computeGpuViewport(
      this.fbWidth,
      this.fbHeight,
      this.settings.scale,
      this.settings.widescreen,
    );
    if (this.fbo && this.fboWidth === width && this.fboHeight === height) {
      return;
    }
    this.canvas.width = width;
    this.canvas.height = height;
    this.fboWidth = width;
    this.fboHeight = height;

    if (this.fboColor) {
      gl.deleteTexture(this.fboColor);
    }
    if (this.fboDepth) {
      gl.deleteRenderbuffer(this.fboDepth);
    }
    if (this.fbo) {
      gl.deleteFramebuffer(this.fbo);
    }

    const fbo = gl.createFramebuffer();
    const color = gl.createTexture();
    const depth = gl.createRenderbuffer();
    if (!fbo || !color || !depth) {
      throw new Error('Could not allocate WebGL2 HD framebuffer.');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.bindTexture(gl.TEXTURE_2D, color);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);

    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);

    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);

    this.fbo = fbo;
    this.fboColor = color;
    this.fboDepth = depth;
  }

  private clearTextureCache(): void {
    for (const entry of this.textureCache.values()) {
      this.gl.deleteTexture(entry.texture);
    }
    this.textureCache.clear();
  }

  private getOrUploadTile(tileIndex: number): CachedTexture {
    const key = tileCacheKey(this.texture, tileIndex);
    const hit = this.textureCache.get(key);
    if (hit) {
      hit.lastUsed = ++this.useClock;
      return hit;
    }
    const gl = this.gl;
    if (this.textureCache.size >= MAX_CACHED_TEXTURES) {
      let oldestKey: string | undefined;
      let oldestTime = Infinity;
      for (const [k, entry] of this.textureCache) {
        if (entry.lastUsed < oldestTime) {
          oldestTime = entry.lastUsed;
          oldestKey = k;
        }
      }
      if (oldestKey !== undefined) {
        const evicted = this.textureCache.get(oldestKey)!;
        gl.deleteTexture(evicted.texture);
        this.textureCache.delete(oldestKey);
      }
    }
    const decoded = this.texture.decodeTileRgba(tileIndex);
    const tex = gl.createTexture();
    if (!tex) {
      throw new Error('Could not allocate WebGL2 tile texture.');
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      decoded.width,
      decoded.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      decoded.pixels,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const entry: CachedTexture = {
      texture: tex,
      width: decoded.width,
      height: decoded.height,
      lastUsed: ++this.useClock,
    };
    this.textureCache.set(key, entry);
    return entry;
  }

  private bindTileUniforms(slot: 0 | 1, tileIndex: number): void {
    const gl = this.gl;
    const tile: N64Tile = this.texture.tiles[tileIndex & 7]!;
    const cached = this.getOrUploadTile(tileIndex);
    gl.activeTexture(slot === 0 ? gl.TEXTURE0 : gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, cached.texture);
    const limitS = Math.max(0, (tile.sh - tile.sl) >> 2);
    const limitT = Math.max(0, (tile.th - tile.tl) >> 2);
    const wrapFlags =
      (tile.mirrorS ? 1 : 0) |
      (tile.clampS ? 2 : 0) |
      (tile.mirrorT ? 4 : 0) |
      (tile.clampT ? 8 : 0);
    if (slot === 0) {
      gl.uniform4i(this.uniforms.uTile0Geo!, tile.sl * 8, tile.tl * 8, limitS, limitT);
      gl.uniform4i(this.uniforms.uTile0Wrap!, tile.maskS, tile.maskT, wrapFlags, 0);
      gl.uniform4i(
        this.uniforms.uTile0ShiftSize!,
        tile.shiftS,
        tile.shiftT,
        cached.width,
        cached.height,
      );
    } else {
      gl.uniform4i(this.uniforms.uTile1Geo!, tile.sl * 8, tile.tl * 8, limitS, limitT);
      gl.uniform4i(this.uniforms.uTile1Wrap!, tile.maskS, tile.maskT, wrapFlags, 0);
      gl.uniform4i(
        this.uniforms.uTile1ShiftSize!,
        tile.shiftS,
        tile.shiftT,
        cached.width,
        cached.height,
      );
    }
  }

  private applyScissor(expandFullWidth: boolean): void {
    const gl = this.gl;
    const s = this.scissor;
    const full = isFullScreenRect(s.left, s.top, s.right, s.bottom, this.fbWidth, this.fbHeight);
    const yScale = this.fboHeight / this.fbHeight;
    let x0: number;
    let x1: number;
    if (this.settings.widescreen && (expandFullWidth || full)) {
      if (full) {
        x0 = 0;
        x1 = this.fboWidth;
      } else {
        const xScale = this.fboWidth / this.fbWidth;
        x0 = Math.floor(s.left * xScale);
        x1 = Math.ceil(s.right * xScale);
      }
    } else if (this.settings.widescreen) {
      // Map sub-screen scissor into the centered 4:3 safe area.
      const safeWidth = this.fboWidth * 0.75;
      const xOffset = (this.fboWidth - safeWidth) * 0.5;
      const xScale = safeWidth / this.fbWidth;
      x0 = Math.floor(xOffset + s.left * xScale);
      x1 = Math.ceil(xOffset + s.right * xScale);
    } else {
      const xScale = this.fboWidth / this.fbWidth;
      x0 = Math.floor(s.left * xScale);
      x1 = Math.ceil(s.right * xScale);
    }
    const topPx = Math.floor(s.top * yScale);
    const bottomPx = Math.ceil(s.bottom * yScale);
    const yBottom = Math.max(0, this.fboHeight - bottomPx);
    const w = Math.max(0, Math.min(this.fboWidth, x1) - Math.max(0, x0));
    const h = Math.max(0, Math.min(this.fboHeight, this.fboHeight - topPx) - yBottom);
    gl.scissor(Math.max(0, x0), yBottom, w, h);
  }

  private applyCommonUniforms(
    cycleTypeOverride?: number,
    isTextured = false,
    tileIndex = 0,
    isDepth = false,
    isPerspective = false,
    isShade = false,
    expandFullWidth = false,
  ): void {
    const gl = this.gl;
    const blender = decodeBlenderState(this.modeHigh, this.modeLow);
    const cycleType = cycleTypeOverride ?? blender.cycleType;
    const combiner = decodeCombinerMux(this.combineHigh, this.combineLow, cycleType);

    const xScale = this.settings.widescreen && !expandFullWidth ? 0.75 : 1.0;
    gl.uniform2f(this.uniforms.uFbSize!, this.fbWidth, this.fbHeight);
    gl.uniform1f(this.uniforms.uXScale!, xScale);
    gl.uniform1i(this.uniforms.uUseDepth!, isDepth ? 1 : 0);
    gl.uniform1i(this.uniforms.uPerspective!, isPerspective ? 1 : 0);
    gl.uniform1i(this.uniforms.uUseShade!, isShade ? 1 : 0);
    gl.uniform1i(this.uniforms.uCycleType!, cycleType);
    gl.uniform1i(
      this.uniforms.uFilterMode!,
      this.settings.filter === 'n64-3pt' ? 0 : this.settings.filter === 'smooth' ? 1 : 2,
    );
    gl.uniform1i(this.uniforms.uBilerp!, blender.bilerp ? 1 : 0);
    gl.uniform1i(this.uniforms.uAlphaCompare!, blender.alphaCompare ? 1 : 0);
    gl.uniform1i(this.uniforms.uAlphaCutout!, blender.alphaCutout ? 1 : 0);
    gl.uniform1i(this.uniforms.uFogEnabled!, blender.fogEnabled ? 1 : 0);
    gl.uniform1i(this.uniforms.uUseNoise!, combiner.usesNoise ? 1 : 0);

    gl.uniform4iv(this.uniforms.uRgb0!, combiner.rgb0);
    gl.uniform4iv(this.uniforms.uAlpha0!, combiner.alpha0);
    gl.uniform4iv(this.uniforms.uRgb1!, combiner.rgb1);
    gl.uniform4iv(this.uniforms.uAlpha1!, combiner.alpha1);
    gl.uniform4fv(this.uniforms.uPrimColor!, this.primColor);
    gl.uniform4fv(this.uniforms.uEnvColor!, this.envColor);
    gl.uniform4fv(this.uniforms.uFogColor!, this.fogColor);
    gl.uniform4fv(this.uniforms.uBlendColor!, this.blendColor);
    gl.uniform1f(this.uniforms.uPrimLodFrac!, this.primLodFrac);

    const fillRgba =
      this.colorImage.size === 3
        ? unpackRgba32(this.fillColorWord)
        : unpackFillColor16(this.fillColorWord);
    gl.uniform4fv(this.uniforms.uFillColor!, fillRgba);

    const bindTex0 = isTextured && (cycleType === 2 || combiner.usesTex0);
    const bindTex1 = isTextured && cycleType < 2 && combiner.usesTex1;
    gl.uniform1i(this.uniforms.uUseTex0!, bindTex0 ? 1 : 0);
    gl.uniform1i(this.uniforms.uUseTex1!, bindTex1 ? 1 : 0);
    if (bindTex0) {
      this.bindTileUniforms(0, tileIndex);
    } else {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTexture);
    }
    if (bindTex1) {
      this.bindTileUniforms(1, (tileIndex + 1) & 7);
    } else {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTexture);
    }

    // Hardware depth buffer state.
    if (isDepth && cycleType < 2 && (blender.zCompare || blender.zUpdate)) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(blender.zCompare ? gl.LEQUAL : gl.ALWAYS);
      gl.depthMask(blender.zUpdate);
      if (blender.decal) {
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-1.0, -2.0);
      } else {
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }
    } else {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }

    // Hardware blending state.
    if (cycleType < 2 && blender.blendMode !== 'none') {
      gl.enable(gl.BLEND);
      if (blender.blendMode === 'additive') {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      } else if (blender.blendMode === 'fog-alpha') {
        gl.blendColor(0, 0, 0, this.fogColor[3]);
        gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      } else {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
    } else {
      gl.disable(gl.BLEND);
    }

    this.applyScissor(expandFullWidth);
  }

  private drawQuad(
    left: number,
    top: number,
    right: number,
    bottom: number,
    s0: number,
    t0: number,
    s1: number,
    t1: number,
    flip: boolean,
  ): void {
    const gl = this.gl;
    const q = this.quadScratch;
    const write = (idx: number, px: number, py: number, s: number, t: number) => {
      const o = idx * GPU_VERTEX_FLOATS;
      q[o] = px;
      q[o + 1] = py;
      q[o + 2] = 0;
      q[o + 3] = 1;
      q[o + 4] = 0;
      q[o + 5] = 0;
      q[o + 6] = 0;
      q[o + 7] = 0;
      q[o + 8] = s;
      q[o + 9] = t;
    };
    const trS = flip ? s0 : s1;
    const trT = flip ? t1 : t0;
    const blS = flip ? s1 : s0;
    const blT = flip ? t0 : t1;
    write(0, left, top, s0, t0);
    write(1, right, top, trS, trT);
    write(2, left, bottom, blS, blT);
    write(3, right, top, trS, trT);
    write(4, right, bottom, s1, t1);
    write(5, left, bottom, blS, blT);

    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, q, gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(this.vao);
  }

  private executeFillRectangle(high: number, low: number): void {
    const cycleType = (this.modeHigh >>> 20) & 3;
    const left = ((low >>> 12) & 4095) / 4;
    const top = (low & 4095) / 4;
    const right = ((high >>> 12) & 4095) / 4 + (cycleType >= 2 ? 1 : 0);
    const bottom = (high & 4095) / 4 + (cycleType >= 2 ? 1 : 0);

    const gl = this.gl;
    // Depth-buffer clear when ColorImage targets the active DepthImage.
    if (
      this.depthImageAddress >= 0 &&
      this.colorImage.address === this.depthImageAddress &&
      cycleType === 3
    ) {
      const full = isFullScreenRect(left, top, right, bottom, this.fbWidth, this.fbHeight);
      this.applyScissor(full);
      gl.depthMask(true);
      gl.clearDepth(1.0);
      if (full && this.settings.widescreen) {
        // Clear 16:9 side wings cleanly at frame start so 2D backdrops don't leave stale margins.
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      } else {
        gl.clear(gl.DEPTH_BUFFER_BIT);
      }
      return;
    }

    // Skip non-display auxiliary color images (e.g. tiny offscreen masks).
    if (this.colorImage.width < 128) {
      return;
    }

    const full = isFullScreenRect(left, top, right, bottom, this.fbWidth, this.fbHeight);
    this.applyCommonUniforms(cycleType, false, 0, false, false, false, full);
    if (full) {
      this.drawQuad(0, 0, this.fbWidth, this.fbHeight, 0, 0, 0, 0, false);
    } else {
      this.drawQuad(left, top, right, bottom, 0, 0, 0, 0, false);
    }
  }

  private executeTextureRectangle(
    high: number,
    low: number,
    coordinates: number,
    derivatives: number,
  ): void {
    if (this.colorImage.width < 128 || this.colorImage.address === this.depthImageAddress) {
      return;
    }
    const cycleType = (this.modeHigh >>> 20) & 3;
    if (cycleType === 3) {
      return;
    }
    const left = ((low >>> 12) & 4095) / 4;
    const top = (low & 4095) / 4;
    const right = ((high >>> 12) & 4095) / 4 + (cycleType === 2 ? 1 : 0);
    const bottom = (high & 4095) / 4 + (cycleType === 2 ? 1 : 0);
    const tile = (low >>> 24) & 7;
    const s = coordinates >> 16;
    const t = (coordinates << 16) >> 16;
    const ds = derivatives >> 16;
    const dt = (derivatives << 16) >> 16;
    const flip = ((high >>> 24) & 63) === 0x25;
    const dsScale = cycleType === 2 ? 128 : 32;
    const spanX = flip ? bottom - top : right - left;
    const spanY = flip ? right - left : bottom - top;
    const s1 = s + (spanX * ds) / dsScale;
    const t1 = t + (spanY * dt) / 32;

    this.applyCommonUniforms(cycleType, true, tile, false, false, false, false);
    this.drawQuad(left, top, right, bottom, s, t, s1, t1, flip);
  }

  private executeCommand(high: number, low: number, secondHigh: number, secondLow: number): void {
    const opcode = (high >>> 24) & 63;
    switch (opcode) {
      case 0x2f: // SetOtherMode
        this.modeHigh = high & 0xffffff;
        this.modeLow = low >>> 0;
        this.texture.tlut = (high >>> 14) & 3;
        break;
      case 0x2d: // SetScissor
        this.scissor = {
          left: Math.ceil(((high >>> 12) & 4095) / 4),
          top: Math.ceil((high & 4095) / 4),
          right: Math.ceil(((low >>> 12) & 4095) / 4),
          bottom: Math.ceil((low & 4095) / 4),
        };
        break;
      case 0x3f: {
        // SetColorImage
        const width = (high & 1023) + 1;
        this.colorImage = {
          format: (high >>> 21) & 7,
          size: (high >>> 19) & 3,
          width,
          address: low & 0x3ffffff,
        };
        if (
          width >= 256 &&
          this.colorImage.address !== this.depthImageAddress &&
          width !== this.fbWidth
        ) {
          this.fbWidth = width;
          this.ensureFramebuffer();
        }
        break;
      }
      case 0x3e: // SetDepthImage
        this.depthImageAddress = low & 0x3ffffff;
        break;
      case 0x3c: // SetCombine
        this.combineHigh = high >>> 0;
        this.combineLow = low >>> 0;
        break;
      case 0x38: // SetFogColor
        this.fogColor = unpackRgba32(low >>> 0);
        break;
      case 0x39: // SetBlendColor
        this.blendColor = unpackRgba32(low >>> 0);
        break;
      case 0x3a: // SetPrimColor
        this.primLodFrac = (high & 255) / 255;
        this.primColor = unpackRgba32(low >>> 0);
        break;
      case 0x3b: // SetEnvColor
        this.envColor = unpackRgba32(low >>> 0);
        break;
      case 0x37: // SetFillColor
        this.fillColorWord = low >>> 0;
        break;
      case 0x3d: // SetTextureImage
        this.texture.setImage(high >>> 0, low >>> 0);
        break;
      case 0x35: // SetTile
        this.texture.setTile(high >>> 0, low >>> 0);
        break;
      case 0x32: // SetTileSize
        this.texture.setSize(high >>> 0, low >>> 0);
        break;
      case 0x33: // LoadBlock
        try {
          this.texture.loadBlock(high >>> 0, low >>> 0, this.ramView);
        } catch {
          // Ignore malformed/out-of-range loads during boot transitions.
        }
        break;
      case 0x34: // LoadTile
        try {
          this.texture.loadTile(high >>> 0, low >>> 0, this.ramView);
        } catch {
          // Ignore malformed/out-of-range loads during boot transitions.
        }
        break;
      case 0x30: // LoadTLUT
        try {
          this.texture.loadTlut(high >>> 0, low >>> 0, this.ramView);
        } catch {
          // Ignore malformed/out-of-range loads during boot transitions.
        }
        break;
      case 0x36: // FillRectangle
        this.executeFillRectangle(high >>> 0, low >>> 0);
        break;
      case 0x24: // TexRect
      case 0x25: // TexRectFlip
        this.executeTextureRectangle(high >>> 0, low >>> 0, secondHigh >>> 0, secondLow >>> 0);
        break;
      default:
        break;
    }
  }

  /** Replay one graphics task on the WebGL2 HD framebuffer; blits to canvas on FullSync. */
  render(frame: GpuFrame): boolean {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.fboWidth, this.fboHeight);
    gl.useProgram(this.program);
    gl.enable(gl.SCISSOR_TEST);

    // Upload the entire task's vertex buffer once.
    if (frame.vertices.length > 0) {
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      const byteLength = frame.vertices.byteLength;
      if (byteLength > this.vboCapacityBytes) {
        this.vboCapacityBytes = Math.max(byteLength, this.vboCapacityBytes * 2);
        gl.bufferData(gl.ARRAY_BUFFER, this.vboCapacityBytes, gl.STREAM_DRAW);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, frame.vertices);
    }

    const cmds = frame.commands;
    let i = 0;
    while (i < cmds.length) {
      const op = cmds[i++];
      if (op === GPU_OP_COMMAND) {
        this.executeCommand(cmds[i]!, cmds[i + 1]!, cmds[i + 2]!, cmds[i + 3]!);
        i += 4;
      } else if (op === GPU_OP_LOAD) {
        const address = cmds[i]!;
        const bytes = cmds[i + 1]!;
        const offset = cmds[i + 2]!;
        if (address >= 0 && address + bytes <= this.ram.length) {
          this.ram.set(frame.bytes.subarray(offset, offset + bytes), address);
        }
        i += 3;
      } else if (op === GPU_OP_TRIANGLES) {
        const tile = cmds[i++]!;
        const flags = cmds[i++]!;
        const firstVertex = cmds[i++]!;
        const vertexCount = cmds[i++]!;
        if (this.colorImage.width >= 128 && this.colorImage.address !== this.depthImageAddress) {
          const isShade = (flags & GPU_TRI_SHADE) !== 0;
          const isTextured = (flags & GPU_TRI_TEXTURE) !== 0;
          const isDepth = (flags & GPU_TRI_DEPTH) !== 0;
          const isPerspective = (flags & GPU_TRI_PERSPECTIVE) !== 0;
          const is3D = (flags & GPU_TRI_PROJECTION_3D) !== 0;
          this.applyCommonUniforms(
            undefined,
            isTextured,
            tile,
            isDepth,
            isPerspective,
            isShade,
            is3D,
          );
          gl.bindVertexArray(this.vao);
          gl.drawArrays(gl.TRIANGLES, firstVertex, vertexCount);
        }
      } else {
        break;
      }
    }

    if (frame.fullSync) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.disable(gl.SCISSOR_TEST);
      gl.blitFramebuffer(
        0,
        0,
        this.fboWidth,
        this.fboHeight,
        0,
        0,
        this.canvas.width,
        this.canvas.height,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST,
      );
      gl.enable(gl.SCISSOR_TEST);
      this.presentedFrames++;
      this.canvas.dataset.gpuFrames = String(this.presentedFrames);
      const err = gl.getError();
      if (err !== gl.NO_ERROR) {
        this.canvas.dataset.glError = `0x${err.toString(16)}`;
      }
      return true;
    }
    return false;
  }

  dispose(): void {
    const gl = this.gl;
    this.clearTextureCache();
    gl.deleteTexture(this.whiteTexture);
    if (this.fboColor) {
      gl.deleteTexture(this.fboColor);
    }
    if (this.fboDepth) {
      gl.deleteRenderbuffer(this.fboDepth);
    }
    if (this.fbo) {
      gl.deleteFramebuffer(this.fbo);
    }
    gl.deleteBuffer(this.vbo);
    gl.deleteBuffer(this.quadVbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.quadVao);
    gl.deleteProgram(this.program);
  }
}
