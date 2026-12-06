export interface QualityTier {
  name: "ultra" | "high" | "medium" | "mobile";
  cols: number;
  rows: number;
  ambientCount: number;
  maxDpr: number;
}

export interface PortraitGlyphField {
  cols: number;
  rows: number;
  aspect: number;
  count: number;
  /** Portrait-normalized coordinates in [-aspect*0.5..aspect*0.5, -0.5..0.5, depth] */
  homePos: Float32Array;
  /** 3D scattered initial coordinates for Formation choreography */
  scatterPos: Float32Array;
  /** [luminance (0..1), glyphIndex (0..rampLen-1), scale (0.6..1.3), alpha (0..1)] */
  glyphMeta: Float32Array;
  /** [edgeWeight (0..1), featureLock (0..1), phase (0..1), isAmbient (0 or 1)] */
  animMeta: Float32Array;
  /** [curlDirX, curlDirY, dissolveDelay (0..1), toneWeight (0..1)] */
  flowMeta: Float32Array;
}

export interface RippleImpulse {
  /** Normalized portrait plane coordinates */
  x: number;
  y: number;
  startTime: number;
  strength: number;
}

export interface DragTrailPoint {
  x: number;
  y: number;
  vx: number;
  vy: number;
  time: number;
  strength: number;
}

export interface DissolveBurst {
  x: number;
  y: number;
  startTime: number;
  active: boolean;
}

export interface EngineUniformState {
  time: number;
  formationProgress: number;
  morphMix: number;
  morphWaveAngle: number;
  pointerX: number;
  pointerY: number;
  pointerVx: number;
  pointerVy: number;
  pointerActive: number;
  pointerDown: number;
  parallaxX: number;
  parallaxY: number;
  zoom: number;
  panX: number;
  panY: number;
  viewportWidth: number;
  viewportHeight: number;
  dpr: number;
  ripples: RippleImpulse[];
  dragTrail: DragTrailPoint[];
  dissolve: DissolveBurst;
}

export interface AsciiRenderer {
  readonly kind: "webgl2" | "webgl1" | "canvas2d";
  setField(field: PortraitGlyphField): void;
  resize(width: number, height: number, dpr: number): void;
  render(state: EngineUniformState): void;
  dispose(): void;
}
