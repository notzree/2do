import { useEffect, useRef } from "react";

type Wave = { x: number; y: number; born: number; radius: number };

const lifetime = 1250;
const cell = 12;
const glyphs = [".", ":", "·", "+", "~", "*"];

function drawWave(ctx: CanvasRenderingContext2D, wave: Wave, now: number, width: number, height: number) {
  const t = Math.max(0, (now - wave.born) / lifetime);
  const radius = wave.radius * (1 - (1 - t) ** 2);
  const band = 9 + 9 * t;
  const reach = radius + band;
  const top = Math.max(0, Math.floor((wave.y - reach) / cell) * cell);
  const left = Math.max(0, Math.floor((wave.x - reach) / cell) * cell);
  for (let y = top; y <= Math.min(height, wave.y + reach); y += cell) {
    for (let x = left; x <= Math.min(width, wave.x + reach); x += cell) {
      const distance = Math.hypot(x - wave.x, y - wave.y);
      const strength = 1 - Math.abs(distance - radius) / band;
      if (strength <= 0) continue;
      ctx.globalAlpha = strength * (1 - t) * .95;
      ctx.fillText(glyphs[Math.min(glyphs.length - 1, Math.floor(strength * glyphs.length))], x, y);
    }
  }
}

export function BonsaiRipples() {
  const surface = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = surface.current!;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ctx = context;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let waves: Wave[] = [];
    let frame = 0;
    let width = 0;
    let height = 0;

    function clear() {
      cancelAnimationFrame(frame);
      frame = 0;
      waves = [];
      ctx.clearRect(0, 0, width, height);
    }
    function resize() {
      clear();
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.font = "12px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#dfefad";
    }
    function draw(now: number) {
      ctx.clearRect(0, 0, width, height);
      waves = waves.filter(wave => now - wave.born < lifetime);
      for (const wave of waves) drawWave(ctx, wave, now, width, height);
      ctx.globalAlpha = 1;
      frame = waves.length ? requestAnimationFrame(draw) : 0;
    }
    function ripple(event: PointerEvent) {
      if (motion.matches || (event.pointerType === "touch" && event.type === "pointermove")) return;
      const x = event.offsetX, y = event.offsetY;
      const now = performance.now();
      const previous = waves.at(-1);
      if (event.type === "pointermove" && previous &&
          (now - previous.born < 135 || Math.hypot(x - previous.x, y - previous.y) < 28)) return;
      waves = [...waves.slice(-3), { x, y, born: now, radius: Math.min(width * .3, event.type === "pointerdown" ? 245 : 165) }];
      if (!frame) frame = requestAnimationFrame(draw);
    }

    const sizes = new ResizeObserver(resize);
    const visibility = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) clear(); });
    sizes.observe(canvas);
    visibility.observe(canvas);
    canvas.addEventListener("pointermove", ripple);
    canvas.addEventListener("pointerdown", ripple);
    motion.addEventListener("change", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      sizes.disconnect();
      visibility.disconnect();
      canvas.removeEventListener("pointermove", ripple);
      canvas.removeEventListener("pointerdown", ripple);
      motion.removeEventListener("change", clear);
      document.removeEventListener("visibilitychange", clear);
      clear();
    };
  }, []);

  return <canvas className="bonsai-ripples" aria-hidden="true" ref={surface} />;
}
