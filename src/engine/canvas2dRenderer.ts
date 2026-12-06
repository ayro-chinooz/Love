import { ASCII_RAMP } from "./glyphAtlas";
import type { AsciiRenderer, EngineUniformState, PortraitGlyphField } from "./types";

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function easeOutQuint(x: number): number {
  const inv = 1 - clamp(x, 0, 1);
  return 1 - inv * inv * inv * inv * inv;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Full-featured Canvas 2D fallback renderer implementing formation, breathing,
 * traveling waves, edge dissolution, click dissolution/reformation, 3D parallax,
 * pointer gravity/ripples/drag dispersion, and ASCII-to-particle morphing.
 */
export class Canvas2DAsciiRenderer implements AsciiRenderer {
  public readonly kind = "canvas2d" as const;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private field: PortraitGlyphField | null = null;
  private width = 1;
  private height = 1;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D context is unavailable");
    this.ctx = ctx;
  }

  public setField(field: PortraitGlyphField): void {
    this.field = field;
  }

  public resize(width: number, height: number, dpr: number): void {
    this.dpr = Math.min(dpr, 2);
    this.width = Math.max(1, Math.round(width * this.dpr));
    this.height = Math.max(1, Math.round(height * this.dpr));
    if (this.canvas.width !== this.width || this.canvas.height !== this.height) {
      this.canvas.width = this.width;
      this.canvas.height = this.height;
    }
  }

  public render(state: EngineUniformState): void {
    const field = this.field;
    const ctx = this.ctx;

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, this.width, this.height);
    if (!field || field.count === 0) return;

    const isPortraitViewport = this.height > this.width;
    const portraitScale = Math.min(
      (this.width * (isPortraitViewport ? 0.94 : 0.86)) / field.aspect,
      this.height * (isPortraitViewport ? 0.84 : 0.88)
    );

    const halfW = this.width * 0.5;
    const halfH = this.height * 0.5;
    const cellWorld = 1 / field.rows;
    const baseFontPx = Math.max(4, Math.round(cellWorld * portraitScale * state.zoom * 1.18));

    ctx.font = `600 ${baseFontPx}px "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const yaw = Math.sin(state.time * 0.22) * 0.055 + state.parallaxX * 0.16;
    const pitch = Math.cos(state.time * 0.17) * 0.032 + state.parallaxY * 0.12;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const morphDirX = Math.cos(state.morphWaveAngle);
    const morphDirY = Math.sin(state.morphWaveAngle);
    const camDist = 2.15;
    const rampLen = ASCII_RAMP.length;

    const { homePos, scatterPos, glyphMeta, animMeta, flowMeta, count } = field;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const i4 = i * 4;

      const hx = homePos[i3];
      const hy = homePos[i3 + 1];
      const hz = homePos[i3 + 2];

      const tone = glyphMeta[i4];
      const baseGlyph = glyphMeta[i4 + 1];
      const baseAlpha = glyphMeta[i4 + 3];

      const edgeWeight = animMeta[i4];
      const featureLock = animMeta[i4 + 1];
      const phase = animMeta[i4 + 2];
      const isAmbient = animMeta[i4 + 3];

      const outX = flowMeta[i4];
      const outY = flowMeta[i4 + 1];
      const formDelay = flowMeta[i4 + 2];

      const localForm = clamp((state.formationProgress - formDelay * 0.34) / 0.66, 0, 1);
      const formEase = easeOutQuint(localForm);

      let px = scatterPos[i3] + (hx - scatterPos[i3]) * formEase;
      let py = scatterPos[i3 + 1] + (hy - scatterPos[i3 + 1]) * formEase;
      let pz = scatterPos[i3 + 2] + (hz - scatterPos[i3 + 2]) * formEase;

      // Breathing
      const breath = Math.sin(state.time * 0.78 - hy * 1.15);
      const bScale = 1 + breath * 0.0115 * (1 - isAmbient * 0.5);
      px *= bScale;
      py *= bScale;
      pz += breath * 0.015;

      // Organic waves
      const wave1 = Math.sin(hx * 7.2 + hy * 4.8 - state.time * 1.25);
      const wave2 = Math.cos(hy * 9.5 - hx * 3.4 - state.time * 0.88 + 1.1);
      const waveAmp = 0.005 * (1 - featureLock * 0.42);
      px += wave1 * waveAmp;
      py += wave2 * waveAmp * 0.7;

      // Edge dissolution
      let edgeFade = 1;
      if (edgeWeight > 0.08) {
        const detach = smoothstep(
          0.28,
          1,
          Math.sin(state.time * 0.62 + phase * 6.283 + hy * 3.4)
        ) * edgeWeight;
        px += outX * detach * 0.045;
        py += outY * detach * 0.045;
        edgeFade = 1 - detach * 0.42;
      }

      // Click dissolution burst
      let dissolveLift = 0;
      if (state.dissolve.active) {
        const age = state.time - state.dissolve.startTime;
        const dx = hx - state.dissolve.x;
        const dy = hy - state.dissolve.y;
        const dist = Math.hypot(dx, dy);
        const localAge = age - (dist * 0.58 + phase * 0.24);
        if (localAge > 0 && localAge < 4.1) {
          const outP = easeOutQuint(clamp(localAge / 1.15, 0, 1));
          const inP = 1 - smoothstep(1.55, 3.8, localAge);
          dissolveLift = outP * inP;
          const invD = 1 / Math.max(dist, 0.002);
          px += dx * invD * dissolveLift * (0.14 + 0.2 * phase);
          py += dy * invD * dissolveLift * (0.14 + 0.2 * phase);
          pz += dissolveLift * 0.24 * (phase - 0.3);
        }
      }

      // Pointer gravity & hover
      if (state.pointerActive > 0.01) {
        const dx = hx - state.pointerX;
        const dy = hy - state.pointerY;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.18) {
          const f = 1 - dist / 0.18;
          const sf = f * f * (3 - 2 * f) * state.pointerActive;
          const invD = 1 / Math.max(dist, 0.002);
          px += dx * invD * sf * 0.014 + state.pointerVx * sf * 0.05;
          py += dy * invD * sf * 0.014 + state.pointerVy * sf * 0.05;
          pz += sf * 0.05;
        }
      }

      // Ripples
      for (let r = 0; r < state.ripples.length; r++) {
        const rip = state.ripples[r];
        const age = state.time - rip.startTime;
        if (age < 0 || age > 2.5) continue;
        const dx = hx - rip.x;
        const dy = hy - rip.y;
        const dist = Math.hypot(dx, dy);
        const delta = dist - age * 0.52;
        const env = Math.exp(-(delta * delta) / 0.0064) * Math.exp(-age * 1.45) * rip.strength;
        if (env > 0.01) {
          const invD = 1 / Math.max(dist, 0.002);
          const w = Math.sin(delta * 36 - age * 6) * env * 0.025;
          px += dx * invD * w;
          py += dy * invD * w;
        }
      }

      // Drag dispersion
      for (let d = 0; d < state.dragTrail.length; d++) {
        const dp = state.dragTrail[d];
        const age = state.time - dp.time;
        if (age < 0 || age > 2.2) continue;
        const dx = hx - dp.x;
        const dy = hy - dp.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.14) {
          const f = 1 - dist / 0.14;
          const spring = Math.exp(-age * 2.15) * Math.cos(age * 4.4);
          const invD = 1 / Math.max(dist, 0.002);
          px += (dx * invD * 0.04 + dp.vx * 0.2) * f * f * dp.strength * spring;
          py += (dy * invD * 0.04 + dp.vy * 0.2) * f * f * dp.strength * spring;
        }
      }

      // 3D parallax & perspective projection
      const rx = px * cy + pz * sy;
      const rz1 = -px * sy + pz * cy;
      const ry = py * cp - rz1 * sp;
      const rz = py * sp + rz1 * cp;

      const zx = rx * state.zoom + state.panX;
      const zy = ry * state.zoom + state.panY;
      const persp = camDist / Math.max(0.45, camDist - rz);

      const sx = halfW + zx * portraitScale * persp;
      const syPx = halfH - zy * portraitScale * persp;

      if (sx < -20 || sx > this.width + 20 || syPx < -20 || syPx > this.height + 20) continue;

      const lum = clamp(Math.pow(clamp(tone, 0, 1), 0.86) * (0.7 + persp * 0.32), 0, 1);
      const alpha = clamp(baseAlpha * smoothstep(0, 0.25, localForm) * edgeFade, 0, 1);
      if (alpha < 0.03) continue;

      const rCh = Math.round(clamp(185 + lum * 70, 0, 255));
      const gCh = Math.round(clamp(198 + lum * 57, 0, 255));
      const bCh = Math.round(clamp(215 + lum * 40, 0, 255));
      ctx.fillStyle = `rgba(${rCh},${gCh},${bCh},${(alpha * (0.22 + 0.78 * lum)).toFixed(3)})`;

      const spatialWave = (hx * morphDirX + hy * morphDirY) * 0.65 + 0.5;
      const localMorph = clamp(
        Math.max(
          smoothstep(spatialWave - 0.26, spatialWave + 0.26, state.morphMix * 1.52 - 0.26),
          dissolveLift * 0.6
        ),
        0,
        1
      );

      if (localMorph > 0.55) {
        const radius = Math.max(1, baseFontPx * 0.26 * (0.65 + lum * 0.6));
        ctx.beginPath();
        ctx.arc(sx, syPx, radius, 0, Math.PI * 2);
        ctx.fill();
      } else {
        let gIdx = Math.round(baseGlyph);
        if (featureLock < 0.72 && isAmbient < 0.5) {
          const sh = Math.sin(state.time * 1.45 + phase * 31.4 + hx * 11 - hy * 9);
          if (sh > 0.78) gIdx = Math.min(rampLen - 1, gIdx + 1);
          else if (sh < -0.78) gIdx = Math.max(0, gIdx - 1);
        }
        ctx.fillText(ASCII_RAMP[clamp(gIdx, 0, rampLen - 1)], sx, syPx);
      }
    }
  }

  public dispose(): void {
    this.field = null;
  }
}
