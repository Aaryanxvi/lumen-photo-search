// End-to-end checks of the desktop app (Electron), on a real folder on disk: what the website's checks (e2e.mjs) cannot
// reach. The folder is handed to the app as a drag and drop (the system's folder window cannot be automated).
// Covers: background sync of a real folder, the window closing to a small watcher, folders read again after a restart without
// a click, Free up space moving a file to the Recycle Bin, the server for AI assistants (HTTP and the stdio bridge),
// and quick search (the bar on a key from any program).
// Lumen Pro: the watcher, the assistants' server and quick search need a licence or a trial. With pro/ checked out
// (the private repository), Lumen Pro's server is run on this computer (pro/scripts/dev-server.mjs: the real server
// code, a database in memory, a pretend payment service), and the Pro dialog is checked too: the trial, a licence key,
// one computer per key, moving it away. Without pro/, or on a packaged app (which listens only to the real server),
// the three are checked to be locked and their steps are skipped.
//
// Needs: a build (npm run build) and the sample library (node scripts/sample-photos.mjs).
// Run: node scripts/e2e-desktop.mjs          EXE=release/win-unpacked/Lumen.exe to check the packaged app instead
//      (after `npx electron-builder --win --dir`): the bridge is then the one inside its app.asar
// Note: one small test file ("Screenshot 2026-01-01 101010.jpg") ends up in this computer's Recycle Bin or Trash.
import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROFILE = process.env.PROFILE ?? join(tmpdir(), 'lumen-e2e-desktop'); // the app's data, apart from the real app's; keeps the models between runs
// not under the system's temp folder: that is inside AppData, which no page may open as a folder
const DIR = join(ROOT, 'test-photos', 'desktop-e2e');
const SAMPLE = join(ROOT, 'test-photos');
const SHOT = 'Screenshot 2026-01-01 101010.jpg';

const results = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); results.push([true, name]); console.log(`PASS  ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
  catch (e) { results.push([false, name]); console.log(`FAIL  ${name}\n      ${String(e.message).split('\n')[0]}`); }
};
const expect = (ok, msg) => { if (!ok) throw new Error(msg); };

rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const photos = ['latte.jpg', 'cat-on-sofa.jpg', 'mountain-lake.jpg', 'beach-sunset.jpg', 'city-night.jpg', 'pizza-night.jpg'].filter((f) => existsSync(join(SAMPLE, f)));
const some = photos.length >= 4 ? photos : readdirSync(SAMPLE).filter((f) => f.endsWith('.jpg')).slice(0, 6);
for (const f of some.slice(0, -1)) copyFileSync(join(SAMPLE, f), join(DIR, f));
copyFileSync(join(SAMPLE, some[0]), join(DIR, SHOT)); // told as a screenshot by its name
const later = some.at(-1); // added while the app runs

const EXE = process.env.EXE && join(ROOT, process.env.EXE);
const proServer = join(ROOT, 'pro', 'scripts', 'dev-server.mjs');
const proDev = !EXE && existsSync(proServer) ? await (await import(pathToFileURL(proServer).href)).devServer() : null;
const proStep = (name, fn) => (proDev ? step(name, fn) : console.log(`SKIP  ${name} (needs Lumen Pro)`));
rmSync(join(PROFILE, 'licence.json'), { force: true }); // an earlier run's trial
const env = { ...process.env, ...(proDev ? { LUMEN_PRO_SERVER: proDev.url, LUMEN_PRO_KEY: proDev.publicKey } : {}) };
const launch = () => electron.launch(EXE ? { executablePath: EXE, args: [`--user-data-dir=${PROFILE}`] } : { args: ['.', `--user-data-dir=${PROFILE}`], cwd: ROOT, env });
const errors = [];
const watch = (page) => {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
};
const count = (page) => page.evaluate(() => +document.getElementById('nav-stat').textContent.replace(/\D/g, ''));
const until = (page, n, timeout = 120_000) => page.waitForFunction((n) => +document.getElementById('nav-stat').textContent.replace(/\D/g, '') === n && document.body.dataset.state === 'ready', n, { timeout, polling: 400 });
const rpc = async (url, body, headers = {}) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: res.status === 200 ? await res.json() : undefined };
};

let app = await launch(), page = await app.firstWindow();
watch(page);
let mcp;

await step('desktop: starts clean, with the bridge', async () => {
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(async () => {
    await new Promise((r) => { const q = indexedDB.deleteDatabase('lumen'); q.onsuccess = q.onerror = q.onblocked = r; });
    localStorage.clear();
    localStorage.setItem('lumen-why', 'seen');
  });
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.state === 'empty');
  expect(await page.evaluate(() => typeof window.lumenDesktop?.trash === 'function' && document.documentElement.classList.contains('desktop')), 'no bridge');
  await page.evaluate(() => window.lumenDesktop.mcp(false)); // off, whatever an earlier run left
});

await step('desktop: without a licence or a trial, the three Pro features are locked and point to the Pro dialog', async () => {
  const pro = await page.evaluate(() => window.lumenDesktop.pro());
  expect(!pro.pro && (EXE || pro.available === existsSync(join(ROOT, 'pro', 'app', 'client.mjs'))), `Pro's state: ${JSON.stringify(pro)}`);
  const m = await page.evaluate(() => window.lumenDesktop.mcp(true));
  expect(!m.on && m.locked, `the assistants' server should not start: ${JSON.stringify(m)}`);
  const q = await page.evaluate(() => window.lumenDesktop.quick());
  expect(!q.ok && q.locked, `quick search should have no key: ${JSON.stringify(q)}`);
  await app.evaluate(({ app }) => { app.emit('lumen-quick'); });
  expect((await app.windows()).length === 1, 'the quick search bar should not open');
  await page.evaluate(() => document.getElementById('m-quick').click());
  await page.waitForFunction(() => document.getElementById('pro').open && document.getElementById('pro-state').textContent);
  const says = await page.locator('#pro-state').innerText();
  expect(proDev ? /Pro is off on this computer/.test(says) : /without Pro|not on sale yet/.test(says), says);
  if (!proDev) await page.evaluate(() => document.getElementById('pro').close());
});

await proStep('desktop: Lumen Pro: the trial starts from the dialog and unlocks them; a key works on one computer and can be moved away', async () => {
  // nothing was sent before the button was pressed
  expect((await page.evaluate(() => window.lumenDesktop.pro())).contacted === false, 'nothing should be sent before the trial is started');
  await page.click('#pro-trial');
  await page.waitForFunction(() => /free trial is on: 14 days left/.test(document.getElementById('pro-state').textContent));
  expect(await page.locator('#pro-try').isHidden(), 'the trial cannot be started twice');
  const q = await page.evaluate(() => window.lumenDesktop.quick());
  expect(q.ok && !q.locked && !(await page.evaluate(() => window.lumenDesktop.mcp())).locked, `the trial should unlock quick search and assistants: ${JSON.stringify(q)}`);
  // a licence key: a wrong one is refused in plain words; a real one turns Pro on, on this computer
  await page.fill('#pro-key', 'LUMEN-not-a-key');
  await page.click('#pro-activate');
  await page.waitForFunction(() => /not a Lumen Pro key/.test(document.getElementById('pro-note').textContent));
  const key = await proDev.sell('buyer@example.com');
  await page.fill('#pro-key', key);
  await page.click('#pro-activate');
  await page.waitForFunction(() => /Pro is on\. This computer holds your licence/.test(document.getElementById('pro-state').textContent));
  expect((await page.locator('#pro-mykey').innerText()) === key, 'the key is shown, to copy');
  // another computer (as the server sees one) is refused while this one holds the key
  const ask = async (device) => { const r = await fetch(`${proDev.url}/lease`, { method: 'POST', body: JSON.stringify({ key, device }) }); return { status: r.status, ...(await r.json()) }; };
  const other = await ask('B'.repeat(43));
  expect(other.status === 409 && other.code === 'elsewhere' && !other.cert, `a second computer: ${JSON.stringify(other)}`);
  // the privacy panel names the licence check
  await page.evaluate(() => { document.getElementById('pro').close(); document.getElementById('proof').click(); });
  const listed = await page.locator('#net-list').innerText();
  expect(listed.includes(new URL(proDev.url).host) && /licence check/.test(listed) && /never photos/.test(listed), `the privacy panel: ${listed}`);
  await page.evaluate(() => { document.getElementById('net').close(); document.getElementById('m-pro').click(); });
  // moved away: Pro's licence is off here at once (the trial is still running), and the other computer may now have it
  await page.waitForFunction(() => !document.getElementById('pro-have').hidden);
  await page.click('#pro-release');
  await page.waitForFunction(() => /free trial is on/.test(document.getElementById('pro-state').textContent));
  expect((await ask('B'.repeat(43))).status === 200, 'after the release the other computer gets the key');
  await page.fill('#pro-key', key);
  await page.click('#pro-activate');
  await page.waitForFunction(() => !document.getElementById('pro-gone').hidden);
  expect((await page.evaluate(() => window.lumenDesktop.pro())).kind === 'trial', 'this computer no longer holds the licence');
  await page.evaluate(() => document.getElementById('pro').close());
});

await step('desktop: a folder dropped on the window is indexed', async () => {
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [DIR], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data });
  await until(page, some.length, 900_000); // the first run downloads the search model
});

await step('desktop: a photo added to the folder is indexed by itself', async () => {
  copyFileSync(join(SAMPLE, later), join(DIR, later));
  await until(page, some.length + 1, 60_000);
});

await proStep('desktop: closing the window ends the page; a photo added then wakes it hidden, it indexes and closes again', async () => {
  const main = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.getTitle() !== 'Lumen quick search').map((w) => w.isVisible()));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  // gone at once, or (still busy with the photo before) hidden until that is done
  for (let i = 0; i < 120 && (await main()).length; i++) await new Promise((r) => setTimeout(r, 1000));
  const left = await app.evaluate(async ({ BrowserWindow }) => Promise.all(BrowserWindow.getAllWindows().map((w) => w.webContents.executeJavaScript('JSON.stringify(window.__lumenWork?.())').catch((e) => String(e)))));
  expect((await main()).length === 0, `the window should be gone: ${JSON.stringify(await main())} ${left}`);
  expect(!(await app.evaluate(({ app }) => app.getAppMetrics().some((m) => m.type === 'Tab'))), 'no page should run while Lumen is closed');
  copyFileSync(join(SAMPLE, some[3]), join(DIR, 'added-while-hidden.jpg'));
  let woke = false, slept = false;
  for (let i = 0; i < 180 && !slept; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const m = await main();
    if (m.length) { woke = true; expect(m.every((v) => !v), 'the page wakes hidden'); } else if (woke) slept = true;
  }
  expect(woke && slept, `the page should wake for the new photo and close again (woke ${woke}, closed ${slept})`);
  // opening Lumen again (a second launch) brings back its window: the photo added while it was closed is there
  const [again] = await Promise.all([app.waitForEvent('window'), app.evaluate(({ app }) => app.emit('second-instance'))]);
  page = again;
  watch(page);
  await until(page, some.length + 2, 120_000);
});

await proStep('desktop: AI assistants reach the library over HTTP, and nobody else does', async () => {
  mcp = await page.evaluate(() => window.lumenDesktop.mcp(true));
  expect(mcp.on && /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{32}$/.test(mcp.url), `state ${JSON.stringify(mcp)}`);
  const init = await rpc(mcp.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } } });
  expect(init.json?.result?.serverInfo?.name === 'lumen' && init.json.result.protocolVersion === '2025-06-18', `initialize ${JSON.stringify(init)}`);
  expect((await rpc(mcp.url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status === 202, 'notification should get 202');
  const list = await rpc(mcp.url, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  expect(list.json.result.tools.map((t) => t.name).join() === 'search_photos,get_photo,library_overview', 'tools');
  const found = await rpc(mcp.url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_photos', arguments: { query: 'a cat', limit: 3 } } });
  const hits = JSON.parse(found.json.result.content[0].text);
  expect(/cat/.test(hits.photos[0]?.name ?? ''), `first result ${hits.photos[0]?.name}`);
  expect(hits.photos[0].file === join(DIR, hits.photos[0].name), `file path ${hits.photos[0].file}`);
  const seen = await rpc(mcp.url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_photo', arguments: { id: hits.photos[0].id } } });
  expect(seen.json.result.content[0].type === 'image' && seen.json.result.content[0].data.length > 1000, 'photo as an image');
  const over = await rpc(mcp.url, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'library_overview', arguments: {} } });
  expect(JSON.parse(over.json.result.content[0].text).photos === some.length + 2, 'overview count');
  // a web page (it names an Origin), a wrong secret and a re-pointed host are all refused
  expect((await rpc(mcp.url, { jsonrpc: '2.0', id: 6, method: 'tools/list' }, { origin: 'https://example.com' })).status === 403, 'Origin should be refused');
  expect((await rpc(mcp.url.replace(/[0-9a-f]{32}$/, '0'.repeat(32)), { jsonrpc: '2.0', id: 7, method: 'tools/list' })).status === 404, 'wrong secret should be refused');
  // (fetch will not send a made-up Host, so this one goes out by hand)
  const u = new URL(mcp.url), body = JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' });
  const status = await new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: u.port, path: u.pathname, method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => { res.resume(); done(res.statusCode); });
    req.on('error', fail);
    req.end(body);
  });
  expect(status === 403, `another Host should be refused, got ${status}`);
});

await proStep('desktop: the stdio bridge an assistant starts answers the same', async () => {
  // exactly what the dialog tells Claude Desktop to start: the app's own program, its bridge, the address
  const child = spawn(mcp.exe, [mcp.bridge, mcp.url], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  const ask = (m) => new Promise((done, fail) => {
    child.stdin.write(`${JSON.stringify(m)}\n`);
    const t0 = Date.now(), iv = setInterval(() => {
      const line = out.split('\n').find((l) => l.includes(`"id":${m.id}`));
      if (line) { clearInterval(iv); done(JSON.parse(line)); } else if (Date.now() - t0 > 20_000) { clearInterval(iv); fail(new Error(`no answer to ${m.method}`)); }
    }, 100);
  });
  try {
    expect((await ask({ jsonrpc: '2.0', id: 11, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).result.serverInfo.name === 'lumen', 'initialize');
    const r = await ask({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'search_photos', arguments: { query: 'pizza' } } });
    expect(!r.result.isError && JSON.parse(r.result.content[0].text).found >= 0, 'search through the bridge');
  } finally { child.kill(); }
});

await step('desktop: Free up space moves a screenshot to the Recycle Bin', async () => {
  await page.evaluate(() => document.querySelector('.seg a[data-view=insights]').click());
  await page.waitForFunction(() => /^1 photo/.test(document.getElementById('shot-n').textContent), null, { timeout: 60_000 });
  expect(/^Free up /.test(await page.locator('#free-gb').innerText()), 'headline');
  await page.click('#shot-review');
  await page.waitForFunction(() => document.getElementById('sel-n').textContent === '1 selected');
  expect(/Recycle Bin|Trash/.test(await page.locator('#clean-del').innerText()), 'button names the bin');
  const n = await count(page);
  await page.click('#clean-del');
  await until(page, n - 1, 30_000);
  expect(!existsSync(join(DIR, SHOT)), 'the file should have left the folder');
});

await proStep('desktop: quick search: the bar comes up, lists photos as words are typed, Enter opens one in Lumen', async () => {
  await page.evaluate(() => { document.getElementById('sel-clear').click(); document.querySelector('.seg a[data-view=search]').click(); });
  const s = await page.evaluate(() => window.lumenDesktop.quick());
  expect(s.on && s.ok && / \+ /.test(s.key), `quick search should be on, with a key: ${JSON.stringify(s)}`);
  // the key itself belongs to the system: the app's handler for it is run instead
  const [bar] = await Promise.all([app.waitForEvent('window'), app.evaluate(({ app }) => { app.emit('lumen-quick'); })]);
  await bar.waitForLoadState('domcontentloaded');
  expect(bar.url().endsWith('quick.html'), bar.url());
  bar.on('pageerror', (e) => errors.push(`quick search: ${e.message}`));
  bar.on('console', (m) => { if (m.type() === 'error') errors.push(`quick search: ${m.text()}`); });
  await bar.fill('#q', 'the sea at sunset'); // beach-sunset.jpg, and its copy added while the window was hidden
  await bar.waitForSelector('#list li', { timeout: 120_000 });
  const rows = await bar.$$eval('#list li', (ls) => ls.map((l) => [l.querySelector('small').textContent, l.querySelector('img').naturalWidth > 0]));
  expect(rows.length >= 1 && rows.every(([, shown]) => shown) && /beach-sunset|added-while-hidden/.test(rows[0][0]), `what the bar lists: ${JSON.stringify(rows)}`);
  expect(/photo/.test(await bar.innerText('#foot')), await bar.innerText('#foot'));
  await bar.press('#q', 'ArrowDown');
  expect((await bar.getAttribute('#list li', 'aria-selected')) === 'true', 'the arrow key should mark the first photo');
  await bar.press('#q', 'Enter');
  await page.waitForFunction(() => /sea at sunset/i.test(document.getElementById('res-h').textContent) && document.getElementById('viewer').open && /beach-sunset|added-while-hidden/.test(document.getElementById('vw-name').textContent), null, { timeout: 60_000 });
  const seen = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => [w.getTitle(), w.isVisible()]));
  expect(seen.some(([t, shown]) => /quick/i.test(t) && !shown), `the bar should be hidden again: ${JSON.stringify(seen)}`);
  await page.evaluate(() => { document.getElementById('viewer').close(); document.getElementById('all').click(); });
  // a key of the user's choosing is taken up; a letter alone is not (it would be lost to typing); '' goes back to Lumen's own
  const chosen = await page.evaluate(() => window.lumenDesktop.quick(undefined, 'Control+Alt+F9'));
  expect(chosen.ok && !chosen.refused && chosen.key === 'Ctrl + Alt + F9', `a chosen key: ${JSON.stringify(chosen)}`);
  const bad = await page.evaluate(() => window.lumenDesktop.quick(undefined, 'A'));
  expect(bad.refused && bad.key === 'Ctrl + Alt + F9', `a letter alone should be refused, the key before kept: ${JSON.stringify(bad)}`);
  const back = await page.evaluate(() => window.lumenDesktop.quick(undefined, ''));
  expect(back.ok && back.key !== 'Ctrl + Alt + F9', `back to Lumen's own keys: ${JSON.stringify(back)}`);
  // off and on again from the page's switch
  expect(!(await page.evaluate(() => window.lumenDesktop.quick(false))).on, 'quick search should turn off');
  expect((await page.evaluate(() => window.lumenDesktop.quick(true))).on, 'and on again');
});

await step('desktop: after a restart the folder is read again without a click, and still synced', async () => {
  const n = await count(page);
  await app.evaluate(({ app }) => app.quit());
  await new Promise((r) => setTimeout(r, 1500));
  app = await launch();
  page = await app.firstWindow();
  watch(page);
  await until(page, n, 60_000);
  await page.waitForFunction(() => !document.getElementById('nav-folders').classList.contains('need'), null, { timeout: 30_000 });
  copyFileSync(join(SAMPLE, some[2]), join(DIR, 'added-after-restart.jpg'));
  await until(page, n + 1, 60_000);
  if (!proDev) return;
  expect((await page.evaluate(() => window.lumenDesktop.mcp())).on, 'the assistants switch should still be on');
  await page.evaluate(() => window.lumenDesktop.mcp(false));
});

await step('desktop: no errors in the window', async () => expect(!errors.length, errors.slice(0, 3).join(' | ')));

await app.evaluate(({ app }) => app.quit()).catch(() => {});
proDev?.close();
const failed = results.filter((r) => !r[0]);
console.log(`\n${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
