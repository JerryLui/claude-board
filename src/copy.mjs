// The copy button on every code block, code fence and command to run: its markup, put
// round the code as a round is drawn, so a board stored before it existed has it too,
// and the page's half of it. `copyText` and `wireCopyButtons` are spliced into the
// client scripts by `.toString()`, so neither may read anything of this module but the
// other. `COPY_SCRIPT` is both, whole, for a page with no client script.

// No icon element: the stylesheet draws it, so a lookup for a diagram's own `svg` in a
// block never finds the button's.
const COPY_BUTTON = '<button type="button" class="copy-btn" aria-label="Copy this code" title="Copy"></button>';

/** `html` with every `<pre><code>` in it set beside its copy button. The board's own
 * renderers write that pair and nothing else does: a page's own `<pre>` is escaped in
 * markdown and lives in a frame everywhere else, and a diagram's carries a class. */
export function withCopyButtons(html) {
  return String(html ?? '').replace(/<pre><code[^>]*>[\s\S]*?<\/code><\/pre>/g, pre => `<div class="code-copy">${pre}${COPY_BUTTON}</div>`);
}

/** Puts `text` on the clipboard and calls `done(true)`, or `done(false)` where the
 * browser refuses. A page served to another device over plain http has no clipboard API,
 * so there a field inside `host` is selected and copied. `host` is an element the open
 * dialog, if any, holds: focus cannot enter a field outside a modal. */
export function copyText(text, host, done) {
  var clip = typeof navigator !== 'undefined' && navigator.clipboard;
  if (clip && clip.writeText) {
    clip.writeText(text).then(function () { done(true); }, function () { done(false); });
    return;
  }
  var focused = document.activeElement;
  var field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  host.appendChild(field);
  field.select();
  var ok = false;
  try { ok = !!document.execCommand('copy'); } catch (e) { ok = false; }
  field.remove();
  if (focused && focused.focus) focused.focus({ preventScroll: true });
  done(ok);
}

/** One listener for every copy button on the page, those a later push brings included.
 * What it copies is the `<code>`'s text, which is the source's own: line numbers and the
 * language's name are drawn by the stylesheet and are no part of it. */
export function wireCopyButtons() {
  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.copy-btn') : null;
    var box = btn && btn.closest('.code-copy');
    var code = box && box.querySelector('code');
    if (!code) return;
    copyText(code.textContent, box, function (ok) {
      btn.setAttribute('data-copied', ok ? 'yes' : 'no');
      btn.setAttribute('aria-label', ok ? 'Copied' : 'Could not copy');
      btn.setAttribute('title', ok ? 'Copied' : 'Could not copy: select the text instead');
      clearTimeout(btn.__cbCopied);
      btn.__cbCopied = setTimeout(function () {
        btn.removeAttribute('data-copied');
        btn.setAttribute('aria-label', 'Copy this code');
        btn.setAttribute('title', 'Copy');
      }, 1500);
    });
  });
}

/** The script of a page that has no other: it wires the copy buttons and, by the root's
 * `copies` class, shows them, so a browser that runs no script is offered none. */
export const COPY_SCRIPT = `(function () {
${copyText}
${wireCopyButtons}
wireCopyButtons();
document.documentElement.className = 'copies';
})();`;
