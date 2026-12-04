// Draws Sidera's constellation mark and writes the app icons into web/public/icons/.
//
//   node scripts/make-icons.ts
//
// Uses playwright-core with the installed Edge to turn SVG into PNG. Re-run it when the mark changes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const OUT = resolve(import.meta.dirname, '..', 'web', 'public', 'icons');

// A deterministic scatter of faint stars.
function stars(seed: number, count: number, keepOut: number): string {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = rnd() * 512;
    const y = rnd() * 512;
    const r = 0.8 + rnd() * 1.8;
    const a = 0.18 + rnd() * 0.5;
    if (Math.hypot(x - 256, y - 256) > keepOut) out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="#dfe6ff" opacity="${a.toFixed(2)}"/>`;
  }
  return out;
}

// The mark from the favicon, larger: three stars joined by two lines. Points sit in a 512 box, around its centre.
const A = { x: 108, y: 372, r: 44, c: '#5cb8f0' };
const B = { x: 236, y: 150, r: 40, c: '#f0a04b' };
const C = { x: 408, y: 316, r: 33, c: '#4fc79a' };

function mark(scale: number): string {
  const t = `translate(256 256) scale(${scale}) translate(-256 -270)`;
  const star = (p: { x: number; y: number; r: number; c: string }, id: string) => `
    <circle cx="${p.x}" cy="${p.y}" r="${p.r * 2.6}" fill="url(#glow-${id})"/>
    <circle cx="${p.x}" cy="${p.y}" r="${p.r}" fill="${p.c}"/>
    <circle cx="${p.x - p.r * 0.3}" cy="${p.y - p.r * 0.32}" r="${p.r * 0.34}" fill="#ffffff" opacity="0.55"/>`;
  return `<g transform="${t}">
    <path d="M${A.x} ${A.y} L${B.x} ${B.y} L${C.x} ${C.y}" fill="none" stroke="#9aa6c8" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" opacity="0.85"/>
    ${star(A, 'a')}${star(B, 'b')}${star(C, 'c')}
  </g>`;
}

const DEFS = `<defs>
  <radialGradient id="sky" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#1b2250"/><stop offset="0.55" stop-color="#101530"/><stop offset="1" stop-color="#0a0d16"/></radialGradient>
  <radialGradient id="glow-a"><stop offset="0" stop-color="#5cb8f0" stop-opacity="0.5"/><stop offset="1" stop-color="#5cb8f0" stop-opacity="0"/></radialGradient>
  <radialGradient id="glow-b"><stop offset="0" stop-color="#f0a04b" stop-opacity="0.5"/><stop offset="1" stop-color="#f0a04b" stop-opacity="0"/></radialGradient>
  <radialGradient id="glow-c"><stop offset="0" stop-color="#4fc79a" stop-opacity="0.5"/><stop offset="1" stop-color="#4fc79a" stop-opacity="0"/></radialGradient>
</defs>`;

/** Full-bleed square (the OS applies its own mask when `maskable`, and Apple rounds the corners itself). */
function iconSvg(opts: { scale: number; rounded: boolean }): string {
  const bg = opts.rounded
    ? `<rect width="512" height="512" rx="112" fill="url(#sky)"/>`
    : `<rect width="512" height="512" fill="url(#sky)"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${DEFS}${bg}${stars(20261125, 46, opts.scale < 0.9 ? 215 : 190)}${mark(opts.scale)}</svg>`;
}

/** One colour on transparent, for the small status-bar badge. */
function badgeSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
    <g transform="translate(256 256) scale(1.12) translate(-256 -270)" fill="#ffffff">
      <path d="M${A.x} ${A.y} L${B.x} ${B.y} L${C.x} ${C.y}" fill="none" stroke="#ffffff" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${A.x}" cy="${A.y}" r="62"/><circle cx="${B.x}" cy="${B.y}" r="56"/><circle cx="${C.x}" cy="${C.y}" r="48"/>
    </g></svg>`;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    const render = async (svg: string, size: number, file: string, transparent: boolean) => {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px">${svg.replace('width="512" height="512"', `width="${size}" height="${size}"`)}</div></body></html>`);
      const buf = await page.screenshot({ omitBackground: transparent, clip: { x: 0, y: 0, width: size, height: size } });
      writeFileSync(join(OUT, file), buf);
      console.log(`wrote ${file} (${size}x${size}, ${buf.length} bytes)`);
    };
    await render(iconSvg({ scale: 1, rounded: true }), 192, 'icon-192.png', true);
    await render(iconSvg({ scale: 1, rounded: true }), 512, 'icon-512.png', true);
    // Maskable: the mark stays inside the central 80% circle, whatever shape the launcher cuts.
    await render(iconSvg({ scale: 0.74, rounded: false }), 512, 'icon-maskable-512.png', false);
    await render(iconSvg({ scale: 0.9, rounded: false }), 180, 'apple-touch-icon-180.png', false);
    await render(badgeSvg(), 96, 'badge-96.png', true);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
