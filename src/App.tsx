import { useEffect, useRef } from "react";
import { LivingAsciiController } from "./engine/LivingAsciiController";

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const controller = new LivingAsciiController(canvas);
    const portraitUrl = `${import.meta.env.BASE_URL}portrait.png`;
    void controller.start(portraitUrl);

    return () => {
      controller.dispose();
    };
  }, []);

  return (
    <main className="gallery-stage" aria-label="Living ASCII Portrait">
      <canvas ref={canvasRef} className="gallery-canvas" />
    </main>
  );
}
