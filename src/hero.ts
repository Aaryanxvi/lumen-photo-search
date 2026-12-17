// First-run hero, "Ridgeline": a mountain range drawn in hairlines with the sun going down behind it.
// Hand-written WebGL with no assets, loaded with import() so it stays out of the first load.
// The terrain is computed on the GPU, so a frame is three draw calls and almost no JavaScript.
// Every colour is a theme token: the sun uses --glow-*, the line work uses --ink.
const LINES = 46, COLS = 320;                              // ridges, far to near; points along each ridge

// One program, three passes (uMode): 0 fills each ridge's body so it hides what is behind it,
// 2 paints the sun where no ridge covers it, 1 draws each crest as a one-pixel line.
const HEAD = `precision highp float;
uniform vec2 uRes, uSun;                                   // canvas size in device px; sun centre in CSS px
uniform float uD, uSr, uDark, uMode;                       // device px per CSS px; sun radius
varying vec2 vPos; varying float vZ, vEdge;
`;
const VERT = HEAD + `
attribute vec3 aP;                                         // x 0..1, ridge number, side
uniform float uH, uT, uRise, uPx, uHorizon, uFloor;
const float LINES = ${LINES}., SEED = 9.;                  // SEED: which stretch of terrain sits under the sun

float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y)*q.z); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p), u = f*f*(3. - 2.*f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), u.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), u.x), u.y);
}
// ridged noise, 0..1: sharp crests and soft valleys
float ridge(vec2 p){
  float a = .55, s = 0.;
  for(int o = 0; o < 4; o++){ float n = 1. - abs(noise(p)*2. - 1.); s += n*n*a; a *= .48; p *= 2.07; }
  return s;
}
// screen y of ridge z at x. High in the middle, flat towards the sides;
// near ridges drift faster than far ones, and lean with the pointer.
float crest(float x, float z, float w){
  float e = (x - w*.5)/max(w*.2, 120.);
  float amp = uH*(.5*pow(1. - z, 1.5) + .035)*uRise;
  float h = ridge(vec2((x - w*.5 + uT*5.*(.25 + z) + uPx*40.*z)/250. + SEED, z*(LINES - 1.)*.23))*amp*(exp(-e*e)*.94 + .06);
  return uHorizon + pow(z, 1.7)*(uFloor - uHorizon) - h;
}
void main(){
  vec2 size = uRes/uD, p;
  float depth = .99;
  vZ = 0.; vEdge = 0.;
  if(uMode > 1.5) p = aP.xy*size;                          // the sun pass covers the canvas
  else {
    vZ = aP.y/(LINES - 1.);
    float x = aP.x*size.x, y = crest(x, vZ, size.x);
    p = vec2(x, y);
    depth = .9 - 1.8*vZ;
    if(uMode < .5){ if(aP.z > .5) p.y = size.y; }          // body: from the crest down to the bottom
    else {                                                 // crest: a thin strip along the slope
      vec2 t = normalize(vec2(2., crest(x + 2., vZ, size.x) - y));
      float hw = .5 + 1./uD, side = aP.z*2. - 1.;
      p += vec2(-t.y, t.x)*hw*side; vEdge = side*hw*uD; depth -= .015;
    }
  }
  vPos = p;
  gl_Position = vec4(p.x/size.x*2. - 1., 1. - p.y/size.y*2., depth, 1.);
}`;
const FRAG = HEAD + `
uniform vec3 uInk, uA, uB, uC;
// the sun's wide halo at r sun-radii from its centre (premultiplied)
vec4 halo(float r){
  float t = clamp((r - .6)/3.2, 0., 1.);
  float a0 = uDark > .5 ? .58 : .4, a1 = uDark > .5 ? .22 : .17;
  vec4 c0 = vec4(uA*a0, a0), c1 = vec4(uB*a1, a1);
  return t < .3 ? mix(c0, c1, t/.3) : c1*(1. - (t - .3)/.7);
}
void main(){
  vec2 uv = vPos/(uRes/uD);
  float fade = smoothstep(.02, .26, uv.x)*smoothstep(.98, .74, uv.x)*smoothstep(.04, .24, uv.y)*smoothstep(.96, .66, uv.y);
  float r = length(vPos - uSun)/uSr;
  bool dark = uDark > .5;
  vec4 col;
  if(uMode < .5){                                          // body: clear, but far slopes keep a little of the glow
    float k = max(1. - vZ*2., 0.);
    col = halo(r)*(dark ? .34 : .3)*k*k;
  } else if(uMode < 1.5){                                  // crest: brightest near the sun, a faint hairline far from it
    float t = clamp((r - .5)/3.7, 0., 1.);
    vec3 near = dark ? mix(uInk, uC, .3) : uInk;
    vec4 c0 = vec4(near, dark ? 1. : .88), c1 = vec4(mix(near, uInk, .6), dark ? .58 : .48), c2 = vec4(uInk, dark ? .13 : .11);
    vec4 c = t < .3 ? mix(c0, c1, t/.3) : mix(c1, c2, (t - .3)/.7);
    float a = c.a*clamp(.5*uD + .5 - abs(vEdge), 0., 1.);
    col = vec4(c.rgb*a, a);
  } else {                                                 // the sun: halo, a glow hugging the disc, then the disc, hotter at the top
    col = halo(r);
    float g = (dark ? .55 : .4)*exp(-max(r - 1., 0.)/.22);
    col = col*(1. - g) + vec4(uA*g, g);
    float y = clamp((vPos.y - uSun.y)/uSr*.5 + .5, 0., 1.);
    vec3 s0 = mix(uC, vec3(1.), dark ? .22 : .12), s1 = mix(uA, uC, .42), s2 = mix(uA, uB, .6);
    col = mix(col, vec4(y < .42 ? mix(s0, s1, y/.42) : mix(s1, s2, (y - .42)/.58), 1.), clamp((1. - r)*uSr*uD + .5, 0., 1.));
  }
  gl_FragColor = col*fade;
}`;

// Birds: small dark silhouettes that cross the glow towards the sun and shrink as they go, as if flying away to the
// horizon. Plain elements over the canvas, moved by the terrain's clock. Each row: where it starts and where it
// vanishes (x, y in sun radii from the sun's centre: the visible disc, clear of the peak), seconds per crossing, and a
// head start so they are spread out. Three rows, so two or three are in view at a time.
const BIRDS = [[-1.9, -.15, -.42, -.58, 19, 0], [1.75, -1, .5, -.52, 23, 7], [-1.5, -1.35, -.12, -.9, 29, 15]];
const BIRD = '<svg viewBox="0 0 16 7" width="16" height="7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1 5.6Q4.6.4 8 4.6 11.4.4 15 5.6"/></svg>';

export function hero(root: HTMLElement): void {
  const cv = root.querySelector('canvas')!;
  const flat = () => root.classList.add('flat');           // CSS shows a plain glow instead
  const gl = cv.getContext('webgl', { antialias: false, depth: true });   // lines and the sun smooth their own edges
  if (!gl) return flat();
  const prog = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh);
  }
  gl.bindAttribLocation(prog, 0, 'aP'); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(prog)); return flat(); }
  gl.useProgram(prog);
  cv.addEventListener('webglcontextlost', flat);

  // every ridge as one strip, nearest first so nearer bodies hide farther ones before they are shaded
  const strip: number[] = [];
  for (let i = LINES - 1; i >= 0; i--) for (let k = 0; k <= COLS; k++) {
    if (k === 0 && strip.length) strip.push(...strip.slice(-3), 0, i, 0);   // a zero-area join between strips
    strip.push(k / COLS, i, 0, k / COLS, i, 1);
  }
  const buffer = (data: number[]) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); return b; };
  const ridges = buffer(strip), quad = buffer([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const U = (n: string) => gl.getUniformLocation(prog, n);
  const u = { res: U('uRes'), sun: U('uSun'), d: U('uD'), sr: U('uSr'), mode: U('uMode'), h: U('uH'), t: U('uT'), rise: U('uRise'), px: U('uPx'), horizon: U('uHorizon'), floor: U('uFloor') };
  const pass = (mode: number, buf: WebGLBuffer | null, count: number) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.uniform1f(u.mode, mode); gl.drawArrays(gl.TRIANGLE_STRIP, 0, count);
  };
  gl.enableVertexAttribArray(0);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let seen = false, running = false, last = 0, clock = 0, px = 0, py = 0, tx = 0, ty = 0, quiet = 0;
  const birds = BIRDS.map(() => { const b = document.createElement('i'); b.className = 'bird'; b.innerHTML = BIRD; root.append(b); return b; });

  const theme = () => {                                    // tokens are hex colours
    const css = getComputedStyle(root);
    const rgb = (name: string) => { const v = parseInt(css.getPropertyValue(name).trim().slice(1), 16); return [(v >> 16) / 255, (v >> 8 & 255) / 255, (v & 255) / 255]; };
    const bg = rgb('--bg');
    gl.uniform3fv(U('uInk'), rgb('--ink')); gl.uniform3fv(U('uA'), rgb('--glow-a')); gl.uniform3fv(U('uB'), rgb('--glow-b')); gl.uniform3fv(U('uC'), rgb('--glow-c'));
    gl.uniform1f(U('uDark'), bg[0] + bg[1] + bg[2] < 1.2 ? 1 : 0);
  };
  const draw = () => {
    const d = Math.min(devicePixelRatio, 2), W = cv.clientWidth, H = root.clientHeight;
    const w = Math.round(W * d), h = Math.round(cv.clientHeight * d);
    if (!w || !h) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; gl.viewport(0, 0, w, h); }
    const t = still ? 20 : clock, rise = still ? 1 : 1 - Math.exp(-clock * 1.4);   // the range lifts out of flat lines as the page opens
    const top = 150, horizon = top + H * .5, sr = Math.min(H * .31, W * .3);        // top: the canvas starts 150px above its box (styles.css)
    gl.uniform2f(u.res, w, h); gl.uniform1f(u.d, d); gl.uniform1f(u.h, H); gl.uniform1f(u.t, t); gl.uniform1f(u.rise, rise); gl.uniform1f(u.px, px);
    gl.uniform1f(u.horizon, horizon); gl.uniform1f(u.floor, top + H + 120); gl.uniform1f(u.sr, sr);
    const sunX = W / 2 + px * 30, sunY = horizon - H * .15 + (1 - rise) * sr * .9 + Math.sin(t * .22) * 4 - py * 6;
    gl.uniform2f(u.sun, sunX, sunY);
    BIRDS.forEach(([x0, y0, x1, y1, period, head], i) => {
      const f = ((t + head) % period) / period, e = 1 - (1 - f) ** 2.2;   // far things cross the view more slowly
      const rw = root.clientWidth, at = rw / 2 + (sunX - W / 2) + (x0 + (x1 - x0) * e) * sr;                // the canvas is centred on the box
      const x = Math.max(12, Math.min(rw - 12, at));                                                       // never outside the box: on a phone that would let the page scroll sideways
      const y = sunY - top + (y0 + (y1 - y0) * e - Math.sin(f * Math.PI) * .1) * sr + Math.sin(t * 1.3 + i * 2) * 1.5;
      const s = 1 - .76 * e, flap = .3 + .7 * Math.abs(Math.sin(t * (4.6 + i * .7)));                       // wings: the shape squeezed and released
      birds[i].style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${s.toFixed(3)},${(s * flap).toFixed(3)})`;
      // fades in at the start and out as it vanishes; unseen while its path is still beyond the box's sides
      birds[i].style.opacity = (Math.max(0, Math.min(1, f * 9, (1 - f) * 7, (at - 12) / 24, (rw - 12 - at) / 24)) * rise).toFixed(2);
    });
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND); gl.depthMask(true);
    pass(0, ridges, strip.length / 3);
    pass(2, quad, 4);
    gl.enable(gl.BLEND); gl.depthMask(false);
    pass(1, ridges, strip.length / 3);
    root.classList.add('on');
  };
  const frame = (now: number) => {
    if (!seen) { running = false; return; }                // off screen, or the first-run state has gone
    // while the page scrolls the range holds still: redrawing it every frame made each scroll step wait a frame
    // on integrated graphics (measured in the desktop app: 135 wheel steps took 7.1 s, 4.7 s without it)
    if (now < quiet) { last = now; requestAnimationFrame(frame); return; }
    const dt = Math.min((now - last) / 1000, .05); last = now; clock += dt;
    const k = 1 - Math.exp(-dt / .035); px += (tx - px) * k; py += (ty - py) * k;   // settles on the pointer in about a tenth of a second
    draw();
    requestAnimationFrame(frame);
  };
  const redraw = () => { theme(); if (still || !running) requestAnimationFrame(draw); };

  theme();
  new MutationObserver(redraw).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw);
  new ResizeObserver(() => { if (still || !running) draw(); }).observe(cv);
  if (still) return;
  new IntersectionObserver(([e]) => {
    seen = e.isIntersecting;
    if (seen && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
  }).observe(root);
  const hush = () => { quiet = performance.now() + 200; };  // picks up where it stopped 0.2 s after the last scroll
  window.addEventListener('wheel', hush, { passive: true });
  window.addEventListener('scroll', hush, { passive: true });
  window.addEventListener('pointermove', (e) => { tx = e.clientX / innerWidth * 2 - 1; ty = e.clientY / innerHeight * 2 - 1; }, { passive: true });
}
