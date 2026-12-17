// Measures Lumen's interface sounds (src/sounds.ts) and the recap's music (src/recapav.ts) without listening: each voice is rendered through an
// OfflineAudioContext in headless Microsoft Edge, by the app's own code, and its level and spectrum are worked out here.
// Needs no dev server. Run: node scripts/sound-measure.mjs [project folder] [--wav <folder>]   (--wav also saves each sound)
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2), wavAt = args.indexOf('--wav'), wavDir = wavAt >= 0 ? args.splice(wavAt, 2)[1] : undefined;
const ROOT = args[0] ?? fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(join(ROOT, 'package.json'));
const { chromium } = require('playwright-core');
const { rolldown } = require('rolldown');

const SR = 48000, SECONDS = 2, SOUNDS = ['land', 'tick', 'pop', 'open', 'chime', 'crumple'];

// the module as one script that leaves its exports in window.S
const bundle = await rolldown({ input: join(ROOT, 'src/sounds.ts'), logLevel: 'silent' });
const { output } = await bundle.generate({ format: 'iife', name: 'S' });

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
await page.addScriptTag({ content: output[0].code });

// the one recording (paper crumpled): handed to the page as bytes, since there is no server here to fetch it from
const paper = readFileSync(join(ROOT, 'src/assets/crumple.mp3')).toString('base64');
const render = (name, level) => page.evaluate(async ([name, sr, seconds, level, paper]) => {
  const off = new OfflineAudioContext(1, sr * seconds, sr);
  if (name === 'crumple') await S.loadPaper(off, Uint8Array.from(atob(paper), (c) => c.charCodeAt(0)).buffer);
  S.voice(off, name, 1, level); // pitch 1: the sound as designed (a play varies it by up to 2.5%)
  return Array.from((await off.startRendering()).getChannelData(0));
}, [name, SR, SECONDS, level, paper]);

// radix-2 FFT, in place
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}
const dB = (x) => 20 * Math.log10(Math.max(x, 1e-12));

function measure(x) {
  let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
  // how long it is heard: from the first to the last sample within 40 dB of the peak
  let a = 0, b = x.length - 1; const floor = peak * 0.01;
  while (a < b && Math.abs(x[a]) < floor) a++;
  while (b > a && Math.abs(x[b]) < floor) b--;
  let e = 0; for (let i = a; i <= b; i++) e += x[i] ** 2;
  // how loud it is at its loudest: the level (RMS) of its loudest 30 ms. A click's peak says little about that
  const w = Math.floor(SR * 0.03); let run = 0, loud = 0;
  for (let i = 0; i < x.length; i++) { run += x[i] ** 2 - (i >= w ? x[i - w] ** 2 : 0); loud = Math.max(loud, run); }
  const N = 1 << Math.ceil(Math.log2(x.length)), re = new Float64Array(N), im = new Float64Array(N);
  re.set(x); fft(re, im);
  const hz = SR / N, pow = new Float64Array(N / 2);
  let total = 0, under200 = 0, over800 = 0, over4k = 0, over9k = 0, top = 1, topHigh = 0;
  for (let i = 1; i < N / 2; i++) {
    const p = (pow[i] = re[i] ** 2 + im[i] ** 2), f = i * hz;
    total += p; if (f < 200) under200 += p; if (f > 800) over800 += p; if (f > 4000) over4k += p; if (f > 9000) over9k += p;
    if (p > pow[top]) top = i;
    if (f > 800 && p > topHigh) topHigh = p;
  }
  return {
    ms: (b - a + 1) / SR * 1000, peak: dB(peak), loud: dB(Math.sqrt(loud / w)), dominant: top * hz,
    under200: under200 / total * 100, over800: over800 / total * 100, over4k: over4k / total * 100, over9k: over9k / total * 100,
    highPeak: 10 * Math.log10(Math.max(topHigh, 1e-30) / pow[top]), // the strongest partial above 800 Hz, against the strongest of all
  };
}

function wav(path, x) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  writeFileSync(path, b);
}

const rows = [];
for (const name of SOUNDS) {
  const x = await render(name, 1), m = measure(x);
  // the loudest a play can be: its level varies by up to +2.5%
  rows.push({ sound: name, 'length ms': m.ms.toFixed(0), 'peak dBFS': m.peak.toFixed(1), 'loudest play dBFS': (m.peak + dB(1.025)).toFixed(1), 'loudest 30 ms dBFS': m.loud.toFixed(1),
    'dominant Hz': m.dominant.toFixed(0), '% energy <200 Hz': m.under200.toFixed(0), '% energy >800 Hz': m.over800.toFixed(2), '% >4 kHz': m.over4k.toFixed(4), '% >9 kHz': m.over9k.toFixed(5), 'top partial >800 Hz, dB': m.highPeak.toFixed(1) });
  if (wavDir) { mkdirSync(wavDir, { recursive: true }); wav(join(wavDir, `${name}.wav`), x.slice(0, Math.ceil((m.ms / 1000 + 0.1) * SR))); }
}
// the recap's music (src/recapav.ts): ten bars of it, the first and the last two quiet, as a video has them
const av = await rolldown({ input: join(ROOT, 'src/recapav.ts'), external: ['mediabunny'], logLevel: 'silent' });
await page.addScriptTag({ content: (await av.generate({ format: 'iife', name: 'V', codeSplitting: false })).output[0].code });
{
  const x = await page.evaluate(async (sr) => Array.from((await V.track(24, sr)).getChannelData(0)), SR), m = measure(x);
  let e = 0; for (const v of x) e += v * v;
  rows.push({ sound: 'recap music', 'length ms': m.ms.toFixed(0), 'peak dBFS': m.peak.toFixed(1), 'loudest play dBFS': m.peak.toFixed(1), 'loudest 30 ms dBFS': m.loud.toFixed(1),
    'dominant Hz': m.dominant.toFixed(0), '% energy <200 Hz': m.under200.toFixed(0), '% energy >800 Hz': m.over800.toFixed(2), '% >4 kHz': m.over4k.toFixed(4), '% >9 kHz': m.over9k.toFixed(5), 'top partial >800 Hz, dB': m.highPeak.toFixed(1) });
  console.log(`recap music: ${dB(Math.sqrt(e / x.length)).toFixed(1)} dBFS on average over 24 s`);
  if (wavDir) { mkdirSync(wavDir, { recursive: true }); wav(join(wavDir, 'recap-music.wav'), x); }
}
await browser.close();
console.table(rows);
if (errors.length) { console.log('Console errors:', errors); process.exitCode = 1; }
// the limits the sounds were tuned to: quiet, low, short
// (crumple is a recording of paper, which is all rustle: only its level is held to a limit)
const bad = rows.filter((r) => +r['peak dBFS'] > -12 || (r.sound !== 'crumple' && (+r['dominant Hz'] > 800 || +r['% >4 kHz'] > 0.5 || +r['top partial >800 Hz, dB'] > -12)));
if (bad.length) { console.log('Over the limits (peak > -12 dBFS, dominant > 800 Hz, > 0.5% above 4 kHz, or a partial above 800 Hz within 12 dB of the strongest):', bad.map((r) => r.sound).join(', ')); process.exitCode = 1; }
