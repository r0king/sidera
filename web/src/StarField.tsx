// A faint, static star field behind everything. Drawn once on a canvas (and again if the window is resized); no animation.
import { useEffect, useRef } from 'react';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function StarField() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let timer = 0;
    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      const rand = rng(20261125);
      const n = Math.round((w * h) / 5200);
      for (let i = 0; i < n; i++) {
        const x = rand() * w;
        const y = rand() * h;
        const big = rand();
        const r = big > 0.985 ? 1.5 : big > 0.9 ? 1 : 0.6;
        const a = 0.12 + rand() * (r > 1 ? 0.4 : 0.28);
        ctx.fillStyle = rand() > 0.8 ? `rgba(190,205,255,${a})` : `rgba(235,238,250,${a})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    draw();
    const onResize = () => {
      clearTimeout(timer);
      timer = window.setTimeout(draw, 150);
    };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, []);
  return <canvas ref={ref} className="starfield" aria-hidden="true" />;
}
