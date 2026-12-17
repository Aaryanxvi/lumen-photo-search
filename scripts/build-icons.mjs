// The desktop app's icons, drawn in headless Edge: the Dusk mark on the dark tile with "Lumen" under it,
// set in Geist 600 as in the header. `node scripts/build-icons.mjs` writes build/ (electron-builder's
// resources folder): icon.png (1024), icon-mac.png (1024, on Apple's grid), icon.ico (Windows) and icons/ (Linux).
// ponytail: below 64 px the word is unreadable, so those sizes of the .ico are the mark alone.
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const font = readFileSync(new URL('../src/fonts/geist.woff2', import.meta.url)).toString('base64');
const MARK = readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8').match(/<path[^]*<\/g>/)[0].replace(/<\/g>$/, '');
const BG = '#120D0A', INK = '#F6F1EC';

// One tile, drawn on a 1024 canvas. inset: Apple's grid puts an 824 body in the 1024 square (macOS draws no plate).
const tile = ({ inset = 0, word = true }) => {
  const s = 1024 - 2 * inset, r = s * (inset ? .2237 : .21875);
  const k = s / 1024; // everything below is laid out for a full 1024 tile
  const mark = word ? { y: 440, scale: 1.02 } : { y: 512, scale: 1.25 };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
    <rect x="${inset}" y="${inset}" width="${s}" height="${s}" rx="${r}" fill="${BG}"/>
    <g transform="translate(${inset} ${inset}) scale(${k})">
      <g transform="translate(512 ${mark.y}) scale(${mark.scale})">${MARK}</g>
      ${word ? `<text x="512" y="828" text-anchor="middle" fill="${INK}" font-family="Geist" font-weight="600" font-size="132" letter-spacing="-2.6">Lumen</text>` : ''}
    </g></svg>`;
};

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ deviceScaleFactor: 1 });
const shot = async (svg, size) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>@font-face{font-family:Geist;font-weight:400 700;src:url(data:font/woff2;base64,${font})}
    html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ omitBackground: true });
};

mkdirSync(new URL('../build/', import.meta.url), { recursive: true });
const out = (name, buf) => writeFileSync(new URL(`../build/${name}`, import.meta.url), buf);
out('icon.png', await shot(tile({}), 1024));
out('icon-mac.png', await shot(tile({ inset: 100 }), 1024));

// .ico: a header, one entry per size, then each size as a PNG (Windows Vista and later read PNG entries)
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = [];
for (const n of sizes) pngs.push(await shot(tile({ word: n >= 64 }), n));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((n, i) => {
  const e = 6 + 16 * i;
  head[e] = n % 256; head[e + 1] = n % 256; // 256 is written as 0
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(at, e + 12);
  at += pngs[i].length;
});
out('icon.ico', Buffer.concat([head, ...pngs]));

// Linux: a folder of sizes (electron-builder's linux.icon), so its small sizes are the mark alone too
mkdirSync(new URL('../build/icons/', import.meta.url), { recursive: true });
for (const n of [...sizes, 512, 1024]) out(`icons/${n}x${n}.png`, await shot(tile({ word: n >= 64 }), n));
await browser.close();
console.log('build/icon.png, build/icon-mac.png, build/icon.ico, build/icons/');
