/**
 * Analog zoom lens — hairline line drawing, animated with anime.js v4.
 *
 * The lens is modelled as nested cylinders in an oblique projection. anime.js
 * animates a few state numbers and the SVG geometry is re-drawn from them on
 * every frame. It plays once.
 *
 * Speed profile: the parts are laid out on one "story" timeline, and a single
 * master clock with exponential-decay easing drives how fast we travel through
 * it. Velocity falls by the same fraction every moment (v ∝ e^(−k·t)), so the
 * lens bursts open and then keeps slowing, like something coasting to a stop
 * under friction. The slow finish is what makes the opening read as fast.
 *
 *   story 0%   the two inner barrels shoot out, a beat apart, while the geared zoom ring turns
 *   story 14%  focus moves to the subject: ring, gear teeth and focus tab swing
 *   story 41%  the built-in hood slides forward
 *   story 68%  the aperture ring ticks f/2.8 → f/4 → f/5.6 and the 7-blade iris closes
 *
 * Framework-agnostic: call createLens(container) and keep the controller.
 */
import { animate, createTimeline, utils } from "animejs";

/**
 * Exponential-decay easing, normalised so it lands exactly on 1.
 *   progress(t) = (1 − e^(−k·t)) / (1 − e^(−k))
 *   speed(t)    ∝ e^(−k·t)   → speed halves every ln2 / k of the duration
 * k = 2: leaves at ~2.3× the average speed and ends at ~31% of it. Much past
 * k = 3 the barrels finish in the first few frames and the rest is a crawl.
 */
export const expDecay = (k: number) => (t: number) =>
  k === 0 ? t : (1 - Math.exp(-k * t)) / (1 - Math.exp(-k));

export const F_STOPS = [2.8, 4, 5.6, 8, 11, 16, 22] as const;

export type LensOptions = {
  /** Line colour. Defaults to the page's --foreground, then currentColor */
  ink?: string;
  /** Fill used to hide lines behind the lens; set it to your page background */
  paper?: string;
  /** Line width in screen pixels */
  stroke?: number;
  /** Delay before the lens extends, in ms */
  delay?: number;
  /** Real-time length of the whole sequence, in ms (most of it is the slow finish) */
  duration?: number;
  /** Decay rate k of the exponential ease. Higher = sharper burst, longer coast */
  decay?: number;
  /** Start only once the lens scrolls into view */
  playOnView?: boolean;
  /** Called when the whole sequence has finished */
  onComplete?: () => void;
};

export type LensController = {
  /** Play the sequence again from the retracted state */
  replay(): void;
  destroy(): void;
};

/* ---------- geometry (lens units, axis along +x) ---------- */
const AX = 236;
const AY = 214;
const K = 0.46; // ellipse ratio: how far we see around the front
const TILT = -6;
const MOUNT = { R: 84, L: 26 };
const SECTIONS = [
  { R: 100, L: 130, rest: 0, travel: 0 },
  { R: 88, L: 104, rest: 36, travel: 78 },
  { R: 76, L: 92, rest: 22, travel: 72 },
];
const HOOD = { R: 82, inner: 79, L: 36, rest: 58, travel: 16 };
const GLASS_R = 58;
const AP_SPACING = 0.36;
const FOCUS_SPAN = 2.0;
const ZOOM_SPAN = 1.5;
const END_STOP = 2; // aperture index the sequence clicks down to (f/5.6)
const FAST_SCROLL = 0.5; // px per ms; at or above this the sequence holds off
const SCROLL_SETTLE = 120; // ms without a scroll event before the page counts as stopped
const TAU = Math.PI * 2;

const NS = "http://www.w3.org/2000/svg";
type Attrs = Record<string, string | number>;
function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}, parent?: Element) {
  const node = document.createElementNS(NS, tag);
  for (const key in attrs) node.setAttribute(key, String(attrs[key]));
  if (parent) parent.appendChild(node);
  return node;
}
const f2 = (n: number) => Math.round(n * 100) / 100;

/** setAttribute that skips the DOM when the value is unchanged, so a settled part costs no repaint */
const written = new WeakMap<Element, Record<string, string>>();
function put(node: Element, name: string, value: string | number) {
  let seen = written.get(node);
  if (!seen) written.set(node, (seen = {}));
  const next = String(value);
  if (seen[name] === next) return;
  seen[name] = next;
  node.setAttribute(name, next);
}

/** Silhouette of a solid cylinder: near arc of the back circle + far arc of the front circle */
function cylPath(x0: number, x1: number, R: number) {
  const rx = f2(R * K);
  return `M${x0},${-R}L${x1},${-R}A${rx},${R} 0 0 1 ${x1},${R}L${x0},${R}A${rx},${R} 0 0 1 ${x0},${-R}Z`;
}
/** A band on the visible surface: both edges are the near halves of their circles */
function bandPath(a: number, b: number, R: number) {
  const rx = f2(R * K);
  return `M${a},${-R}L${b},${-R}A${rx},${R} 0 0 0 ${b},${R}L${a},${R}A${rx},${R} 0 0 1 ${a},${-R}Z`;
}
/** Where a point on a cylinder's surface lands on screen */
const onSurface = (x: number, theta: number, R: number) => [x - R * K * Math.cos(theta), R * Math.sin(theta)] as const;

type Phase = () => number;
type Ridged = { R: number; lines: SVGLineElement[]; from: number; to: number; phase: Phase; last?: number };
type Gear = { R: number; a: number; b: number; teeth: SVGPolygonElement[]; phase: Phase; last?: number };
type SurfaceItem = { node: SVGGraphicsElement; x: number; ang: number; R: number; phase: Phase; fade: boolean; last?: number };

export function createLens(container: HTMLElement, options: LensOptions = {}): LensController {
  const {
    ink = "var(--foreground, currentColor)",
    paper = "var(--background, #fff)",
    stroke = 1,
    delay = 0,
    duration = 1500,
    decay = 2,
    playOnView = true,
    onComplete,
  } = options;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const uid = "lens" + Math.random().toString(36).slice(2, 8);
  const id = (name: string) => `${uid}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;

  const REST = { e1: 0, e2: 0, focus: 0, hood: 0, fIdx: 0 };
  const st = { ...REST };
  const zoomT = () => utils.clamp(0.45 * st.e1 + 0.55 * st.e2, 0, 1);

  /* ---------- SVG scaffold ---------- */
  const root = el("svg", {
    viewBox: "130 52 520 320",
    role: "img",
    "aria-label": "Line drawing of an analog zoom lens extending",
    style: `display:block;width:100%;height:auto;overflow:visible;color:${ink}`,
  });
  root.id = uid;
  // every line stays a true hairline, whatever the scale
  el("style", {}, root).textContent =
    `#${uid} path,#${uid} circle,#${uid} line,#${uid} polygon,#${uid} ellipse,#${uid} rect{vector-effect:non-scaling-stroke;stroke-linejoin:round}`;
  const defs = el("defs", {}, root);
  el("clipPath", { id: id("glassClip") }, defs).appendChild(el("circle", { r: GLASS_R }));
  el("path", { id: id("letterPath"), d: "M -67,0 A 67,67 0 1,1 67,0 A 67,67 0 1,1 -67,0" }, defs);
  el("path", { id: id("hoodPath"), d: "M -80.5,0 A 80.5,80.5 0 1,1 80.5,0 A 80.5,80.5 0 1,1 -80.5,0" }, defs);

  const lens = el("g", { transform: `translate(${AX},${AY}) rotate(${TILT})` }, root);
  const LINE: Attrs = { fill: paper, stroke: "currentColor", "stroke-width": stroke };
  const FAINT: Attrs = { fill: "none", stroke: "currentColor", "stroke-width": stroke, "stroke-opacity": 0.45 };
  const HAIR: Attrs = { fill: "none", stroke: "currentColor", "stroke-width": stroke };

  const ridged: Ridged[] = [];
  const gears: Gear[] = [];
  const items: SurfaceItem[] = [];

  const FONT = `"Barlow Condensed","Arial Narrow","Roboto Condensed",sans-serif`;
  const text = (parent: Element, content: string, attrs: Attrs = {}) => {
    const t = el("text", {
      "font-family": FONT, "font-weight": 500, "font-size": 7.5,
      "text-anchor": "middle", "dominant-baseline": "central", fill: "currentColor",
      ...attrs,
    }, parent);
    t.textContent = content;
    return t;
  };

  /* ----- building blocks ----- */
  const band = (parent: Element, a: number, b: number, R: number) => el("path", { d: bandPath(a, b, R), ...LINE }, parent);
  const ridges = (parent: Element, R: number, from: number, to: number, count: number, phase: Phase = () => 0) => {
    const lines = Array.from({ length: count }, () => el("line", HAIR, parent));
    ridged.push({ R, lines, from, to, phase });
  };
  const gear = (parent: Element, a: number, b: number, R: number, count: number, phase: Phase) => {
    band(parent, a, b, R);
    const teeth = Array.from({ length: count }, () => el("polygon", { ...LINE, "stroke-opacity": 0.8 }, parent));
    gears.push({ R: R + 2.5, a: a + 1, b: b - 1, teeth, phase });
  };
  const place = (parent: Element, node: SVGGraphicsElement, x: number, ang: number, R: number, phase: Phase = () => 0, fade = true) => {
    parent.appendChild(node);
    items.push({ node, x, ang, R, phase, fade });
  };
  const label = (parent: Element, content: string, x: number, ang: number, R: number, phase?: Phase, attrs: Attrs = {}) =>
    place(parent, text(parent, content, attrs), x, ang, R, phase);
  const screw = (parent: Element, x: number, ang: number, R: number) => {
    const g = el("g");
    el("circle", { r: 2.3, ...LINE }, g);
    el("line", { x1: -1.6, x2: 1.6, y1: -0.4, y2: 0.4, ...HAIR }, g);
    place(parent, g, x, ang, R);
  };

  const [S0, S1, S2] = SECTIONS;

  /* ---- mount: chrome bayonet with three tabs and fixing screws ---- */
  for (const ang of [-1.1, 0.25, 1.25]) {
    const tab = el("g");
    el("rect", { x: -4, y: -9, width: 8, height: 18, rx: 1.5, ...LINE }, tab);
    place(lens, tab, -MOUNT.L + 2, ang, MOUNT.R + 2);
  }
  el("path", { d: cylPath(-MOUNT.L, 0, MOUNT.R), ...LINE }, lens);
  band(lens, -MOUNT.L + 6, -MOUNT.L + 9, MOUNT.R);
  for (const ang of [-0.75, 0.15, 1.0]) screw(lens, -15, ang, MOUNT.R);
  label(lens, "●", -11, -0.42, MOUNT.R, undefined, { "font-size": 4 });

  /* ---- section 0: main barrel ---- */
  const sec0 = el("g", {}, lens);
  el("path", { d: cylPath(0, S0.L, S0.R), ...LINE }, sec0);
  band(sec0, 0, 6, S0.R);
  for (const ang of [-0.55, 0.55]) screw(sec0, 3.2, ang, S0.R);
  // aperture ring: grip scallops + f-stops that click past the index
  band(sec0, 10, 40, S0.R + 1.5);
  ridges(sec0, S0.R + 1.5, 11, 18, 48, () => -st.fIdx * AP_SPACING);
  F_STOPS.forEach((f, i) => label(sec0, String(f), 30, i * AP_SPACING, S0.R + 1.5, () => -st.fIdx * AP_SPACING));
  label(sec0, "◆", 44, 0, S0.R, undefined, { "font-size": 5 });
  // zoom ring: engraved focal lengths, rubber grip and a drive gear
  band(sec0, 48, 124, S0.R + 2);
  const zoomPhase = () => -zoomT() * ZOOM_SPAN;
  [35, 50, 70, 105].forEach((f) => label(sec0, String(f), 57, ((f - 35) / 70) * ZOOM_SPAN, S0.R + 2, zoomPhase));
  ridges(sec0, S0.R + 2, 66, 96, 56, zoomPhase);
  gear(sec0, 100, 122, S0.R + 2, 72, zoomPhase);
  band(sec0, 125, 130, S0.R);
  const cap0 = el("g", { transform: `translate(${S0.L},0) scale(${K},1)` }, sec0);
  el("circle", { r: S0.R, ...LINE }, cap0);
  el("circle", { r: S0.R - 4, ...FAINT }, cap0);
  el("circle", { r: S1.R + 1, ...FAINT }, cap0);

  // section 1 emerges through section 0's front opening
  const clip1 = el("clipPath", { id: id("clip1") }, defs);
  el("rect", { x: S0.L, y: -400, width: 1200, height: 800 }, clip1);
  el("ellipse", { cx: S0.L, cy: 0, rx: f2(S1.R * K), ry: S1.R }, clip1);
  const sec1 = el("g", {}, el("g", { "clip-path": url("clip1") }, sec0));

  /* ---- section 1: focusing barrel ---- */
  el("path", { d: cylPath(0, S1.L, S1.R), ...LINE }, sec1);
  label(sec1, "◆", 26, 0, S1.R, undefined, { "font-size": 5 });
  // depth-of-field scale either side of the focus index
  [[4, 0.2], [8, 0.38], [16, 0.58]].forEach(([f, a]) => {
    label(sec1, String(f), 26, -a, S1.R, undefined, { "font-size": 5 });
    label(sec1, String(f), 26, a, S1.R, undefined, { "font-size": 5 });
  });
  const focusPhase = () => -st.focus * FOCUS_SPAN;
  band(sec1, 32, 58, S1.R);
  const metres: [string, number][] = [["∞", 0], ["10", 0.1], ["5", 0.2], ["3", 1 / 3], ["2", 0.5], ["1.5", 2 / 3], ["1.2", 1 / 1.2], ["1m", 1]];
  const feet: [string, number][] = [30, 15, 10, 7, 5, 4].map((ft, i, all) => [i === all.length - 1 ? `${ft}ft` : String(ft), 1 / (ft * 0.3048)]);
  metres.forEach(([t, v]) => label(sec1, t, 39, v * FOCUS_SPAN, S1.R, focusPhase, { "font-size": 7 }));
  feet.forEach(([t, v]) => label(sec1, t, 51, v * FOCUS_SPAN, S1.R, focusPhase, { "font-size": 6 }));
  band(sec1, 62, 98, S1.R);
  ridges(sec1, S1.R, 71, 81, 44, focusPhase);
  gear(sec1, 82, 97, S1.R, 64, focusPhase);
  // infinity-lock tab rides on the focus ring
  const tab = el("g");
  el("path", { d: "M-7,-6 H5 A3,6 0 0 1 5,6 H-7 Z", ...LINE }, tab);
  el("circle", { cx: 1, r: 2, ...HAIR }, tab);
  place(sec1, tab, 66, 0.95, S1.R + 4, focusPhase, false);
  band(sec1, 99, 104, S1.R);
  const cap1 = el("g", { transform: `translate(${S1.L},0) scale(${K},1)` }, sec1);
  el("circle", { r: S1.R, ...LINE }, cap1);
  el("circle", { r: HOOD.R + 1, ...FAINT }, cap1);

  const clip2 = el("clipPath", { id: id("clip2") }, defs);
  el("rect", { x: S1.L, y: -400, width: 1200, height: 800 }, clip2);
  el("ellipse", { cx: S1.L, cy: 0, rx: f2((HOOD.R + 1) * K), ry: HOOD.R + 1 }, clip2);
  const sec2 = el("g", {}, el("g", { "clip-path": url("clip2") }, sec1));

  /* ---- section 2: front barrel ---- */
  el("path", { d: cylPath(0, S2.L, S2.R), ...LINE }, sec2);
  label(sec2, "MERIDIAN", 33, -0.2, S2.R, undefined, { "font-size": 7.5, "letter-spacing": 1.2 });
  label(sec2, "35–105", 33, 0.2, S2.R, undefined, { "font-size": 7, "letter-spacing": 0.8 });
  band(sec2, 62, 64, S2.R);
  band(sec2, 65.5, 66.5, S2.R);

  // front face (lettering, glass, iris), drawn head-on then squashed into perspective
  const faceWrap = el("g");
  const face = el("g", { transform: `translate(${S2.L},0) scale(${K},1)` }, faceWrap);
  el("circle", { r: S2.R + 1, ...LINE }, face);
  el("circle", { r: 72.5, ...FAINT }, face);
  const lettering = el("text", { "font-family": FONT, "font-size": 6, "font-weight": 500, fill: "currentColor", "letter-spacing": 1.1 }, face);
  const tp = el("textPath", { href: `#${id("letterPath")}`, startOffset: "4%" }, lettering);
  tp.textContent = "MERIDIAN ZOOM  ·  1:2.8  f = 35–105 mm  ·  ⌀62  ·  MULTI-COATED  ·  Nº 40127";
  el("circle", { r: 61.5, ...LINE }, face);
  const glass = el("g", { "clip-path": url("glassClip") }, face);
  el("circle", { r: GLASS_R, ...LINE }, glass);
  // rear groups, seen through the iris; they drift as the lens zooms and focuses
  const inner = [0, 1, 2].map(() => el("circle", FAINT, glass));
  const blades = Array.from({ length: 7 }, () =>
    el("polygon", { fill: paper, stroke: "currentColor", "stroke-width": stroke, "stroke-opacity": 0.75 }, glass));
  // front element: curvature rings and hairline reflections
  el("circle", { r: 52, ...FAINT, "stroke-opacity": 0.25 }, glass);
  const floater = el("circle", { ...FAINT, "stroke-opacity": 0.3 }, glass);
  const arc = (rad: number, a0: number, a1: number) => {
    const p = (a: number) => `${f2(Math.cos(a) * rad)},${f2(Math.sin(a) * rad)}`;
    el("path", { d: `M${p(a0)}A${rad},${rad} 0 0 1 ${p(a1)}`, ...FAINT }, glass);
  };
  arc(50, 3.5, 4.9);
  arc(46, 3.7, 4.55);
  arc(38, 0.5, 1.3);
  el("circle", { r: GLASS_R, ...HAIR }, face);

  /* ---- built-in hood: slides forward over the front barrel ---- */
  const hood = el("g", {}, sec2);
  el("path", { d: cylPath(0, HOOD.L, HOOD.R), ...LINE }, hood);
  band(hood, 0, 4, HOOD.R);
  ridges(hood, HOOD.R, 8, 24, 80);
  band(hood, 27, 28, HOOD.R);
  const hoodRim = el("g", { transform: `translate(${HOOD.L},0) scale(${K},1)` }, hood);
  el("circle", { r: HOOD.R, ...LINE }, hoodRim);
  el("circle", { r: HOOD.inner, ...HAIR }, hoodRim);
  const hoodText = el("text", { "font-family": FONT, "font-size": 2.4, "font-weight": 500, fill: "currentColor", "letter-spacing": 0.6 }, hoodRim);
  const hp = el("textPath", { href: `#${id("hoodPath")}`, startOffset: "62%" }, hoodText);
  hp.textContent = "MERIDIAN OPTICAL · HOOD Nº 3";
  // the face is only visible through the hood's opening
  const clipFace = el("clipPath", { id: id("clipFace") }, defs);
  const clipFaceEllipse = el("ellipse", { cy: 0, rx: f2((HOOD.inner - 0.5) * K), ry: HOOD.inner - 0.5 }, clipFace);
  faceWrap.setAttribute("clip-path", url("clipFace"));
  sec2.appendChild(faceWrap);
  // where the hood's inner wall meets the front of the barrel
  const hoodWall = el("ellipse", { cx: S2.L, cy: 0, rx: f2(HOOD.inner * K), ry: HOOD.inner, ...FAINT, fill: "none" }, faceWrap);
  faceWrap.insertBefore(hoodWall, face);

  // drafting centreline along the optical axis
  const axis = el("line", {
    y1: 0, y2: 0, stroke: "currentColor", "stroke-width": stroke,
    "stroke-opacity": 0.35, "stroke-dasharray": "14 4 2 4",
  }, lens);

  container.appendChild(root);

  /* ---------- per-frame drawing ---------- */
  function render() {
    const zt = zoomT();
    const tx1 = S1.rest + S1.travel * st.e1;
    const tx2 = S2.rest + S2.travel * st.e2 + st.focus * 7;
    const hx = HOOD.rest + HOOD.travel * st.hood;
    put(sec1, "transform", `translate(${f2(tx1)},0)`);
    put(sec2, "transform", `translate(${f2(tx2)},0)`);
    put(hood, "transform", `translate(${f2(hx)},0)`);
    put(clipFaceEllipse, "cx", f2(hx + HOOD.L));

    for (const r of ridged) {
      const ph = r.phase();
      if (ph === r.last) continue; // only redraw rings that actually turned this frame
      r.last = ph;
      const n = r.lines.length;
      for (let j = 0; j < n; j++) {
        const th = utils.wrap(j * (TAU / n) + ph, -Math.PI, Math.PI);
        const c = Math.cos(th);
        const line = r.lines[j];
        if (c < 0.05) {
          put(line, "stroke-opacity", 0);
          continue;
        }
        const [x0, y] = onSurface(r.from, th, r.R);
        put(line, "x1", f2(x0));
        put(line, "x2", f2(x0 + r.to - r.from));
        put(line, "y1", f2(y));
        put(line, "y2", f2(y));
        // lines thin out toward the edges, like a pen drawing of a curved surface
        put(line, "stroke-opacity", f2(0.55 * Math.min(1, c * 2.2)));
      }
    }

    for (const g of gears) {
      const ph = g.phase();
      if (ph === g.last) continue;
      g.last = ph;
      const n = g.teeth.length;
      const w = (TAU / n) * 0.5;
      for (let j = 0; j < n; j++) {
        const t0 = utils.wrap(j * (TAU / n) + ph, -Math.PI, Math.PI);
        const t1 = t0 + w;
        const tooth = g.teeth[j];
        const c = Math.min(Math.cos(t0), Math.cos(t1));
        if (c < 0.22) {
          put(tooth, "display", "none");
          continue;
        }
        const [ax0, ay0] = onSurface(g.a, t0, g.R);
        const [ax1, ay1] = onSurface(g.a, t1, g.R);
        const span = g.b - g.a;
        put(tooth, "display", "inline");
        put(tooth, "opacity", f2(Math.min(1, (c - 0.22) * 3)));
        put(tooth, "points", [ax0, ay0, ax0 + span, ay0, ax1 + span, ay1, ax1, ay1].map(f2).join(","));
      }
    }

    for (const it of items) {
      const ph = it.phase();
      if (ph === it.last) continue;
      it.last = ph;
      const th = utils.wrap(it.ang + ph, -Math.PI, Math.PI);
      const c = Math.cos(th);
      if (c < 0.12) {
        put(it.node, "opacity", 0);
        continue;
      }
      const [x, y] = onSurface(it.x, th, it.R);
      put(it.node, "transform", `translate(${f2(x)},${f2(y)}) scale(1,${f2(c)})`);
      put(it.node, "opacity", it.fade ? f2(Math.min(1, (c - 0.12) * 3)) : 1);
    }

    // 7-blade iris: each blade is a plate whose inner edge is one side of a heptagon
    if (st.fIdx !== lastF) drawIris();
    lastF = st.fIdx;
    // floating element groups
    const radii = [34 - 10 * zt, 22 + 6 * zt + 4 * st.focus, 12 + 8 * zt];
    inner.forEach((c, i) => {
      put(c, "r", f2(radii[i]));
      put(c, "cx", f2((i - 1) * 2 * (1 - zt)));
    });
    put(floater, "r", f2(28 + 14 * zt));
    put(floater, "cx", f2(-6 + 8 * st.focus));

    const front = tx1 + tx2 + hx + HOOD.L + HOOD.R * K;
    put(axis, "x1", -MOUNT.L - 70);
    put(axis, "x2", f2(front + 50));
  }

  let lastF = NaN;
  function drawIris() {
    const r = utils.clamp(56 / Math.SQRT2 ** st.fIdx, 1, GLASS_R);
    const half = Math.PI / 7;
    const pr = r / Math.cos(half);
    const rot = 0.25 + (1 - r / GLASS_R) * 0.9;
    for (let i = 0; i < 7; i++) {
      const a = rot + i * (TAU / 7);
      const nx = Math.cos(a), ny = Math.sin(a), dx = -ny, dy = nx;
      const px = pr * Math.cos(a - half), py = pr * Math.sin(a - half);
      put(blades[i], "points",
        [px, py, px + dx * 160, py + dy * 160, px + (dx + nx) * 160, py + (dy + ny) * 160, px + nx * 160, py + ny * 160]
          .map(f2).join(","));
    }
  }
  render();
  if (reduce) root.style.opacity = "0"; // revealed by a fade when it comes into view

  /* ---------- choreography: plays once ---------- */
  let tl: ReturnType<typeof createTimeline> | null = null;
  let master: ReturnType<typeof animate> | null = null;
  function play() {
    master?.revert();
    tl?.revert();
    Object.assign(st, REST);
    if (reduce) {
      // reduced motion: no movement, just a gentle fade in on the finished lens
      Object.assign(st, { e1: 1, e2: 1, focus: 0.4, hood: 1, fIdx: END_STOP });
      render();
      root.style.opacity = "";
      root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease" });
      onComplete?.();
      return;
    }
    // Story timeline: real choreography, gentle per-part easing, never played on its own
    tl = createTimeline({ autoplay: false, defaults: { ease: "out(2)" } })
      .add(st, { e1: 1, duration: 600 }, 0)
      .add(st, { e2: 1, duration: 600 }, 90)
      .add(st, { focus: 0.4, duration: 500, ease: "inOut(2)" }, 150)
      .add(st, { hood: 1, duration: 420 }, 450)
      .add(st, {
        fIdx: [
          { to: 1, duration: 140, ease: "out(3)" },
          { to: 1, duration: 60 },
          { to: END_STOP, duration: 140, ease: "out(3)" },
        ],
      }, 750);
    // Master clock: exponential decay scrubs through the whole story
    master = animate(tl, {
      progress: [0, 1],
      duration,
      delay,
      ease: expDecay(decay),
      onUpdate: render,
      onComplete: () => onComplete?.(),
    });
  }

  // Hold the sequence while the visitor is flying past: it starts once the lens
  // is in view and the scroll has slowed, or on their way back if they kept going
  let observer: IntersectionObserver | undefined;
  let inView = false;
  let speed = 0; // px per ms
  let lastY = window.scrollY;
  let lastT = performance.now();
  let settle: ReturnType<typeof setTimeout> | undefined;

  function disarm() {
    observer?.disconnect();
    window.removeEventListener("scroll", onScroll);
    clearTimeout(settle);
  }
  function playIfCalm() {
    if (!inView || speed >= FAST_SCROLL) return;
    disarm();
    play();
  }
  function onScroll() {
    const now = performance.now();
    speed = Math.abs(window.scrollY - lastY) / Math.max(1, now - lastT);
    lastY = window.scrollY;
    lastT = now;
    clearTimeout(settle);
    settle = setTimeout(() => {
      speed = 0;
      playIfCalm();
    }, SCROLL_SETTLE);
    playIfCalm();
  }

  if (playOnView && "IntersectionObserver" in window) {
    observer = new IntersectionObserver((entries) => {
      inView = entries.some((e) => e.isIntersecting);
      playIfCalm();
    }, { threshold: 0.4 });
    observer.observe(root);
    window.addEventListener("scroll", onScroll, { passive: true });
  } else {
    play();
  }

  return {
    replay: play,
    destroy() {
      disarm();
      master?.revert();
      tl?.revert();
      utils.remove(st);
      root.remove();
    },
  };
}