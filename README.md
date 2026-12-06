# Living ASCII Portrait

A real-time, GPU-accelerated interactive generative artwork that transforms a couple photograph into thousands of individually animated monochrome white-and-silver ASCII characters on a pure black canvas.

## Architecture

- **`src/engine/portraitAnalyzer.ts`** — Real-time client-side image analysis engine that samples `public/portrait.png`, extracts luminance, Sobel edges, multi-scale local contrast, automatic paper-background flood-fill segmentation (removing background, ceiling shading, watermark, and hair-edge halos), optical vertical centering, studio face key-lighting, and 3D sculpted facial relief depth.
- **`src/engine/glyphAtlas.ts`** — Procedural `1024×1024` power-of-two `JetBrains Mono` glyph atlas (`@ # % & $ 0 1 + = - : .`) with trilinear mipmapping.
- **`src/engine/webglRenderer.ts`** — Custom WebGL2 / WebGL1 instanced-quad renderer with GLSL shaders driving cosmic formation, living character shimmer, breathing, multi-directional waves, soft perimeter digital dissolution, 3D parallax, click dissolution/reformation, pointer physics, and seamless ASCII ↔ luminous particle metamorphosis.
- **`src/engine/canvas2dRenderer.ts`** — Automatic full-featured Canvas 2D fallback renderer for environments without WebGL.
- **`src/engine/LivingAsciiController.ts`** — Animation loop, adaptive quality tiers, and unified mouse/touch/pinch-to-zoom/wheel/keyboard/fullscreen controller.

## Interactive Controls

| Input | Behavior |
| --- | --- |
| Move mouse / hover | Subtle gravitational distortion, localized displacement, and 3D parallax |
| Click / tap | Expanding ripple + cinematic dissolution and reformation sequence |
| Drag | Disperses nearby glyphs with elastic spring return |
| Pinch / scroll wheel | Smooth zoom into individual ASCII symbols |
| Double-click / `F` | Toggle fullscreen immersion |
| `Space` | Trigger centered dissolution & reformation |
| `M` | Toggle ASCII ↔ luminous abstract particle transformation |
| `R` | Replay the initial scattered formation sequence |

## Run Locally

```bash
npm install
npm run dev
```

Build for production (works on root domains and subpaths such as GitHub Pages, Vercel, or Netlify):

```bash
npm run build
```
