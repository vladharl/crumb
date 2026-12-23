// The badge on /signup and /login hangs on a phone cord, like the ones on the marketing
// site's home page (assets/cords.js there), and sways when a pointer passes or
// a finger taps. The cord is one picture: while it moves, a small shader bends
// it along three slow waves, and at rest the plain <img> shows. Without WebGL,
// or with reduced motion, nothing moves.

// All lengths are in the units of the stage, which is 320 wide.
export const STAGE = 320;
export const CORD = { x: 75, y: -220, w: 165, h: 408 };
const FROM = -220, LEN = 374; // the cord's top, and how far down the badge hangs
const topX = 127, endX = 160; // the cord leans from here to here

const TAU = Math.PI * 2;
const HZ = [0.55, 1.25, 2.2], FADE = [0.6, 1.15, 2], SHARE = [1, 0.5, 0.14], CAP = [72, 40, 14];

const VERT = "attribute vec2 p;varying vec2 u;void main(){u=vec2(p.x,1.-p.y);gl_Position=vec4(p*2.-1.,0.,1.);}";
const FRAG = "precision highp float;varying vec2 u;uniform sampler2D t;uniform vec3 q;uniform vec3 m;" +
  "void main(){float s=(u.y-m.x)/m.y,d=0.;const float P=3.14159265;" +
  "if(s>1.)d=q.x+(q.x-P*q.y+2.*P*q.z)*(s-1.);else if(s>0.)d=q.x*s+q.y*sin(P*s)+q.z*sin(2.*P*s);" +
  "vec2 w=vec2(u.x-d*m.z,u.y);" +
  "gl_FragColor=(w.x<0.||w.x>1.)?vec4(0.):texture2D(t,w);}";

function painter(img: HTMLImageElement, canvas: HTMLCanvasElement) {
  const g = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false });
  const pr = g?.createProgram();
  if (!g || !pr) return null;
  for (const [type, src] of [[g.VERTEX_SHADER, VERT], [g.FRAGMENT_SHADER, FRAG]] as const) {
    const s = g.createShader(type);
    if (!s) return null;
    g.shaderSource(s, src);
    g.compileShader(s);
    g.attachShader(pr, s);
  }
  g.linkProgram(pr);
  if (!g.getProgramParameter(pr, g.LINK_STATUS)) return null;
  g.useProgram(pr);
  g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), g.STATIC_DRAW);
  const at = g.getAttribLocation(pr, "p");
  g.enableVertexAttribArray(at);
  g.vertexAttribPointer(at, 2, g.FLOAT, false, 0, 0);
  g.bindTexture(g.TEXTURE_2D, g.createTexture());
  g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, img);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
  g.uniform3f(g.getUniformLocation(pr, "m"), (FROM - CORD.y) / CORD.h, LEN / CORD.h, 1 / CORD.w);
  const uq = g.getUniformLocation(pr, "q");
  return (q: number[], fit: boolean) => {
    if (fit) {
      canvas.width = Math.min(img.naturalWidth, Math.round(canvas.clientWidth * devicePixelRatio));
      canvas.height = Math.round(canvas.width * img.naturalHeight / img.naturalWidth);
      g.viewport(0, 0, canvas.width, canvas.height);
    }
    g.uniform3f(uq, q[0], q[1], q[2]);
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  };
}

export function sway(area: HTMLElement, stage: HTMLElement, badge: HTMLElement): () => void {
  const img = stage.querySelector("img"), canvas = stage.querySelector("canvas");
  if (!img || !canvas) return () => {};
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let q = [0, 0, 0], v = [0, 0, 0], due = [0, 0, 0];
  let paint: ReturnType<typeof painter> | undefined;
  let raf = 0, last = 0, shown = false;

  const rest = () => {
    cancelAnimationFrame(raf);
    raf = 0; shown = false;
    q = [0, 0, 0]; v = [0, 0, 0]; due = [0, 0, 0];
    img.style.visibility = "";
    canvas.style.visibility = "hidden";
    badge.style.transform = "";
  };

  const tick = (now: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000)), n = Math.ceil(dt / 0.002), h = dt / n;
    last = now;
    let energy = 0;
    for (let m = 0; m < 3; m++) {
      const w = TAU * HZ[m];
      for (let i = 0; i < n; i++) {
        // A push arrives over about a seventh of a second, so nothing starts with a jolt.
        const give = due[m] * h / 0.14;
        due[m] -= give;
        v[m] += give - (w * w * q[m] + 2 * FADE[m] * v[m]) * h;
        q[m] += v[m] * h;
      }
      energy += Math.abs(q[m]) + (Math.abs(v[m]) + Math.abs(due[m])) / w;
    }
    if (energy < 0.05 || !paint) { rest(); return; }
    paint(q, !shown);
    const px = stage.clientWidth / STAGE, slope = q[0] - Math.PI * q[1] + TAU * q[2];
    badge.style.transform = `translate3d(${(q[0] * px).toFixed(3)}px,0,0) rotate(${(-Math.atan(slope / LEN)).toFixed(5)}rad)`;
    if (!shown) { shown = true; canvas.style.visibility = "visible"; img.style.visibility = "hidden"; }
    raf = requestAnimationFrame(tick);
  };

  const push = (s: number, by: number) => {
    if (calm.matches || !img.complete || !img.naturalWidth) return;
    if (paint === undefined) paint = painter(img, canvas);
    if (!paint) return;
    const f = [s, Math.sin(Math.PI * s), Math.sin(TAU * s)];
    for (let m = 0; m < 3; m++) {
      // The harder it already swings, the less a new push adds.
      const add = f[m] * by * SHARE[m], now = v[m] + due[m];
      due[m] += add * (add * now > 0 ? Math.max(0, 1 - Math.abs(now) / CAP[m]) : 1);
      due[m] = Math.max(-CAP[m], Math.min(CAP[m], due[m]));
    }
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
  };

  let prev: { x: number; y: number; t: number } | null = null;
  const touch = (e: PointerEvent, tap: boolean) => {
    const at = { x: e.clientX, y: e.clientY, t: e.timeStamp }, old = prev && at.t - prev.t < 150 ? prev : null;
    prev = at;
    if (!tap && !old) return;
    const r = stage.getBoundingClientRect(), k = r.width / STAGE;
    if (!k) return;
    const x = (at.x - r.left) / k, y = (at.y - r.top) / k;
    let s = Math.max(0, Math.min(1, (y - FROM) / LEN));
    const off = x - (topX + (endX - topX) * s);
    let grip = y > FROM + LEN ? 0 : Math.max(0, Math.min(1, (58 - Math.abs(off)) / 34));
    grip = grip * grip * (3 - 2 * grip);
    const b = badge.getBoundingClientRect();
    if (at.x > b.left && at.x < b.right && at.y > b.top && at.y < b.bottom) { grip = Math.max(grip, 0.5); s = 1; }
    if (!grip) return;
    if (tap || !old) { push(Math.max(0.35, s), off > 0 ? -70 : 70); return; }
    // Distance moved, not events counted, so any mouse or screen gives the same swing.
    const ox = (at.x - old.x) / k, oy = (at.y - old.y) / k;
    const pace = Math.min(1, Math.hypot(ox, oy) / Math.max(4, at.t - old.t) / 0.9);
    push(Math.max(0.2, s), (ox + 0.15 * oy) * grip * (0.6 + 1.1 * pace));
  };

  const move = (e: PointerEvent) => touch(e, false), down = (e: PointerEvent) => touch(e, true);
  const settle = () => { if (calm.matches) rest(); };
  area.addEventListener("pointermove", move, { passive: true });
  area.addEventListener("pointerdown", down, { passive: true });
  calm.addEventListener("change", settle);
  return () => {
    area.removeEventListener("pointermove", move);
    area.removeEventListener("pointerdown", down);
    calm.removeEventListener("change", settle);
    rest();
  };
}
