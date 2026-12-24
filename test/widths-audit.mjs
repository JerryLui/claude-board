// What test/browser-check-widths.mjs asks of a page as it stands: does it scroll sideways, does
// anything stand over a control or a line of text, does its text read at 4.5 to 1, and can a
// keyboard do what a pointer can. Not a check itself.
//
// Contrast is a line's own computed colour against the pixels under it: the window is
// photographed with every letter see-through, so a gradient, a translucent bar and a sandboxed
// frame's own ground all count as they are painted.

import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { inflateSync } from 'node:zlib';
import { pressKey } from './browser-support.mjs';
import { sleep } from './support.mjs';

const CONTROLS = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=radio], [role=checkbox], [role=switch], [role=menuitem], [tabindex]:not([tabindex="-1"]), video[controls]';

/** Put in every document of the page once: `window.__audit`. A page's rules reach none of it. */
function install(CONTROLS) {
  if (window.__audit) return;
  const blank = new CSSStyleSheet();
  blank.replaceSync('*, *::before, *::after, *::placeholder { -webkit-text-fill-color: transparent !important; text-shadow: none !important; text-decoration-color: transparent !important; caret-color: transparent !important; transition: none !important } svg :is(text, tspan):not(#_#_, #__) { fill: transparent !important }');
  blank.disabled = true;
  const through = new CSSStyleSheet();
  through.replaceSync('*, *::before, *::after { pointer-events: auto !important }');
  through.disabled = true;
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, blank, through];
  document.documentElement.style.scrollBehavior = 'auto';

  const root = document.documentElement;
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colours = new Map();
  const rgba = css => {
    if (!colours.has(css)) {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = css;
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
      colours.set(css, [r, g, b, a / 255]);
    }
    return colours.get(css);
  };
  const seen = el => el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true }) && el.getClientRects().length > 0;
  const own = el => typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(c => c && !/^(is|has)-/.test(c)).slice(0, 3).join('.') : '';
  const says = el => (el.tagName === 'IFRAME' ? `${el.closest('[data-block-id]')?.className} ${Math.round(el.clientHeight)}px` : el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 34);
  const name = el => `${el.tagName.toLowerCase()}${el.id && !/\d/.test(el.id) ? `#${el.id}` : ''}${own(el) ? `.${own(el)}` : ''}`;
  const full = el => `${name(el)} "${says(el)}"`;
  const alpha = el => { let a = 1; for (let n = el; n; n = n.parentElement) a *= Number(getComputedStyle(n).opacity); return a; };
  /** Everything out of the page's reach: a modal dialog, a popover or an inert page over it. */
  const live = el => !el.closest('[inert]') && (!document.querySelector('dialog:modal') || !!el.closest('dialog:modal'));

  /** `r` cut to what its ancestors, `el` too for what is `inside` it, and the window let through,
   * or null. */
  const cut = (el, r, inside = false) => {
    let [l, t, x, b] = [r.left, r.top, r.right, r.bottom];
    const fixed = getComputedStyle(el).position === 'fixed';
    for (let p = el, held = fixed; p && p !== document.body && p !== root; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if ((p !== el || inside) && !held && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible')) {
        const c = p.getBoundingClientRect();
        l = Math.max(l, c.left); t = Math.max(t, c.top); x = Math.min(x, c.right); b = Math.min(b, c.bottom);
      }
      if (p !== el && cs.clipPath !== 'none') return null;
      held = cs.position === 'fixed';
    }
    if (getComputedStyle(el).clipPath.startsWith('inset(50%')) return null;
    l = Math.max(l, 0); t = Math.max(t, 0); x = Math.min(x, innerWidth); b = Math.min(b, innerHeight);
    return x - l >= 3 && b - t >= 5 ? { l, t, x, b } : null;
  };
  const anchorOf = el => { for (let n = el; n && n !== document.body; n = n.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(n).position)) return n; return null; };
  /** Whether `bar` paints a ground of its own across the window, as a header or a send bar does:
   * what scrolls away under one is not covered. */
  const ground = bar => [null, '::before', '::after'].some(part => {
    const cs = getComputedStyle(bar, part);
    if (part && (cs.content === 'none' || cs.position !== 'absolute')) return false;
    const width = part ? parseFloat(cs.width) : bar.getBoundingClientRect().width;
    return (rgba(cs.backgroundColor)[3] > 0.9 || cs.backgroundImage !== 'none') && Number(cs.opacity) > 0.9 && width > innerWidth * 0.6;
  });
  const inBox = (el, x, y) => [...el.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  const kin = (a, b) => a === b || a.contains(b) || b.contains(a) || !!(a.closest('label') && a.closest('label').contains(b));
  // The wash over the part a comment box is about lets the words under it through while it is thin.
  const paints = el => { const cs = getComputedStyle(el); if (el.matches('.comment-part') && rgba(cs.backgroundColor)[3] < 0.2) return false; return rgba(cs.backgroundColor)[3] > 0.05 || cs.backgroundImage !== 'none' || /^(IMG|VIDEO|CANVAS|IFRAME|svg|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && alpha(el) > 0.05; };
  /** Whether `hit`, found at the point, draws there: a bar's ground may be wider than the bar. */
  const shows = (hit, x, y) => (inBox(hit, x, y) && paints(hit)) || (anchorOf(hit) === hit && ground(hit));
  const BOXES = '.comment-form.open, .comment-said.open';
  /** What is wrong with where an open comment box stands: it is wholly in the window, and nothing
   * is over it, its controls or its words. One whose mock is out of view has faded out. */
  const boxFaults = () => [...document.querySelectorAll(BOXES)].filter(box => seen(box) && alpha(box) > 0.05).flatMap(box => {
    const r = box.getBoundingClientRect();
    const out = r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight ? [`past the window: ${name(box)} ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`] : [];
    const spots = [box, ...box.querySelectorAll('*')].filter(seen).flatMap(el => {
      const c = cut(el, el.getBoundingClientRect(), true);
      return c ? [[(c.l + c.x) / 2, (c.t + c.b) / 2], [c.l + 6, (c.t + c.b) / 2], [c.x - 6, (c.t + c.b) / 2]] : [];
    });
    const over = spots.map(([x, y]) => document.elementFromPoint(x, y)).find(hit => hit && !box.contains(hit));
    return over ? [...out, `covered: ${name(box)} under ${full(over)}`] : out;
  });
  /** `hit` as what covers `el`, or null where the reader has only to scroll: a bar with a ground
   * covers what no scrolling brings out from under it, which is the page's top for a bar at the
   * top and its end for one at the foot. What the reader opened over the page is no cover, a
   * comment's box among it (`boxFaults` holds the box itself), nor is a comment's pin, a mark on
   * the very words it is about; and over an artifact that fills the window the board's bar floats
   * (ADR.md entry 40). */
  const names = (hit, el, ends) => {
    if (hit.closest(`[role=menu], .pomodoro-settings-form, .anchor-pin, #flow-tip, ${BOXES}`)) return null;
    if (document.body.classList.contains('page-board')) return null;
    // A phone's buttons are fixed inside a header that is itself the bar.
    let bar = anchorOf(hit);
    while (bar && !ground(bar) && anchorOf(bar.parentElement)) bar = anchorOf(bar.parentElement);
    const b = bar && bar.getBoundingClientRect();
    if (bar && bar !== anchorOf(el) && ground(bar) && !(b.top + b.height / 2 < innerHeight / 2 ? ends.first : ends.last)) return null;
    return full(hit.closest(CONTROLS) || bar || hit);
  };
  /** What takes a press meant for the control `el` at `x`, `y`. */
  const takes = (el, x, y, ends) => {
    const hit = document.elementFromPoint(x, y);
    return !hit || kin(hit, el) ? null : names(hit, el, ends);
  };
  /** What is drawn over `el` at `x`, `y`; `through` is on, so that nothing hides from the point. */
  const drawnOver = (el, x, y) => {
    for (const hit of document.elementsFromPoint(x, y)) {
      if (kin(hit, el)) return null;
      if (shows(hit, x, y)) return hit;
    }
    return null;
  };

  window.__audit = {
    blank(on) { blank.disabled = !on; },
    /** Scrolls every box that scrolls to its `k`th window; answers how many windows the longest has. */
    scroll(k) {
      const boxes = [document.scrollingElement, ...[...document.querySelectorAll('body *')].filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.clientHeight > 80 && seen(el) && live(el))];
      let most = 1;
      for (const box of boxes) {
        const range = box.scrollHeight - box.clientHeight;
        if (range <= 1) continue;
        const step = box.clientHeight * 0.7;
        most = Math.max(most, Math.ceil(range / step) + 1);
        box.scrollTo({ top: Math.min(range, k * step), behavior: 'instant' });
      }
      return most;
    },
    /** The page as it stands. `ends`, `{ first, last }`: at the first or the last of its windows; `within` a
     * selector, that part alone. */
    look(ends, within) {
      const out = { sideways: Math.max(0, root.scrollWidth - root.clientWidth), spill: [], covered: [], lines: [], box: boxFaults() };
      const mine = el => !within || !!el.closest(within);
      const controls = [...document.querySelectorAll(CONTROLS)].filter(el => seen(el) && live(el) && mine(el) && !el.closest('svg'));
      for (const el of controls) {
        const mark = getComputedStyle(el);
        if (mark.pointerEvents === 'none') continue;
        for (const r of [...el.getClientRects()].slice(0, 1)) {
          const c = cut(el, r);
          if (!c) continue;
          const whole = c.x - c.l > r.width - 1 && c.b - c.t > r.height - 1;
          const by = Math.min(4 + (parseFloat(mark.borderTopLeftRadius) || 0) * 0.3, (c.x - c.l) / 2 - 1, (c.b - c.t) / 2 - 1);
          const spots = [[(c.l + c.x) / 2, (c.t + c.b) / 2], ...(whole ? [[c.l + by, c.t + by], [c.x - by, c.t + by], [c.l + by, c.b - by], [c.x - by, c.b - by]] : [])];
          // A control tall enough to hold others is no target of its own in their corners.
          if (r.height > 260) continue;
          const by1 = spots.map(([x, y]) => takes(el, x, y, ends)).find(Boolean);
          if (by1) out.covered.push(`${full(el)} under ${by1}`);
        }
      }
      through.disabled = false;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const fields = controls.filter(el => /^(INPUT|TEXTAREA)$/.test(el.tagName) && !/checkbox|radio|range|color|file/.test(el.type) && (el.value || el.placeholder));
      const line = (el, r, text, css, more = {}) => {
        const c = cut(el, r, true);
        const inScroller = () => { for (let p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true; return false; };
        if ((r.right > innerWidth + 1 || r.left < -1) && r.bottom > 0 && r.top < innerHeight && !inScroller()) out.spill.push(`${name(el)} "${text}" ${Math.round(r.left)} to ${Math.round(r.right)}`);
        if (!c) return;
        const [mx, my] = [(c.l + c.x) / 2, (c.t + c.b) / 2];
        const whole = c.b - c.t > r.height - 1;
        const hides = [[mx, my], [c.l + 3, my], [c.x - 3, my], [mx, c.t + 1], [mx, c.b - 1]].map(([x, y]) => drawnOver(el, x, y)).filter(Boolean);
        const said = hides.map(hit => names(hit, el, ends)).find(Boolean);
        if (said) out.covered.push(`text "${text}" in ${name(el)} under ${said}`);
        if (hides.length || !whole) return;
        const [cr, cg, cb, ca] = rgba(css);
        const dead = el.closest('button:disabled, fieldset:disabled, input:disabled, textarea:disabled, [aria-disabled=true]');
        // The last lines over a fold's cut fade out: they are there to say there is more.
        let fades = false;
        for (let p = el; p && !fades; p = p.parentElement) fades = getComputedStyle(p).maskImage.includes('gradient') && c.b > p.getBoundingClientRect().bottom - 72;
        if (!dead && !fades && alpha(el) > 0.05) out.lines.push({ el: name(el), text, x: c.l, y: c.t, w: c.x - c.l, h: c.b - c.t, rgb: [cr, cg, cb], a: ca * alpha(el), ...more });
      };
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.data.trim().replace(/\s+/g, ' ');
        const el = n.parentElement;
        if (!text || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|OPTION)$/.test(el.tagName) || !seen(el) || !live(el) || !mine(el)) continue;
        range.selectNodeContents(n);
        const cs = getComputedStyle(el);
        const css = el.closest('svg') && !el.closest('foreignObject') ? cs.fill : cs.webkitTextFillColor || cs.color;
        for (const r of [...range.getClientRects()].slice(0, 60)) if (r.width >= 3 && r.height >= 5) line(el, r, text.slice(0, 34), css);
      }
      for (const el of fields) {
        const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
        const text = el.value || el.placeholder;
        const css = el.value ? cs.color : getComputedStyle(el, '::placeholder').color;
        const [pl, pt] = [parseFloat(cs.paddingLeft) + 1, parseFloat(cs.paddingTop) + 1];
        const h = Math.min(parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4, r.height - 2 * pt);
        line(el, new DOMRect(r.left + pl, r.top + pt, Math.min(text.length * parseFloat(cs.fontSize) * 0.5, r.width - 2 * pl), h), text.slice(0, 34), css);
      }
      through.disabled = true;
      // Flow's tip covers words by design where it stands by its mark, and nowhere else.
      const tip = document.querySelector('#flow-tip');
      if (tip && seen(tip) && !within) {
        const t = tip.getBoundingClientRect();
        const by = [...document.querySelectorAll('[data-tip]')].some(el => {
          const r = el.getBoundingClientRect();
          return el.getAttribute('data-tip') === tip.textContent && r.left < t.right && r.right > t.left && Math.min(Math.abs(r.top - t.bottom), Math.abs(t.top - r.bottom)) < 16;
        });
        if (!by) out.covered.push(`the page under a tip its mark has left: "${says(tip)}"`);
      }
      out.boxed = document.querySelectorAll('pre[data-raw][data-drawn]').length;
      return out;
    },

    /** Of the points `[x, y]` in the page's frames: null for one that is in sight, else what is
     * drawn over it, or '' where that only has to be scrolled away. */
    onFrames(points, ends) {
      through.disabled = false;
      const out = points.map(([x, y]) => {
        for (const hit of document.elementsFromPoint(x, y)) {
          if (hit.tagName === 'IFRAME') return null;
          if (shows(hit, x, y)) return names(hit, document.body, ends) || '';
        }
        return '';
      });
      through.disabled = true;
      return out;
    },

    /** What the pointer has and the keyboard may not: every element that shows the hand itself
     * and has no tab stop in it or over it. */
    pointerOnly() {
      return [...document.querySelectorAll('body *')].filter(el => {
        if (!seen(el) || !live(el)) return false;
        const cursor = getComputedStyle(el).cursor;
        if (!/pointer|grab|zoom/.test(cursor) || getComputedStyle(el.parentElement).cursor === cursor) return false;
        if (getComputedStyle(el).pointerEvents === 'none') return false;
        // A diagram at full size is dragged; its keys are full size's own (PROTOCOL.md, Full size).
        if (el.matches('.fs-on .lens-stage')) return false;
        return !el.closest(CONTROLS) && !el.matches(CONTROLS) && !el.querySelector(CONTROLS) && !(el.closest('label') && el.closest('label').querySelector('input'));
      }).map(full);
    },
    /** Readies a walk: every stop it owes, and how each looks without the focus. */
    begin() {
      const look = (el, part) => { const cs = getComputedStyle(el, part); return [cs.outlineStyle === 'none' ? '' : cs.outlineWidth + cs.outlineColor, cs.boxShadow, cs.borderColor, cs.backgroundColor].join('|'); };
      // A card's link rings the card: the mark may be drawn on the box its hit area covers.
      const ringOf = el => [look(el), look(el, '::before'), look(el, '::after'), ...[el.parentElement, el.parentElement?.parentElement, el.parentElement?.parentElement?.parentElement].filter(Boolean).map(up => look(up))].join('||');
      const stops = [...document.querySelectorAll(`${CONTROLS}, iframe`)].filter(el => seen(el) && live(el) && !el.disabled && el.tabIndex >= 0 && !(el.tagName === 'IFRAME' && (el.__empty || getComputedStyle(el).pointerEvents === 'none')));
      // The browser takes the first summary of a details alone, and one radio of a group.
      const owed = stops.filter(el => el.tagName !== 'SUMMARY' || (el.parentElement.tagName === 'DETAILS' && el.parentElement.querySelector(':scope > summary') === el));
      const rest = new Map(owed.map(el => [el, ringOf(el)]));
      const got = new Set();
      // A stop left before it was asked about was reached all the same.
      if (!this.walk) document.addEventListener('focusin', ev => this.walk.got.add(ev.target));
      this.walk = { owed, got, held: new Set(), rest, ringOf, bad: [], last: null };
    },
    /** Where the focus is now, held against `begin`: 'in' while it walks, 'frame' in a frame,
     * 'round' once it is back where it started, 'out' when it left the document. */
    at() {
      const w = this.walk;
      let el = document.activeElement;
      if (!el || el === document.body || el === root) return 'out';
      if (w.held.has(el)) return el === w.last && el.tagName === 'IFRAME' ? 'frame' : 'round';
      w.last = el;
      w.held.add(el);
      w.got.add(el);
      if (el.tagName === 'IFRAME') return 'frame';
      if (w.rest.has(el) && w.ringOf(el) === w.rest.get(el)) w.bad.push(`${full(el)}: no focus to see`);
      return this.sight() ? 'hidden' : 'in';
    },
    /** Why the focused control cannot be seen, or ''. */
    sight() {
      // A drawing's text has no client rects of its own.
      const el = document.activeElement, box = el.getClientRects()[0] || el.getBoundingClientRect(), c = cut(el, box);
      if (!c) return 'out of sight';
      const hit = box.height > 400 ? null : document.elementFromPoint((c.l + c.x) / 2, (c.t + c.b) / 2);
      return hit && !kin(hit, el) ? `under ${full(hit)}` : '';
    },
    /** The same a moment later, when what scrolls to the focus has. */
    late() { const why = this.sight(); if (why) this.walk.bad.push(`${full(document.activeElement)}: focused ${why}`); },
    end() {
      const w = this.walk;
      const roving = el => el.type === 'radio' || (el.getAttribute('role') === 'menuitem');
      return { missed: w.owed.filter(el => el.isConnected && seen(el) && !w.got.has(el) && !roving(el)).map(full), bad: w.bad, got: w.got.size };
    },
  };
}

const INSTALL = `(${install.toString()})(${JSON.stringify(CONTROLS)})`;

// --- pixels -------------------------------------------------------------------------

// Reading a window's pixels is the sweep's heaviest work, so it is done off the thread that
// drives the tabs, by a few of this file's own workers.
if (!isMainThread) parentPort.on('message', ({ id, data, width, lines }) => {
  const png = readPng(Buffer.from(data, 'base64'));
  parentPort.postMessage({ id, ratios: lines.map(l => lineRatio(l, png, png.width / width)) });
});
const workers = [];
const asked = new Map();
let turn = 0;
/** The contrast of each of `lines` on the window photographed as `data`, `width` CSS px wide. */
function ratiosOn(data, width, lines) {
  if (workers.length < 6) {
    const made = new Worker(new URL(import.meta.url));
    made.on('message', ({ id, ratios }) => { asked.get(id).resolve(ratios); asked.delete(id); });
    made.on('error', err => { for (const { reject } of asked.values()) reject(err); asked.clear(); });
    made.unref();
    workers.push(made);
  }
  const id = ++turn;
  return new Promise((resolve, reject) => {
    asked.set(id, { resolve, reject });
    workers[id % workers.length].postMessage({ id, data, width, lines });
  });
}

/** A PNG's pixels: `{ width, height, at(x, y) }`, 8-bit RGB or RGBA, as Chrome writes it. */
function readPng(bytes) {
  let at = 8, head = null;
  const parts = [];
  while (at < bytes.length) {
    const size = bytes.readUInt32BE(at), type = bytes.toString('latin1', at + 4, at + 8);
    if (type === 'IHDR') head = bytes.subarray(at + 8, at + 8 + size);
    if (type === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const width = head.readUInt32BE(0), height = head.readUInt32BE(4), bpp = head[9] === 6 ? 4 : 3;
  if (head[8] !== 8 || (head[9] !== 6 && head[9] !== 2)) throw new Error(`a PNG of depth ${head[8]}, type ${head[9]}`);
  const raw = inflateSync(Buffer.concat(parts)), stride = width * bpp, px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], from = y * (stride + 1) + 1, to = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[to + i - bpp] : 0, b = y ? px[to + i - stride] : 0, c = i >= bpp && y ? px[to + i - stride - bpp] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[to + i] = raw[from + i] + add;
    }
  }
  return { width, height, at: (x, y) => { const i = Math.min(height - 1, Math.max(0, y)) * stride + Math.min(width - 1, Math.max(0, x)) * bpp; return [px[i], px[i + 1], px[i + 2]]; } };
}

const light = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [light(a), light(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

/** The contrast of `line` on `png`: the ratio a fifth of the points under it stay below, so one
 * border or rounded corner crossing its box says nothing. */
function lineRatio(line, png, scale) {
  const found = [];
  for (let i = 0; i < 9; i++) for (let j = 0; j < 4; j++) {
    const under = png.at(Math.round((line.x + (line.w * (i + 0.5)) / 9) * scale), Math.round((line.y + (line.h * (j + 0.5)) / 4) * scale));
    found.push(ratio(line.rgb.map((v, k) => v * line.a + under[k] * (1 - line.a)), under));
  }
  return found.sort((a, b) => a - b)[Math.floor(found.length / 5)];
}

// --- the audit of one tab -------------------------------------------------------------

/** Follows `tab`'s own sandboxed frames; `off()` stops. Answers `frames()`: each kit frame on
 * screen as `{ run(expr), box }`, `box` where its window stands in the page's. */
export async function followFrames(send, onEvent, tab) {
  const found = new Map();
  const off = onEvent(msg => {
    if (msg.sessionId !== tab.sessionId) return;
    if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') found.set(msg.params.sessionId, msg.params.targetInfo.targetId);
    if (msg.method === 'Target.detachedFromTarget') found.delete(msg.params.sessionId);
  });
  await tab.sp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const evaluate = async (session, expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
    if (r.exceptionDetails) throw new Error(`frame eval threw: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  // Each frame's element is found once and marked, so that one read places them all.
  const marked = new Set();
  return {
    off,
    async frames() {
      for (const [session, frameId] of found) {
        if (marked.has(session)) continue;
        try {
          const { backendNodeId } = await tab.sp('DOM.getFrameOwner', { frameId });
          const { object } = await tab.sp('DOM.resolveNode', { backendNodeId });
          await tab.sp('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: `function () { this.__frame = ${JSON.stringify(session)}; }` });
          marked.add(session);
        } catch { /* the frame went while it was asked */ }
      }
      const boxes = await tab.evalPage(`[].filter.call(document.querySelectorAll('iframe'), function (f) { return found(f); }).map(function (f) { var r = f.getBoundingClientRect(); return { session: f.__frame, kit: f.hasAttribute('data-kit'), x: r.left + f.clientLeft, y: r.top + f.clientTop, w: r.width, h: r.height }; });
        function found(f) { return f.__frame && f.checkVisibility({ checkVisibilityCSS: true }) && f.getBoundingClientRect().width > 0 && !f.closest('[inert]'); }`);
      return boxes.filter(b => found.has(b.session)).map(box => ({ run: expr => evaluate(box.session, expr), box }));
    },
  };
}

// A frame with less than a pixel in the window is given no animation frame to wait for.
const DRAWN = 'new Promise(function (r) { setTimeout(r, 400); requestAnimationFrame(function () { requestAnimationFrame(r); }); }).then(function () { return 1; })';
const inWindow = (f, height) => f.box.y < height && f.box.y + f.box.h > 0;

/** Everything wrong with `tab` as it stands, over every window of its height, each fault once.
 * `follow` is its `followFrames`, `shots(name, png)` is handed each window it saw. */
export async function auditTab(tab, follow, { keep = null, most = 14, within = null } = {}) {
  const faults = new Set();
  const pending = [];
  let read = 0;
  await tab.evalPage(INSTALL);
  const [width, height] = await tab.evalPage('[innerWidth, innerHeight]');
  let windows = 1;
  for (let k = 0; k < windows && k < most; k++) {
    windows = Math.max(windows, await tab.evalPage(`window.__audit.scroll(${k})`));
    let frames = within ? [] : (await follow.frames()).filter(f => f.box.kit);
    for (const f of frames.filter(x => inWindow(x, height))) {
      await f.run(INSTALL);
      windows = Math.max(windows, await f.run(`window.__audit.scroll(${k})`));
    }
    // A frame just scrolled in is drawn a moment after the page that holds it.
    const drawn = async () => { await tab.frame(); await Promise.all(frames.filter(x => inWindow(x, height)).map(f => f.run(DRAWN))); };
    await drawn();
    if (frames.length) frames = (await follow.frames()).filter(f => f.box.kit);
    const kits = frames.filter(x => inWindow(x, height));
    // Read off the page itself, which grows as its stages come into the window.
    const ends = await tab.evalPage(`JSON.stringify({ first: window.pageYOffset <= 1, last: window.pageYOffset + window.innerHeight >= document.documentElement.scrollHeight - 1 })`);
    const page = await tab.evalPage(`window.__audit.look(${ends}, ${JSON.stringify(within)})`);
    if (page.sideways > 0) faults.add(`scrolls sideways by ${page.sideways}px`);
    page.spill.forEach(s => faults.add(`past the window: ${s}`));
    page.box.forEach(s => faults.add(s));
    page.covered.forEach(s => faults.add(`covered: ${s}`));
    const lines = page.lines;
    for (const f of kits) {
      await f.run(INSTALL);
      const at = await f.run('window.__audit.look({ first: false, last: false })');
      if (at.boxed) faults.add('a drawn graph stands in the box of its source');
      if (at.sideways > 0) faults.add(`a stage scrolls sideways by ${at.sideways}px`);
      at.spill.forEach(s => faults.add(`past the stage: ${s}`));
      at.covered.forEach(s => faults.add(`covered in a stage: ${s}`));
      for (const l of at.lines) {
        const line = { ...l, x: l.x + f.box.x, y: l.y + f.box.y, frame: true };
        if (line.y >= 0 && line.y + line.h <= height) lines.push(line);
      }
    }
    // What stands over a stage is the page's to say.
    const spots = lines.flatMap(l => (l.frame ? [[l.x + 3, l.y + l.h / 2], [l.x + l.w / 2, l.y + l.h / 2], [l.x + l.w - 3, l.y + l.h / 2], [l.x + l.w / 2, l.y + 1], [l.x + l.w / 2, l.y + l.h - 1]] : []));
    const over = await tab.evalPage(`window.__audit.onFrames(${JSON.stringify(spots)}, ${ends})`);
    const seen = lines.filter(l => {
      if (!l.frame) return true;
      const by = over.splice(0, 5).filter(o => o !== null);
      const said = by.find(Boolean);
      if (said) faults.add(`covered: stage text "${l.text}" under ${said}`);
      return !by.length;
    });
    const blank = async on => { await tab.evalPage(`window.__audit.blank(${on})`); for (const f of kits) await f.run(`window.__audit.blank(${on})`); };
    if (keep) await keep(k);
    await blank(true);
    await drawn();
    const { data } = await tab.sp('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    await blank(false);
    pending.push(ratiosOn(data, width, seen).then(ratios => ratios.forEach((r, i) => {
      if (r < 4.495) faults.add(`contrast ${r.toFixed(2)}: ${seen[i].frame ? 'stage ' : ''}${seen[i].el} "${seen[i].text}"`);
    })));
    read += seen.length;
  }
  await Promise.all(pending);
  await tab.evalPage('window.__audit.scroll(0)');
  return { faults: [...faults], lines: read, windows };
}

/** Walks `tab` with the Tab key from its top until it comes round, and answers what a pointer
 * can press and the walk never reached, or reached unseen. */
export async function walkTab(tab, follow) {
  // From the page's very top: the next Tab goes on from where the last thing focused stood.
  await tab.evalPage(`${INSTALL}, (function () { window.scrollTo(0, 0); var top = document.createElement('span'); top.tabIndex = -1; document.body.prepend(top); top.focus(); top.remove(); })()`);
  const faults = (await tab.evalPage('window.__audit.pointerOnly()')).map(s => `pointer only: ${s}`);
  const frames = await follow.frames();
  const kits = frames.filter(f => f.box.kit);
  // A mock that holds no control and scrolls nowhere has nothing for the keyboard.
  for (const f of frames) {
    const empty = await f.run(`![].some.call(document.querySelectorAll(${JSON.stringify(CONTROLS)}), function (el) { return el.checkVisibility({ checkVisibilityCSS: true }); }) && document.scrollingElement.scrollHeight <= innerHeight + 1`);
    await f.run(`window.__entered = false, addEventListener('focusin', function () { window.__entered = true; }, true)`);
    if (empty) await tab.evalPage(`[].forEach.call(document.querySelectorAll('iframe'), function (f) { if (f.__frame === ${JSON.stringify(f.box.session)}) f.__empty = true; })`);
  }
  await tab.evalPage('window.__audit.begin()');
  for (const f of kits) await f.run(`${INSTALL}, window.__audit.begin()`);
  // Between a frame's process and the page's the focus is nowhere for a moment; past the last
  // stop it leaves the page for good, or comes in at the first again.
  let reached = 0, idle = 0, outs = 0, state = 'in';
  while (state !== 'round' && idle < 40 && outs < 8) {
    await pressKey(tab, 'Tab', true);
    state = await tab.evalPage('window.__audit.at()');
    if (state === 'hidden') { await tab.frame(); await sleep(150); await tab.evalPage('window.__audit.late()'); }
    outs = state === 'out' ? outs + 1 : 0;
    if (state === 'frame') for (const f of kits) await f.run(`document.hasFocus() && document.activeElement !== document.body && window.__audit.at() === 'hidden' && new Promise(function (r) { setTimeout(r, 200); }).then(function () { window.__audit.late(); })`);
    let now = await tab.evalPage('window.__audit.walk.got.size');
    if (state === 'frame') for (const f of kits) now += await f.run('window.__audit.walk.got.size');
    idle = state !== 'frame' && now !== reached ? 0 : now > reached ? 0 : idle + 1;
    reached = now;
  }
  if (state === 'frame') faults.push('Tab never comes out of a stage');
  for (const f of frames) {
    if (await f.run('window.__entered').catch(() => false)) await tab.evalPage(`[].forEach.call(document.querySelectorAll('iframe'), function (f) { if (f.__frame === ${JSON.stringify(f.box.session)}) window.__audit.walk.got.add(f); })`);
  }
  const { missed, bad, got } = await tab.evalPage('window.__audit.end()');
  missed.forEach(s => faults.push(`Tab never reaches ${s}`));
  bad.forEach(s => faults.push(`focus: ${s}`));
  // Flow's tip goes with the focus. No Escape: it would leave Show or full size, which the next
  // step goes on from.
  await tab.evalPage('document.activeElement && document.activeElement.blur()');
  let stops = got;
  for (const f of kits) {
    const inside = await f.run('window.__audit.end()');
    stops += inside.got;
    inside.missed.forEach(s => faults.push(`Tab never reaches, in a stage, ${s}`));
    inside.bad.forEach(s => faults.push(`focus in a stage: ${s}`));
  }
  return { faults, stops };
}
