// Interface sounds, synthesised with Web Audio: no sample files to download or license, and they work offline.
// One exception, a recording: paper crumpled, for files deleted (assets/crumple.mp3, 17 KB, public domain; the owner
// asked for a real one after hearing the synthesised version: "not the same thing"). See THIRD-PARTY-NOTICES.md.
// The character is the launch videos' (design/promo/sound.mjs): soft, low and dry, like a good keyboard. No pitched part
// sits above 800 Hz and everything is low-passed on the way out, so nothing is shrill. They mark a few actions only
// (search results arriving, a selection, a filter removed, a photo opened, indexing finished, files deleted): never hover, typing or scroll.

export type Sound = 'land' | 'tick' | 'pop' | 'open' | 'chime' | 'crumple';

const PAPER = 0.45; // the recording's level: its peak just under -12 dBFS. Quieter on paper than the others (loudest 30 ms at -31 dBFS against -24), but it sits at 2 to 4 kHz, where the ear is some 10 dB keener
const VOL = 0.5; // the master level, for every sound. Quiet on purpose: the loudest peaks near -17 dBFS

let on = true;
try { on = localStorage.getItem('lumen-sound') !== 'off'; } catch { /* storage blocked */ }
export const soundOn = () => on;
/** Turns the sounds on or off (the search settings menu). */
export function setSound(v: boolean) {
  on = v;
  try { localStorage.setItem('lumen-sound', v ? 'on' : 'off'); } catch { /* storage blocked */ }
}

type Band = [hz: number, q: number, weight: number];

/** A few milliseconds of noise ringing through resonances: the click of a key or a switch. */
function strike(ac: BaseAudioContext, out: AudioNode, t: number, bands: Band[], level: number) {
  const sr = ac.sampleRate, n = Math.floor(sr * 0.03), buf = ac.createBuffer(1, n, sr), d = buf.getChannelData(0);
  // the same noise every time (a fixed seed): random noise this short would change the loudness by several dB a play
  let s = 20261210;
  for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) | 0; d[i] = (s / 2 ** 31) * Math.exp(-i / (sr * 0.0025)); }
  const src = ac.createBufferSource(), soft = ac.createBiquadFilter();
  src.buffer = buf;
  soft.frequency.value = 900; // a low-pass on the strike itself: a fingertip, not a fingernail
  src.connect(soft);
  for (const [f, q, w] of bands) {
    const bp = ac.createBiquadFilter(), g = ac.createGain();
    bp.type = 'bandpass';
    bp.frequency.value = f;
    bp.Q.value = q;
    g.gain.value = w * level;
    soft.connect(bp).connect(g).connect(out);
  }
  src.start(t);
}

/** A sine gliding from f0 to f1: the body under a click, or a struck note when the two are the same. */
function tone(ac: BaseAudioContext, out: AudioNode, t: number, f0: number, f1: number, glide: number, level: number, attack: number, decay: number) {
  const o = ac.createOscillator(), g = ac.createGain();
  o.frequency.setValueAtTime(f0, t);
  o.frequency.setTargetAtTime(f1, t, glide);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(level, t + attack); // never from full level: that would click
  g.gain.setTargetAtTime(0, t + attack, decay);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + attack + decay * 8);
}

/** Air: low noise that swells and fades as its band rises. */
function air(ac: BaseAudioContext, out: AudioNode, t: number, f0: number, f1: number, dur: number, level: number) {
  const sr = ac.sampleRate, n = Math.floor(sr * dur), buf = ac.createBuffer(1, n, sr), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource(), lp = ac.createBiquadFilter(), bp = ac.createBiquadFilter(), g = ac.createGain();
  src.buffer = buf;
  lp.frequency.value = 600; // a low-pass, so the air has no hiss
  bp.type = 'bandpass';
  bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(f0, t);
  bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(level, t + dur * 0.65);
  g.gain.linearRampToValueAtTime(0, t + dur);
  src.connect(lp).connect(bp).connect(g).connect(out);
  src.start(t);
}

/**
 * The recording of paper being crumpled, loaded once. `bytes` is the file itself, for the measuring script, which has
 * no server to fetch it from. Without the recording (offline before it was ever fetched) deleting is silent.
 */
let paper: AudioBuffer | undefined, paperAsked = false;
export async function loadPaper(ac: BaseAudioContext, bytes?: ArrayBuffer) {
  if (paper || (paperAsked && !bytes)) return;
  paperAsked = true;
  try { paper = await ac.decodeAudioData(bytes ?? (await (await fetch(new URL('./assets/crumple.mp3', import.meta.url))).arrayBuffer())); } catch { /* stay silent */ }
}

/** A struck note with a softer octave above it (the notes of "indexing finished"). */
const note = (ac: BaseAudioContext, out: AudioNode, t: number, f: number, level: number, decay: number) => {
  tone(ac, out, t, f, f, 1, level, 0.009, decay);
  tone(ac, out, t, f * 2, f * 2, 1, level * 0.3, 0.009, decay * 0.45);
};

// v: this play's pitch, within a few percent of 1
const VOICES: Record<Sound, (ac: BaseAudioContext, out: AudioNode, t: number, v: number) => void> = {
  // results arriving: something soft set down
  land(ac, out, t, v) {
    tone(ac, out, t, 300 * v, 196 * v, 0.03, 0.23, 0.004, 0.055);
    strike(ac, out, t, [[220 * v, 3, 1], [440 * v, 3, 0.5]], 3);
  },
  // a photo selected: the smallest click
  tick(ac, out, t, v) {
    strike(ac, out, t, [[300 * v, 6, 1], [500 * v, 6, 0.4]], 6);
    tone(ac, out, t, 440 * v, 330 * v, 0.008, 0.13, 0.001, 0.012);
  },
  // a filter removed: a bubble, rising
  pop(ac, out, t, v) {
    tone(ac, out, t, 260 * v, 430 * v, 0.018, 0.29, 0.002, 0.03);
  },
  // the viewer opening: a breath of air, then the photo settling
  open(ac, out, t, v) {
    air(ac, out, t, 220 * v, 560 * v, 0.14, 0.7);
    tone(ac, out, t + 0.12, 290 * v, 190 * v, 0.02, 0.18, 0.003, 0.05);
  },
  // indexing finished: three notes up a major chord (C4, E4, G4), like a small mallet instrument, the last ringing on.
  // The owner chose it from five (2026-12-10); the two low notes it replaces (A3, D4) sounded like an error message to them.
  chime(ac, out, t, v) { [261.63, 329.63, 392].forEach((f, i) => note(ac, out, t + i * 0.1, f * v, 0.15, i < 2 ? 0.13 : 0.3)); },
  // files deleted, or moved to the Recycle Bin: paper crumpled (as a Mac does on emptying its Trash). A recording.
  crumple(ac, out, t, v) {
    if (!paper) return;
    const src = ac.createBufferSource(), g = ac.createGain();
    src.buffer = paper;
    src.playbackRate.value = v;
    g.gain.value = PAPER;
    src.connect(g).connect(out);
    src.start(t);
  },
};

/** Builds one sound in any audio context, live or offline (the offline one is how the sounds are measured). */
export function voice(ac: BaseAudioContext, name: Sound, pitch = 1, level = 1) {
  const out = ac.createGain(), lp = ac.createBiquadFilter();
  out.gain.value = VOL * level;
  lp.frequency.value = name === 'crumple' ? 9000 : 2200; // low-pass: whatever a voice does, nothing bright leaves (the recording of paper keeps its rustle)
  out.connect(lp).connect(ac.destination);
  VOICES[name](ac, out, ac.currentTime, pitch);
}

let ctx: AudioContext | undefined, idle = 0;
const last: Partial<Record<Sound, number>> = {};
const vary = () => 0.975 + Math.random() * 0.05; // repeats differ a little, so they don't sound like a machine

/**
 * The audio context, awake. Made only once the user has clicked or pressed a key: browsers refuse audio before that
 * (and warn in the console), and a page that makes a sound unprompted is rude. It sleeps after half a minute without
 * the user, because an open one keeps the sound card running (and can keep a laptop from sleeping).
 */
function wake() {
  if (!on || !navigator.userActivation?.hasBeenActive) return;
  try {
    ctx ??= new AudioContext();
    loadPaper(ctx); // ready before anything is deleted
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    clearTimeout(idle);
    idle = window.setTimeout(() => ctx?.suspend().catch(() => {}), 30_000);
    return ctx;
  } catch { /* no audio device, or audio is blocked: stay silent */ }
}
// Waking takes from 20 ms to 0.2 s (measured in Edge), which can make a click's sound late. So it starts at the first
// sign of the user, the press of a key or of the mouse button, and is mostly done when that press has become an action.
addEventListener('pointerdown', wake, true);
addEventListener('keydown', wake, true);

export function play(name: Sound) {
  const now = performance.now();
  if (now - (last[name] ?? -1e3) < 80) return; // the same sound at most once in 80 ms, so bursts cannot stack
  const ac = wake();
  if (!ac) return;
  last[name] = now;
  voice(ac, name, vary(), vary());
}
