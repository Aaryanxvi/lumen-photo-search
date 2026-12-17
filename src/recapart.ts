// The recap's drawn world: bands of colour that follow the contours of soft shapes, on black, in the manner of
// Spotify's Wrapped of 2026 (looked at frame by frame on 2026-12-10: its art is a soft grey height map, rings and
// triangles and squares blurred into hills, put through a ramp of colours, so every hill is ringed dark red, then
// green, then blue, then pale at its top). Here the hills are worked out in a fragment shader and the ramp is Lumen's.
// One small WebGL canvas, drawn for any moment asked for and then copied onto the card, so a video frame is the same
// as the frame that was watched. Without WebGL there is no art: the cards keep their plain dark ground.

/** A soft shape whose contours become the bands: where it is, how big, how flat, how many rings, how strong. */
interface Hill { x: number; y: number; size: number; kind: 0 | 1 | 2; flat?: number; rings?: number; gain?: number; turn?: number; speed?: number }
// x and y are in widths of the card from its top left corner (so y runs to 1.78 on a story): a shape keeps its shape in both formats.
// `y` under 0 is given from the top, `yb` values (from the bottom edge) are marked by being ≥ 10: 10 is the bottom edge, 10.2 is 0.2 below it.
const SCENES = {
  // arcs coming in from above and below, the middle left dark for words
  gate: [{ x: 0.5, y: -0.1, size: 0.78, kind: 0, flat: 1.9, rings: 2.3 }, { x: 0.5, y: 10.1, size: 0.78, kind: 0, flat: 1.9, rings: 2.3 }],
  // long bands sweeping across two corners
  flow: [{ x: -0.02, y: -0.02, size: 0.95, kind: 0, flat: 2.6, rings: 2.5, turn: 0.5 }, { x: 1.02, y: 10.02, size: 0.95, kind: 0, flat: 2.6, rings: 2.5, turn: 0.5 }],
  // nested triangles in two corners
  kite: [{ x: 0.98, y: 0.02, size: 0.66, kind: 1, rings: 2.7, turn: 0.4 }, { x: 0.02, y: 9.98, size: 0.66, kind: 1, rings: 2.7, turn: 3.5 }],
  // nested squares, turned
  tile: [{ x: 0.05, y: 0.0, size: 0.56, kind: 2, rings: 2.6, turn: 0.6 }, { x: 0.98, y: 10.0, size: 0.6, kind: 2, rings: 2.6, turn: 0.25 }],
  // rings round the middle of the upper half, behind a picture; a low arc under it
  halo: [{ x: 0.5, y: 0.44, size: 0.52, kind: 0, rings: 3.2 }, { x: 0.5, y: 10.16, size: 0.6, kind: 0, flat: 2, rings: 2.3 }],
  // all of it bright: what a card's shiny edge shows
  foil: [{ x: 0.1, y: 0.2, size: 1.5, kind: 0, flat: 1.5, rings: 6.5, gain: 1.25, turn: 0.6, speed: 2 }, { x: 0.95, y: 9.6, size: 1.2, kind: 2, rings: 5.5, gain: 1.1, turn: 0.4, speed: 2 }],
} satisfies Record<string, Hill[]>;
export type Scene = keyof typeof SCENES;

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
/**
 * The colours a hill passes through from its foot to its top, and the colour of the words that go with them, for each
 * of the story's three parts. Lumen's own: ember, orange and amber with one cool band, as oil on water at sunset.
 * (A second set close to Spotify's lilac, coral and lime was shown beside it; the owner chose this one, 2026-12-10.)
 */
export const PARTS = [
  { ink: '#FFB454', ramp: ['#000000', '#4A1408', '#E8501F', '#FFB347', '#48B9A8', '#FFF3DD'] },
  { ink: '#FF8A5C', ramp: ['#000000', '#3D0F24', '#E0457A', '#FF9A4C', '#7A6BF0', '#FFE9F2'] },
  { ink: '#FFD08A', ramp: ['#000000', '#3A2206', '#F06A3A', '#F0B030', '#3FA57A', '#FFF6D0'] },
];

const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FRAG = `precision highp float;
uniform vec2 R;      // the canvas, in pixels
uniform float T;     // seconds
uniform float A;     // its height in widths
uniform vec4 E[2];   // each hill: x, y, size, kind
uniform vec4 S[2];   // flatness, rings, gain, turn
uniform float V[2];  // how fast its rings travel
uniform vec3 C[6];   // the ramp
void main(){
  vec2 p = vec2(gl_FragCoord.x, R.y - gl_FragCoord.y) / R.x;
  // nothing is quite straight or still: the ground the shapes lie on sways a little
  p += .022 * vec2(sin(p.y * 4.3 + T * .37), cos(p.x * 3.7 - T * .31)) + .01 * vec2(cos(p.y * 9.1 - T * .23), sin(p.x * 8.3 + T * .29));
  float beat = exp(-3.5 * fract(T / 2.4)); // a swell on the first beat of each bar
  float h = 0.;
  for (int i = 0; i < 2; i++) {
    vec2 q = p - E[i].xy;
    float c = cos(S[i].w), s = sin(S[i].w);
    q = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    q.y *= S[i].x;
    float d = E[i].w < .5 ? length(q) : E[i].w < 1.5 ? max(abs(q.x) * .866 + q.y * .5, -q.y) * 1.6 : max(abs(q.x), abs(q.y)) * 1.25;
    d /= E[i].z;
    float hill = exp(-1.9 * d * d);                                   // high in the middle, gone at its edge
    float f = fract(d * S[i].y - T * .11 * V[i]);                     // the rings, travelling outwards:
    float ring = smoothstep(0., .1, f) * (1. - smoothstep(.1, .96, f)); // each sharp on its inner edge and fading away on its outer one
    h = max(h, S[i].z * (1. + .07 * beat) * hill * mix(1., ring, smoothstep(.05, .3, d)));
  }
  h = clamp(h, 0., 1.);
  vec3 col = mix(C[0], C[1], smoothstep(.02, .16, h));
  col = mix(col, C[2], smoothstep(.14, .30, h));
  col = mix(col, C[3], smoothstep(.30, .47, h));
  col = mix(col, C[4], smoothstep(.47, .68, h));
  col = mix(col, C[5], smoothstep(.70, .95, h));
  gl_FragColor = vec4(col, 1.);
}`;

let cv: HTMLCanvasElement | undefined, gl: WebGLRenderingContext | null | undefined, at: Record<string, WebGLUniformLocation | null> = {};
function start() {
  cv = document.createElement('canvas');
  gl = cv.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: true });
  if (!gl) return;
  const prog = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(sh)); gl = null; return; }
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); // one triangle that covers the canvas
  const a = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  for (const n of ['R', 'T', 'A', 'E', 'S', 'V', 'C']) at[n] = gl.getUniformLocation(prog, n);
}

/**
 * The art for a card of W × H (the card's own pixels) at second `t`, as a canvas to copy from: half the card's size,
 * which is all that soft shapes need. `ramp`: six colours. Undefined where there is no WebGL.
 */
export function art(W: number, H: number, t: number, scene: Scene, ramp: string[]) {
  if (gl === undefined) start();
  if (!gl || !cv) return;
  const w = W >> 1, h = H >> 1, A = H / W, hills: Hill[] = SCENES[scene];
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; gl.viewport(0, 0, w, h); }
  gl.uniform2f(at.R, w, h);
  gl.uniform1f(at.T, t);
  gl.uniform1f(at.A, A);
  gl.uniform4fv(at.E, hills.flatMap((e) => [e.x, e.y >= 9 ? A + e.y - 10 : e.y, e.size, e.kind]));
  gl.uniform4fv(at.S, hills.flatMap((e) => [e.flat ?? 1, e.rings ?? 3, e.gain ?? 1, e.turn ?? 0]));
  gl.uniform1fv(at.V, hills.map((e) => e.speed ?? 1));
  gl.uniform3fv(at.C, ramp.flatMap(hex));
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return cv;
}
