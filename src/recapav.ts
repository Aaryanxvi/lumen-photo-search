// The recap's music and its video. Loaded when a recap is opened, not before.
// The music is synthesised here, like the interface sounds (sounds.ts): no recording to license or download, and the
// same notes can be made again for the video. It keeps their character: soft and low. Nothing pitched sits above
// 530 Hz and everything is low-passed on the way out. 100 beats a minute, four bars round and round (C, A minor, F, G);
// the cards last whole bars of it (BAR in recap.ts). `node scripts/sound-measure.mjs` reports its level and spectrum.
import { BAR, BEAT } from './recap';

const LEVEL = 0.5, FPS = 30;
const hz = (note: number) => 440 * 2 ** ((note - 69) / 12); // a MIDI note number as a frequency
// The chords sit where a laptop's speakers still speak (196 to 350 Hz), the bass an octave or so under them.
const CHORDS = [[55, 60, 64], [57, 60, 64], [57, 60, 65], [55, 59, 62]]; // G3 C4 E4 · A3 C4 E4 · A3 C4 F4 · G3 B3 D4
const ROOTS = [48, 45, 41, 43]; // C3 A2 F2 G2
const NOTES = [[60, 64, 67, 72], [57, 60, 64, 69], [60, 65, 69, 72], [59, 62, 67, 71]]; // what the tune may play over each chord: nothing above C5 (523 Hz)
// the tune, a bar at a time: [eighth note of the bar, which of the chord's four notes]
const TUNES = [[[0, 0], [2, 1], [3, 2], [5, 1], [6, 2]], [[0, 2], [2, 1], [3, 0], [6, 3]]];

/** Where the notes go: `wet` has a room around it, `dry` has none (the low notes, which a room would blur), `level` is the volume. */
export interface Deck { wet: AudioNode; dry: AudioNode; level: GainNode }
function deck(ac: BaseAudioContext): Deck {
  const level = ac.createGain(), lp = ac.createBiquadFilter(), wet = ac.createGain(), room = ac.createConvolver(), back = ac.createGain();
  lp.frequency.value = 2200; // whatever a voice does, nothing bright leaves
  level.connect(lp).connect(ac.destination);
  // the room: 1.6 s of fading noise, the same noise every time
  const sr = ac.sampleRate, n = Math.floor(sr * 1.6), ir = ac.createBuffer(2, n, sr);
  let s = 20261210;
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) | 0; d[i] = (s / 2 ** 31) * (1 - i / n) ** 3; } }
  room.buffer = ir;
  back.gain.value = 0.16;
  wet.connect(level);
  wet.connect(room).connect(back).connect(level);
  return { wet, dry: level, level };
}

/** One note: an oscillator through its own envelope. */
function note(ac: BaseAudioContext, out: AudioNode, t: number, f: number, level: number, attack: number, hold: number, decay: number, type: OscillatorType = 'sine', glideTo?: number) {
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + 0.09);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(level, t + attack); // never from full level: that would click
  g.gain.setValueAtTime(level, t + attack + hold);
  g.gain.setTargetAtTime(0, t + attack + hold, decay);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + attack + hold + decay * 8);
}

/**
 * Bar number `b` of the music, starting at time `t`, in any audio context (live for the player, offline for the video).
 * It grows: the chords alone with a few notes of the tune, then (from the third bar) a bass and a soft pulse under
 * them. A piece of `total` bars ends on two quiet ones, the last on the home chord.
 */
export function score(ac: BaseAudioContext, d: Deck, t: number, b: number, total = Infinity) {
  const last = b === total - 1, quiet = b < 2 || b >= total - 2, c = last ? 0 : b % 4, E = BEAT / 2;
  // the chords: each note twice, a few cents apart (one alone is an organ; two shimmer slowly)
  for (const n of CHORDS[c]) for (const cents of [-5, 5]) note(ac, d.wet, t, hz(n) * 2 ** (cents / 1200), 0.05, 0.5, BAR - 0.7, last ? 0.5 : 0.18, 'triangle');
  // the tune: a small mallet, each note with a softer octave above it
  for (const [at, which] of TUNES[b % 2].slice(0, quiet ? 2 : 9)) {
    const f = hz(NOTES[c][which]);
    note(ac, d.wet, t + at * E, f, 0.11, 0.009, 0, 0.16);
    note(ac, d.wet, t + at * E, f * 2, 0.025, 0.009, 0, 0.07);
  }
  if (quiet) return;
  // the bass, on the first beat and just before the fourth; the pulse on the first and third, a soft thump more felt than heard
  for (const beat of [0, 2.5]) note(ac, d.dry, t + beat * BEAT, hz(ROOTS[c]), 0.1, 0.012, 0.1, 0.11, 'triangle');
  for (const beat of [0, 2]) note(ac, d.dry, t + beat * BEAT, 120, 0.13, 0.004, 0, 0.05, 'sine', 48);
}

/** The music, playing now and until it is stopped. */
export function music(muted: boolean) {
  const ac = new AudioContext(), d = deck(ac), t0 = ac.currentTime + 0.08;
  let b = 0, off = muted, sleep = 0;
  d.level.gain.value = off ? 0 : LEVEL;
  // bars are written a little ahead of being heard, on the audio clock: a timer alone is tens of milliseconds out
  const ahead = () => { while (t0 + b * BAR < ac.currentTime + 0.6) score(ac, d, t0 + b * BAR, b++); };
  ahead();
  const timer = setInterval(ahead, 150);
  const fade = (to: number) => d.level.gain.setTargetAtTime(to, ac.currentTime, 0.08);
  return {
    mute(v: boolean) { off = v; fade(v ? 0 : LEVEL); },
    pause() { fade(0); sleep = window.setTimeout(() => ac.suspend().catch(() => {}), 450); },
    play() { clearTimeout(sleep); ac.resume().catch(() => {}); fade(off ? 0 : LEVEL); },
    stop() { clearInterval(timer); clearTimeout(sleep); ac.close().catch(() => {}); },
  };
}
export type Music = ReturnType<typeof music>;

/** `seconds` of the music as a recording, made faster than it plays: the same bars, ending with the piece. */
export function track(seconds: number, sampleRate = 48000) {
  const ac = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate), d = deck(ac), total = Math.ceil(seconds / BAR);
  d.level.gain.value = LEVEL;
  for (let b = 0; b < total; b++) score(ac, d, b * BAR, b, total);
  d.level.gain.setValueAtTime(LEVEL, Math.max(0, seconds - 1.5));
  d.level.gain.linearRampToValueAtTime(0, seconds);
  return ac.startRendering();
}

/**
 * The story as a video file with its music: `draw(T)` paints second T on `cv`, 30 times for each second. Made frame by
 * frame, so it is as sharp as the cards and takes less time than it lasts. MP4 (H.264 and AAC), which everything
 * plays; WebM where this system cannot make those (no browser on Linux has an AAC encoder). 5 Mbit/s: about 0.6 MB for
 * each second, small enough to send.
 */
export async function film(cv: HTMLCanvasElement, seconds: number, draw: (T: number) => void, progress: (done: number) => void) {
  // named one by one, so that the build leaves out what is not used (mediabunny reads and writes many more kinds of file)
  const { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, WebMOutputFormat, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec, QUALITY_MEDIUM } = await import('mediabunny');
  draw(0); // the canvas takes its size
  const kinds = [
    { format: new Mp4OutputFormat(), video: ['avc'] as const, audio: ['aac'] as const },
    { format: new WebMOutputFormat(), video: ['vp9', 'vp8'] as const, audio: ['opus'] as const },
  ];
  for (const k of kinds) {
    const vc = await getFirstEncodableVideoCodec([...k.video], { width: cv.width, height: cv.height }), ac = await getFirstEncodableAudioCodec([...k.audio]);
    if (!vc || !ac) continue;
    const out = new Output({ format: k.format, target: new BufferTarget() });
    const video = new CanvasSource(cv, { codec: vc, bitrate: 5e6 }), audio = new AudioBufferSource({ codec: ac, bitrate: QUALITY_MEDIUM });
    out.addVideoTrack(video, { frameRate: FPS });
    out.addAudioTrack(audio);
    await out.start();
    await audio.add(await track(seconds));
    audio.close();
    const frames = Math.round(seconds * FPS);
    for (let f = 0; f < frames; f++) {
      draw(f / FPS);
      await video.add(f / FPS, 1 / FPS);
      if (f % 15 === 0) progress(f / frames);
    }
    await out.finalize();
    return new File([out.target.buffer!], `recap${k.format.fileExtension}`, { type: k.format.mimeType });
  }
  throw new Error('this browser cannot make a video');
}
