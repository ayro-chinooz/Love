import { Canvas2DAsciiRenderer } from "./canvas2dRenderer";
import { analyzePortraitImage, loadPortraitImage } from "./portraitAnalyzer";
import type {
  AsciiRenderer,
  DragTrailPoint,
  EngineUniformState,
  QualityTier,
  RippleImpulse,
} from "./types";
import { WebGLAsciiRenderer } from "./webglRenderer";

const QUALITY_TIERS: Record<QualityTier["name"], QualityTier> = {
  ultra: { name: "ultra", cols: 120, rows: 160, ambientCount: 380, maxDpr: 2.0 },
  high: { name: "high", cols: 112, rows: 150, ambientCount: 320, maxDpr: 2.0 },
  medium: { name: "medium", cols: 102, rows: 136, ambientCount: 240, maxDpr: 1.75 },
  mobile: { name: "mobile", cols: 86, rows: 115, ambientCount: 180, maxDpr: 1.5 },
};

const TIER_ORDER: QualityTier["name"][] = ["ultra", "high", "medium", "mobile"];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function selectInitialTier(): QualityTier["name"] {
  const isTouch =
    typeof window !== "undefined" &&
    ("ontouchstart" in window || navigator.maxTouchPoints > 0);
  const narrow = typeof window !== "undefined" && Math.min(window.innerWidth, window.innerHeight) < 768;
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;

  if (narrow && isTouch) return "mobile";
  if (narrow || cores <= 4) return "medium";
  if (cores >= 8) return "ultra";
  return "high";
}

export class LivingAsciiController {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: AsciiRenderer;
  private portraitImg: HTMLImageElement | null = null;
  private currentTier: QualityTier["name"];
  private fieldAspect = 0.7512;

  private rafId: number | null = null;
  private destroyed = false;
  private startPerf = 0;
  private lastFramePerf = 0;

  // Adaptive FPS telemetry
  private fpsSamples: number[] = [];
  private lastQualityCheck = 0;

  // Interactive pointer / multi-touch / pinch state
  private activePointers = new Map<number, { x: number; y: number }>();
  private primaryPointerId: number | null = null;
  private pointerDownPos = { x: 0, y: 0, time: 0 };
  private isDragging = false;
  private pinchInitialDist = 0;
  private pinchInitialZoom = 1;
  private pinchMidStart = { x: 0, y: 0 };
  private panAtPinchStart = { x: 0, y: 0 };

  // Smooth target values
  private targetPointerX = 0;
  private targetPointerY = 0;
  private targetPointerActive = 0;
  private targetParallaxX = 0;
  private targetParallaxY = 0;
  private targetZoom = 1;
  private targetPanX = 0;
  private targetPanY = 0;
  private lastDragEmitTime = 0;

  // Manual vs autonomous ASCII <-> Particle transformation
  private manualMorphOverride: number | null = null;
  private manualMorphTarget = 0;

  private readonly state: EngineUniformState = {
    time: 0,
    formationProgress: 0,
    morphMix: 0,
    morphWaveAngle: 0.65,
    pointerX: 0,
    pointerY: 0,
    pointerVx: 0,
    pointerVy: 0,
    pointerActive: 0,
    pointerDown: 0,
    parallaxX: 0,
    parallaxY: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    viewportWidth: 1,
    viewportHeight: 1,
    dpr: 1,
    ripples: [],
    dragTrail: [],
    dissolve: { x: 0, y: 0, startTime: -10, active: false },
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.currentTier = selectInitialTier();

    // Prefer GPU-accelerated WebGL2/WebGL1; seamlessly fall back to Canvas 2D
    let renderer: AsciiRenderer;
    try {
      renderer = new WebGLAsciiRenderer(canvas);
    } catch {
      renderer = new Canvas2DAsciiRenderer(canvas);
      // Canvas 2D draws smoothly at slightly lighter density
      if (this.currentTier === "ultra") this.currentTier = "medium";
    }
    this.renderer = renderer;

    this.bindEvents();
    this.handleResize();
  }

  public async start(portraitUrl: string): Promise<void> {
    // Wait briefly for JetBrains Mono to load so the glyph atlas uses exact typography
    if (typeof document !== "undefined" && document.fonts?.ready) {
      await Promise.race([
        document.fonts.ready,
        new Promise((resolve) => setTimeout(resolve, 600)),
      ]);
    }

    const img = await loadPortraitImage(portraitUrl);
    if (this.destroyed) return;

    this.portraitImg = img;
    this.rebuildField(this.currentTier);

    this.startPerf = performance.now();
    this.lastFramePerf = this.startPerf;
    this.lastQualityCheck = this.startPerf;
    this.loop(this.startPerf);
  }

  private rebuildField(tierName: QualityTier["name"]): void {
    if (!this.portraitImg) return;
    this.currentTier = tierName;
    const tier = QUALITY_TIERS[tierName];
    const field = analyzePortraitImage(this.portraitImg, tier);
    this.fieldAspect = field.aspect;
    this.renderer.setField(field);
    this.handleResize();
  }

  /** Converts client viewport coordinates into normalized portrait space */
  private clientToPortrait(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const isPortraitViewport = h > w;
    const portraitScale = Math.min(
      (w * (isPortraitViewport ? 0.94 : 0.86)) / this.fieldAspect,
      h * (isPortraitViewport ? 0.84 : 0.88)
    );

    const dx = clientX - rect.left - w * 0.5;
    const dy = h * 0.5 - (clientY - rect.top);

    const worldX = (dx / portraitScale - this.state.panX) / this.state.zoom;
    const worldY = (dy / portraitScale - this.state.panY) / this.state.zoom;
    return { x: worldX, y: worldY };
  }

  private pushRipple(x: number, y: number, strength = 1.0): void {
    const ripple: RippleImpulse = {
      x,
      y,
      startTime: this.state.time,
      strength,
    };
    this.state.ripples.unshift(ripple);
    if (this.state.ripples.length > 6) {
      this.state.ripples.length = 6;
    }
  }

  private pushDragPoint(x: number, y: number, vx: number, vy: number, strength = 1.0): void {
    const point: DragTrailPoint = {
      x,
      y,
      vx: clamp(vx, -0.8, 0.8),
      vy: clamp(vy, -0.8, 0.8),
      time: this.state.time,
      strength,
    };
    this.state.dragTrail.unshift(point);
    if (this.state.dragTrail.length > 8) {
      this.state.dragTrail.length = 8;
    }
  }

  public triggerDissolution(originX = 0, originY = 0): void {
    this.state.dissolve = {
      x: originX,
      y: originY,
      startTime: this.state.time,
      active: true,
    };
    this.pushRipple(originX, originY, 1.15);
  }

  public toggleFullscreen(): void {
    if (typeof document === "undefined") return;
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  public toggleMorph(): void {
    if (this.manualMorphOverride === null) {
      this.manualMorphTarget = this.state.morphMix > 0.5 ? 0 : 1;
      this.manualMorphOverride = this.state.time;
    } else {
      this.manualMorphTarget = this.manualMorphTarget > 0.5 ? 0 : 1;
      this.manualMorphOverride = this.state.time;
    }
  }

  private handleResize = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const maxDpr = QUALITY_TIERS[this.currentTier].maxDpr;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    this.state.viewportWidth = width;
    this.state.viewportHeight = height;
    this.state.dpr = dpr;
    this.renderer.resize(width, height, dpr);
  };

  private handlePointerDown = (e: PointerEvent): void => {
    this.canvas.setPointerCapture?.(e.pointerId);
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.activePointers.size === 2) {
      // Begin mobile pinch-to-zoom gesture
      const pts = Array.from(this.activePointers.values());
      this.pinchInitialDist = Math.max(
        10,
        Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
      );
      this.pinchInitialZoom = this.targetZoom;
      this.pinchMidStart = {
        x: (pts[0].x + pts[1].x) * 0.5,
        y: (pts[0].y + pts[1].y) * 0.5,
      };
      this.panAtPinchStart = { x: this.targetPanX, y: this.targetPanY };
      this.isDragging = false;
      this.state.pointerDown = 0;
      return;
    }

    if (this.activePointers.size === 1) {
      this.primaryPointerId = e.pointerId;
      this.pointerDownPos = { x: e.clientX, y: e.clientY, time: performance.now() };
      this.isDragging = false;
      this.state.pointerDown = 1;

      const pt = this.clientToPortrait(e.clientX, e.clientY);
      this.targetPointerX = pt.x;
      this.targetPointerY = pt.y;
      this.targetPointerActive = 1;

      // Touching/pressing immediately sends a tactile expanding ripple
      this.pushRipple(pt.x, pt.y, e.pointerType === "touch" ? 1.15 : 0.9);
    }
  };

  private handlePointerMove = (e: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    const normX = clamp(((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, -1, 1);
    const normY = clamp(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1, -1, 1);

    if (this.activePointers.has(e.pointerId)) {
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Two-finger pinch-to-zoom + pan
    if (this.activePointers.size >= 2) {
      const pts = Array.from(this.activePointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const ratio = dist / Math.max(10, this.pinchInitialDist);
      this.targetZoom = clamp(this.pinchInitialZoom * ratio, 0.72, 2.65);

      const midX = (pts[0].x + pts[1].x) * 0.5;
      const midY = (pts[0].y + pts[1].y) * 0.5;
      const scaleDenom = Math.max(1, Math.min(rect.width, rect.height));
      const panLimit = Math.max(0, (this.targetZoom - 0.95) * 0.48);
      this.targetPanX = clamp(
        this.panAtPinchStart.x + (midX - this.pinchMidStart.x) / scaleDenom,
        -panLimit,
        panLimit
      );
      this.targetPanY = clamp(
        this.panAtPinchStart.y - (midY - this.pinchMidStart.y) / scaleDenom,
        -panLimit,
        panLimit
      );
      return;
    }

    // Update smooth cursor gravity & parallax
    this.targetParallaxX = normX;
    this.targetParallaxY = -normY;

    const pt = this.clientToPortrait(e.clientX, e.clientY);
    const prevX = this.targetPointerX;
    const prevY = this.targetPointerY;
    this.targetPointerX = pt.x;
    this.targetPointerY = pt.y;
    this.targetPointerActive = 1;

    // Drag dispersion physics when pointer is held and moved
    if (this.primaryPointerId === e.pointerId && this.state.pointerDown > 0.5) {
      const travel = Math.hypot(
        e.clientX - this.pointerDownPos.x,
        e.clientY - this.pointerDownPos.y
      );
      if (travel > 9) {
        this.isDragging = true;
      }
      if (this.isDragging && this.state.time - this.lastDragEmitTime > 0.032) {
        this.lastDragEmitTime = this.state.time;
        const vx = (pt.x - prevX) * 6.5;
        const vy = (pt.y - prevY) * 6.5;
        this.pushDragPoint(pt.x, pt.y, vx, vy, 1.0);
      }
    }
  };

  private handlePointerUp = (e: PointerEvent): void => {
    const wasPrimary = this.primaryPointerId === e.pointerId;
    const wasSingle = this.activePointers.size === 1;
    this.activePointers.delete(e.pointerId);

    if (wasPrimary) {
      const elapsed = performance.now() - this.pointerDownPos.time;
      const travel = Math.hypot(
        e.clientX - this.pointerDownPos.x,
        e.clientY - this.pointerDownPos.y
      );

      // Clean click or tap triggers the cinematic dissolution & reformation sequence
      if (wasSingle && !this.isDragging && travel < 14 && elapsed < 420) {
        const pt = this.clientToPortrait(e.clientX, e.clientY);
        this.triggerDissolution(pt.x, pt.y);
      }

      this.primaryPointerId = null;
      this.state.pointerDown = 0;
      this.isDragging = false;
    }

    if (e.pointerType === "touch" && this.activePointers.size === 0) {
      this.targetPointerActive = 0;
    }

    // Smoothly re-center pan if zoomed back near 1x
    if (this.targetZoom <= 1.05) {
      this.targetPanX = 0;
      this.targetPanY = 0;
    }
  };

  private handlePointerLeave = (): void => {
    if (this.activePointers.size === 0) {
      this.targetPointerActive = 0;
      this.targetParallaxX = 0;
      this.targetParallaxY = 0;
    }
  };

  private handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0011);
    this.targetZoom = clamp(this.targetZoom * factor, 0.72, 2.65);
    if (this.targetZoom <= 1.05) {
      this.targetPanX = 0;
      this.targetPanY = 0;
    }
  };

  private handleDoubleClick = (): void => {
    this.toggleFullscreen();
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "f" || e.key === "F") {
      this.toggleFullscreen();
    } else if (e.code === "Space") {
      e.preventDefault();
      this.triggerDissolution(0, 0);
    } else if (e.key === "m" || e.key === "M") {
      this.toggleMorph();
    } else if (e.key === "r" || e.key === "R") {
      // Replay initial cosmic formation sequence
      this.startPerf = performance.now();
      this.state.formationProgress = 0;
      this.targetZoom = 1;
      this.targetPanX = 0;
      this.targetPanY = 0;
    }
  };

  private handleDeviceOrientation = (e: DeviceOrientationEvent): void => {
    if (e.gamma === null || e.beta === null) return;
    if (this.activePointers.size > 0) return;
    this.targetParallaxX = clamp(e.gamma / 38, -1, 1) * 0.75;
    this.targetParallaxY = clamp((e.beta - 45) / 38, -1, 1) * 0.65;
  };

  private bindEvents(): void {
    window.addEventListener("resize", this.handleResize, { passive: true });
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("deviceorientation", this.handleDeviceOrientation, {
      passive: true,
    });

    this.canvas.addEventListener("pointerdown", this.handlePointerDown);
    this.canvas.addEventListener("pointermove", this.handlePointerMove);
    this.canvas.addEventListener("pointerup", this.handlePointerUp);
    this.canvas.addEventListener("pointercancel", this.handlePointerUp);
    this.canvas.addEventListener("pointerleave", this.handlePointerLeave);
    this.canvas.addEventListener("wheel", this.handleWheel, { passive: false });
    this.canvas.addEventListener("dblclick", this.handleDoubleClick);
  }

  private unbindEvents(): void {
    window.removeEventListener("resize", this.handleResize);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("deviceorientation", this.handleDeviceOrientation);

    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.canvas.removeEventListener("pointermove", this.handlePointerMove);
    this.canvas.removeEventListener("pointerup", this.handlePointerUp);
    this.canvas.removeEventListener("pointercancel", this.handlePointerUp);
    this.canvas.removeEventListener("pointerleave", this.handlePointerLeave);
    this.canvas.removeEventListener("wheel", this.handleWheel);
    this.canvas.removeEventListener("dblclick", this.handleDoubleClick);
  }

  private updateAdaptiveQuality(dtMs: number, now: number): void {
    if (dtMs <= 0 || dtMs > 250) return;
    this.fpsSamples.push(1000 / dtMs);
    if (this.fpsSamples.length > 90) this.fpsSamples.shift();

    // Check every 3.5 seconds after initial formation settles
    if (now - this.lastQualityCheck < 3500 || this.fpsSamples.length < 45) return;
    this.lastQualityCheck = now;

    let sum = 0;
    for (let i = 0; i < this.fpsSamples.length; i++) sum += this.fpsSamples[i];
    const avgFps = sum / this.fpsSamples.length;

    const currentIdx = TIER_ORDER.indexOf(this.currentTier);
    // Step down gracefully if FPS dips sustainably below 34 FPS
    if (avgFps < 34 && currentIdx < TIER_ORDER.length - 1) {
      this.fpsSamples.length = 0;
      this.rebuildField(TIER_ORDER[currentIdx + 1]);
    }
  }

  private loop = (now: number): void => {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const dtMs = Math.min(50, Math.max(1, now - this.lastFramePerf));
    const dt = dtMs / 1000;
    this.lastFramePerf = now;

    const elapsed = (now - this.startPerf) / 1000;
    this.state.time = elapsed;

    // 1. Formation progression (~3.4s organic assembly from cosmic scatter into portrait)
    this.state.formationProgress = clamp(elapsed / 3.4, 0, 1);

    // 2. Seamless autonomous ASCII <-> Abstract Particle metamorphosis cycle:
    //    Spends ~21s in crisp Living ASCII, then glides through a 7s ethereal particle wave and returns.
    if (this.manualMorphOverride !== null) {
      const k = 1 - Math.exp(-dt * 2.2);
      this.state.morphMix += (this.manualMorphTarget - this.state.morphMix) * k;
      // Release manual override smoothly after 18s of idle so autonomous living choreography resumes
      if (elapsed - this.manualMorphOverride > 18) {
        this.manualMorphOverride = null;
      }
    } else if (elapsed > 6.5) {
      const cycleLen = 28.0;
      const phase = (elapsed - 6.5) % cycleLen;
      let targetMorph = 0;
      if (phase > 19.5 && phase < 26.8) {
        const u = (phase - 19.5) / 7.3;
        // Smooth bell curve reaching ~0.88 luminous particle peak before crystallizing back to ASCII
        targetMorph = Math.sin(u * Math.PI) * Math.sin(u * Math.PI) * 0.9;
      }
      this.state.morphWaveAngle = 0.55 + Math.floor((elapsed - 6.5) / cycleLen) * 1.1;
      const k = 1 - Math.exp(-dt * 2.6);
      this.state.morphMix += (targetMorph - this.state.morphMix) * k;
    } else {
      this.state.morphMix = 0;
    }

    // Expire completed click dissolution burst
    if (this.state.dissolve.active && elapsed - this.state.dissolve.startTime > 5.2) {
      this.state.dissolve.active = false;
    }

    // Prune expired ripples & drag impulses
    this.state.ripples = this.state.ripples.filter((r) => elapsed - r.startTime < 2.6);
    this.state.dragTrail = this.state.dragTrail.filter((d) => elapsed - d.time < 2.4);

    // Smooth pointer velocity, gravity field, parallax, zoom & pan interpolation
    const ptrSmooth = 1 - Math.exp(-dt * 12);
    const prevPtrX = this.state.pointerX;
    const prevPtrY = this.state.pointerY;
    this.state.pointerX += (this.targetPointerX - this.state.pointerX) * ptrSmooth;
    this.state.pointerY += (this.targetPointerY - this.state.pointerY) * ptrSmooth;

    const instVx = (this.state.pointerX - prevPtrX) / Math.max(dt, 0.008);
    const instVy = (this.state.pointerY - prevPtrY) / Math.max(dt, 0.008);
    const velSmooth = 1 - Math.exp(-dt * 8);
    this.state.pointerVx += (clamp(instVx * 0.16, -0.45, 0.45) - this.state.pointerVx) * velSmooth;
    this.state.pointerVy += (clamp(instVy * 0.16, -0.45, 0.45) - this.state.pointerVy) * velSmooth;

    this.state.pointerActive +=
      (this.targetPointerActive - this.state.pointerActive) * (1 - Math.exp(-dt * 6));

    const camSmooth = 1 - Math.exp(-dt * 4.2);
    this.state.parallaxX += (this.targetParallaxX - this.state.parallaxX) * camSmooth;
    this.state.parallaxY += (this.targetParallaxY - this.state.parallaxY) * camSmooth;

    const zoomSmooth = 1 - Math.exp(-dt * 9.0);
    this.state.zoom += (this.targetZoom - this.state.zoom) * zoomSmooth;
    this.state.panX += (this.targetPanX - this.state.panX) * zoomSmooth;
    this.state.panY += (this.targetPanY - this.state.panY) * zoomSmooth;

    this.renderer.render(this.state);
    this.updateAdaptiveQuality(dtMs, now);
  };

  public dispose(): void {
    this.destroyed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unbindEvents();
    this.renderer.dispose();
  }
}
