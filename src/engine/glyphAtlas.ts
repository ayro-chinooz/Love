/**
 * Ordered density ramp from delicate sparse marks to dense luminous ink glyphs.
 * Matches the artistic specification: `@ # % & $ 0 1 + = - : .` (low -> high luminance).
 */
export const ASCII_RAMP = [
  ".",
  ":",
  "-",
  "=",
  "+",
  "1",
  "0",
  "$",
  "&",
  "#",
  "%",
  "@",
] as const;

export interface GlyphAtlasData {
  canvas: HTMLCanvasElement;
  glyphCount: number;
  gridCols: number;
  gridRows: number;
  cellSize: number;
  ramp: readonly string[];
}

/**
 * Generates a crisp power-of-two 4x4 grid texture atlas (1024x1024, 256px per cell)
 * compatible with WebGL1 & WebGL2 trilinear mipmapping (LINEAR_MIPMAP_LINEAR).
 * Generous inner margin per cell prevents mipmap bleed between adjacent symbols.
 */
export function createGlyphAtlas(cellSize = 256): GlyphAtlasData {
  const gridCols = 4;
  const gridRows = 4;
  const glyphCount = ASCII_RAMP.length;

  const canvas = document.createElement("canvas");
  canvas.width = cellSize * gridCols;
  canvas.height = cellSize * gridRows;

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) {
    throw new Error("Unable to initialize 2D context for glyph texture atlas");
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";

  const fontFamily =
    '"JetBrains Mono", "SF Mono", "Menlo", "Consolas", "DejaVu Sans Mono", monospace';

  for (let i = 0; i < glyphCount; i++) {
    const ch = ASCII_RAMP[i];
    const col = i % gridCols;
    const row = Math.floor(i / gridCols);
    const cx = col * cellSize + cellSize * 0.5;
    const cy = row * cellSize + cellSize * 0.53;

    // Calibrated optical sizing & weight per density bracket so every symbol is
    // unmistakably legible and transitions smoothly across photographic tones.
    const isSparse = i <= 2;
    const isMid = i >= 3 && i <= 6;
    const weight = isSparse ? 600 : isMid ? 600 : 700;
    const sizeRatio = isSparse ? 0.68 : isMid ? 0.67 : 0.66;
    const fontPx = Math.round(cellSize * sizeRatio);

    ctx.save();
    ctx.font = `${weight} ${fontPx}px ${fontFamily}`;
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.fillText(ch, cx, cy);
    ctx.restore();
  }

  return {
    canvas,
    glyphCount,
    gridCols,
    gridRows,
    cellSize,
    ramp: ASCII_RAMP,
  };
}
