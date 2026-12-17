// The desktop app page. "Download for …" fetches the installer for this computer from the latest GitHub release (built
// by .github/workflows/desktop.yml, under fixed names). The installers are not signed, so the first time Lumen opens,
// Windows and macOS ask the person to confirm: the page says how, step by step, as the download starts. Chrome and Edge
// can also install Lumen from the browser (beforeinstallprompt): offered as a smaller link.
import { $, el, os, type OS } from './util';

const RELEASE = 'https://github.com/Aaryanxvi/lumen-photo-search/releases/latest/download/';
const FILES: Record<Exclude<OS, 'other'>, { file: string; name: string; steps: string[] }> = {
  windows: {
    file: 'Lumen-Setup.exe', name: 'Windows',
    steps: ['Open <b>Lumen-Setup.exe</b> from your downloads.', 'If Windows says it protected your PC, click <b>More info</b>, then <b>Run anyway</b>. It asks only once.', 'Lumen installs and opens. Find it in your Start menu.'],
  },
  mac: {
    file: 'Lumen-Mac.dmg', name: 'Mac',
    steps: ['Open <b>Lumen-Mac.dmg</b> and drag Lumen into <b>Applications</b>.', 'Open Lumen. When your Mac says it can’t check it, click <b>Done</b>.', 'Open <b>System Settings → Privacy &amp; Security</b>, scroll down and click <b>Open Anyway</b>. It asks only once.'],
  },
  linux: {
    file: 'Lumen-Linux.AppImage', name: 'Linux',
    steps: ['Right-click <b>Lumen-Linux.AppImage</b>, choose <b>Properties → Permissions</b> and allow it to run as a program.', 'Double-click it to open Lumen.', 'On Debian or Ubuntu, the <b>.deb</b> below installs it in your app menu instead.'],
  },
};

type Prompt = Event & { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
let ask: Prompt | undefined;
const btn = $<HTMLButtonElement>('dl'), label = btn.querySelector('span')!, note = $('dl-note'), alt = $('dl-alt'), steps = $('dl-steps');
const copy = $<HTMLButtonElement>('dl-copy');
const say = (text: string) => (note.textContent = text);

const where = { windows: 'your Start menu and taskbar', mac: 'Launchpad, Spotlight and your Dock', linux: 'your app menu', other: 'your apps' }[os];
const mine = os === 'other' ? undefined : FILES[os];

/** Starts the download of `kind`'s installer and shows what to do with it. */
function download(kind: keyof typeof FILES) {
  const f = FILES[kind];
  location.assign(RELEASE + f.file);
  say(`Downloading Lumen for ${f.name}. Then:`);
  steps.replaceChildren(...f.steps.map((s) => Object.assign(el('li'), { innerHTML: s }))); // fixed text above, no user input
  steps.hidden = false;
}

/** The smaller line under the button: the other systems' installers, and installing from the browser. */
function paintAlt() {
  const parts: (string | HTMLElement)[] = [];
  for (const k of Object.keys(FILES) as (keyof typeof FILES)[]) {
    if (k === os) continue;
    const b = el('button', FILES[k].name);
    b.onclick = () => download(k);
    parts.push(parts.length ? ' · ' : 'Also for ', b);
  }
  if (os === 'linux') {
    const deb = Object.assign(el('a', '.deb package'), { href: RELEASE + 'Lumen-Linux.deb' });
    parts.push(' · ', deb);
  }
  if (ask) {
    const b = el('button', 'install from this browser');
    b.onclick = () => installFromBrowser();
    parts.push('. Or ', b, ', in a few seconds');
  }
  alt.replaceChildren(...parts, parts.length ? '.' : '');
}

async function installFromBrowser() {
  const p = ask;
  if (!p) return;
  ask = undefined;
  await p.prompt();
  const { outcome } = await p.userChoice;
  say(outcome === 'accepted' ? 'Installing. Lumen opens in its own window.' : 'Not installed. Reload this page to try again.');
  paintAlt();
}

/** Done: inside the installed app (from the browser), or just installed. The button opens Lumen. */
const installed = (title: string, text: string) => {
  $('dl-title').textContent = title;
  say(text);
  label.textContent = 'Open Lumen';
  btn.onclick = () => location.assign('./#home');
  copy.hidden = true;
  alt.hidden = true;
};

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ask = e as Prompt; paintAlt(); });
addEventListener('appinstalled', () => installed('Lumen is installed', `It opens in its own window. Find it any time in ${where}.`));

if (mine) {
  $('dl-title').textContent = `Lumen for ${os === 'windows' ? 'your PC' : os === 'mac' ? 'your Mac' : 'Linux'}`;
  label.textContent = `Download for ${mine.name}`;
  $('dl-sub').textContent = `Private photo search in its own window, in ${where}. It works offline, and your photos never leave your computer.`;
  btn.onclick = () => download(os as keyof typeof FILES);
} else {
  // a phone or tablet: Lumen needs a computer's folders
  label.textContent = 'Copy link for your computer';
  say('Lumen runs on Windows, Mac and Linux. Open this page on your computer to download it.');
  btn.onclick = () => navigator.clipboard.writeText(location.href).then(() => say('Link copied. Open it on your computer.'), () => say(location.href));
}
paintAlt();

if (matchMedia('(display-mode: standalone)').matches) installed('You have the desktop app', 'This is it: Lumen in its own window, working offline.');
copy.onclick = () => navigator.clipboard.writeText(location.href).then(() => (copy.textContent = 'Link copied'), () => {});
