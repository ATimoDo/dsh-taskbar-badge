// Generates docs/preview.svg: a taskbar strip carrying a badge, plus a close-up.
// The counter digit is the real Segoe UI Bold outline, emitted as a filled path
// (no stroke, no transform, no mask over it) so every renderer draws it plainly.
import { writeFile } from 'node:fs/promises';

// Segoe UI Bold "3" in an em box, y axis already flipped, from GraphicsPath.AddString.
const DIGIT = {
  left: 0.05713,
  top: -1.09131,
  width: 0.44629,
  height: 0.72412,
  d: 'M0.05713 -1.05615L0.05713 -0.92188C0.15869 -0.97314 0.22119 -0.97314 0.104 -0.95605C0.29126 -0.96468 0.31323 -0.94775 0.26058 -0.97314C0.34619 -0.90723 0.34619 -0.87695 0.33521 -0.93083C0.3326 -0.82161 0.30542 -0.80469 0.34619 -0.8457C0.24089 -0.7793 0.19336 -0.7793 0.27824 -0.78776L0.12842 -0.7793L0.12842 -0.66113L0.18848 -0.66113C0.3252 -0.63086 0.3252 -0.57031 0.27962 -0.66113C0.2902 -0.48486 0.22021 -0.48486 0.3252 -0.51335C0.12777 -0.5 0.0835 -0.53027 0.17334 -0.48486L0.0835 -0.4043C0.18994 -0.36719 0.25537 -0.36719 0.13265 -0.37956C0.38273 -0.3833 0.42261 -0.41553 0.32699 -0.36719C0.48242 -0.48958 0.48242 -0.54102 0.46248 -0.44775C0.43604 -0.68978 0.34326 -0.71289 0.48242 -0.63249L0.34326 -0.71533C0.4318 -0.7395 0.46045 -0.76929 0.39274 -0.72152C0.50342 -0.83561 0.50342 -0.87891 0.4891 -0.79907C0.47949 -0.99609 0.43164 -1.03418 0.50342 -0.94434C0.31771 -1.09131 0.2334 -1.09131 0.38379 -1.07227C0.10238 -1.07959 0.05713 -1.05615 0.16113 -1.09131Z',
};

const round = (value) => Number(value.toFixed(2));

// Re-maps every absolute coordinate pair of an M/L/C path through `map`.
const mapPath = (d, map) =>
  d.replace(/([MLC])([^MLCZ]*)/g, (_, command, numbers) => {
    const values = numbers.trim().split(/\s+/).filter(Boolean).map(Number);
    const pairs = [];
    for (let index = 0; index + 1 < values.length; index += 2) {
      const [x, y] = map(values[index], values[index + 1]);
      pairs.push(`${x} ${y}`);
    }
    return command + pairs.join(' ');
  });

// Centres the digit in a disc, sized as a share of the disc diameter.
const digit = (cx, cy, radius, share = 0.62) => {
  const scale = (radius * 2 * share) / DIGIT.height;
  const centreX = DIGIT.left + DIGIT.width / 2;
  const centreY = DIGIT.top + DIGIT.height / 2;
  const d = mapPath(DIGIT.d, (x, y) => [
    round(cx + (x - centreX) * scale),
    round(cy + (y - centreY) * scale),
  ]);
  return `<path d="${d}" fill="#ffffff" fill-rule="nonzero"/>`;
};

const strip = { x: 48, y: 110, w: 280, h: 80, r: 20 };
const tile = { size: 56, y: 122, xs: [64, 128, 192, 256] };
const dsh = { x: tile.xs[3], y: tile.y, size: tile.size };
const small = { cx: dsh.x + dsh.size * 0.875, cy: dsh.y + dsh.size * 0.69, r: dsh.size * 0.28125 };
const big = { cx: 496, cy: 150, r: 64 };

// The badge carries a ring in the canvas colour so it separates from the strip.
const badge = ({ cx, cy, r }) => `<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(r)}" fill="#18181b"/>
  ${digit(cx, cy, r)}`;

const tiles = tile.xs
  .map((x, index) =>
    `<rect x="${x}" y="${tile.y}" width="${tile.size}" height="${tile.size}" rx="12" fill="${index === 3 ? '#ffffff' : '#3b4150'}"/>`)
  .join('\n    ');

// Dots tie the small badge to the enlarged one, reading as "this, magnified".
const dots = Array.from({ length: 5 }, (_, index) => {
  const t = index / 4;
  const x = 336 + t * 84;
  const y = 161 - t * 8;
  return `<circle cx="${round(x)}" cy="${round(y)}" r="2" fill="#c3c9d4"/>`;
}).join('\n  ');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="300" viewBox="0 0 640 300" fill="none">
  <rect width="640" height="300" rx="16" fill="#f1f3f7"/>
  <rect x="${strip.x}" y="${strip.y}" width="${strip.w}" height="${strip.h}" rx="${strip.r}" fill="#2a2f3a"/>
  ${tiles}
  ${badge(small)}
  ${dots}
  ${badge(big)}
</svg>
`;

await writeFile(new URL('../docs/preview.svg', import.meta.url), svg);
console.log(`preview.svg written, ${svg.length} bytes`);
