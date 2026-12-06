import { createGlyphAtlas, type GlyphAtlasData } from "./glyphAtlas";
import type { AsciiRenderer, EngineUniformState, PortraitGlyphField } from "./types";

const MAX_RIPPLES = 6;
const MAX_DRAG_POINTS = 8;

const VERTEX_SHADER_SOURCE = `
precision highp float;

// Per-vertex unit quad attributes
attribute vec2 aQuadPos;
attribute vec2 aQuadUv;

// Per-instance portrait attributes
attribute vec3 aHomePos;
attribute vec3 aScatterPos;
attribute vec4 aGlyphMeta;  // x: tone, y: glyphIndex, z: scale, w: alpha
attribute vec4 aAnimMeta;   // x: edgeWeight, y: featureLock, z: phase, w: isAmbient
attribute vec4 aFlowMeta;   // x: dirX, y: dirY, z: formationDelay, w: edgeEnergy

uniform float uTime;
uniform float uFormation;
uniform float uMorphMix;
uniform float uMorphAngle;
uniform float uGlyphCount;
uniform vec2 uAtlasGrid;
uniform float uAspect;
uniform float uCellWorldSize;
uniform vec2 uViewport;
uniform float uPortraitScale;
uniform vec2 uParallax;
uniform float uZoom;
uniform vec2 uPan;

uniform vec2 uPointer;
uniform vec2 uPointerVel;
uniform float uPointerActive;
uniform float uPointerDown;

uniform vec4 uRipples[${MAX_RIPPLES}];     // x, y, age, strength
uniform vec4 uDragPos[${MAX_DRAG_POINTS}]; // x, y, age, strength
uniform vec2 uDragVel[${MAX_DRAG_POINTS}]; // vx, vy
uniform vec4 uDissolve;                    // originX, originY, age, active

varying vec2 vGlyphUv;
varying vec2 vLocalUv;
varying float vTone;
varying float vAlpha;
varying float vMorph;
varying float vHighlight;
varying float vDepthFade;

// Smooth procedural pseudo-noise helpers (organic, zero harsh digital stepping)
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 curlFlow(vec2 p, float t) {
  float a = sin(p.y * 4.2 + t * 0.72) + cos(p.x * 3.7 - t * 0.58);
  float b = cos(p.x * 4.6 + t * 0.64) - sin(p.y * 3.9 + t * 0.51);
  return vec2(a, b) * 0.5;
}

float easeOutQuint(float x) {
  float inv = 1.0 - clamp(x, 0.0, 1.0);
  return 1.0 - inv * inv * inv * inv * inv;
}

float easeInOutCubic(float x) {
  float t = clamp(x, 0.0, 1.0);
  return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5;
}

void main() {
  float tone = aGlyphMeta.x;
  float baseGlyph = aGlyphMeta.y;
  float glyphScale = aGlyphMeta.z;
  float baseAlpha = aGlyphMeta.w;

  float edgeWeight = aAnimMeta.x;
  float featureLock = aAnimMeta.y;
  float phase = aAnimMeta.z;
  float isAmbient = aAnimMeta.w;

  vec2 outDir = aFlowMeta.xy;
  float formDelay = aFlowMeta.z;
  float edgeEnergy = aFlowMeta.w;

  // ------------------------------------------------------------------
  // 1. FORMATION CHOREOGRAPHY (scattered cosmic cloud -> living portrait)
  // ------------------------------------------------------------------
  float localFormT = clamp((uFormation - formDelay * 0.34) / 0.66, 0.0, 1.0);
  float formEase = easeOutQuint(localFormT);
  float formArc = sin(localFormT * 3.14159265) * (1.0 - formEase);

  vec3 pos = mix(aScatterPos, aHomePos, formEase);
  // Subtle spiral swirl while converging
  float spiralAngle = (1.0 - formEase) * (2.2 + phase * 1.6);
  float cs = cos(spiralAngle * 0.25);
  float sn = sin(spiralAngle * 0.25);
  if (localFormT < 0.999) {
    vec2 swirled = vec2(pos.x * cs - pos.y * sn, pos.x * sn + pos.y * cs);
    pos.xy = mix(pos.xy, swirled, formArc * 0.65);
    pos.z += formArc * 0.28 * (phase - 0.5);
  }

  // ------------------------------------------------------------------
  // 2. BREATHING (gentle cinematic expansion & contraction)
  // ------------------------------------------------------------------
  float breathPhase = uTime * 0.78 - aHomePos.y * 1.15;
  float breathWave = sin(breathPhase);
  float breathScale = 1.0 + breathWave * 0.0115 * (1.0 - isAmbient * 0.5);
  pos.xy *= breathScale;
  pos.z += breathWave * 0.015 * (0.4 + tone * 0.6);

  // ------------------------------------------------------------------
  // 3. ORGANIC WAVE DISTORTION (multi-directional traveling waves)
  // ------------------------------------------------------------------
  float wave1 = sin(aHomePos.x * 7.2 + aHomePos.y * 4.8 - uTime * 1.25);
  float wave2 = cos(aHomePos.y * 9.5 - aHomePos.x * 3.4 - uTime * 0.88 + 1.1);
  float waveEnvelope = 0.5 + 0.5 * sin(uTime * 0.34 + aHomePos.y * 1.8);
  float waveAmp = (0.0028 + 0.0044 * waveEnvelope) * (1.0 - featureLock * 0.42);

  pos.x += wave1 * waveAmp * 1.15;
  pos.y += wave2 * waveAmp * 0.75;
  pos.z += (wave1 * 0.6 + wave2 * 0.4) * 0.018 * (0.55 + waveEnvelope * 0.45);
  float waveCrest = smoothstep(0.45, 1.0, (wave1 + wave2) * 0.5) * waveEnvelope;

  // ------------------------------------------------------------------
  // 4. DIGITAL DISSOLUTION (soft edge detachment & graceful return)
  // ------------------------------------------------------------------
  float edgeDriftFactor = 0.0;
  float glyphTilt = 0.0;
  if (edgeWeight > 0.04) {
    float cycle = sin(uTime * 0.62 + phase * 6.2831853 + aHomePos.y * 3.4 + aHomePos.x * 2.1);
    float detach = smoothstep(0.28, 1.0, cycle) * edgeWeight;
    vec2 cFlow = curlFlow(aHomePos.xy * 2.6 + phase * 3.1, uTime * 0.85);
    float driftDist = (0.022 + 0.058 * phase) * detach;

    if (isAmbient > 0.5) {
      // Ambient silver dust gently floats in slow 3D orbital currents
      pos.xy += cFlow * 0.085 + vec2(sin(uTime * 0.28 + phase * 6.28), cos(uTime * 0.23 + phase * 6.28)) * 0.045;
      pos.z += sin(uTime * 0.42 + phase * 6.28) * 0.08;
      edgeDriftFactor = 0.45;
    } else {
      pos.xy += (outDir * 0.65 + cFlow * 0.55) * driftDist;
      pos.z += detach * (0.04 + 0.06 * (phase - 0.3));
      glyphTilt += detach * (phase - 0.5) * 0.55;
      edgeDriftFactor = detach;
    }
  }

  // ------------------------------------------------------------------
  // 5. CLICK / TAP CINEMATIC DISSOLUTION & REFORMATION SEQUENCE
  // ------------------------------------------------------------------
  float dissolveLift = 0.0;
  if (uDissolve.w > 0.5) {
    float age = uDissolve.z;
    float distToBurst = length(aHomePos.xy - uDissolve.xy);
    float waveDelay = distToBurst * 0.58 + phase * 0.24;
    float localAge = age - waveDelay;

    if (localAge > 0.0 && localAge < 4.1) {
      // Smooth bell: quick fluid lift (0 -> 1.35s), suspended drift, magnetic reform (1.7 -> 3.9s)
      float outPhase = easeOutQuint(clamp(localAge / 1.15, 0.0, 1.0));
      float inPhase = 1.0 - easeInOutCubic(clamp((localAge - 1.55) / 2.25, 0.0, 1.0));
      dissolveLift = outPhase * inPhase;

      vec2 burstDir = normalize(aHomePos.xy - uDissolve.xy + vec2(0.0001));
      vec2 swirlDir = vec2(-burstDir.y, burstDir.x);
      vec2 curl = curlFlow(aHomePos.xy * 3.8 + phase * 5.0, uTime * 1.4);

      float scatterStrength = dissolveLift * (0.14 + 0.26 * phase + 0.12 * edgeWeight);
      pos.xy += (burstDir * 0.55 + swirlDir * 0.45 + curl * 0.65) * scatterStrength;
      pos.z += dissolveLift * (0.18 + 0.36 * (phase - 0.35));
      glyphTilt += dissolveLift * (phase - 0.5) * 1.85;
    }
  }

  // ------------------------------------------------------------------
  // 6. INTERACTIVE PHYSICS: GRAVITY CURSOR, HOVER, RIPPLES & DRAG DISPERSION
  // ------------------------------------------------------------------
  float interactiveHighlight = 0.0;
  if (uPointerActive > 0.001) {
    vec2 toCursor = aHomePos.xy - uPointer;
    float dist = length(toCursor);
    float radius = 0.185;
    if (dist < radius) {
      float falloff = 1.0 - dist / radius;
      float smoothFalloff = falloff * falloff * (3.0 - 2.0 * falloff);
      vec2 dir = toCursor / max(dist, 0.0015);
      vec2 tang = vec2(-dir.y, dir.x);

      // Subtle gravitational lensing & localized hover buoyancy
      float gravityPull = smoothFalloff * (1.0 - smoothFalloff * 0.35) * 0.016 * uPointerActive;
      float hoverDisplace = smoothFalloff * 0.012 * uPointerActive * (0.65 + 0.35 * sin(uTime * 3.0 + phase * 6.28));

      // Gentle cursor wake & swirl
      pos.xy += (-dir * gravityPull * 0.45 + dir * hoverDisplace + tang * smoothFalloff * 0.0075 * uPointerActive);
      pos.xy += uPointerVel * smoothFalloff * (0.045 + uPointerDown * 0.08) * uPointerActive;
      pos.z += smoothFalloff * 0.052 * uPointerActive;
      glyphTilt += smoothFalloff * (phase - 0.5) * 0.35 * uPointerActive;
      interactiveHighlight = max(interactiveHighlight, smoothFalloff * 0.34 * uPointerActive);
    }
  }

  // Expanding concentric touch/click ripples
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    vec4 rip = uRipples[i];
    if (rip.w > 0.001 && rip.z >= 0.0 && rip.z < 2.6) {
      float age = rip.z;
      vec2 dVec = aHomePos.xy - rip.xy;
      float dist = length(dVec);
      float ringRadius = age * 0.52;
      float ringWidth = 0.068 + age * 0.032;
      float ringDelta = dist - ringRadius;
      float ringEnv = exp(-(ringDelta * ringDelta) / (ringWidth * ringWidth));
      float decay = exp(-age * 1.45) * rip.w;
      float wave = sin(ringDelta * 36.0 - age * 6.0) * ringEnv * decay;

      vec2 dir = dVec / max(dist, 0.0015);
      pos.xy += dir * wave * 0.028;
      pos.z += ringEnv * decay * 0.062;
      interactiveHighlight = max(interactiveHighlight, ringEnv * decay * 0.45);
    }
  }

  // Drag dispersion trails with elastic spring return
  for (int i = 0; i < ${MAX_DRAG_POINTS}; i++) {
    vec4 dp = uDragPos[i];
    if (dp.w > 0.001 && dp.z >= 0.0 && dp.z < 2.4) {
      float age = dp.z;
      vec2 dVec = aHomePos.xy - dp.xy;
      float dist = length(dVec);
      float radius = 0.145;
      if (dist < radius) {
        float falloff = 1.0 - dist / radius;
        float w = falloff * falloff * dp.w;
        // Underdamped elastic return curve
        float spring = exp(-age * 2.15) * cos(age * 4.4);
        vec2 dir = dVec / max(dist, 0.0015);
        vec2 vel = uDragVel[i];
        vec2 swirl = vec2(-dir.y, dir.x) * (phase - 0.5) * 0.08;

        pos.xy += (dir * 0.048 + vel * 0.24 + swirl) * w * spring;
        pos.z += 0.075 * w * exp(-age * 1.85);
        glyphTilt += w * spring * (phase - 0.5) * 1.1;
        interactiveHighlight = max(interactiveHighlight, w * exp(-age * 2.2) * 0.38);
      }
    }
  }

  // ------------------------------------------------------------------
  // 7. TRANSFORMATION (Seamless ASCII <-> Luminous Abstract Particles)
  // ------------------------------------------------------------------
  vec2 morphDir = vec2(cos(uMorphAngle), sin(uMorphAngle));
  float spatialWave = dot(aHomePos.xy, morphDir) * 0.65 + 0.5;
  float localMorph = smoothstep(spatialWave - 0.26, spatialWave + 0.26, uMorphMix * 1.52 - 0.26);
  // Subtle particle softening during dissolution bursts as well
  localMorph = clamp(max(localMorph, dissolveLift * 0.62), 0.0, 1.0);

  if (localMorph > 0.001) {
    vec2 mCurl = curlFlow(aHomePos.xy * 4.5 + phase * 4.2, uTime * 0.95);
    float morphDrift = localMorph * (0.012 + 0.022 * (1.0 - featureLock * 0.55));
    pos.xy += mCurl * morphDrift;
    pos.z += localMorph * sin(phase * 6.283 + uTime * 1.3) * 0.045;
  }

  // ------------------------------------------------------------------
  // 8. CINEMATIC 3D DEPTH, PARALLAX & PERSPECTIVE PROJECTION
  // ------------------------------------------------------------------
  // Subtle autonomous slow sculptural gallery camera drift + responsive pointer parallax
  float autoYaw = sin(uTime * 0.22) * 0.055;
  float autoPitch = cos(uTime * 0.17) * 0.032;
  float yaw = autoYaw + uParallax.x * 0.16;
  float pitch = autoPitch + uParallax.y * 0.12;

  float cy = cos(yaw);
  float sy = sin(yaw);
  float cp = cos(pitch);
  float sp = sin(pitch);

  // Rotate around Y (yaw) then X (pitch)
  vec3 rPos = vec3(
    pos.x * cy + pos.z * sy,
    pos.y,
    -pos.x * sy + pos.z * cy
  );
  vec3 camPos = vec3(
    rPos.x,
    rPos.y * cp - rPos.z * sp,
    rPos.y * sp + rPos.z * cp
  );

  // Apply smooth zoom & pan
  camPos.xy = camPos.xy * uZoom + uPan;

  float camDist = 2.15;
  float persp = camDist / max(0.45, camDist - camPos.z);
  vec2 projPx = camPos.xy * uPortraitScale * persp;

  // ------------------------------------------------------------------
  // 9. LIVING PORTRAIT CHARACTER EVOLUTION (subtle, face-preserving shimmer)
  // ------------------------------------------------------------------
  float shimmerWave = sin(uTime * 1.45 + phase * 31.4159 + aHomePos.x * 11.0 - aHomePos.y * 9.0);
  float glyphShift = 0.0;
  // Lock eyes/lips/eyebrows/high-edge landmarks; gently evolve midtone & ambient glyphs by +/- 1
  if (featureLock < 0.72 && isAmbient < 0.5) {
    float freedom = (1.0 - featureLock) * (1.0 - abs(tone - 0.5) * 0.55);
    if (shimmerWave > 0.74) glyphShift = 1.0 * step(0.35, freedom);
    else if (shimmerWave < -0.74) glyphShift = -1.0 * step(0.35, freedom);
  } else if (isAmbient > 0.5) {
    glyphShift = floor(sin(uTime * 0.7 + phase * 20.0) * 1.5);
  }

  float chosenGlyph = clamp(floor(baseGlyph + glyphShift + 0.5), 0.0, uGlyphCount - 1.0);

  // Quad size calibrated tightly to grid density so portrait forms a seamless luminous tapestry
  float baseQuadPx = uCellWorldSize * uPortraitScale * uZoom * persp * glyphScale * 1.12;
  // Slightly shrink detaching dust & morphing starlight orbs for crisp bokeh feel
  float morphSizeFactor = mix(1.0, 0.72 + 0.35 * tone, localMorph);
  float dissolveSizeFactor = mix(1.0, 0.78, edgeDriftFactor * 0.5 + dissolveLift * 0.4);
  float quadPx = max(1.6, baseQuadPx * morphSizeFactor * dissolveSizeFactor);

  // Subtle glyph rotation during waves/formation/dissolution
  float rotAngle = glyphTilt + (1.0 - formEase) * (phase - 0.5) * 2.4;
  float rc = cos(rotAngle);
  float rs = sin(rotAngle);
  vec2 rotQuad = vec2(
    aQuadPos.x * rc - aQuadPos.y * rs,
    aQuadPos.x * rs + aQuadPos.y * rc
  );

  // Monospace visual aspect: slightly narrower horizontally for crisp typography
  vec2 aspectQuad = vec2(rotQuad.x * 0.88, rotQuad.y * 0.98) * quadPx;
  vec2 finalPx = projPx + aspectQuad;

  // Convert pixel coordinates to NDC [-1, 1]
  vec2 ndc = (finalPx / (uViewport * 0.5));
  gl_Position = vec4(ndc, clamp(-camPos.z * 0.15, -0.95, 0.95), 1.0);

  // 4x4 power-of-two mipmapped atlas UV coordinates with safe inner padding
  float gridCols = uAtlasGrid.x;
  float gridRows = uAtlasGrid.y;
  float col = mod(chosenGlyph, gridCols);
  float row = floor(chosenGlyph / gridCols);
  vec2 insetUv = mix(vec2(0.06), vec2(0.94), vec2(aQuadUv.x, 1.0 - aQuadUv.y));
  vGlyphUv = vec2((col + insetUv.x) / gridCols, (row + insetUv.y) / gridRows);
  vLocalUv = aQuadUv;

  // Dynamic luminance & opacity modulation
  float livingShimmer = 1.0 + sin(uTime * 1.9 + phase * 42.0) * 0.055 * (1.0 - featureLock * 0.5);
  float formAlpha = smoothstep(0.0, 0.25, localFormT);
  float edgeFade = 1.0 - edgeDriftFactor * 0.42;

  vTone = clamp(tone * livingShimmer + waveCrest * 0.07 + edgeEnergy * 0.04, 0.0, 1.15);
  vAlpha = clamp(baseAlpha * formAlpha * edgeFade, 0.0, 1.0);
  vMorph = localMorph;
  vHighlight = clamp(interactiveHighlight + waveCrest * 0.14 + dissolveLift * 0.24, 0.0, 0.75);
  vDepthFade = clamp(0.68 + persp * 0.34, 0.55, 1.18);
}
`;

const FRAGMENT_SHADER_SOURCE = `
precision highp float;

uniform sampler2D uAtlas;

varying vec2 vGlyphUv;
varying vec2 vLocalUv;
varying float vTone;
varying float vAlpha;
varying float vMorph;
varying float vHighlight;
varying float vDepthFade;

void main() {
  // Sample high-DPI monochrome ASCII glyph from procedural atlas
  float glyphAlpha = texture2D(uAtlas, vGlyphUv).a;
  // Smooth optical contrast curve preserving delicate strokes across mipmap levels
  float crispGlyph = smoothstep(0.05, 0.66, glyphAlpha);

  // Procedural luminous stardust particle orb for ASCII <-> Particle transformation
  vec2 centered = (vLocalUv - 0.5) * 2.0;
  float r = length(centered);
  float core = smoothstep(0.58, 0.05, r);
  float halo = exp(-r * r * 3.8) * 0.58;
  float particleMask = clamp(core * 0.92 + halo, 0.0, 1.0);

  float shape = mix(crispGlyph, particleMask, vMorph);
  if (shape < 0.015) discard;

  // Cinematic silver-gelatin monochrome palette:
  // Deep shadows: cool platinum-slate (#9fb0c4)
  // Midtones: luminous silver (#dce3ec)
  // Highlights: pure crisp gallery white (#ffffff)
  float lum = clamp(pow(clamp(vTone, 0.0, 1.0), 0.86) * vDepthFade + vHighlight * 0.32, 0.0, 1.0);

  vec3 coolSilver = vec3(0.74, 0.80, 0.88);
  vec3 warmSilver = vec3(0.93, 0.95, 0.98);
  vec3 pureWhite = vec3(1.0, 1.0, 1.0);

  vec3 color = mix(coolSilver, warmSilver, smoothstep(0.08, 0.62, lum));
  color = mix(color, pureWhite, smoothstep(0.55, 0.98, lum));

  // Subtle crystalline luminance lift during particle morph & interactive ripples
  float brightness = (0.14 + 0.88 * lum) * (1.0 + vHighlight * 0.25 + vMorph * 0.12);
  vec3 finalColor = min(color * brightness, vec3(1.0));

  float alpha = shape * vAlpha * mix(1.0, 0.92, vMorph);
  gl_FragColor = vec4(finalColor * alpha, alpha);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to allocate WebGL shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || "Unknown shader error";
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compile failed: ${info}`);
  }
  return shader;
}

function createProgram(
  gl: WebGLRenderingContext,
  vsSource: string,
  fsSource: string
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) throw new Error("Failed to allocate WebGL program");
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) || "Unknown link error";
    gl.deleteProgram(program);
    throw new Error(`WebGL program link failed: ${info}`);
  }
  return program;
}

export class WebGLAsciiRenderer implements AsciiRenderer {
  public readonly kind: "webgl2" | "webgl1";
  private readonly gl: WebGLRenderingContext;
  private readonly gl2: WebGL2RenderingContext | null;
  private readonly instExt: ANGLE_instanced_arrays | null;
  private readonly program: WebGLProgram;
  private readonly atlas: GlyphAtlasData;
  private readonly atlasTexture: WebGLTexture;

  private readonly quadPosBuffer: WebGLBuffer;
  private readonly quadUvBuffer: WebGLBuffer;
  private homePosBuffer: WebGLBuffer | null = null;
  private scatterPosBuffer: WebGLBuffer | null = null;
  private glyphMetaBuffer: WebGLBuffer | null = null;
  private animMetaBuffer: WebGLBuffer | null = null;
  private flowMetaBuffer: WebGLBuffer | null = null;

  private instanceCount = 0;
  private fieldAspect = 0.7512;
  private cellWorldSize = 1 / 200;
  private width = 1;
  private height = 1;
  private dpr = 1;

  // Cached attribute locations
  private readonly aQuadPos: number;
  private readonly aQuadUv: number;
  private readonly aHomePos: number;
  private readonly aScatterPos: number;
  private readonly aGlyphMeta: number;
  private readonly aAnimMeta: number;
  private readonly aFlowMeta: number;

  // Cached uniform locations
  private readonly uniforms: Record<string, WebGLUniformLocation | null>;
  private readonly rippleFlat = new Float32Array(MAX_RIPPLES * 4);
  private readonly dragPosFlat = new Float32Array(MAX_DRAG_POINTS * 4);
  private readonly dragVelFlat = new Float32Array(MAX_DRAG_POINTS * 2);

  constructor(canvas: HTMLCanvasElement) {
    const contextAttrs: WebGLContextAttributes = {
      alpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    };

    const gl2 = canvas.getContext("webgl2", contextAttrs) as WebGL2RenderingContext | null;
    if (gl2) {
      this.kind = "webgl2";
      this.gl = gl2;
      this.gl2 = gl2;
      this.instExt = null;
    } else {
      const gl1 = (canvas.getContext("webgl", contextAttrs) ||
        canvas.getContext("experimental-webgl", contextAttrs)) as WebGLRenderingContext | null;
      if (!gl1) {
        throw new Error("WebGL is not available");
      }
      const ext = gl1.getExtension("ANGLE_instanced_arrays");
      if (!ext) {
        throw new Error("ANGLE_instanced_arrays is not supported");
      }
      this.kind = "webgl1";
      this.gl = gl1;
      this.gl2 = null;
      this.instExt = ext;
    }

    const gl = this.gl;
    this.program = createProgram(gl, VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE);
    gl.useProgram(this.program);

    // Build crisp procedural monospace glyph atlas
    this.atlas = createGlyphAtlas(256);
    const tex = gl.createTexture();
    if (!tex) throw new Error("Failed to allocate WebGL texture");
    this.atlasTexture = tex;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.atlas.canvas
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // Unit quad (two triangles, 6 vertices)
    const quadPositions = new Float32Array([
      -0.5, -0.5,
       0.5, -0.5,
      -0.5,  0.5,
      -0.5,  0.5,
       0.5, -0.5,
       0.5,  0.5,
    ]);
    const quadUvs = new Float32Array([
      0, 0,
      1, 0,
      0, 1,
      0, 1,
      1, 0,
      1, 1,
    ]);

    this.quadPosBuffer = this.createBuffer(quadPositions);
    this.quadUvBuffer = this.createBuffer(quadUvs);

    // Lookup attributes
    this.aQuadPos = gl.getAttribLocation(this.program, "aQuadPos");
    this.aQuadUv = gl.getAttribLocation(this.program, "aQuadUv");
    this.aHomePos = gl.getAttribLocation(this.program, "aHomePos");
    this.aScatterPos = gl.getAttribLocation(this.program, "aScatterPos");
    this.aGlyphMeta = gl.getAttribLocation(this.program, "aGlyphMeta");
    this.aAnimMeta = gl.getAttribLocation(this.program, "aAnimMeta");
    this.aFlowMeta = gl.getAttribLocation(this.program, "aFlowMeta");

    // Lookup uniforms
    const uNames = [
      "uAtlas",
      "uTime",
      "uFormation",
      "uMorphMix",
      "uMorphAngle",
      "uGlyphCount",
      "uAtlasGrid",
      "uAspect",
      "uCellWorldSize",
      "uViewport",
      "uPortraitScale",
      "uParallax",
      "uZoom",
      "uPan",
      "uPointer",
      "uPointerVel",
      "uPointerActive",
      "uPointerDown",
      "uRipples",
      "uDragPos",
      "uDragVel",
      "uDissolve",
    ];
    this.uniforms = {};
    for (const name of uNames) {
      this.uniforms[name] = gl.getUniformLocation(this.program, name);
    }

    // Pure black gallery background with clean premultiplied alpha blending
    gl.clearColor(0.0, 0.0, 0.0, 1.0);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private createBuffer(data: Float32Array): WebGLBuffer {
    const gl = this.gl;
    const buf = gl.createBuffer();
    if (!buf) throw new Error("Failed to allocate WebGL buffer");
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return buf;
  }

  private vertexAttribDivisor(loc: number, divisor: number): void {
    if (loc < 0) return;
    if (this.gl2) {
      this.gl2.vertexAttribDivisor(loc, divisor);
    } else if (this.instExt) {
      this.instExt.vertexAttribDivisorANGLE(loc, divisor);
    }
  }

  public setField(field: PortraitGlyphField): void {
    const gl = this.gl;
    if (this.homePosBuffer) gl.deleteBuffer(this.homePosBuffer);
    if (this.scatterPosBuffer) gl.deleteBuffer(this.scatterPosBuffer);
    if (this.glyphMetaBuffer) gl.deleteBuffer(this.glyphMetaBuffer);
    if (this.animMetaBuffer) gl.deleteBuffer(this.animMetaBuffer);
    if (this.flowMetaBuffer) gl.deleteBuffer(this.flowMetaBuffer);

    this.homePosBuffer = this.createBuffer(field.homePos);
    this.scatterPosBuffer = this.createBuffer(field.scatterPos);
    this.glyphMetaBuffer = this.createBuffer(field.glyphMeta);
    this.animMetaBuffer = this.createBuffer(field.animMeta);
    this.flowMetaBuffer = this.createBuffer(field.flowMeta);

    this.instanceCount = field.count;
    this.fieldAspect = field.aspect;
    this.cellWorldSize = 1.0 / field.rows;
  }

  public resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, Math.round(width * dpr));
    this.height = Math.max(1, Math.round(height * dpr));
    this.dpr = dpr;
    const canvas = this.gl.canvas as HTMLCanvasElement;
    if (canvas.width !== this.width || canvas.height !== this.height) {
      canvas.width = this.width;
      canvas.height = this.height;
    }
    this.gl.viewport(0, 0, this.width, this.height);
  }

  private bindAttributes(): void {
    const gl = this.gl;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadPosBuffer);
    gl.enableVertexAttribArray(this.aQuadPos);
    gl.vertexAttribPointer(this.aQuadPos, 2, gl.FLOAT, false, 0, 0);
    this.vertexAttribDivisor(this.aQuadPos, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadUvBuffer);
    gl.enableVertexAttribArray(this.aQuadUv);
    gl.vertexAttribPointer(this.aQuadUv, 2, gl.FLOAT, false, 0, 0);
    this.vertexAttribDivisor(this.aQuadUv, 0);

    const bindInstanced = (loc: number, buf: WebGLBuffer | null, size: number) => {
      if (loc < 0 || !buf) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      this.vertexAttribDivisor(loc, 1);
    };

    bindInstanced(this.aHomePos, this.homePosBuffer, 3);
    bindInstanced(this.aScatterPos, this.scatterPosBuffer, 3);
    bindInstanced(this.aGlyphMeta, this.glyphMetaBuffer, 4);
    bindInstanced(this.aAnimMeta, this.animMetaBuffer, 4);
    bindInstanced(this.aFlowMeta, this.flowMetaBuffer, 4);
  }

  public render(state: EngineUniformState): void {
    if (this.instanceCount === 0) return;

    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
    gl.uniform1i(this.uniforms.uAtlas, 0);

    // Responsive gallery portrait framing: generous presence with pure black margins
    const isPortraitViewport = this.height > this.width;
    const widthFill = isPortraitViewport ? 0.94 : 0.86;
    const heightFill = isPortraitViewport ? 0.84 : 0.88;
    const portraitScale = Math.min(
      (this.width * widthFill) / this.fieldAspect,
      this.height * heightFill
    );

    gl.uniform1f(this.uniforms.uTime, state.time);
    gl.uniform1f(this.uniforms.uFormation, state.formationProgress);
    gl.uniform1f(this.uniforms.uMorphMix, state.morphMix);
    gl.uniform1f(this.uniforms.uMorphAngle, state.morphWaveAngle);
    gl.uniform1f(this.uniforms.uGlyphCount, this.atlas.glyphCount);
    gl.uniform2f(this.uniforms.uAtlasGrid, this.atlas.gridCols, this.atlas.gridRows);
    gl.uniform1f(this.uniforms.uAspect, this.fieldAspect);
    gl.uniform1f(this.uniforms.uCellWorldSize, this.cellWorldSize);
    gl.uniform2f(this.uniforms.uViewport, this.width, this.height);
    gl.uniform1f(this.uniforms.uPortraitScale, portraitScale);
    gl.uniform2f(this.uniforms.uParallax, state.parallaxX, state.parallaxY);
    gl.uniform1f(this.uniforms.uZoom, state.zoom);
    gl.uniform2f(this.uniforms.uPan, state.panX, state.panY);

    gl.uniform2f(this.uniforms.uPointer, state.pointerX, state.pointerY);
    gl.uniform2f(this.uniforms.uPointerVel, state.pointerVx, state.pointerVy);
    gl.uniform1f(this.uniforms.uPointerActive, state.pointerActive);
    gl.uniform1f(this.uniforms.uPointerDown, state.pointerDown);

    // Pack ripples
    this.rippleFlat.fill(0);
    for (let i = 0; i < MAX_RIPPLES && i < state.ripples.length; i++) {
      const r = state.ripples[i];
      const age = state.time - r.startTime;
      const o = i * 4;
      this.rippleFlat[o] = r.x;
      this.rippleFlat[o + 1] = r.y;
      this.rippleFlat[o + 2] = age;
      this.rippleFlat[o + 3] = age >= 0 && age < 2.6 ? r.strength : 0;
    }
    gl.uniform4fv(this.uniforms.uRipples, this.rippleFlat);

    // Pack drag dispersion trail
    this.dragPosFlat.fill(0);
    this.dragVelFlat.fill(0);
    for (let i = 0; i < MAX_DRAG_POINTS && i < state.dragTrail.length; i++) {
      const d = state.dragTrail[i];
      const age = state.time - d.time;
      const o4 = i * 4;
      const o2 = i * 2;
      this.dragPosFlat[o4] = d.x;
      this.dragPosFlat[o4 + 1] = d.y;
      this.dragPosFlat[o4 + 2] = age;
      this.dragPosFlat[o4 + 3] = age >= 0 && age < 2.4 ? d.strength : 0;
      this.dragVelFlat[o2] = d.vx;
      this.dragVelFlat[o2 + 1] = d.vy;
    }
    gl.uniform4fv(this.uniforms.uDragPos, this.dragPosFlat);
    gl.uniform2fv(this.uniforms.uDragVel, this.dragVelFlat);

    // Pack click/tap dissolution burst
    const dissolveAge = state.dissolve.active
      ? state.time - state.dissolve.startTime
      : 0;
    gl.uniform4f(
      this.uniforms.uDissolve,
      state.dissolve.x,
      state.dissolve.y,
      dissolveAge,
      state.dissolve.active ? 1.0 : 0.0
    );

    this.bindAttributes();

    if (this.gl2) {
      this.gl2.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.instanceCount);
    } else if (this.instExt) {
      this.instExt.drawArraysInstancedANGLE(gl.TRIANGLES, 0, 6, this.instanceCount);
    }
  }

  public dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.quadPosBuffer);
    gl.deleteBuffer(this.quadUvBuffer);
    if (this.homePosBuffer) gl.deleteBuffer(this.homePosBuffer);
    if (this.scatterPosBuffer) gl.deleteBuffer(this.scatterPosBuffer);
    if (this.glyphMetaBuffer) gl.deleteBuffer(this.glyphMetaBuffer);
    if (this.animMetaBuffer) gl.deleteBuffer(this.animMetaBuffer);
    if (this.flowMetaBuffer) gl.deleteBuffer(this.flowMetaBuffer);
    gl.deleteTexture(this.atlasTexture);
    gl.deleteProgram(this.program);
  }
}
