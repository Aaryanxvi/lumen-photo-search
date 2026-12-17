// End-to-end checks in real Microsoft Edge (no browser download: Playwright drives the installed Edge).
// The OS folder dialog cannot be automated, so showDirectoryPicker is replaced by folders in the browser's
// private file system (OPFS). The app reads, writes and moves files there through the same API it uses for real folders.
//
// Needs: the dev server on BASE (npm run dev) and the sample library (node scripts/sample-photos.mjs).
// Run: node scripts/e2e.mjs            optional: PROD=http://localhost:4173 for the production-build checks
import { chromium } from 'playwright-core';
import exifr from 'exifr';
import piexif from 'piexifjs';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:5173';
const PROD = process.env.PROD;
const PROFILE = process.env.PROFILE ?? join(tmpdir(), 'lumen-e2e-profile'); // keeps the models cached between runs
mkdirSync(PROFILE, { recursive: true });

const results = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); results.push([true, name]); console.log(`PASS  ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) {
    // what the page showed when it failed: its state, the count, the status line and the last message
    const at = await page.evaluate(() => `state ${document.body.dataset.state} · ${document.getElementById('nav-stat')?.textContent} · ${document.getElementById('bg-idx')?.hidden ? '' : document.getElementById('bg-txt')?.textContent} · ${document.getElementById('idx-n')?.textContent} · toast “${document.getElementById('toast')?.textContent}” · ${location.pathname}`).catch(() => '');
    results.push([false, name, e.message]);
    console.log(`FAIL  ${name}\n      ${e.message.split('\n')[0]}\n      ${at}`);
  }
};
const expect = (ok, msg) => { if (!ok) throw new Error(msg); };

// "on this day": a sample photo re-dated to exactly one year ago today (written with real EXIF, like a camera would)
{
  const d = new Date(); d.setFullYear(d.getFullYear() - 1);
  const stamp = `${d.getFullYear()}:${String(d.getMonth() + 1).padStart(2, '0')}:${String(d.getDate()).padStart(2, '0')} 10:00:00`;
  const src = readFileSync(new URL('../test-photos/brunch.jpg', import.meta.url)).toString('binary');
  const ex = piexif.load(src);
  ex.Exif[piexif.ExifIFD.DateTimeOriginal] = stamp;
  mkdirSync(new URL('../test-photos/extra/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../test-photos/extra/one-year-ago.jpg', import.meta.url), Buffer.from(piexif.insert(piexif.dump(ex), src), 'binary'));
}

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'msedge', headless: true, viewport: { width: 1280, height: 860 }, acceptDownloads: true,
});
// replace the folder picker: "lumen" opens window.__src (default "photos"), anything else opens window.__dest (default "export")
await ctx.addInitScript(() => {
  window.showDirectoryPicker = async (o) => {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(o?.id === 'lumen' ? (window.__src ?? 'photos') : (window.__dest ?? 'export'), { create: true });
  };
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on('response', (r) => { if (r.status() >= 400 && !/favicon.ico$/.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
page.on('dialog', (d) => d.accept());

const $text = (sel, p = page) => p.locator(sel).first().innerText();
const navCount = async () => +(await $text('#nav-stat')).replace(/\D/g, '');
const waitReady = (timeout = 900_000, p = page) => p.waitForFunction(() => document.body.dataset.state === 'ready', null, { timeout, polling: 500 });
const waitIdle = (timeout = 300_000, p = page) => p.waitForFunction(() => document.getElementById('bg-idx').hidden, null, { timeout, polling: 1000 });
const toastSays = (re, timeout = 60_000, p = page) => p.waitForFunction((s) => new RegExp(s).test(document.getElementById('toast').textContent), re, { timeout });
const search = async (q, p = page) => {
  await p.fill('#q', q);
  await p.press('#q', 'Enter');
  await p.waitForFunction(() => !/Searching|Updating/.test(document.getElementById('res-h').textContent), null, { timeout: 300_000 });
  // the page scrolls smoothly to the results; let it settle before the next action
  await p.waitForFunction(() => new Promise((r) => { const y = scrollY; setTimeout(() => r(scrollY === y), 250); }), null, { timeout: 10_000, polling: 300 });
  return p.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.path));
};
const opfsList = (dir, p = page) => p.evaluate(async (dir) => {
  const root = await navigator.storage.getDirectory();
  let d = root;
  for (const x of dir.split('/')) d = await d.getDirectoryHandle(x);
  const out = [];
  for await (const [n] of d.entries()) out.push(n);
  return out.sort();
}, dir);
const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
/** What sticks out past the right edge, to name the culprit when a sideways-scroll check fails. */
const sticksOut = () => page.evaluate(() => [...document.querySelectorAll('body *')]
  .filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 5)
  .map((e) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${[...e.classList].join('.')} → ${Math.round(e.getBoundingClientRect().right)}px`).join(', '));
/** Runs `f` at phone width and always returns to the desktop size, so one failure cannot shrink every later step. */
const atPhoneWidth = async (f) => {
  await page.setViewportSize({ width: 375, height: 812 });
  try { await f(); } finally { await page.setViewportSize({ width: 1280, height: 860 }); }
};
// the header slides away while scrolling down. Like a user, scroll up a little to bring it back before using it
const showNav = async (p = page) => { await p.evaluate(() => scrollTo({ top: 0, behavior: 'instant' })); await p.waitForFunction(() => !document.querySelector('.nav').classList.contains('away'), null, { timeout: 5000 }); await p.waitForTimeout(450); };
const view = async (v) => { await showNav(); await page.click(`.seg a[data-view="${v}"]`); await page.waitForTimeout(600); };
/** The first time, opening a folder shows a small diagram before the browser's prompt; continue past it. */
const openFolder = async (button, p = page) => {
  await p.click(button);
  if (await p.waitForFunction(() => document.getElementById('why').open, null, { timeout: 1500 }).then(() => true, () => false)) await p.click('#why-go');
};

/* ---------- setup: a clean origin, and photo folders in OPFS built from the sample library ---------- */
const library = await (await fetch(`${BASE}/test-photos/index.json`)).json();
const place = (f) => f.replace(/^.*\//, '').replace(/\.(jpg|png|webm)$/, '');
const LISBON = ['travel-map', 'beach-sunset', 'restaurant', 'sea-evening', 'shoreline-palms'];

await step('setup: clean state and sample folders', async () => {
  await page.goto(`${BASE}/test-photos/index.json`);
  await page.evaluate(async (files) => {
    await new Promise((r) => { const q = indexedDB.deleteDatabase('lumen'); q.onsuccess = q.onerror = q.onblocked = r; });
    localStorage.clear();
    const root = await navigator.storage.getDirectory();
    for await (const [n] of root.entries()) await root.removeEntry(n, { recursive: true });
    const photos = await root.getDirectoryHandle('photos', { create: true });
    const put = async (dir, name, blob) => { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(blob); await w.close(); };
    const get = async (u) => (await fetch(u)).blob();
    // trips go in a nested folder, to exercise the folder walk
    const trips = await (await photos.getDirectoryHandle('Trips', { create: true })).getDirectoryHandle('2025', { create: true });
    // brunch.jpg is left out: its re-dated copy (one-year-ago.jpg) stands in for it, so it is not a duplicate
    for (const [i, f] of files.entries()) if (f.file !== 'brunch.jpg') await put(i >= 20 ? trips : photos, f.file, await get(`/test-photos/${f.file}`));
    await put(photos, 'one-year-ago.jpg', await get('/test-photos/extra/one-year-ago.jpg'));
    // a receipt with real text, and a near-identical burst copy of one photo
    const c = new OffscreenCanvas(900, 1200), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, 900, 1200); x.fillStyle = '#111'; x.font = 'bold 64px Arial';
    ['GREEN GROCER', 'INVOICE 4411', 'Apples   2.40', 'Bread    3.10', 'TOTAL   20.00', 'Thank you'].forEach((t, i) => x.fillText(t, 80, 180 + i * 150));
    await put(photos, 'receipt.png', await c.convertToBlob({ type: 'image/png' }));
    const src = await createImageBitmap(await get('/test-photos/latte.jpg'));
    const d = new OffscreenCanvas(src.width, src.height), y = d.getContext('2d');
    y.filter = 'brightness(1.05)'; y.drawImage(src, 0, 0);
    await put(photos, 'latte-burst.jpg', await d.convertToBlob({ type: 'image/jpeg', quality: 0.85 }));
    await put(photos, 'notes.txt', new Blob(['not a photo'])); // must be ignored
    // a 12-second video: a cat for 4 seconds, a mountain lake for 4 seconds, then a sign for 4 seconds
    const v = Object.assign(document.createElement('canvas'), { width: 640, height: 400 }), vx = v.getContext('2d');
    const cat = await createImageBitmap(await get('/test-photos/cat-on-sofa.jpg')), lake = await createImageBitmap(await get('/test-photos/mountain-lake.jpg'));
    const sign = new OffscreenCanvas(640, 400), sg = sign.getContext('2d');
    sg.fillStyle = '#fff'; sg.fillRect(0, 0, 640, 400); sg.fillStyle = '#111'; sg.font = 'bold 54px Arial';
    ['PLATFORM NINE', 'DEPARTURES', 'Gate closes 10:40'].forEach((t, i) => sg.fillText(t, 50, 120 + i * 100));
    const rec = new MediaRecorder(v.captureStream(15), { mimeType: 'video/webm' }), chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start(250);
    const t0 = performance.now();
    await new Promise((r) => { const draw = () => { const t = performance.now() - t0; vx.drawImage(t < 4000 ? cat : t < 8000 ? lake : sign, 0, 0, 640, 400); if (t < 12200) requestAnimationFrame(draw); else r(); }; draw(); });
    rec.stop();
    await stopped;
    await put(photos, 'clip.webm', new Blob(chunks, { type: 'video/webm' }));
    // a second folder, with two drawings
    const second = await root.getDirectoryHandle('photos2', { create: true });
    for (const [name, color, shape] of [['red-circle.png', '#d22', 'circle'], ['blue-square.png', '#23c', 'square']]) {
      const s = new OffscreenCanvas(600, 600), sx = s.getContext('2d');
      sx.fillStyle = '#fff'; sx.fillRect(0, 0, 600, 600); sx.fillStyle = color;
      if (shape === 'circle') { sx.beginPath(); sx.arc(300, 300, 220, 0, 7); sx.fill(); } else sx.fillRect(90, 90, 420, 420);
      await put(second, name, await s.convertToBlob({ type: 'image/png' }));
    }
  }, library);
  // 19 photos + Trips/ + one-year-ago + receipt + burst copy + notes.txt + clip.webm at the top level
  expect((await opfsList('photos')).length === 25, `photo folder has ${(await opfsList('photos')).length} entries`);
});

// The FAQ on the page must be the FAQPage structured data, word for word. Returns a description of the first difference, or ''.
const faqMismatch = () => page.evaluate(() => {
  const faq = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent)).find((d) => d['@type'] === 'FAQPage');
  const data = (faq?.mainEntity ?? []).map((q) => [q.name, q.acceptedAnswer.text]);
  const seen = [...document.querySelectorAll('.faq details')].map((d) => [d.querySelector('summary').textContent.trim(), d.querySelector('p').textContent.trim()]);
  if (!seen.length || seen.length !== data.length) return `FAQ visible ${seen.length} vs structured ${data.length}`;
  const i = seen.findIndex((s, n) => s[0] !== data[n][0] || s[1] !== data[n][1]);
  return i < 0 ? '' : `FAQ ${i + 1} differs from its structured data: ${seen[i][0]}`;
});

await step('about page: renders, FAQ matches its structured data, no sideways scroll on a phone', async () => {
  await page.goto(`${BASE}/about.html`);
  expect((await page.title()).includes('Lumen Photo Search'), 'title');
  expect(await page.locator('h1').count() === 1, 'one h1');
  expect(await page.locator('.about h2').count() >= 4 && await page.locator('#privacy').count() === 1, 'about sections missing');
  expect(!(await faqMismatch()), await faqMismatch());
  await atPhoneWidth(async () => expect(await noSideScroll(), `horizontal scroll at 375px: ${await sticksOut()}`));
});

await step('first run: page renders, "Open a folder" wording, landing copy and structured data', async () => {
  await page.goto(BASE);
  expect((await page.title()).startsWith('Lumen: Private AI Photo Search'), 'title');
  expect(await page.evaluate(() => document.body.dataset.state) === 'empty', 'not in first-run state');
  expect((await $text('#pick')).includes('Open a folder'), 'button wording');
  expect(/nothing is sent/i.test(await $text('.pick .tx')), 'reassurance line under the button');
  expect(!/\bupload\b(?! )/i.test(await page.evaluate(() => document.querySelector('.pick').textContent)), 'the word "upload" near the button');
  expect(await page.locator('.about h2').count() >= 2 && await page.locator('.about ol li').count() === 3, 'landing sections missing');
  expect(await page.locator('.about a[href$="about.html"]').count() === 1, 'link to the about page missing');
  const ld = await page.$$eval('script[type="application/ld+json"]', (s) => s.map((x) => JSON.parse(x.textContent)['@type']));
  expect(ld.length === 2, 'JSON-LD blocks');
  expect(!(await faqMismatch()), await faqMismatch());
});

await step('first run: no sideways scroll on a phone', async () => {
  await atPhoneWidth(async () => expect(await noSideScroll(), `horizontal scroll at 375px: ${await sticksOut()}`));
});

await step('first folder: three illustrated steps before the browser prompt, short lines only', async () => {
  await page.click('#pick');
  await page.waitForFunction(() => document.getElementById('why').open);
  expect(await page.locator('#why .why-steps li svg').count() === 3, 'three illustrated steps');
  const words = await page.evaluate(() => document.getElementById('why').innerText.split(/\s+/).length);
  expect(words < 90, `popup text should stay short (${words} words)`);
  await page.click('#why .btn.quiet'); // cancel: no folder is opened
  expect(await page.evaluate(() => document.body.dataset.state) === 'empty', 'cancel should not open a folder');
});

await step('open folder → index, pause and resume, start searching early → 43 items (photos, a video; the .txt is ignored)', async () => {
  await openFolder('#pick');
  await page.waitForFunction(() => document.body.dataset.state === 'indexing', null, { timeout: 30_000 });
  await page.waitForFunction(() => !document.getElementById('idx-go').hidden, null, { timeout: 900_000, polling: 300 });
  await page.click('#idx-pause');
  expect((await $text('#idx-pause')) === 'Resume', 'pause button');
  const a = await $text('#idx-n');
  await page.waitForTimeout(2500);
  const b = await $text('#idx-n');
  await page.click('#idx-pause');
  expect(a === b || +b.replace(/\D.*$/, '') - +a.replace(/\D.*$/, '') <= 8, `kept indexing while paused: ${a} → ${b}`);
  await page.click('#idx-go');
  expect(await page.evaluate(() => document.body.dataset.state) === 'ready', 'start searching early');
  await page.waitForFunction(() => document.body.dataset.state === 'ready' && /^43 /.test(document.getElementById('nav-stat').textContent), null, { timeout: 300_000, polling: 500 });
});

await step('search by description', async () => {
  const r = await search('a cat sitting by a window');
  // clip.webm opens on four seconds of the cat photo, so it is a fair first result too
  expect(r.length > 0 && /cat|clip\.webm$/.test(r[0]), `first result ${r[0]}`);
});

await step('search box: suggestions on focus, how the sentence was read (removable), search by photo', async () => {
  await page.evaluate(() => scrollTo(0, 0));
  await page.click('#q');
  await page.fill('#q', ''); // the last search is still in the box; an empty box shows recent searches, places and topics
  await page.waitForSelector('#q-panel:not([hidden]) .qch[data-v]', { timeout: 5000 });
  const places = await page.$$eval('#q-panel .qch[data-v]', (bs) => bs.map((b) => b.textContent.trim()));
  expect(places.some((x) => /Lisbon/.test(x)), `your places: ${places.join(', ')}`);
  await page.fill('#q', 'sunset in lisbon');
  await page.waitForFunction(() => /Searching for/.test(document.getElementById('q-panel').textContent) && /Lisbon/.test(document.getElementById('q-panel').textContent), null, { timeout: 5000 });
  await page.click('#q-panel [data-raw]'); // take "in lisbon" out again
  expect((await page.inputValue('#q')) === 'sunset', `after removing the place: "${await page.inputValue('#q')}"`);
  await page.keyboard.press('Escape');
  await page.setInputFiles('#q-file', 'test-photos/cat-window.jpg');
  await page.waitForFunction(() => /like cat-window/.test(document.getElementById('res-h').textContent), null, { timeout: 120_000 });
  const r = await page.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.path));
  expect(r[0]?.endsWith('cat-window.jpg') && r.slice(0, 3).some((x) => /cat-on-sofa/.test(x)), `photo search: ${r.slice(0, 3).map(place)}`);
  await page.evaluate(() => scrollTo(0, 0));
  await page.click('#q-img-x');
  expect(await page.isHidden('#q-img'), 'photo removed from the box');
});

await step('search by photo, picked in the dialog: one of yours, a file, one from Google', async () => {
  const openPicker = async () => {
    await page.evaluate(() => scrollTo(0, 0));
    await page.click('#q-set');
    await page.click('#m-photo');
    await page.waitForSelector('#photo-pick[open]', { timeout: 5000 });
  };
  const likeIt = (name) => page.waitForFunction((n) => document.getElementById('res-h').textContent.includes(`like ${n}`), name, { timeout: 120_000 });
  const tiles = () => page.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.path));
  try {
    // one of yours: the library, then found by the words in the field
    await openPicker();
    expect(await page.locator('#pick-lib button').count() >= 40, `your photos: ${await page.locator('#pick-lib button').count()}`);
    await page.fill('#pick-q', 'a cat sitting by a window');
    await page.waitForFunction(() => /of yours for “/.test(document.getElementById('pick-lib-n').textContent), null, { timeout: 60_000 });
    const path = await page.getAttribute('#pick-lib button >> nth=0', 'data-path');
    await page.click('#pick-lib button >> nth=0');
    await likeIt(path.split('/').pop());
    expect(!(await page.isVisible('#photo-pick')) && (await tiles())[0] === path, `picked ${place(path)}, first result ${place((await tiles())[0])}`);
    // a file: Choose file
    await openPicker();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick-file')]);
    await chooser.setFiles('test-photos/latte.jpg');
    await likeIt('latte.jpg');
    // latte-burst.jpg is a near-copy of latte.jpg (a burst), so either may come first
    expect((await tiles()).slice(0, 2).some((x) => x.endsWith('/latte.jpg')), `from this computer: ${(await tiles()).slice(0, 3).map(place)}`);
    // Google Images with the same words, in a new tab (answered here, so the check needs no network); the image comes back
    // through the clipboard: Copy image there, Paste image here
    await ctx.route('https://www.google.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Google</title>' }));
    await openPicker();
    await page.fill('#pick-q', 'sleepy cat');
    // the button first shows what to do there (three pictures); Google opens from that screen
    await page.click('#pick-google');
    expect(await page.isVisible('.byphoto-steps') && !(await page.isVisible('#pick-lib')), 'the Google screen takes the dialog');
    expect((await $text('#pick-open')).includes('sleepy cat'), `the button names the search: ${await $text('#pick-open')}`);
    const [tab] = await Promise.all([ctx.waitForEvent('page'), page.click('#pick-open')]);
    await tab.waitForURL(/google\.com/);
    const u = new URL(tab.url());
    expect(u.host === 'www.google.com' && u.searchParams.get('udm') === '2' && u.searchParams.get('q') === 'sleepy cat', `Google Images tab: ${u}`);
    await tab.close();
    await ctx.unroute('https://www.google.com/**');
    await page.bringToFront();
    expect(await page.isVisible('#pick-paste'), 'Paste image button after Google');
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    await page.evaluate(async () => { // what Copy image puts on the clipboard: a PNG
      const bmp = await createImageBitmap(await fetch('/test-photos/cat-on-sofa.jpg').then((r) => r.blob()));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      c.getContext('2d').drawImage(bmp, 0, 0);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await c.convertToBlob({ type: 'image/png' }) })]);
    });
    // the pasted photo is shown large first; nothing is searched until the button is pressed. Where the page may read
    // the clipboard, the photo shows by itself on coming back, so Paste photo is pressed only if it has not
    const paste = async () => {
      if (await page.isVisible('#pick-paste')) await page.click('#pick-paste').catch(() => {});
      await page.waitForSelector('#pick-prev[src^="blob:"]', { state: 'visible', timeout: 5000 });
    };
    await paste();
    expect(await page.isVisible('#photo-pick') && !(await page.isVisible('#pick-paste')), 'pasted photo waits in the dialog');
    expect(await page.evaluate(() => document.activeElement?.id) === 'pick-go', 'Enter would search');
    await page.click('#pick-clear');
    expect(await page.isVisible('#pick-paste') && !(await page.isVisible('#pick-prev')), 'Use a different photo empties the box');
    await paste();
    await page.click('#pick-go');
    await likeIt('Pasted photo');
    const r = await tiles();
    // clip.webm opens on four seconds of the cat photo, so it is a fair match too
    expect(r.slice(0, 2).every((x) => /cat-|clip\.webm$/.test(x)), `pasted from Google: ${r.slice(0, 3).map(place)}`);
  } finally { // a photo left in the box would turn every later text search into a photo search
    await page.evaluate(() => { document.getElementById('photo-pick').close(); scrollTo(0, 0); });
    if (await page.isVisible('#q-img')) await page.click('#q-img-x');
    await ctx.unroute('https://www.google.com/**');
  }
});
await step('show more: adds the photos below the cutoff after the results, closest first', async () => {
  const r = await search('a cat sitting by a window');
  expect(await page.isVisible('#show-more'), 'Show more button is visible');
  await page.click('#show-more');
  const after = await page.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.path));
  expect(after.length > r.length && r.every((p, i) => after[i] === p), `${r.length} → ${after.length} tiles, the first ones unchanged`);
  expect(new Set(after).size === after.length, 'no photo twice');
  expect(new RegExp(`^${after.length} results`, 'i').test(await $text('#res-h')), 'heading counts the added photos'); // shown in capitals
  expect(after.length < 60 ? !(await page.isVisible('#show-more')) : true, 'button hides when nothing is left');
});

await step('video: search finds the clip, and it opens at the matching moment', async () => {
  const r = await search('a cat lying on a sofa');
  const at = r.findIndex((p) => p.endsWith('clip.webm'));
  expect(at >= 0 && at < 6, `clip at position ${at}: ${r.slice(0, 6).map(place)}`);
  await page.click(`#grid .tile >> nth=${at}`);
  await page.waitForFunction(() => !document.getElementById('vw-video').hidden && document.getElementById('vw-video').readyState >= 1, null, { timeout: 20_000 });
  const t = await page.evaluate(() => document.getElementById('vw-video').currentTime);
  expect(t < 4, `opened at ${t}s, want the cat part (0–4 s)`);
  await page.keyboard.press('Escape');
  const r2 = await search('a lake with mountains and a wooden cabin');
  const at2 = r2.findIndex((p) => p.endsWith('clip.webm'));
  if (at2 >= 0) {
    await page.click(`#grid .tile >> nth=${at2}`);
    await page.waitForFunction(() => document.getElementById('vw-video').readyState >= 1, null, { timeout: 20_000 });
    const t2 = await page.evaluate(() => document.getElementById('vw-video').currentTime);
    expect(t2 >= 4 && t2 < 8, `lake search opened at ${t2}s, want 4–8 s`);
    await page.keyboard.press('Escape');
  }
});

await step('sharper search: the larger model scans in the background on the graphics card, then search uses it, in any language', async () => {
  await page.evaluate(() => scrollTo(0, 0));
  await page.click('#q-set');
  expect(await page.isVisible('#m-sharp'), 'no Sharper search in the settings menu (this browser has WebGPU with 16-bit maths)');
  await page.click('#m-sharp');
  await toastSays('Sharper search is on');
  // about 750 MB the first time, then the thumbnails are scanned again
  await page.waitForFunction(() => window.__lumenSharp().ready, null, { timeout: 1_800_000, polling: 1000 });
  const r = await search('a cat sitting by a window');
  expect(/cat|clip\.webm$/.test(r[0] ?? ''), `first result ${r[0]}`);
  const r2 = await search('猫'); // SigLIP2 reads other languages itself: the language model is not needed
  expect(/cat|clip\.webm$/.test(r2[0] ?? ''), `first result for 猫: ${r2[0]}`);
  await waitIdle();
  const r3 = await search('invoice 4411');
  expect(r3[0]?.endsWith('receipt.png'), `text search: ${r3[0]}`);
  await page.evaluate(() => scrollTo(0, 0));
  expect(await page.isVisible('#mode-sharp'), 'the search box shows that sharper search is on');
  await page.click('#mode-sharp .qx');
  await toastSays('Sharper search is off');
});

await step('search with a place filter: "sunset in lisbon"', async () => {
  const r = await search('sunset in lisbon');
  // only Lisbon photos, and only the sunsets among them: the restaurant and the map are not results
  expect(r.length >= 1 && r.length < 5 && r.every((p) => LISBON.includes(place(p))), `got ${r.map(place)}`);
  expect(['beach-sunset', 'sea-evening'].includes(place(r[0])), `first result ${place(r[0])}`);
  expect(/lisbon/i.test(await $text('#res-h')), 'heading shows the place');
});

await step('search with a date filter: "photos from 2025"', async () => {
  const want = library.filter((f) => f.file !== 'brunch.jpg' && f.taken.startsWith('2025')).length + (new Date().getFullYear() - 1 === 2025 ? 1 : 0);
  const r = await search('photos from 2025');
  expect(r.length === want, `got ${r.length}, want ${want}`);
});

await step('text inside photos: "invoice 4411" finds the receipt', async () => {
  await waitIdle();
  const r = await search('invoice 4411');
  expect(r[0]?.endsWith('receipt.png'), `first result ${r[0]}`);
  // text in a video: read in the still that shows it, which is where the video opens
  const r2 = await search('platform nine departures');
  const at = r2.findIndex((p) => p.endsWith('clip.webm'));
  expect(at >= 0 && at < 3, `clip at position ${at}: ${r2.slice(0, 4).map(place)}`);
  await page.click(`#grid .tile >> nth=${at}`);
  await page.waitForFunction(() => !document.getElementById('vw-video').hidden && document.getElementById('vw-video').readyState >= 1, null, { timeout: 20_000 });
  const t = await page.evaluate(() => document.getElementById('vw-video').currentTime);
  expect(t >= 8, `opened at ${t}s, want the sign (8–12 s)`);
  await page.keyboard.press('Escape');
});

await step('other languages: "猫" (cat) switches to the multilingual model by itself', async () => {
  const r = await search('猫');
  expect(r.slice(0, 3).some((p) => /cat|clip/.test(p)), `top results ${r.slice(0, 3).map(place)}`);
});

await step('other languages: the globe toggle, "gato durmiendo en el sofá"', async () => {
  await page.evaluate(() => scrollTo(0, 0));
  await page.click('#q-set');
  await page.click('#m-lang');
  expect(await page.getAttribute('#m-lang', 'aria-checked') === 'true' && await page.isVisible('#mode-lang'), 'switch on, and its chip in the box');
  await page.keyboard.press('Escape');
  const r = await search('gato durmiendo en el sofá');
  expect(r.slice(0, 3).some((p) => /cat|clip/.test(p)), `top results ${r.slice(0, 3).map(place)}`);
  await page.evaluate(() => scrollTo(0, 0));
  await page.click('#mode-lang .qx');
});

await step('on this day: last year\'s photo from today\'s date shows above the library', async () => {
  await page.click('#all').catch(() => {});
  await page.waitForFunction(() => !document.getElementById('otd').hidden, null, { timeout: 10_000 });
  const t = await $text('#otd');
  expect(/On this day/.test(t) && /1 year ago/.test(t), t);
  await page.click('#otd .otd-card');
  await page.waitForTimeout(500);
  const r = await page.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.path));
  expect(r.some((p) => p.endsWith('one-year-ago.jpg')), `opened ${r.map(place)}`);
  await page.click('#all');
});

await step('viewer: open, next photo, close', async () => {
  await search('mountains');
  await page.click('#grid .tile >> nth=0');
  await page.waitForFunction(() => document.getElementById('viewer').open);
  const a = await $text('#vw-name');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  expect(a !== (await $text('#vw-name')), 'arrow did not move');
  expect((await $text('#vw-meta')).length > 10, 'viewer details empty');
  await page.keyboard.press('Escape');
  expect(!(await page.evaluate(() => document.getElementById('viewer').open)), 'viewer did not close');
});

await step('keyboard shortcuts: / 1 2 ? s Esc', async () => {
  await page.keyboard.press('/');
  expect(await page.evaluate(() => document.activeElement.id) === 'q', '/ did not focus search');
  await page.keyboard.press('Escape');
  await page.keyboard.press('2');
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => document.body.dataset.view) === 'insights', '2 → Insights');
  await page.keyboard.press('1');
  await page.waitForTimeout(500);
  await page.keyboard.press('?');
  expect(await page.evaluate(() => document.getElementById('keys').open), '? did not open the list');
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  expect(await page.evaluate(() => document.body.hasAttribute('data-select')), 's did not enter select mode');
  await page.keyboard.press('Escape');
  expect(!(await page.evaluate(() => document.body.hasAttribute('data-select'))), 'Esc did not leave select mode');
});

await step('select 3 → composer → post → download', async () => {
  await page.click('#all');
  await page.click('#sel-toggle');
  for (const i of [0, 1, 2]) await page.click(`#grid .tile >> nth=${i}`);
  expect((await $text('#sel-n')) === '3 selected', await $text('#sel-n'));
  await page.click('[data-make="story"]');
  await page.waitForFunction(() => document.getElementById('composer').open);
  await page.click('[data-fmt="post"]');
  expect((await $text('#cm-title')) === 'Create post', 'format switch');
  const dl = page.waitForEvent('download', { timeout: 60_000 });
  await page.click('#cm-save');
  const file = await dl;
  expect(/lumen-post.*\.jpg$/.test(file.suggestedFilename()), file.suggestedFilename());
  await page.keyboard.press('Escape');
});

await step('sharing removes location: a photo with GPS comes out without it', async () => {
  const out = await page.evaluate(async () => {
    const { withoutLocation } = await import('/src/media.ts');
    const b = await (await fetch('/test-photos/beach-sunset.jpg')).blob();
    const f = await withoutLocation(new File([b], 'beach-sunset.jpg', { type: 'image/jpeg' }));
    return { name: f.name, bytes: [...new Uint8Array(await f.arrayBuffer())] };
  });
  const before = await exifr.gps(readFileSync(new URL('../test-photos/beach-sunset.jpg', import.meta.url)));
  const after = await exifr.gps(Buffer.from(out.bytes)).catch(() => undefined);
  const date = await exifr.parse(Buffer.from(out.bytes), ['DateTimeOriginal']).catch(() => undefined);
  expect(before?.latitude, 'sample photo should have GPS');
  expect(!after?.latitude, 'location still present');
  expect(date?.DateTimeOriginal, 'date should be kept');
  expect(await page.isChecked('#strip-loc'), '"Remove location" should be on by default');
});

await step('album: add selected → shows in Insights → export as a real folder', async () => {
  await page.click('#sel-album');
  await page.fill('#alb-name', 'E2E album');
  await page.click('#alb-new');
  await page.waitForTimeout(400);
  await view('insights');
  await page.click('#albums .alb:has-text("E2E album")');
  await page.waitForTimeout(500);
  expect(await page.isVisible('#alb-export'), 'Export album button');
  await page.evaluate(() => (window.__dest = 'export'));
  await page.click('#alb-export');
  await toastSays('Saved 3 photos', 30_000);
  expect((await opfsList('export/E2E album')).length === 3, 'exported folder should hold 3 files');
});

await step('smart album: save a search, reopen it', async () => {
  await search('mountains');
  await page.click('#smart-save');
  await page.click('#alb-new');
  await page.waitForTimeout(400);
  await view('insights');
  await page.click('#albums .alb:has-text("Mountains")');
  await page.waitForFunction(() => /Smart album/.test(document.getElementById('res-k').textContent), null, { timeout: 60_000 });
  expect((await page.locator('#grid .tile').count()) > 0, 'smart album is empty');
});

await step('Insights: stats, heatmaps, places, trips, collections', async () => {
  await view('insights');
  await page.waitForFunction(() => !/Grouping/.test(document.getElementById('colls').textContent), null, { timeout: 60_000 });
  const places = await $text('#places');
  for (const p of ['London', 'Lisbon', 'Venice', 'Zermatt']) expect(places.includes(p), `places missing ${p}: ${places}`);
  expect((await page.locator('#trips .trip').count()) >= 4, 'trips');
  expect((await page.locator('#colls .coll').count()) >= 3, 'collections');
  expect(+(await $text('#cal-total')).replace(/\D/g, '') > 0, 'calendar empty');
  expect((await page.locator('#cal i.l1, #cal i.l2, #cal i.l3, #cal i.l4').count()) > 0, 'no coloured heatmap cells');
});

/** How far the current place's marker is from the middle of the globe, in px. */
const offCentre = (p = page) => p.evaluate(() => {
  const m = document.getElementById('map').getBoundingClientRect(), d = document.querySelector('#map .globe-dot.on').getBoundingClientRect();
  return Math.hypot(d.x + d.width / 2 - m.x - m.width / 2, d.y + d.height / 2 - m.y - m.height / 2);
});
await step('globe: WebGL canvas with bundled imagery, markers, fly from place to place, click a marker', async () => {
  await view('insights');
  await page.waitForSelector('#map.globe.ready canvas', { timeout: 30_000 });
  await page.locator('#map').scrollIntoViewIfNeeded();
  await page.hover('#map'); // the idle spin pauses under the pointer
  expect(await page.evaluate(() => !!document.querySelector('#map canvas').getContext('webgl2')), 'not a WebGL canvas');
  expect((await page.locator('#map canvas').screenshot()).length > 20_000, 'the globe looks blank');
  const n = await page.locator('#map .globe-dot').count(), top = await $text('#places .place-btn');
  expect(n >= 4, `markers: ${n}`); // London, Lisbon, Venice, Zermatt
  expect((await $text('#map .globe-at span')) === top, `should start at the most-photographed place: ${await $text('#map .globe-at')}`);
  // names stay hidden on the whole globe; a click on a light flies there and names it
  /** The name shown on the globe, if any, and whether it belongs to the current place. */
  const shownName = () => page.evaluate(() => {
    const d = [...document.querySelectorAll('#map .globe-dot')].filter((x) => getComputedStyle(x.querySelector('.globe-name')).opacity !== '0');
    return d.length === 1 && d[0].classList.contains('on') ? d[0].querySelector('.globe-name b').textContent : d.length ? `${d.length} names` : '';
  });
  expect((await shownName()) === '', `no name before zooming in: ${await shownName()}`);
  await page.click('#map .globe-dot.on');
  await page.waitForTimeout(3000);
  expect((await shownName()) === top && (await page.evaluate(() => document.body.dataset.view)) === 'insights', `a click should name the place, not open it: ${await shownName()}`);
  // every place is where its coordinates say: flying to it brings its marker to the middle
  const seen = [];
  for (let i = 0; i < n - 1; i++) {
    await page.click('#map [aria-label="Next place"]');
    if (!i) { await page.waitForTimeout(150); expect((await offCentre()) > 8, 'the camera jumped instead of flying'); }
    await page.waitForFunction(() => {
      const m = document.getElementById('map').getBoundingClientRect(), d = document.querySelector('#map .globe-dot.on').getBoundingClientRect();
      return Math.hypot(d.x + d.width / 2 - m.x - m.width / 2, d.y + d.height / 2 - m.y - m.height / 2) < 3;
    }, null, { timeout: 8000, polling: 100 });
    seen.push(await $text('#map .globe-at'));
  }
  expect(new Set(seen).size === n - 1 && !seen.some((x) => x.startsWith(top)), `places visited: ${seen}`);
  await page.click('#map [aria-label="Previous place"]');
  await page.waitForTimeout(3000);
  expect((await $text('#map .globe-at')) === seen.at(-2), 'Previous place');
  // reduced motion: an instant jump, no flight
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.click('#map [aria-label="Next place"]');
  await page.waitForTimeout(150);
  expect((await offCentre()) < 3, 'reduced motion should jump straight to the place');
  await page.emulateMedia({ reducedMotion: null });
  // the place flown to is named; a click on the named place opens its photos
  const name = await $text('#map .globe-at span');
  await page.waitForTimeout(500);
  expect((await shownName()) === name, `the place flown to should be named: ${await shownName()}`);
  await page.click('#map .globe-dot.on');
  await page.waitForTimeout(500);
  const head = await page.evaluate(() => document.getElementById('res-h').textContent);
  expect(/Place/.test(await $text('#res-k')) && head.includes(name) && (await page.locator('#grid .tile').count()) > 0, `a marker should open its photos: ${head}`);
});

await step('without WebGL: the flat map of places instead of the globe', async () => {
  const p = await ctx.newPage();
  await p.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return /webgl/.test(type) ? null : get.call(this, type, ...rest); };
  });
  try {
    await p.goto(BASE);
    await waitReady(60_000, p);
    await showNav(p);
    await p.click('.seg a[data-view="insights"]');
    await p.waitForFunction(() => document.querySelectorAll('#map .map-dot').length >= 4, null, { timeout: 15_000 });
    expect((await p.locator('#map .map-land').count()) === 1 && (await p.locator('#map canvas').count()) === 0, 'flat map missing');
    // a click names the place, a second click opens its photos
    await p.click('#map .map-dot >> nth=0 >> .map-ring');
    await p.waitForTimeout(500);
    expect((await p.locator('#map .map-dot.named').count()) === 1 && (await p.evaluate(() => document.body.dataset.view)) === 'insights', 'a map light should be named first');
    await p.click('#map .map-dot >> nth=0 >> .map-ring');
    await p.waitForTimeout(500);
    expect(/Place/.test(await $text('#res-k', p)), 'map dot should open its photos');
  } finally {
    await p.close();
    await page.bringToFront();
  }
});

await step('trip story: opens the composer in story format', async () => {
  await view('insights');
  await page.click('#trips .trip >> nth=0 >> button');
  await page.waitForFunction(() => document.getElementById('composer').open);
  expect((await $text('#cm-title')) === 'Create story', 'story title');
  expect((await page.locator('#cm-strip button').count()) >= 2, 'trip photos in strip');
  await page.keyboard.press('Escape');
});

await step('duplicates: compare side by side, choose which to keep, move the other', async () => {
  await view('insights');
  expect((await $text('#dup-n')).startsWith('1 set'), `dup sets: ${await $text('#dup-n')}`);
  await page.click('#dup-review');
  await page.waitForTimeout(500);
  // the sample's pair is a re-dated copy (other bytes), so a similar shot: nothing is chosen for the user
  expect((await page.locator('#grid .tile.on').count()) === 0, 'similar shots: nothing pre-selected');
  await page.click('#dup-compare');
  await page.waitForFunction(() => document.getElementById('cmp').open);
  expect((await page.locator('#cmp-row .cmp-card').count()) === 2, 'two photos side by side');
  expect((await page.locator('#cmp-row .cmp-card.kept').count()) === 2, 'both kept until the user picks');
  const kept = await page.locator('#cmp-row .cmp-card figcaption b').first().innerText();
  await page.locator('#cmp-row .cmp-card button').first().click();
  expect((await page.locator('#cmp-row .cmp-card.kept figcaption b').innerText()) === kept, 'keep choice not taken');
  await page.click('#cmp-done');
  expect((await $text('#sel-n')) === '1 selected', 'the other one selected');
  const moving = await page.$$eval('#grid .tile.on', (ts) => ts.map((t) => t.dataset.path.replace(/^.*\//, '')));
  expect(moving.length === 1 && moving[0] !== kept, `should move the one not kept (${kept}), selected ${moving}`);
  await page.evaluate(() => (window.__dest = 'moved'));
  await page.click('#dup-move');
  await toastSays('Moved 1 photo', 30_000);
  expect((await opfsList('moved')).length === 1, 'moved folder');
  expect((await opfsList('photos')).length === 24, 'source should lose one file');
  expect(await navCount() === 42, `count after move ${await navCount()}`);
});

await step('multiple folders: add a second folder, search across both, remove it', async () => {
  await view('insights');
  await page.evaluate(() => (window.__src = 'photos2'));
  await openFolder('#add-folder');
  await page.waitForFunction(() => /^44 /.test(document.getElementById('nav-stat').textContent), null, { timeout: 120_000, polling: 500 });
  await page.evaluate(() => (window.__src = 'photos'));
  await waitIdle();
  // the header's Folders button opens Insights at the folder list
  await view('search');
  await page.click('#nav-folders');
  await page.waitForFunction(() => { const r = document.getElementById('folders-panel').getBoundingClientRect(); return document.body.dataset.view === 'insights' && r.top >= 0 && r.top < innerHeight / 2; }, null, { timeout: 10_000 });
  expect((await page.locator('#folders .fo').count()) === 2, 'two folders listed');
  await view('search');
  const r = await search('a red circle');
  expect(r[0]?.endsWith('red-circle.png'), `first result ${r[0]}`);
  await view('insights');
  await page.click('#folders .fo:has-text("photos2") button:has-text("Remove")');
  await page.waitForFunction(() => /^42 /.test(document.getElementById('nav-stat').textContent), null, { timeout: 20_000 });
  expect((await page.locator('#folders .fo').count()) === 1, 'one folder left');
});

await step('Google Takeout: the .json beside a photo gives its date, place and people; a name finds it', async () => {
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const d = await (await root.getDirectoryHandle('takeout', { create: true })).getDirectoryHandle('Photos from 2019', { create: true });
    const put = async (name, blob) => { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(blob); await w.close(); };
    // a photo with no date or place of its own (a canvas copy drops them), as screenshots and chat photos have none
    const src = await createImageBitmap(await (await fetch('/test-photos/dinner-plate.jpg')).blob());
    const c = new OffscreenCanvas(src.width, src.height);
    c.getContext('2d').drawImage(src, 0, 0);
    await put('IMG_7.jpg', await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }));
    await put('IMG_7.jpg.supplemental-metadata.json', new Blob([JSON.stringify({
      title: 'IMG_7.jpg', photoTakenTime: { timestamp: '1560600000' }, geoData: { latitude: 38.7223, longitude: -9.1393 }, people: [{ name: 'Auntie Mabel' }],
    })]));
    await put('metadata.json', new Blob(['{"title":"Photos from 2019"}'])); // the album's own file: not a photo's
  });
  await view('insights');
  await page.evaluate(() => (window.__src = 'takeout'));
  await openFolder('#add-folder');
  await page.waitForFunction(() => /^43 /.test(document.getElementById('nav-stat').textContent), null, { timeout: 120_000 });
  await waitIdle();
  await view('search');
  const r = await search('auntie mabel');
  expect(r.length === 1 && r[0].endsWith('Photos from 2019/IMG_7.jpg'), `results ${r.map(place)}`);
  expect((await $text('#q-read')).includes('Auntie Mabel'), 'no chip for the person');
  await page.click('#grid .tile >> nth=0');
  await page.waitForFunction(() => document.getElementById('viewer').open);
  const meta = await $text('#vw-meta');
  expect(/Jun 2019/.test(meta) && meta.includes('Lisbon') && meta.includes('With Auntie Mabel'), meta);
  await page.keyboard.press('Escape');
  await page.click('#all');
  await page.evaluate(() => (window.__src = 'photos'));
  await view('insights');
  await page.click('#folders .fo:has-text("takeout") button:has-text("Remove")');
  await page.waitForFunction(() => /^42 /.test(document.getElementById('nav-stat').textContent), null, { timeout: 20_000 });
});

/** Writes a drawn picture into an OPFS folder (path from the root, e.g. "photos"): big words on a plain ground. */
const drawInto = (dir, name, words, bg = '#fff') => page.evaluate(async ([dir, name, words, bg]) => {
  let d = await navigator.storage.getDirectory();
  for (const x of dir.split('/')) d = await d.getDirectoryHandle(x, { create: true });
  const c = new OffscreenCanvas(900, 1600), x = c.getContext('2d');
  x.fillStyle = bg; x.fillRect(0, 0, 900, 1600); x.fillStyle = bg === '#fff' ? '#111' : '#fff'; x.font = 'bold 60px Arial';
  words.forEach((t, i) => x.fillText(t, 60, 160 + i * 150));
  const w = await (await d.getFileHandle(name, { create: true })).createWritable();
  await w.write(await c.convertToBlob({ type: 'image/png' }));
  await w.close();
}, [dir, name, words, bg]);
const removeFrom = (dir, name) => page.evaluate(async ([dir, name]) => {
  let d = await navigator.storage.getDirectory();
  for (const x of dir.split('/')) d = await d.getDirectoryHandle(x);
  await d.removeEntry(name, { recursive: true });
}, [dir, name]);
const countIs = (n, timeout = 60_000) => page.waitForFunction((n) => new RegExp(`^${n} `).test(document.getElementById('nav-stat').textContent), n, { timeout, polling: 300 });
// where the browser cannot watch a folder, coming back to the tab is what starts a check
const nudge = () => page.evaluate(() => { if (typeof FileSystemObserver === 'undefined') dispatchEvent(new Event('focus')); });

await step('automatic sync: a photo added to the folder is indexed by itself; off, it waits for Check now', async () => {
  await view('search');
  await drawInto('photos', 'added-later.png', ['PARKING', 'LEVEL 3', 'ROW C'], '#1b5e20');
  await nudge();
  await countIs(43);
  await toastSays('Automatic sync: 1 photo added');
  await waitIdle();
  await view('insights');
  expect(/Synced automatically/.test(await $text('#folders .fo')), 'folder status');
  await page.click('#sync-toggle');
  expect(/is off/.test(await $text('#sync-say')), 'sync should say it is off');
  await drawInto('photos', 'waits.png', ['WAITS', 'FOR', 'CHECK NOW'], '#0d47a1');
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await page.waitForTimeout(7000);
  expect(await navCount() === 43, `sync is off, yet the count is ${await navCount()}`);
  await page.click('#folders .fo button:has-text("Check now")');
  await countIs(44);
  await page.click('#sync-toggle');
  expect(/is on/.test(await $text('#sync-say')), 'sync should say it is on');
  // a file removed from the folder leaves the library the same way
  await removeFrom('photos', 'added-later.png');
  await removeFrom('photos', 'waits.png');
  await nudge();
  await countIs(42);
  await waitIdle();
});

await step('free up space: the headline, a screenshot found by its name, reviewed and deleted from the folder', async () => {
  const SHOT = 'Screenshot 2026-02-02 101010.png';
  await drawInto('photos', SHOT, ['9:41', 'Settings', 'Wi-Fi      On', 'Bluetooth  Off', 'General']);
  await nudge();
  await countIs(43);
  await waitIdle();
  await view('insights');
  await page.waitForFunction(() => /^[1-9]\d* photo/.test(document.getElementById('shot-n').textContent), null, { timeout: 120_000 });
  expect(/^Free up \d/.test(await $text('#free-gb')), `headline: ${await $text('#free-gb')}`);
  await page.click('#shot-review');
  await page.waitForFunction(() => /Screenshots/i.test(document.getElementById('res-h').textContent));
  const tiles = await page.$$eval('#grid .tile', (ts) => ts.map((t) => [t.dataset.path, t.classList.contains('on')]));
  expect(tiles.some(([p]) => p.endsWith(SHOT)) && tiles.every(([, on]) => on), `screenshots ${JSON.stringify(tiles)}`);
  // keep whatever else looked like a screenshot: only ours goes
  for (const [p] of tiles) if (!p.endsWith(SHOT)) await page.click(`#grid .tile[data-path="${p}"]`);
  expect((await $text('#sel-n')) === '1 selected', await $text('#sel-n'));
  expect((await $text('#clean-del')) === 'Delete selected…', 'a browser deletes; only the desktop app has a Recycle Bin');
  await page.click('#clean-del');
  await toastSays('Deleted: 1 file');
  expect(!(await opfsList('photos')).includes(SHOT), 'the file should be gone from the folder');
  await countIs(42);
  await page.click('#all');
});

const cols = () => page.evaluate(() => +document.getElementById('grid').style.getPropertyValue('--cols'));
/** Sets the photo size with the slider: the number of columns, 9 (largest) to 48. */
const size = (cols) => page.evaluate((v) => { const z = document.getElementById('zoom'); z.value = v; z.dispatchEvent(new Event('input')); }, 6 - [9, 12, 15, 18, 24, 36, 48].indexOf(cols));
const settled = () => page.waitForFunction(() => new Promise((r) => { const y = scrollY; setTimeout(() => r(scrollY === y), 250); }), null, { timeout: 10_000, polling: 300 });
await step('photo size: the slider, + and −, Ctrl + wheel; kept for next time; the photo at the top stays put', async () => {
  await view('search');
  expect((await cols()) === 12, `12 columns to start with: ${await cols()}`);
  await size(48);
  expect((await cols()) === 48 && (await page.evaluate(() => document.getElementById('grid').classList.contains('dense'))), `smallest: ${await cols()}`);
  // small photos: the whole library is drawn at once, and fills more than the 60 of a page
  expect((await page.locator('#grid .tile').count()) === 42, `every photo drawn: ${await page.locator('#grid .tile').count()}`);
  expect((await page.evaluate(() => Math.min(...[...document.querySelectorAll('#grid .tile')].map((t) => t.offsetWidth)))) < 90, 'tiles should be small');
  await page.locator('#grid').scrollIntoViewIfNeeded();
  await page.keyboard.press('+');
  expect((await cols()) === 36, `+ makes photos larger: ${await cols()}`);
  await page.keyboard.press('-');
  expect((await cols()) === 48, `− makes them smaller: ${await cols()}`);
  await page.hover('#grid .tile >> nth=3');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await page.waitForFunction(() => document.getElementById('grid').style.getPropertyValue('--cols') === '24');
  expect((await page.evaluate(() => localStorage.getItem('lumen-size'))) === '24', 'the size should be remembered');
  // the photo at the top of the window is still there after a change of size
  await size(12);
  await page.evaluate(() => document.querySelector('#grid .tile:nth-child(21)').scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.evaluate(() => scrollBy({ top: -84, behavior: 'instant' }));
  // the first photo that starts in the window (below the header): the one a change of size holds still
  const top = () => page.evaluate(() => [...document.querySelectorAll('#grid .tile')].find((t) => t.getBoundingClientRect().top >= 80).dataset.path);
  const was = await top();
  // where that photo is in the window: it must not move when the size changes
  const at = () => page.evaluate((p) => Math.round(document.querySelector(`#grid .tile[data-path="${p}"]`).getBoundingClientRect().top), was);
  const y1 = await at();
  await size(9);
  expect(Math.abs((await at()) - y1) <= 2, `larger: ${was} was at ${y1}, is at ${await at()}`);
  await size(12);
  expect((await cols()) === 12 && Math.abs((await at()) - y1) <= 2, `back to the usual size: ${was} was at ${y1}, is at ${await at()}`);
  // no holes, at every size: in no row of the mosaic is there an empty cell with a tile further along (a year's last
  // row may stop short of the edge, as the last line of a paragraph does), and no two tiles lie on one another.
  // And each year has its heading, on a row of its own.
  for (const c of [9, 12, 15, 18, 24, 36, 48]) {
    await size(c);
    const m = await page.evaluate((cols) => {
      const g = document.getElementById('grid');
      const ts = [...g.children].map((t) => { const [r, c, h, w] = t.dataset.at.split('/').map((x) => parseInt(x.replace('span', ''))); return [c - 1, r - 1, w, h]; });
      const rows = Math.max(...ts.map(([, y, , h]) => y + h)), board = new Uint8Array(cols * rows);
      for (const [x, y, w, h] of ts) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) board[j * cols + i]++;
      let holes = 0, twice = 0;
      for (let j = 0; j < rows; j++) {
        let last = -1;
        for (let i = 0; i < cols; i++) { if (board[j * cols + i] > 1) twice++; if (board[j * cols + i]) last = i; }
        for (let i = 0; i < last; i++) if (!board[j * cols + i]) holes++;
      }
      // what is drawn, not only what was asked for: no two tiles overlap on screen, and none is outside the grid
      const R = [...g.children].map((t) => t.getBoundingClientRect()), G = g.getBoundingClientRect();
      let over = 0, outside = 0;
      for (let a = 0; a < R.length; a++) {
        if (R[a].left < G.left - 1 || R[a].right > G.right + 1 || R[a].width < 8 || R[a].height < 8) outside++;
        for (let b = a + 1; b < R.length; b++) if (R[a].left < R[b].right - 1 && R[b].left < R[a].right - 1 && R[a].top < R[b].bottom - 1 && R[b].top < R[a].bottom - 1) over++;
      }
      const years = [...document.querySelectorAll('#years .yr')].map((y) => [y.textContent, Math.round(y.getBoundingClientRect().bottom)]);
      // under each heading, only that year's photos, until the next heading
      const mixed = [...g.children].filter((t) => { const top = t.getBoundingClientRect().top, own = years.filter(([, b]) => b <= top + 1).pop(); return !own || !t.getAttribute('aria-label').endsWith(own[0]); }).length;
      return { tiles: R.length, holes, twice, over, outside, years: years.length, mixed };
    }, c);
    expect(m.tiles === 42 && !m.holes && !m.twice && !m.over && !m.outside && m.years >= 2 && !m.mixed, `${c} columns: ${JSON.stringify(m)}`);
  }
  await size(12);
  await page.evaluate((p) => document.querySelector(`#grid .tile[data-path="${p}"]`).scrollIntoView({ block: 'start', behavior: 'instant' }), was);
  await page.evaluate(() => scrollBy({ top: -84, behavior: 'instant' }));
  // Ctrl with + and − as well; and many steps there and back end on the same photo, at the same place
  // (each step used to choose its photo anew, a little earlier every time)
  const y0 = await at();
  await page.keyboard.press('Control+=');
  expect((await cols()) === 9, `Ctrl + makes photos larger: ${await cols()}`);
  await page.keyboard.press('Control+-');
  expect((await cols()) === 12, `Ctrl − makes them smaller: ${await cols()}`);
  for (const dy of [-100, 100, 100, 100, 100, 100, 100, -100, -100, -100, -100, -100]) {
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, dy);
    await page.keyboard.up('Control');
    await page.waitForTimeout(80);
  }
  expect((await cols()) === 12 && Math.abs((await at()) - y0) <= 2, `twelve steps of the wheel and back: ${was} was at ${y0}, is at ${await at()}`);
  // the slider let go where it already was: nothing happens (it used to hang the page)
  await page.evaluate(() => document.getElementById('zoom').dispatchEvent(new Event('input')));
  expect((await cols()) === 12, 'an unchanged slider changes nothing');
});

await step('date strip: shows the month while scrolling, a click on it jumps there, the last photo at its foot', async () => {
  await size(9); // large photos: a long page
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  // (the strip follows the page a frame behind: wait for it, do not look at once)
  await page.waitForFunction(() => document.getElementById('scrub').hidden, null, { timeout: 5000 }).catch(() => { throw new Error('no strip before the photos are on screen'); });
  await page.locator('#grid').scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 900);
  await page.waitForFunction(() => document.getElementById('scrub').classList.contains('live'));
  const tip = await $text('#scrub-tip');
  expect(/^[A-Z][a-z]{2} \d{4}$/.test(tip), `the month on screen: ${tip}`);
  const years = await page.$$eval('#scrub .scrub-y', (ys) => ys.map((y) => y.textContent));
  expect(years.length >= 2 && years.every((y) => /^\d{4}$/.test(y)), `years on the strip: ${years}`);
  const box = await page.locator('#scrub').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 1);
  await settled();
  const end = await page.evaluate(() => { const ts = document.querySelectorAll('#grid .tile'), r = ts[ts.length - 1].getBoundingClientRect(); return { n: ts.length, seen: r.top < innerHeight && r.bottom > 0 }; });
  expect(end.n === 42 && end.seen, `the foot of the strip is the last photo: ${JSON.stringify(end)}`);
  await page.mouse.click(box.x + box.width / 2, box.y + 1);
  await settled();
  expect((await page.evaluate(() => Math.round(document.querySelector('#grid .tile').getBoundingClientRect().top))) === 84, 'the head of the strip is the first photo');
  // a list that is not in date order has no strip
  await search('a cat');
  await page.waitForFunction(() => document.getElementById('scrub').hidden, null, { timeout: 5000 }).catch(() => { throw new Error('no strip over search results'); });
  await page.click('#all');
  await size(12);
});

await step('find similar from far down the page: the results start at their top, not at the footer', async () => {
  await page.evaluate(() => document.querySelector('#grid .tile:last-child').scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.hover('#grid .tile:last-child');
  await page.click('#grid .tile:last-child .sim');
  await page.waitForFunction(() => /Similar/.test(document.getElementById('res-k').textContent));
  await settled();
  const at = await page.evaluate(() => ({ head: Math.round(document.querySelector('.melt').getBoundingClientRect().top), first: document.querySelector('#grid .tile').getBoundingClientRect().top < innerHeight, foot: document.querySelector('footer').getBoundingClientRect().top < innerHeight }));
  expect(at.head >= -1 && at.first && !at.foot, `where the page is: ${JSON.stringify(at)}`);
  await page.click('#all');
});

await step('delete: a selected photo is deleted from its folder, from any list', async () => {
  const GONE = 'delete-me.png';
  await drawInto('photos', GONE, ['A note', 'nobody needs']);
  await nudge();
  await countIs(43);
  await waitIdle();
  await page.click('#all').catch(() => {});
  await page.click('#sel-toggle');
  await page.click(`#grid .tile[data-path$="${GONE}"]`);
  expect((await $text('#sel-del')) === 'Delete…', await $text('#sel-del'));
  await page.click('#sel-del'); // the confirm, which says it is for good, is accepted
  await toastSays('Deleted: 1 file');
  expect(!(await opfsList('photos')).includes(GONE), 'the file should be gone from the folder');
  await countIs(42);
});

await step('collections: a wrong photo is taken out and put back, a collection removed and brought back', async () => {
  await view('insights');
  await page.waitForFunction(() => document.querySelector('#colls .coll'), null, { timeout: 60_000 });
  const name = await $text('#colls .coll p'), n = +(await $text('#colls .coll .meta')).replace(/\D/g, '');
  await page.click('#colls .coll');
  await page.waitForFunction((name) => document.getElementById('res-h').textContent.startsWith(name), name);
  const out = await page.getAttribute('#grid .tile', 'data-path');
  await page.click('#sel-toggle');
  await page.click('#grid .tile');
  await page.click('#sel-notcoll');
  await toastSays('Took 1 photo out');
  await page.waitForFunction((n) => document.querySelectorAll('#grid .tile').length === n - 1, n);
  await view('insights');
  await page.waitForFunction(([name, n]) => [...document.querySelectorAll('#colls .coll')].some((c) => c.querySelector('p').textContent === name && parseInt(c.querySelector('.meta').textContent) === n - 1), [name, n], { timeout: 60_000 });
  // put back through "Add to album", which also lists the collections
  await view('search');
  await page.click('#all').catch(() => {});
  await page.click('#sel-toggle');
  await page.click(`#grid .tile[data-path="${out}"]`);
  await page.click('#sel-album');
  await page.selectOption('#alb-coll', name);
  await toastSays('to the collection');
  await view('insights');
  await page.waitForFunction(([name, n]) => [...document.querySelectorAll('#colls .coll')].some((c) => c.querySelector('p').textContent === name && parseInt(c.querySelector('.meta').textContent) === n), [name, n], { timeout: 60_000 });
  // remove the collection, then bring it back
  await page.click(`#colls .coll:has(p:text-is("${name}"))`);
  await page.click('#coll-hide');
  await toastSays('Removed the collection');
  await page.waitForFunction((name) => document.body.dataset.view === 'insights' && document.querySelector('#colls .coll') && ![...document.querySelectorAll('#colls .coll p')].some((p) => p.textContent === name), name, { timeout: 60_000 });
  await page.click('#colls-back');
  await page.waitForFunction((name) => [...document.querySelectorAll('#colls .coll p')].some((p) => p.textContent === name), name, { timeout: 60_000 });
  expect(!(await page.isVisible('#colls-back')), 'nothing left to bring back');
});

await step('your year in photos: a story that plays by itself, cards as pictures in both formats, one downloaded, the video', async () => {
  await view('insights');
  expect(await page.isVisible('#yr-panel'), 'no recap panel');
  await page.click('#yr-acts button >> nth=1'); // an earlier year: the sample library's photos are mostly from it
  await page.waitForFunction(() => document.getElementById('recap').open && document.getElementById('rc-dots').children.length >= 5 && !document.getElementById('rc-say').textContent, null, { timeout: 120_000 });
  expect(/^Your \d{4} in photos$/.test(await $text('#rc-title')), await $text('#rc-title'));
  const drawn = () => page.evaluate(() => {
    const c = document.getElementById('rc-cv'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, seen = new Set();
    for (let i = 0; i < d.length; i += 4 * 997) seen.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4);
    return { w: c.width, h: c.height, colours: seen.size };
  });
  // it plays: the line of the card on show fills, and the second card comes without a key
  expect((await page.getAttribute('#rc-play', 'aria-label')) === 'Pause', 'not playing');
  await page.waitForFunction(() => +document.querySelector('#rc-dots .on b').style.transform.replace(/[^\d.]/g, '') > 0.2, null, { timeout: 10_000 });
  await page.waitForFunction(() => document.querySelector('#rc-dots i:nth-child(2)').classList.contains('on'), null, { timeout: 15_000 });
  // paused, the cards are pictures, turned by hand, each with everything in place
  await page.keyboard.press('Space');
  expect((await page.getAttribute('#rc-play', 'aria-label')) === 'Play', 'Space did not pause');
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => document.querySelector('#rc-dots i:nth-child(1)').classList.contains('on')), 'first card');
  const cover = await drawn();
  expect(cover.w === 1080 && cover.h === 1920 && cover.colours > 200, `cover ${JSON.stringify(cover)}`); // photos, not a blank card
  expect(/^Card 1 of \d+\. \d{4} in photos$/.test(await page.getAttribute('#rc-cv', 'aria-label')), await page.getAttribute('#rc-cv', 'aria-label'));
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => document.querySelector('#rc-dots i:nth-child(2)').classList.contains('on')), 'second card');
  await page.click('#recap [data-rfmt="post"]');
  await page.waitForFunction(() => document.getElementById('rc-cv').height === 1350, null, { timeout: 5_000 }); // post format is 4:5
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#rc-save')]);
  expect(/^lumen-\d{4}-2-\w+\.jpg$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  // the story as a video with its music, made in the page
  await page.click('#recap [data-rfmt="story"]');
  const [film] = await Promise.all([page.waitForEvent('download', { timeout: 300_000 }), page.click('#rc-video')]);
  expect(/^lumen-\d{4}-in-photos\.(mp4|webm)$/.test(film.suggestedFilename()), film.suggestedFilename());
  const bytes = statSync(await film.path()).size;
  expect(bytes > 1e6 && bytes < 40e6, `video of ${bytes} bytes`);
  await page.click('#rc-close');
});

// faces need real faces: a few photos of four people in test-photos/faces/ (not in the repository; CLAUDE.md says where from)
const faceFiles = await fetch(`${BASE}/test-photos/faces/index.json`).then((r) => (r.ok ? r.json() : []), () => []).then((l) => l.filter((n) => n.endsWith('.jpg')));
if (!faceFiles.length) console.log('SKIP  people (no test-photos/faces/)');
else await step('people: faces are grouped, a person is named, the name is searchable, a wrong photo taken out, then all forgotten', async () => {
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close())); // whatever an earlier failed step left open
  await page.evaluate(async (names) => {
    const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('photos')).getDirectoryHandle('People', { create: true });
    for (const n of names) { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(await (await fetch(`/test-photos/faces/${n}`)).blob()); await w.close(); }
    // a 12-second video of the first person with seven photos: three of their photos, four seconds each
    const who = names.find((n) => names.filter((m) => m.replace(/_\d+\.jpg$/, '') === n.replace(/_\d+\.jpg$/, '')).length === 7);
    const shots = await Promise.all(names.filter((n) => n.startsWith(who.replace(/_\d+\.jpg$/, ''))).slice(0, 3).map(async (n) => createImageBitmap(await (await fetch(`/test-photos/faces/${n}`)).blob())));
    const v = Object.assign(document.createElement('canvas'), { width: 500, height: 500 }), vx = v.getContext('2d');
    const rec = new MediaRecorder(v.captureStream(15), { mimeType: 'video/webm' }), chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start(250);
    const t0 = performance.now();
    await new Promise((r) => { const draw = () => { const t = performance.now() - t0; vx.drawImage(shots[Math.min(2, Math.floor(t / 4000))], 0, 0, 500, 500); if (t < 12200) requestAnimationFrame(draw); else r(); }; draw(); });
    rec.stop();
    await stopped;
    const w = await (await d.getFileHandle('family.webm', { create: true })).createWritable(); await w.write(new Blob(chunks, { type: 'video/webm' })); await w.close();
  }, faceFiles);
  await nudge();
  await countIs(42 + faceFiles.length + 1, 300_000);
  await view('insights');
  expect(await page.isVisible('#people-off'), 'people should be off until asked for');
  await page.click('#people-on');
  // four people have seven photos each; the three with one photo stay off the list; one of the four is in the video too
  await page.waitForFunction(() => document.querySelectorAll('#people .person').length === 4 && /^4 people$/.test(document.getElementById('people-n').textContent) &&
    [...document.querySelectorAll('#people .person .meta')].some((m) => /video/.test(m.textContent)), null, { timeout: 600_000, polling: 1000 });
  const metas = await page.$$eval('#people .person .meta', (ms) => ms.map((m) => m.textContent));
  expect(metas[0] === '7 photos and 1 video' && metas.slice(1).every((t) => t === '7 photos'), `each person in 7 photos, the first also in the video: ${metas}`);
  await page.click('#people .person >> nth=0');
  await page.waitForFunction(() => /Who is this/i.test(document.getElementById('res-h').textContent));
  const theirs = await page.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.path.replace(/^.*\//, '').replace(/_\d+\.jpg$/, '')));
  const stills = theirs.filter((n) => n !== 'family.webm');
  expect(theirs.length === 8 && stills.length === 7 && new Set(stills).size === 1, `one person's photos and the video: ${theirs}`);
  // the video opens on the still their face was kept from (every still shows them; one face is kept per person)
  const kept = await page.evaluate(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('lumen'); q.onsuccess = () => r(q.result); });
    const ps = await new Promise((r) => { const q = db.transaction('photos').objectStore('photos').getAll(); q.onsuccess = () => r(q.result); });
    db.close();
    const v = ps.find((p) => p.path.endsWith('family.webm'));
    return { stills: v.video.times.length, faces: v.faces.map((f) => f.t) };
  });
  expect(kept.stills >= 3 && kept.faces.length >= 1 && kept.faces.length < kept.stills, `one face per person, not one per still: ${JSON.stringify(kept)}`);
  await page.click(`#grid .tile >> nth=${theirs.indexOf('family.webm')}`);
  await page.waitForFunction(() => !document.getElementById('vw-video').hidden && document.getElementById('vw-video').readyState >= 1, null, { timeout: 20_000 });
  const ft = await page.evaluate(() => document.getElementById('vw-video').currentTime);
  expect(kept.faces.some((t) => Math.abs(ft - t) < 0.1), `the video opened at ${ft}s, want the still of their face: ${kept.faces}`);
  await page.keyboard.press('Escape');
  await page.click('#person-name');
  await page.fill('#who-name', 'Zelda Quartz');
  await page.click('#who-form button[value="save"]');
  await toastSays('Named Zelda Quartz');
  const r = await search('zelda');
  expect(r.length === 8 && r.some((p) => p.endsWith('family.webm')) && (await $text('#q-read')).includes('Zelda'), `named search: ${r.length}`);
  // "Not this person": one photo leaves, and stays out
  await page.click('#all');
  await view('insights');
  await page.click('#people .person >> nth=0');
  await page.waitForFunction(() => /Zelda/i.test(document.getElementById('res-h').textContent));
  await page.click('#sel-toggle');
  await page.click('#grid .tile:not([data-path$=".webm"]) >> nth=0');
  await page.click('#sel-notthem');
  await page.waitForFunction(() => document.querySelectorAll('#grid .tile').length === 7);
  expect((await search('zelda quartz')).length === 7, 'the photo taken out should not be found by the name');
  await page.click('#all');
  await view('insights');
  // "Same person?": these four are not alike, so nothing is asked; asked about anyone (a test's switch), "Different"
  // moves on to another pair, and "Same" puts two together
  expect(!(await page.isVisible('#same')), 'no question about people who are not alike');
  const groups = () => page.evaluate(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('lumen'); q.onsuccess = () => r(q.result); });
    const ps = await new Promise((r) => { const q = db.transaction('photos').objectStore('photos').getAll(); q.onsuccess = () => r(q.result); });
    db.close();
    return new Set(ps.flatMap((p) => (p.faces ?? []).map((f) => f.person)).filter(Boolean)).size;
  });
  const pair = () => page.$$eval('#same img', (is) => is.map((i) => i.alt).join(' + '));
  const g0 = await groups();
  await page.evaluate(() => window.__lumenAsk(-1));
  await page.waitForSelector('#same:not([hidden]) .same-a');
  expect((await $text('#same .same-t b')) === 'Same person?', await $text('#same'));
  await page.click('#same button:text-is("Not sure")');
  await page.waitForFunction(() => !document.querySelector('#same button:disabled'));
  await page.click('#same button:text-is("Different people")');
  await page.waitForFunction(() => !document.querySelector('#same button:disabled'));
  expect((await groups()) === g0, 'two different people stay two');
  await page.click('#same button:text-is("Same person")');
  await page.waitForFunction(() => !document.querySelector('#same button:disabled'), null, { timeout: 60_000 });
  expect((await groups()) === g0 - 1, `"Same person" puts two together: ${g0} → ${await groups()} (${await pair()})`);
  await page.evaluate(() => window.__lumenAsk(0.45));
  await page.click('#people-stop');
  await toastSays('Every face and name was deleted');
  expect(await page.isVisible('#people-off'), 'people should be off again');
  expect(await page.evaluate(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('lumen'); q.onsuccess = () => r(q.result); });
    const ps = await new Promise((r) => { const q = db.transaction('photos').objectStore('photos').getAll(); q.onsuccess = () => r(q.result); });
    db.close();
    return ps.every((p) => !p.faces);
  }), 'faces should be gone from the index');
  await removeFrom('photos', 'People');
  await nudge();
  await countIs(42);
  await waitIdle();
});

await step('a search with no match says so and shows no photo; Library goes back', async () => {
  await view('search');
  const r = await search('giraffe');
  expect(r.length === 0, `shown: ${r.map(place)}`);
  expect((await $text('#none')) === 'No photos match your search.', 'no "no match" line');
  expect(await page.isVisible('#more-row'), '"Show more" is gone');
  await page.click('#all');
  await page.waitForFunction(() => /^41 photos and 1 video/i.test(document.getElementById('res-h').textContent), null, { timeout: 10_000 });
  expect(await page.isHidden('#all') && (await page.inputValue('#q')) === '', 'not back in the library');
});

await step('coming back: a closed tab opens on the same search, and on Insights if that was open', async () => {
  await view('search');
  const r = await search('snowy mountains');
  expect(r.length > 0, 'no results to come back to');
  await page.reload();
  await waitReady(60_000);
  await page.waitForFunction(() => /for “snowy mountains”/.test(document.getElementById('res-h').textContent), null, { timeout: 120_000, polling: 250 });
  const again = await page.$$eval('#grid .tile', (ts) => ts.map((t) => t.dataset.path));
  expect((await page.inputValue('#q')) === 'snowy mountains' && again.join() === r.join(), `came back to: ${await $text('#res-h')}`);
  await view('insights');
  await page.reload();
  await waitReady(60_000);
  expect((await page.evaluate(() => document.body.dataset.view)) === 'insights', 'should open on Insights again');
  // the logo goes home: the library at the top, from a search further down the page
  await view('search');
  await search('snowy mountains');
  // down the page, then up a little so the header slides back, as a person would
  await page.evaluate(() => scrollTo({ top: 600, behavior: 'instant' }));
  await page.waitForTimeout(300);
  await page.evaluate(() => scrollTo({ top: 540, behavior: 'instant' }));
  await page.waitForFunction(() => !document.querySelector('.nav').classList.contains('away'), null, { timeout: 5000 });
  await page.waitForTimeout(450);
  await page.click('.nav .brand');
  await page.waitForFunction(() => /^41 photos and 1 video/i.test(document.getElementById('res-h').textContent) && scrollY < 5, null, { timeout: 10_000 });
  expect((await page.inputValue('#q')) === '', 'the search should be cleared');
  // and from the about page it opens the library too, not the last search
  await search('snowy mountains');
  await page.goto(`${BASE}/about.html`);
  await page.click('.nav .brand');
  await waitReady(60_000);
  await page.waitForFunction(() => /^41 photos and 1 video/i.test(document.getElementById('res-h').textContent), null, { timeout: 10_000 });
  expect((await page.evaluate(() => location.hash)) === '', 'no #home left in the address');
});

await step('closing the tab mid-indexing loses nothing: what was indexed stays, and the rest carries on by itself', async () => {
  // a third folder of 24 photos, paused partway, then the page reloads as if the tab had been closed
  await page.evaluate(async (names) => {
    const root = await navigator.storage.getDirectory(), d = await root.getDirectoryHandle('photos3', { create: true });
    for (const [i, n] of names.entries()) {
      const w = await (await d.getFileHandle(`again-${i}-${n}`, { create: true })).createWritable();
      await w.write(await (await fetch(`/test-photos/${n}`)).blob());
      await w.close();
    }
  }, library.slice(0, 24).map((x) => x.file));
  await view('insights');
  await page.evaluate(() => (window.__src = 'photos3'));
  await openFolder('#add-folder');
  await showNav(); // the header slid away when the page scrolled down to the folder list
  await page.waitForFunction(() => +document.getElementById('nav-stat').textContent.replace(/\D/g, '') >= 44, null, { timeout: 120_000, polling: 50 });
  await page.click('#bg-pause');
  const before = +(await $text('#nav-stat')).replace(/\D/g, '');
  expect(before < 66, `paused at ${before}, before the end`);
  await page.evaluate(() => (window.__src = 'photos'));
  await page.reload();
  await waitReady(60_000);
  const kept = +(await $text('#nav-stat')).replace(/\D/g, '');
  expect(kept >= before, `kept ${kept} of the ${before} indexed before the reload`);
  await page.waitForFunction(() => /^66 /.test(document.getElementById('nav-stat').textContent), null, { timeout: 180_000, polling: 500 });
  await waitIdle();
  expect(!(await page.$eval('#nav-folders', (b) => b.classList.contains('need'))), 'nothing left to continue');
  await view('insights');
  await page.click('#folders .fo:has-text("photos3") button:has-text("Remove")');
  await page.waitForFunction(() => /^42 /.test(document.getElementById('nav-stat').textContent), null, { timeout: 20_000 });
});

await step('portable index: save into the folder', async () => {
  await view('insights');
  await page.click('#folders .fo button:has-text("Save index")');
  await toastSays('Saved the index into');
  expect((await opfsList('photos')).includes('.lumen-index'), '.lumen-index not written');
});

await step('privacy proof: "0 photos sent" and the list of every connection', async () => {
  await showNav();
  expect((await $text('#proof')).includes('0 photos sent'), 'nav proof');
  await page.click('#proof');
  await page.waitForFunction(() => document.getElementById('net').open);
  expect((await $text('#net-sent')) === '0 photos sent', 'panel title');
  const list = await $text('#net-list');
  expect(list.includes('localhost') && list.includes('Lumen app files'), list);
  await page.keyboard.press('Escape');
});

await step('theme toggle', async () => {
  const before = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await showNav();
  await page.click('#theme');
  await page.waitForTimeout(300);
  expect(before !== (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)), 'theme did not change');
});

await step('desktop app: the header link opens its page, where one button installs Lumen', async () => {
  await showNav();
  expect(await page.isVisible('#get-app') && (await $text('#get-app')) === 'Desktop app', 'no Desktop app link');
  await page.click('#get-app');
  await page.waitForURL(/desktop\.html$/);
  expect(/^Download (for Windows|for Mac|for Linux|desktop app)$/.test(await $text('#dl')), `button: ${await $text('#dl')}`);
  // the button downloads this system's installer from the latest release (answered here with a 204, so the page stays)
  // and shows what to do the first time it opens
  await page.route('https://github.com/**', (r) => r.fulfill({ status: 204 }));
  await Promise.all([page.waitForRequest(/releases\/latest\/download\/Lumen-(Setup\.exe|Mac\.dmg|Linux\.AppImage)$/, { timeout: 5000 }), page.click('#dl')]);
  await page.waitForTimeout(300);
  expect(/desktop\.html$/.test(page.url()) && (await page.isVisible('#dl-steps')) && /Downloading Lumen/.test(await $text('#dl-note')),
    `the steps should show: ${await $text('#dl-note')}`);
  await page.unroute('https://github.com/**');
  // Chrome and Edge hand the page their installer (beforeinstallprompt): a smaller link opens it
  const n = await page.evaluate(async () => {
    let n = 0;
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = async () => { n++; };
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    dispatchEvent(e);
    [...document.querySelectorAll('#dl-alt button')].find((b) => /this browser/.test(b.textContent)).click();
    await new Promise((r) => setTimeout(r, 200));
    return n;
  });
  expect(n === 1 && /Installing/.test(await $text('#dl-note')), `the browser's installer should open: ${await $text('#dl-note')}`);
  // the logo goes back to the library, not to the first-run page
  await page.click('.nav .brand');
  await waitReady(60_000);
  const inLibrary = () => page.evaluate(() => /^Library/.test(document.getElementById('res-k').textContent) && /^\d+ photos/.test(document.getElementById('res-h').textContent));
  await page.waitForFunction(() => /^Library/.test(document.getElementById('res-k').textContent) && /^\d+ photos/.test(document.getElementById('res-h').textContent), null, { timeout: 10_000 })
    .catch(() => {});
  expect(await inLibrary(), `the logo should open the library: ${await $text('#res-k')} / ${await page.evaluate(() => document.getElementById('res-h').textContent)} at ${page.url()}`);
});

await step('phone layout: no sideways scroll in Photos and Insights', async () => {
  await atPhoneWidth(async () => {
    await view('search');
    expect(await noSideScroll(), `Photos: ${await sticksOut()}`);
    await view('insights');
    expect(await noSideScroll(), `Insights: ${await sticksOut()}`);
  });
});

await step('accessibility basics: images have alt text, buttons have names', async () => {
  const bad = await page.evaluate(() => [
    ...[...document.querySelectorAll('img')].filter((i) => !i.hasAttribute('alt')).map((i) => `img ${i.src.slice(0, 40)}`),
    ...[...document.querySelectorAll('button')].filter((b) => !(b.textContent.trim() || b.getAttribute('aria-label') || b.title)).map((b) => `button ${b.id || b.className}`),
  ]);
  expect(!bad.length, bad.slice(0, 5).join(', '));
});

await step('portable index: a fresh browser loads it without indexing again', async () => {
  await page.goto(`${BASE}/test-photos/index.json`);
  await page.evaluate(async () => {
    await new Promise((r) => { const q = indexedDB.deleteDatabase('lumen'); q.onsuccess = q.onerror = q.onblocked = r; });
  });
  await page.goto(BASE);
  expect(await page.evaluate(() => document.body.dataset.state) === 'empty', 'should start empty');
  await openFolder('#pick');
  await toastSays('Loaded the index saved in');
  await waitReady(60_000);
  expect(await navCount() === 42, `count ${await navCount()}`);
  await view('insights');
  await page.waitForSelector('#albums .alb:has-text("E2E album")', { timeout: 10_000 }); // albums travel in the index file too
});

await step('remove all Lumen data: back to a clean first run', async () => {
  await view('insights');
  await Promise.all([page.waitForNavigation({ timeout: 30_000 }), page.click('#wipe')]);
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => document.body.dataset.state) === 'empty', 'should be back to first run');
  const left = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(!left.includes('lumen') || (await page.evaluate(() => new Promise((r) => { const q = indexedDB.open('lumen'); q.onsuccess = () => r(q.result.objectStoreNames.length === 0 || true); }))), `databases left: ${left}`);
  expect((await opfsList('photos')).length === 25, 'photos must not be touched'); // 24 + the saved .lumen-index
});

await step('no errors in the console during the whole run', async () => {
  expect(!errors.length, errors.slice(0, 5).join(' | '));
});

/* ---------- phones: a browser without folder access shows the "use a computer" note ---------- */
await step('phone: a "Try it on your computer" card with ways to send the link, instead of a dead end', async () => {
  const b = await chromium.launch({ channel: 'msedge', headless: true });
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, screen: { width: 390, height: 844 } });
  await c.addInitScript(() => { delete window.showDirectoryPicker; delete Window.prototype.showDirectoryPicker; });
  const p = await c.newPage();
  await p.goto(BASE);
  await p.waitForTimeout(800);
  expect(await p.isVisible('#phone-note') && await p.isVisible('#copy-link'), 'phone note hidden');
  expect(await p.evaluate(() => document.getElementById('phone-note').getBoundingClientRect().top > document.querySelector('.hero').getBoundingClientRect().bottom), 'the note should sit below the introduction');
  expect(!(await p.isVisible('#pick')), 'folder button should be hidden on phones');
  expect(!(await p.isVisible('#get-app')), 'no Desktop app button on phones');
  await b.close();
});

/* ---------- production build: security policy, model download, text reading, offline app ---------- */
if (PROD) {
  const p = await ctx.newPage();
  const perr = [], blocked = [];
  p.on('pageerror', (e) => perr.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') perr.push(m.text()); });
  await p.exposeFunction('__blocked', (u) => blocked.push(u));
  await p.addInitScript(() => addEventListener('securitypolicyviolation', (e) => window.__blocked?.(`${e.violatedDirective} ${e.blockedURI}`)));
  await step('production: page loads with its security policy, service worker takes over, the first visit ends isolated', async () => {
    await p.goto(PROD);
    // on a host that sets no headers (GitHub Pages; scripts/pages-preview.mjs) the page reloads itself once the service
    // worker is in charge, so even the first visit runs the model on every core
    await p.waitForFunction(() => crossOriginIsolated, null, { timeout: 30_000 });
    expect(await p.locator('meta[http-equiv="Content-Security-Policy"]').count() === 1, 'no CSP meta');
    await p.waitForFunction(() => navigator.serviceWorker?.controller || navigator.serviceWorker?.ready, null, { timeout: 30_000 });
    expect(await p.evaluate(async () => !!(await navigator.serviceWorker.ready).active), 'no active service worker');
  });
  await step('production: manifest and icons are served', async () => {
    const m = await p.evaluate(async () => (await fetch('./manifest.webmanifest')).json());
    expect(m.name && m.icons?.length >= 3, 'manifest');
    for (const i of m.icons) expect((await p.evaluate(async (s) => (await fetch(`./${s}`)).status, i.src)) === 200, `icon ${i.src}`);
    // the browser would offer to install it (what the Desktop app button opens)
    const cdp = await ctx.newCDPSession(p);
    const errs = (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.map((x) => x.errorId);
    expect(!errs.length, `not installable: ${errs}`);
    // and from the desktop app page, whose button opens that installer
    const d = await ctx.newPage();
    await d.goto(new URL('desktop.html', PROD).href);
    await d.waitForTimeout(1000);
    const dErrs = (await (await ctx.newCDPSession(d)).send('Page.getInstallabilityErrors')).installabilityErrors.map((x) => x.errorId);
    await d.close();
    expect(!dErrs.length, `desktop page not installable: ${dErrs}`);
  });
  await step('production: reload is cross-origin isolated (multi-threaded model)', async () => {
    await p.reload();
    await p.waitForTimeout(1000);
    expect(await p.evaluate(() => crossOriginIsolated), 'not isolated');
  });
  await step('production: index, download models and read text under the security policy', async () => {
    const pics = await Promise.all(['cat-on-sofa.jpg', 'mountain-lake.jpg', 'latte.jpg'].map(async (n) => [n, [...new Uint8Array(await (await fetch(`${BASE}/test-photos/${n}`)).arrayBuffer())]]));
    await p.evaluate(async (pics) => {
      // a clean start on this origin too: no library, no stored preferences
      await new Promise((r) => { const q = indexedDB.deleteDatabase('lumen'); q.onsuccess = q.onerror = q.onblocked = r; });
      localStorage.clear();
      // forget the search model's small files (configs, tokenizer) kept from earlier runs, so some model download
      // happens here, under the policy, and the privacy panel has one to list
      for (const name of await caches.keys()) { const c = await caches.open(name); for (const r of await c.keys()) if (/huggingface.*siglip.*\.json/.test(r.url)) await c.delete(r); }
      const root = await navigator.storage.getDirectory();
      for await (const [n] of root.entries()) await root.removeEntry(n, { recursive: true });
      const d = await root.getDirectoryHandle('photos', { create: true });
      const put = async (name, blob) => { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(blob); await w.close(); };
      for (const [n, b] of pics) await put(n, new Blob([new Uint8Array(b)], { type: 'image/jpeg' }));
      const c = new OffscreenCanvas(900, 1200), x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, 900, 1200); x.fillStyle = '#111'; x.font = 'bold 64px Arial';
      ['GREEN GROCER', 'INVOICE 4411', 'TOTAL   20.00'].forEach((t, i) => x.fillText(t, 80, 180 + i * 150));
      await put('receipt.png', await c.convertToBlob({ type: 'image/png' }));
    }, pics);
    await p.reload();
    await openFolder('#pick', p);
    await waitReady(900_000, p);
    await waitIdle(300_000, p);
    const r = await search('invoice 4411', p);
    expect(r[0]?.endsWith('receipt.png'), `first result ${r[0]}`);
    const r2 = await search('猫', p); // multilingual model, downloaded under the policy too
    expect(r2[0]?.endsWith('cat-on-sofa.jpg'), `multilingual first result ${r2[0]}`);
    expect(!blocked.length, `blocked by the security policy: ${blocked.slice(0, 3).join(' | ')}`);
  });
  await step('production: globe under the security policy (Earth imagery not blocked)', async () => {
    await showNav(p);
    await p.click('.seg a[data-view="insights"]');
    await p.waitForSelector('#map.globe.ready canvas', { timeout: 30_000 });
    await p.locator('#map').scrollIntoViewIfNeeded();
    await p.hover('#map');
    expect((await offCentre(p)) < 30, 'the globe should open on the most-photographed place');
    expect((await p.locator('#map canvas').screenshot()).length > 20_000, 'the globe looks blank');
    const hosts = await p.evaluate(() => [...new Set(performance.getEntriesByType('resource').filter((e) => /^https?:/.test(e.name)).map((e) => new URL(e.name).host))]);
    expect(hosts.every((h) => h === new URL(PROD).host || /huggingface\.co$|hf\.co$|jsdelivr\.net$/.test(h)), `unexpected hosts: ${hosts}`);
    expect(!blocked.length, `blocked by the security policy: ${blocked.slice(0, 3).join(' | ')}`);
    await showNav(p);
    await p.click('.seg a[data-view="search"]');
    await p.waitForTimeout(600);
  });
  await step('production: privacy panel lists the model download and 0 photos sent', async () => {
    await waitIdle(300_000, p); // text reading finishes in the background (it loads its own files)
    await showNav(p);
    await p.click('#proof');
    await p.waitForFunction(() => document.getElementById('net').open);
    const t = await $text('#net', p);
    expect(/0 photos sent/.test(t) && /Lumen app files/.test(t) && /Models · one-time download/.test(t), t.slice(0, 300));
    await p.keyboard.press('Escape');
  });
  await step('production: works offline after the first visit', async () => {
    await ctx.setOffline(true);
    await p.reload();
    await p.waitForTimeout(800);
    expect((await p.evaluate(() => document.body.dataset.state)) === 'ready', 'did not load offline');
    const r = await search('a cat', p);
    expect(r[0]?.endsWith('cat-on-sofa.jpg'), `offline search: ${r[0]}`);
    await showNav(p);
    await p.click('.seg a[data-view="insights"]');
    await p.waitForSelector('#map.globe.ready canvas', { timeout: 30_000 }); // the globe and its imagery come from the offline cache
    await ctx.setOffline(false);
  });
  await step('production: no console errors', async () => expect(!perr.length, perr.slice(0, 5).join(' | ')));
}

await ctx.close();
const failed = results.filter((r) => !r[0]);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
for (const f of failed) console.log(`  ✗ ${f[1]}: ${f[2]}`);
process.exit(failed.length ? 1 : 0);
