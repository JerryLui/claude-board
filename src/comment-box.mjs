// The comment box: a block's one comment form, shown beside the part of the mock or diagram it
// is about, over everything (`commentBoxClient`), and where it stands there (`placeBox`). Both
// are spliced into the page's script by `.toString()`, so they name nothing outside themselves.
//
// The form never moves in the document: open, it goes to the browser's top layer as a manual
// popover, where no strip, card or full-size window around it can cut it off.

/** Where a box of `size` (`{ width, height }`) stands in the window, `{ left, top }`. Every other
 * argument is `{ left, top, right, bottom }` in the window: `part` what the comment is about,
 * null for the whole mock, `seen` what of the mock is in view, and `room` what of the window
 * the box may stand in. It keeps clear of the part where there is room: under it and somewhat
 * to the right, then over it, then beside it, and stands at the nearest edge of what is seen
 * while the part is out of view. Sideways it stays in the mock, and `room` holds whatever the
 * part claims to be. */
export function placeBox(part, seen, size, room) {
  var GAP = 10, EDGE = 8, ASIDE = 14, FAR = 260;
  function within(v, low, high) { return Math.max(low, Math.min(v, high)); }
  var minX = Math.max(room.left, Math.min(seen.left + EDGE, room.right - size.width));
  var maxX = Math.max(minX, Math.min(seen.right - EDGE, room.right) - size.width);
  var minY = room.top, maxY = Math.max(minY, room.bottom - size.height);
  function at(left, top) { return { left: Math.round(within(left, minX, maxX)), top: Math.round(within(top, minY, maxY)) }; }
  var inside = at(maxX, Math.min(seen.bottom, room.bottom) - size.height - GAP);
  if (!part && seen.bottom - seen.top >= size.height + 2 * GAP) return inside;
  var p = part || seen;
  var v = { left: Math.max(p.left, seen.left), top: Math.max(p.top, seen.top), right: Math.min(p.right, seen.right), bottom: Math.min(p.bottom, seen.bottom) };
  var left = v.left + Math.max(0, Math.min(v.right - v.left, FAR)) + ASIDE;
  if (v.right < v.left || v.bottom < v.top) {
    return at(left, p.bottom < seen.top ? seen.top : p.top > seen.bottom ? seen.bottom - size.height : p.top);
  }
  if (v.bottom + GAP <= maxY) return at(left, v.bottom + GAP);
  if (v.top - GAP - size.height >= minY) return at(left, v.top - GAP - size.height);
  if (v.right + GAP <= maxX) return at(v.right + GAP, v.top);
  if (v.left - GAP - size.width >= minX) return at(v.left - GAP - size.width, v.top);
  return inside;
}

/** The boxes that are open, one of them empty at most but for `still` ones. An `at` is the anchor a comment is stored
 * with, whose `part` and `sha` stand only where it needs them (`anchor`), or one of `kind` 'lost',
 * which has no place. Whether the form changes a queued comment is its own `data-editing-id`.
 *
 * Beside the forms it shows a comment that is only read, `form` then the element holding it: it
 * holds nothing, keeps nothing, and leaves the page as it closes.
 *
 * `page` is what it asks of src/ui.mjs: `place` (`placeBox`), `write(form, at, steps)` says `at`
 * on the form, `steps` whether Bigger part has somewhere to go, `keep(form)`
 * keeps the draft, `holds(form)` whether it holds text or a picture, one still loading
 * included, `drop(form)` empties it, `element(section, at)` what a comment on the page's own
 * drawing is about, `around(frame, ref, then)` asks a mock for the part around another and `null`
 * for `ref` takes the ask back, `anchor(part)` the anchor of such a part, `node(id, at)` for one on
 * a node of a graph in a mock `{ node, graph }`, its words and what names the whole graph,
 * `sent(id, at)` whether a sent comment stands there,
 * `post(frame, message)`, `wired(frame)`, `usable(box)`, `inset(box, node)`, `again(el)` what was
 * drawn in the place of an element that is gone, and `clear(el)` how far down the
 * window what lies over `el` reaches.
 *
 * It answers `open(form, at, opts)`, `opts` `{ place, first, still, focus, said }`: `place` where
 * the part stands in its frame, `{ box, inset }`, `inset` a node's own shares of a graph's box;
 * what was first clicked where that is another; `still` to leave the other boxes open and `focus`
 * false to leave the focus where it is, both for a draft brought back; and `said` for a comment
 * that is only read; `about(form)`, `{ at, first }` of an open box, null for any other; `sees(section)`, whether any of its mock is on screen; `shut(form)`;
 * `cancel(form)`; `escape()`, true when a box took the key; `modeOff()`; `wire(form)`;
 * `moved(frame)`, a mock said something in it moved; `positions(data, frame)`, true for an
 * answer to an ask of its own; and `raise()`, to be called once something else went on top. */
export function commentBoxClient(page) {
  var WIDTH = 330, NARROW = 720, LEAST = 240, EDGE = 8, LIP = 5;
  var boxes = [], asks = 0, running = false;

  function idOf(form) { return form.getAttribute('data-block-id'); }
  function fieldOf(form) { return form.querySelector('input[type=text]') || form.querySelector('.comment-close'); }
  function holds(b) { return !b.said && page.holds(b.form); }
  function boxOf(form) { return boxes.filter(function (b) { return b.form === form; })[0] || null; }
  function holdsFocus(form) { var on = document.activeElement; return !!on && !!on.closest && on.closest('.comment-form, .comment-said') === form; }

  function rectOf(el) { return el.getBoundingClientRect(); }
  function cut(a, b) {
    return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  }
  function isEmpty(r) { return r.right - r.left < 1 || r.bottom - r.top < 1; }

  function groundOf(section) {
    return { section: section, wrap: section && section.querySelector('.stage-wrap'), frame: section && section.querySelector('.html-stage') };
  }
  /** The block a form stands in, read each time: a box is opened in markup an update brings, whose
   * block and frame may give way to those already on the page. */
  function ground(form) { return groundOf(form.parentElement && form.parentElement.closest('[data-block-id]')); }

  /** A block's mock: its frame's own viewport, or the box a diagram is drawn in. */
  function mockOf(on) {
    if (!on.frame) return rectOf(on.wrap || on.section);
    var r = rectOf(on.frame), x = r.left + on.frame.clientLeft, y = r.top + on.frame.clientTop;
    return { left: x, top: y, right: x + on.frame.clientWidth, bottom: y + on.frame.clientHeight };
  }

  /** Where the part stands in the window, null for the whole mock and for one that is gone. */
  function partOf(b, on, mock) {
    if (b.at.kind === 'block' || b.at.kind === 'lost') return null;
    if (!on.frame) {
      var el = page.element(on.section, b.at);
      return el ? rectOf(el) : null;
    }
    if (!b.box) return null;
    var i = b.inset || { x: 0, y: 0, width: 1, height: 1 };
    var left = mock.left + b.box.left + i.x * b.box.width, top = mock.top + b.box.top + i.y * b.box.height;
    return { left: left, top: top, right: left + i.width * b.box.width, bottom: top + i.height * b.box.height };
  }

  /** The window, less a phone's keyboard. Zoomed by the fingers, Safari's `innerHeight` is what the
   * zoom shows and a rect is still the page's own, so the root says how tall that is, or
   * Chrome's `innerHeight` where its address bar is away. */
  function windowNow() {
    var v = window.visualViewport;
    if (v && Math.abs(v.scale - 1) < 0.01) return { left: 0, top: v.offsetTop, right: document.documentElement.clientWidth, bottom: v.offsetTop + v.height };
    return { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: Math.max(document.documentElement.clientHeight, window.innerHeight) };
  }

  /** What of the mock shows: less what the boxes around it cut off and what lies over the top. */
  function seenOf(on, mock, win, clear) {
    var seen = cut(mock, { left: win.left, top: Math.max(win.top, clear), right: win.right, bottom: win.bottom });
    for (var el = (on.wrap || on.section).parentElement; el && el !== document.body; el = el.parentElement) {
      var style = window.getComputedStyle(el);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') seen = cut(seen, rectOf(el));
      if (style.position === 'fixed') break;
    }
    return seen;
  }

  /** The bar that floats over the foot of the window, which the box leaves clear where it can. */
  function footOf(b, win) {
    var foot = win.bottom;
    if (document.body.classList.contains('full-size')) return foot;
    [].forEach.call(document.querySelectorAll('.send-bar, .page-comments'), function (bar) {
      var r = bar.contains(b.form) || bar.classList.contains('send-bar') ? rectOf(bar) : null;
      if (r && !isEmpty(r) && r.top < foot && r.bottom > win.bottom - 40) foot = r.top;
    });
    return foot;
  }

  function set(el, name, value) { if (el.style[name] !== value) el.style[name] = value; }

  function drawMark(b, wrap, mock, part) {
    if (!wrap) return;
    if (!b.marks) {
      b.marks = document.createElement('div');
      b.marks.className = 'comment-marks';
      b.marks.appendChild(document.createElement('div')).className = 'comment-part';
    }
    if (b.marks.parentElement !== wrap) wrap.appendChild(b.marks);
    var over = rectOf(wrap), mark = b.marks.firstElementChild;
    set(b.marks, 'left', mock.left - over.left + 'px');
    set(b.marks, 'top', mock.top - over.top + 'px');
    set(b.marks, 'width', mock.right - mock.left + 'px');
    set(b.marks, 'height', mock.bottom - mock.top + 'px');
    var whole = b.at.kind === 'block', p = whole ? mock : part;
    set(mark, 'display', p ? '' : 'none');
    if (!p) return;
    // Its line stands clear of the part, and at the mock's own edge where the part does.
    var left = p.left >= mock.left ? Math.max(mock.left, p.left - LIP) : p.left - LIP;
    var top = p.top >= mock.top ? Math.max(mock.top, p.top - LIP) : p.top - LIP;
    var right = p.right <= mock.right ? Math.min(mock.right, p.right + LIP) : p.right + LIP;
    var bottom = p.bottom <= mock.bottom ? Math.min(mock.bottom, p.bottom + LIP) : p.bottom + LIP;
    set(mark, 'left', left - mock.left + 'px');
    set(mark, 'top', top - mock.top + 'px');
    set(mark, 'width', right - left + 'px');
    set(mark, 'height', bottom - top + 'px');
  }

  function place(b) {
    var form = b.form;
    if (typeof window.innerHeight !== 'number' || !form.getClientRects || !form.isConnected) return;
    if (form.showPopover) {
      if (!form.hasAttribute('popover')) form.setAttribute('popover', 'manual');
      if (!form.matches(':popover-open')) form.showPopover();
    }
    if (b.marks) set(b.marks, 'display', form.getClientRects().length ? '' : 'none');
    if (!form.getClientRects().length) return;
    var on = ground(form), win = windowNow(), mock = mockOf(on), clear = page.clear(on.wrap || on.section);
    var part = partOf(b, on, mock), seen = seenOf(on, mock, win, clear);
    drawMark(b, on.wrap, mock, part);
    b.away = isEmpty(seen);
    form.classList.toggle('is-away', b.away);
    if (b.away) return;
    var wide = seen.right - seen.left - 2 * EDGE, most = win.right - win.left - 2 * EDGE;
    set(form, 'width', Math.min(most, Math.max(LEAST, win.right - win.left < NARROW ? wide : Math.min(WIDTH, wide))) + 'px');
    var size = form.getBoundingClientRect();
    var room = { left: win.left + EDGE, top: Math.max(win.top, clear) + EDGE, right: win.right - EDGE, bottom: win.bottom - EDGE };
    var foot = footOf(b, win) - EDGE;
    if (foot - room.top >= size.height) room.bottom = Math.min(room.bottom, foot);
    if (room.bottom - room.top < size.height) room.top = win.top + EDGE;
    // Where a part stands is the mock's own word, so where the box fits in the mock it stays there,
    // off the page's controls over and under it, unless it would lie on the part, one that is no
    // more than half of what is seen.
    var inMock = { left: room.left, top: Math.max(room.top, seen.top), right: room.right, bottom: Math.min(room.bottom, seen.bottom) };
    if (!on.frame || inMock.bottom - inMock.top < size.height) inMock = room;
    function beside(what, within, limits) { return page.place(what, within, { width: size.width, height: size.height }, limits); }
    function covers(at, what) { return !isEmpty(cut(what, { left: at.left, top: at.top, right: at.left + size.width, bottom: at.top + size.height })); }
    var to = beside(part, seen, inMock), focused = document.activeElement;
    if (part && covers(to, cut(part, seen)) && 2 * (part.bottom - part.top) <= seen.bottom - seen.top) to = beside(part, seen, room);
    // The Tab key never goes to something left under it: it stands beside that, where there is room.
    if (focused && focused !== document.body && focused.tagName !== 'IFRAME' && !form.contains(focused) && focused.matches(':focus-visible')) {
      var held = rectOf(focused), aside = covers(to, held) ? beside(held, room, room) : to;
      if (!covers(aside, held)) to = aside;
    }
    set(form, 'left', to.left + 'px');
    set(form, 'top', to.top + 'px');
  }

  // Read each frame while one is open: the page, a strip, a mock's own box and a diagram's zoom
  // all move the part, and no one event tells of them all.
  function follow() {
    if (running || typeof requestAnimationFrame !== 'function') return;
    running = true;
    requestAnimationFrame(function step() {
      boxes.slice().forEach(function (b) { if (b.form.isConnected) place(b); else forget(b); });
      running = boxes.length > 0;
      if (running) requestAnimationFrame(step);
    });
  }

  function locate(b) {
    var frame = ground(b.form).frame;
    if (!frame || b.at.kind !== 'dom' || !page.wired(frame)) return;
    page.post(frame, { type: 'locate', requestId: b.ask, refs: [b.at.ref], nodes: b.onNode ? [{ ref: b.at.ref, text: b.onNode.node }] : [] });
  }

  function takeBack(b) {
    var frame = ground(b.form).frame;
    if (frame) page.around(frame, null);
  }

  function aim(b, at, where) {
    b.at = at;
    b.box = where && where.box || null;
    b.inset = where && where.inset || null;
    b.onNode = page.node(idOf(b.form), at);
    b.ask = 'box' + (++asks);
    takeBack(b);
    if (!b.said) page.write(b.form, at, at.kind !== 'block' || b.first.kind !== 'block');
    locate(b);
    place(b);
  }

  function open(form, at, opts) {
    var on = document.activeElement;
    // Of the same block: this form's own, or that of the form an update puts this one in place of.
    var before = boxes.filter(function (b) { return !b.said && !opts.said && idOf(b.form) === idOf(form); })[0];
    var from = before && holdsFocus(before.form) ? before.from : on === document.body ? null : on;
    boxes.slice().forEach(function (b) {
      if (b === before || b.form === form) forget(b);
      else if (!opts.still && !holds(b)) shut(b.form, true);
    });
    var b = { form: form, first: opts.first || at, marks: null, away: false, said: !!opts.said, from: from };
    boxes.push(b);
    form.classList.add('open');
    aim(b, at, opts.place);
    follow();
    var field = fieldOf(form);
    if (opts.focus !== false && field) field.focus({ preventScroll: true });
  }

  function forget(b) {
    boxes = boxes.filter(function (other) { return other !== b; });
    if (b.marks) b.marks.replaceWith();
    takeBack(b);
  }

  function shut(form, quiet) {
    var b = boxOf(form), back = !quiet && holdsFocus(form);
    if (b) forget(b);
    if (b && b.said) form.replaceWith();
    else {
      form.classList.remove('open');
      form.classList.remove('is-away');
      form.removeAttribute('data-editing-id');
      if (form.hasAttribute('popover')) form.removeAttribute('popover');
      page.keep(form);
    }
    if (!back) return;
    var to = b && b.from && (b.from.isConnected !== false ? b.from : page.again(b.from));
    if (to && to.focus) to.focus({ preventScroll: true });
    else if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  function cancel(form) {
    // Shut first: an emptied form is kept as a draft of nothing only while it is open.
    shut(form);
    page.drop(form);
  }

  function bigger(form) {
    var b = boxOf(form), at = b && b.at;
    if (!b) return;
    var frame = ground(form).frame, graph = b.onNode && b.onNode.graph;
    function to(next, where) { aim(b, next, where); page.keep(form); }
    if (at.kind === 'block') { if (b.first.kind !== 'block') to(b.first); return; }
    if (graph && !page.sent(idOf(form), graph)) { to(page.anchor(Object.assign({}, graph, { sha: at.sha })), { box: b.box }); return; }
    if (!frame || at.kind !== 'dom') { to({ kind: 'block' }); return; }
    ask(at.ref);
    function ask(ref) {
      page.around(frame, ref, function (part) {
        if (!part.whole && page.sent(idOf(form), part)) ask(part.ref);
        else to(page.anchor(part), part);
      });
    }
  }

  function shows(el) {
    if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true });
    return !document.body.classList.contains('full-size') || !!el.closest('.fs-on');
  }

  return {
    open: open, shut: shut, cancel: cancel,
    about: function (form) {
      var b = boxOf(form);
      return b && { at: b.at, first: b.first !== b.at ? b.first : undefined };
    },
    sees: function (section) {
      var on = groundOf(section), el = on.wrap || section;
      return shows(el) && (typeof window.innerHeight !== 'number' || !isEmpty(seenOf(on, mockOf(on), windowNow(), page.clear(el))));
    },
    escape: function () {
      var shown = boxes.filter(function (b) { return shows(b.form); });
      var b = shown.filter(function (o) { return holdsFocus(o.form); })[0] || shown[shown.length - 1];
      if (!b) return false;
      if (!holds(b)) shut(b.form);
      return true;
    },
    modeOff: function () { boxes.slice().forEach(function (b) { if (!holds(b)) shut(b.form); }); },
    moved: function (frame) { boxes.forEach(function (b) { if (ground(b.form).frame === frame) locate(b); }); },
    positions: function (data, frame) {
      var b = boxes.filter(function (o) { return o.ask === data.requestId && ground(o.form).frame === frame; })[0];
      if (!b) return false;
      b.box = page.usable(Object.prototype.hasOwnProperty.call(data.positions, b.at.ref) ? data.positions[b.at.ref] : null);
      var node = b.onNode && Array.isArray(data.nodes) ? page.usable(data.nodes[0]) : null;
      if (node) b.inset = page.inset(b.box, node);
      place(b);
      return true;
    },
    raise: function () {
      boxes.forEach(function (b) {
        if (!b.form.hidePopover || !b.form.isConnected || !b.form.matches(':popover-open')) return;
        var on = holdsFocus(b.form) ? document.activeElement : null;
        b.form.hidePopover();
        place(b);
        if (on) on.focus({ preventScroll: true });
      });
    },
    wire: function (form) {
      var step = form.querySelector('.comment-bigger'), no = form.querySelector('.comment-cancel');
      // A press on it leaves the focus in the field, and a phone's keyboard up.
      step.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      step.addEventListener('click', function () { bigger(form); });
      no.addEventListener('click', function () { cancel(form); });
      // Reached by Tab or typed in while its mock is out of view, it comes back with the mock.
      function back() {
        var b = boxOf(form), on = ground(form);
        if (b && b.away) (on.wrap || on.section).scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
      form.addEventListener('focusin', back);
      form.addEventListener('input', back);
    },
  };
}
