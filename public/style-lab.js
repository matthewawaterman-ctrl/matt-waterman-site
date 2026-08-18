/* ============================================================
   STYLE LAB v3 — portable visual tuning tool
   Dev-only. All changes are TEMPORARY. Refresh resets everything.

   v2 adds:
     · draggable panel (grab the header)
     · real multi-select (Shift-click or Cmd/Ctrl-click)
     · "Copy ALL" — every edit made this session, in one paste
   ============================================================ */
(function (global) {
  'use strict';

  var S = {
    on: false,
    armed: false,
    sel: [],
    touched: [],
    deleted: [],          // every element modified this session, in order
    panel: null,
    his: [],              // one highlight box per selected element
    guides: true,
    opts: { hotkey: 'L', shift: true, enabled: false },
    orig: new Map()
  };

  /* ---------------- helpers ---------------- */

  function isChrome(el) { return !!(el && el.closest && el.closest('#sl-panel, .sl-hi')); }

  function pickAt(x, y) {
    var stack = document.elementsFromPoint(x, y) || [];
    var best = null, bestArea = Infinity;
    for (var i = 0; i < stack.length; i++) {
      var el = stack[i];
      if (isChrome(el)) continue;
      if (el === document.body || el === document.documentElement) continue;
      var r = el.getBoundingClientRect();
      var a = r.width * r.height;
      if (a > 0 && a < bestArea) { bestArea = a; best = el; }
    }
    return best;
  }

  function nth(el) {
    var p = el.parentElement;
    if (!p) return 1;
    var same = Array.prototype.filter.call(p.children, function (c) { return c.tagName === el.tagName; });
    return same.indexOf(el) + 1;
  }

  function pathOf(el) {
    var parts = [], node = el;
    while (node && node.nodeType === 1 && node !== document.body) {
      var seg = node.tagName.toLowerCase();
      var cls = (node.getAttribute('class') || '').trim().split(/\s+/)
        .filter(function (c) { return c && c.indexOf('sl-') !== 0; });
      if (node.id) { seg += '#' + node.id; parts.unshift(seg); break; }
      if (cls.length) seg += '.' + cls.slice(0, 2).join('.');
      var p = node.parentElement;
      if (p) {
        var sibs = Array.prototype.filter.call(p.children, function (c) { return c.tagName === node.tagName; });
        if (sibs.length > 1) seg += ':nth-of-type(' + nth(node) + ')';
      }
      parts.unshift(seg);
      node = node.parentElement;
    }
    return 'body > ' + parts.join(' > ');
  }

  function fingerprint(el) {
    var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 48);
    if (el.tagName === 'IMG') return 'src=' + (el.getAttribute('src') || '');
    return '<' + el.tagName.toLowerCase() + '>';
  }

  function remember(el) {
    if (S.orig.has(el)) return;
    S.orig.set(el, {
      transform: el.style.transform || '',
      fontSize: el.style.fontSize || '',
      textTransform: el.style.textTransform || '',
      textAlign: el.style.textAlign || '',
      html: el.innerHTML
    });
  }

  function markTouched(el) { if (S.touched.indexOf(el) === -1) S.touched.push(el); }

  function state(el) { if (!el.__sl) el.__sl = { dx: 0, dy: 0, scale: 1 }; return el.__sl; }

  function applyTransform(el) {
    var s = state(el), parts = [];
    if (s.dx || s.dy) parts.push('translate(' + s.dx + 'px, ' + s.dy + 'px)');
    if (s.scale !== 1) parts.push('scale(' + s.scale.toFixed(3) + ')');
    el.style.transform = parts.join(' ');
    el.style.transformOrigin = 'center center';
    markTouched(el);
  }

  function changed(el) {
    var s = state(el), o = S.orig.get(el);
    return !!(s.dx || s.dy || s.scale !== 1 || el.style.fontSize ||
              el.style.textTransform || el.style.textAlign ||
              (S.orig.get(el) && S.orig.get(el).html !== el.innerHTML) ||
              (o && el.children.length === 0 && o.html !== el.innerHTML));
  }

  /* ---------------- alignment guides ---------------- */

  var GUIDE_TOL = 2.5;   // px tolerance for "these line up"
  var guideEls = [];

  function clearGuides() { while (guideEls.length) guideEls.pop().remove(); }

  function guideLine(vertical, pos, a, b, label) {
    var d = document.createElement('div');
    d.className = 'sl-hi sl-guide';
    var base = 'position:fixed;pointer-events:none;z-index:2147483645;background:#FF2D55;';
    if (vertical) {
      d.style.cssText = base + 'width:1px;left:' + pos + 'px;top:' + a + 'px;height:' + (b - a) + 'px;';
    } else {
      d.style.cssText = base + 'height:1px;top:' + pos + 'px;left:' + a + 'px;width:' + (b - a) + 'px;';
    }
    document.body.appendChild(d);
    guideEls.push(d);

    if (label) {
      var t = document.createElement('div');
      t.className = 'sl-hi sl-guide';
      t.textContent = label;
      t.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483645;' +
        'background:#FF2D55;color:#fff;font:10px/1 ui-monospace,monospace;padding:3px 5px;border-radius:2px;' +
        (vertical ? 'left:' + (pos + 3) + 'px;top:' + (a + 3) + 'px;'
                  : 'top:' + (pos + 3) + 'px;left:' + (a + 3) + 'px;');
      document.body.appendChild(t);
      guideEls.push(t);
    }
  }

  function candidates(exclude) {
    var out = [], all = document.body.querySelectorAll('*'), n = 0;
    for (var i = 0; i < all.length && n < 500; i++) {
      var el = all[i];
      if (isChrome(el)) continue;
      if (exclude.indexOf(el) !== -1) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      if (r.bottom < -200 || r.top > window.innerHeight + 200) continue;
      if (r.width > window.innerWidth * 0.99 && r.height > window.innerHeight) continue;
      out.push(r); n++;
    }
    return out;
  }

  function drawGuides() {
    clearGuides();
    if (!S.sel.length) return;
    var r = S.sel[0].getBoundingClientRect();
    var cands = candidates(S.sel);

    var vlines = [['left', r.left, 'L'], ['center', (r.left + r.right) / 2, 'C'], ['right', r.right, 'R']];
    var hlines = [['top', r.top, 'T'], ['middle', (r.top + r.bottom) / 2, 'M'], ['bottom', r.bottom, 'B']];
    var vDone = {}, hDone = {};

    cands.forEach(function (c) {
      vlines.forEach(function (v) {
        [c.left, (c.left + c.right) / 2, c.right].forEach(function (x) {
          if (Math.abs(x - v[1]) <= GUIDE_TOL && !vDone[v[0]]) {
            vDone[v[0]] = true;
            guideLine(true, Math.round(x),
              Math.min(r.top, c.top) - 12, Math.max(r.bottom, c.bottom) + 12, v[2]);
          }
        });
      });
      hlines.forEach(function (h) {
        [c.top, (c.top + c.bottom) / 2, c.bottom].forEach(function (y) {
          if (Math.abs(y - h[1]) <= GUIDE_TOL && !hDone[h[0]]) {
            hDone[h[0]] = true;
            guideLine(false, Math.round(y),
              Math.min(r.left, c.left) - 12, Math.max(r.right, c.right) + 12, h[2]);
          }
        });
      });
    });
  }

  /* ---------------- highlights (one per selection) ---------------- */

  function drawHi() {
    while (S.his.length > S.sel.length) { S.his.pop().remove(); }
    while (S.his.length < S.sel.length) {
      var d = document.createElement('div');
      d.className = 'sl-hi';
      d.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;' +
        'border:2px solid #00E5FF;background:rgba(0,229,255,.10);';
      document.body.appendChild(d);
      S.his.push(d);
    }
    S.sel.forEach(function (el, i) {
      var r = el.getBoundingClientRect(), d = S.his[i];
      d.style.left = r.left + 'px';
      d.style.top = r.top + 'px';
      d.style.width = r.width + 'px';
      d.style.height = r.height + 'px';
      d.style.borderStyle = i === 0 ? 'solid' : 'dashed';
    });
    if (S.guides) drawGuides();
  }

  /* ---------------- panel ---------------- */

  var CSS = '' +
    '#sl-panel{position:fixed;top:14px;right:14px;width:300px;z-index:2147483647;' +
    'background:#14161A;color:#E8E6E1;border:1px solid #3A3F47;border-radius:8px;' +
    'font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:0 12px 40px rgba(0,0,0,.5);' +
    'max-height:88vh;overflow:auto}' +
    '#sl-panel *{box-sizing:border-box;cursor:default}' +
    '#sl-panel textarea,#sl-panel input{cursor:auto}' +
    '#sl-panel button{cursor:pointer}' +
    '#sl-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #3A3F47;' +
    'position:sticky;top:0;background:#14161A;cursor:grab;user-select:none}' +
    '#sl-head.grabbing{cursor:grabbing}' +
    '#sl-head b{font-size:11px;letter-spacing:.16em;text-transform:uppercase;flex:1;pointer-events:none}' +
    '#sl-head .dots{color:#7C838C;font-size:14px;letter-spacing:2px;pointer-events:none}' +
    '#sl-panel .sec{padding:10px 12px;border-bottom:1px solid #23272D}' +
    '#sl-panel .lbl{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:#7C838C;margin-bottom:6px}' +
    '#sl-panel button{font:inherit;font-size:11px;background:#23272D;color:#E8E6E1;' +
    'border:1px solid #3A3F47;border-radius:4px;padding:6px 9px;cursor:pointer}' +
    '#sl-panel button:hover{background:#2E343C}' +
    '#sl-panel button.on{background:#00E5FF;color:#0B0D10;border-color:#00E5FF;font-weight:700}' +
    '#sl-panel button.pri{background:#93222B;border-color:#93222B}' +
    '#sl-panel .row{display:flex;gap:6px;flex-wrap:wrap}' +
    '#sl-panel .grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}' +
    '#sl-panel textarea{width:100%;background:#0B0D10;color:#E8E6E1;border:1px solid #3A3F47;' +
    'border-radius:4px;padding:7px 8px;font:inherit;font-size:12px;resize:vertical;min-height:62px}' +
    '#sl-panel input[type=range]{width:100%;accent-color:#00E5FF}' +
    '#sl-panel .tgt{font-size:11px;color:#00E5FF;word-break:break-all;line-height:1.4}' +
    '#sl-panel .muted{font-size:10px;color:#7C838C;line-height:1.5}' +
    '#sl-panel .val{float:right;color:#7C838C}' +
    '#sl-panel .count{background:#00E5FF;color:#0B0D10;border-radius:3px;padding:1px 6px;font-size:10px;font-weight:700}' +
    '#sl-warn{display:none;margin-top:8px;padding:8px 9px;background:#3A2A12;border:1px solid #7A5A22;' +
    'border-radius:4px;color:#E8C98A;font-size:10.5px;line-height:1.5}';

  function buildPanel() {
    if (S.panel) return S.panel;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

    var p = document.createElement('div');
    p.id = 'sl-panel';
    p.innerHTML =
      '<div id="sl-head"><span class="dots">⣿</span><b>Style Lab</b><button id="sl-close">✕</button></div>' +

      '<div class="sec">' +
        '<div class="row">' +
          '<button id="sl-pick">Pick</button>' +
          '<button id="sl-parent">↑ Parent</button>' +
          '<button id="sl-child">↓ Child</button>' +
          '<button id="sl-clear">Clear sel</button>' +
          '<button id="sl-guides" class="on">Guides</button>' +
          '<button id="sl-del" class="pri">\u2715 Delete</button>' +
        '</div>' +
        '<div class="muted" style="margin-top:8px">Click to select. <b>Shift-click</b> or <b>⌘-click</b> to add more. Esc clears.<br>Arrows: <b>click to step, hold to run</b>. Red lines show edges lining up.</div>' +
      '</div>' +

      '<div class="sec">' +
        '<div class="lbl">Target <span class="val" id="sl-selcount"></span></div>' +
        '<div class="tgt" id="sl-target">nothing selected</div>' +
        '<div id="sl-warn"></div>' +
      '</div>' +

      '<div class="sec">' +
        '<div class="lbl">Move <span class="val" id="sl-movev">0, 0</span></div>' +
        '<div class="grid3">' +
          '<button data-nudge="0,-1">↑</button><button data-nudge="0,1">↓</button><button data-nudge="0,0">reset</button>' +
          '<button data-nudge="-1,0">←</button><button data-nudge="1,0">→</button><button id="sl-big">×10</button>' +
        '</div>' +
      '</div>' +

      '<div class="sec">' +
        '<div class="lbl">Scale <span class="val" id="sl-scalev">1.00</span></div>' +
        '<input type="range" id="sl-scale" min="0.25" max="3" step="0.01" value="1">' +
        '<div class="muted" style="margin-top:6px">Applies to every selected element.</div>' +
      '</div>' +

      '<div class="sec">' +
        '<div class="lbl">Font size <span class="val" id="sl-fsv">—</span></div>' +
        '<input type="range" id="sl-fs" min="8" max="140" step="1" value="16">' +
      '</div>' +

      '<div class="sec">' +
        '<div class="lbl">Case</div>' +
        '<div class="row">' +
          '<button data-tt="none">Aa normal</button>' +
          '<button data-tt="uppercase">AA CAPS</button>' +
          '<button data-tt="lowercase">aa lower</button>' +
          '<button data-tt="capitalize">Aa Title</button>' +
        '</div>' +
        '<div class="lbl" style="margin-top:12px">Align</div>' +
        '<div class="row">' +
          '<button data-ta="left">\u2190 Left</button>' +
          '<button data-ta="center">\u2194 Center</button>' +
          '<button data-ta="right">Right \u2192</button>' +
        '</div>' +
      '</div>' +

      '<div class="sec">' +
        '<div class="lbl">Text</div>' +
        '<textarea id="sl-text" placeholder="select something with text…"></textarea>' +
        '<div class="muted" id="sl-texthint" style="display:none;margin-top:6px">' +
        'This element contains tags. Edit the HTML directly — keep the &lt;strong&gt; / &lt;a&gt; bits intact.</div>' +
        '<div class="row" style="margin-top:6px">' +
          '<button id="sl-apply">Apply text</button><button id="sl-revert">Revert</button>' +
        '</div>' +
      '</div>' +

      '<div class="sec">' +
        '<div class="lbl">Export <span class="val"><span class="count" id="sl-touched">0</span> edits</span></div>' +
        '<div class="row">' +
          '<button class="pri" id="sl-copyall" style="flex:1">Copy ALL edits</button>' +
          '<button id="sl-copyone">Selected only</button>' +
        '</div>' +
        '<div class="row" style="margin-top:6px"><button id="sl-reset" style="flex:1">Reset everything</button></div>' +
        '<div class="muted" style="margin-top:8px">Temporary. Copy <b>before</b> you refresh.</div>' +
      '</div>';

    document.body.appendChild(p);
    S.panel = p;
    wire(p);
    makeDraggable(p, p.querySelector('#sl-head'));
    return p;
  }

  /* ---------------- draggable ---------------- */

  function makeDraggable(panel, handle) {
    var sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;

    handle.addEventListener('pointerdown', function (e) {
      if (e.target.tagName === 'BUTTON') return;
      var r = panel.getBoundingClientRect();
      panel.style.left = r.left + 'px';
      panel.style.top = r.top + 'px';
      panel.style.right = 'auto';
      ox = r.left; oy = r.top; sx = e.clientX; sy = e.clientY;
      dragging = true;
      handle.classList.add('grabbing');
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    handle.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var nx = ox + (e.clientX - sx);
      var ny = oy + (e.clientY - sy);
      nx = Math.max(4, Math.min(nx, window.innerWidth  - panel.offsetWidth  - 4));
      ny = Math.max(4, Math.min(ny, window.innerHeight - 40));
      panel.style.left = nx + 'px';
      panel.style.top  = ny + 'px';
    });

    function stop(e) {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('grabbing');
      try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
    }
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }

  /* ---------------- selection ---------------- */

  function select(elm, add) {
    if (!elm) return;
    if (add) {
      var i = S.sel.indexOf(elm);
      if (i === -1) S.sel.push(elm); else S.sel.splice(i, 1);   // toggle
    } else {
      S.sel = [elm];
    }
    S.sel.forEach(remember);
    syncPanel(); drawHi();
  }

  function syncPanel() {
    if (!S.panel) return;
    var t = S.panel.querySelector('#sl-target');
    S.panel.querySelector('#sl-touched').textContent =
      S.touched.filter(changed).length + S.deleted.length;
    S.panel.querySelector('#sl-selcount').textContent = S.sel.length ? S.sel.length + ' selected' : '';

    if (!S.sel.length) {
      t.textContent = 'nothing selected';
      S.panel.querySelector('#sl-text').value = '';
      return;
    }
    var e0 = S.sel[0];
    t.textContent = pathOf(e0) + (S.sel.length > 1 ? '\n+ ' + (S.sel.length - 1) + ' more' : '');

    var s = state(e0);
    S.panel.querySelector('#sl-movev').textContent = s.dx + ', ' + s.dy;
    S.panel.querySelector('#sl-scalev').textContent = s.scale.toFixed(2);
    S.panel.querySelector('#sl-scale').value = s.scale;

    var fs = Math.round(parseFloat(getComputedStyle(e0).fontSize) || 16);
    S.panel.querySelector('#sl-fs').value = fs;
    S.panel.querySelector('#sl-fsv').textContent = fs + 'px';

    /* clipped-parent warning: scaling inside overflow:hidden just crops */
    var clipped = null, par = e0.parentElement;
    while (par && par !== document.body) {
      var ov = getComputedStyle(par).overflow;
      if (ov === 'hidden' || ov === 'clip') { clipped = par; break; }
      par = par.parentElement;
    }
    var warn = S.panel.querySelector('#sl-warn');
    if (clipped) {
      warn.style.display = 'block';
      warn.innerHTML = '\u26A0 Inside a clipped box (<b>' +
        clipped.tagName.toLowerCase() + (clipped.className ? '.' + String(clipped.className).split(' ')[0] : '') +
        '</b>). Scaling here will crop. Hit <b>\u2191 Parent</b> and scale that instead.';
    } else {
      warn.style.display = 'none';
    }

    var cs = getComputedStyle(e0);
    Array.prototype.forEach.call(S.panel.querySelectorAll('[data-tt]'), function (x) {
      x.classList.toggle('on', x.getAttribute('data-tt') === cs.textTransform && cs.textTransform !== 'none');
    });
    Array.prototype.forEach.call(S.panel.querySelectorAll('[data-ta]'), function (x) {
      x.classList.toggle('on', x.getAttribute('data-ta') === cs.textAlign);
    });

    var leaf = e0.children.length === 0;
    var ta = S.panel.querySelector('#sl-text');
    ta.value = leaf ? (e0.textContent || '') : (e0.innerHTML || '').replace(/\s+/g, ' ').trim();
    ta.placeholder = 'edit the text…';
    var hint = S.panel.querySelector('#sl-texthint');
    if (hint) hint.style.display = leaf ? 'none' : 'block';
  }

  /* ---------------- picking ---------------- */

  function onDown(ev) {
    if (!S.armed) return;
    if (isChrome(ev.target)) return;
    ev.preventDefault(); ev.stopPropagation();
    var additive = ev.shiftKey || ev.metaKey || ev.ctrlKey;
    select(pickAt(ev.clientX, ev.clientY), additive);
    var swallow = function (e2) {
      document.removeEventListener('click', swallow, true);
      if (isChrome(e2.target)) return;          // never block the panel itself
      e2.preventDefault(); e2.stopPropagation();
    };
    document.addEventListener('click', swallow, true);
    setTimeout(function () { document.removeEventListener('click', swallow, true); }, 400);
  }

  function arm(on) {
    S.armed = on;
    document.body.style.cursor = on ? 'crosshair' : '';
    if (S.panel) S.panel.querySelector('#sl-pick').classList.toggle('on', on);
  }

  /* ---------------- wiring ---------------- */

  function wire(p) {
    var big = false;

    p.querySelector('#sl-close').onclick  = function () { api.close(); };
    p.querySelector('#sl-pick').onclick   = function () { arm(!S.armed); };
    p.querySelector('#sl-clear').onclick  = function () { S.sel = []; syncPanel(); drawHi(); };
    p.querySelector('#sl-del').onclick = function () {
      if (!S.sel.length) return;
      S.sel.slice().forEach(function (e) {
        remember(e);
        S.deleted.push({
          el: e, parent: e.parentElement, next: e.nextElementSibling,
          path: pathOf(e), fp: fingerprint(e)
        });
        e.remove();
      });
      S.sel = [];
      syncPanel(); drawHi();
    };

    p.querySelector('#sl-guides').onclick = function () {
      S.guides = !S.guides;
      this.classList.toggle('on', S.guides);
      if (!S.guides) clearGuides();
      drawHi();
    };

    p.querySelector('#sl-parent').onclick = function () {
      if (!S.sel.length) return;
      var par = S.sel[0].parentElement;
      if (par && par !== document.body) select(par, false);
    };
    p.querySelector('#sl-child').onclick = function () {
      if (!S.sel.length) return;
      var k = S.sel[0].firstElementChild;
      if (k) select(k, false);
    };

    p.querySelector('#sl-big').onclick = function () {
      big = !big; this.classList.toggle('on', big);
      this.textContent = big ? '×10 ON' : '×10';
    };

    function doNudge(v, mult) {
      var step = (big ? 10 : 1) * (mult || 1);
      S.sel.forEach(function (e) {
        var s = state(e);
        if (v[0] === 0 && v[1] === 0) { s.dx = 0; s.dy = 0; }
        else { s.dx += v[0] * step; s.dy += v[1] * step; }
        applyTransform(e);
      });
      syncPanel(); drawHi();
    }

    Array.prototype.forEach.call(p.querySelectorAll('[data-nudge]'), function (b) {
      var v = b.getAttribute('data-nudge').split(',').map(Number);
      var isReset = (v[0] === 0 && v[1] === 0);
      var holdT = null, repT = null, ticks = 0;

      function stop() {
        clearTimeout(holdT); clearInterval(repT);
        holdT = repT = null; ticks = 0;
        b.classList.remove('on');
      }

      b.addEventListener('pointerdown', function (e) {
        doNudge(v);
        if (isReset) return;
        b.classList.add('on');
        b.setPointerCapture(e.pointerId);
        holdT = setTimeout(function () {              // 350ms before repeat kicks in
          repT = setInterval(function () {
            ticks++;
            doNudge(v, ticks > 25 ? 4 : ticks > 10 ? 2 : 1);   // gentle acceleration
          }, 45);
        }, 350);
      });
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
      b.addEventListener('pointerleave', stop);
    });

    p.querySelector('#sl-scale').oninput = function () {
      var v = parseFloat(this.value);
      S.sel.forEach(function (e) { state(e).scale = v; applyTransform(e); });
      p.querySelector('#sl-scalev').textContent = v.toFixed(2);
      syncPanel(); drawHi();
    };

    p.querySelector('#sl-fs').oninput = function () {
      var v = parseInt(this.value, 10);
      S.sel.forEach(function (e) { e.style.fontSize = v + 'px'; markTouched(e); });
      p.querySelector('#sl-fsv').textContent = v + 'px';
      syncPanel(); drawHi();
    };

    Array.prototype.forEach.call(p.querySelectorAll('[data-tt]'), function (b) {
      b.onclick = function () {
        var v = b.getAttribute('data-tt');
        S.sel.forEach(function (e) { e.style.textTransform = (v === 'none' ? '' : v); markTouched(e); });
        Array.prototype.forEach.call(p.querySelectorAll('[data-tt]'), function (x) {
          x.classList.toggle('on', x === b && v !== 'none');
        });
        syncPanel(); drawHi();
      };
    });

    Array.prototype.forEach.call(p.querySelectorAll('[data-ta]'), function (b) {
      b.onclick = function () {
        var v = b.getAttribute('data-ta');
        S.sel.forEach(function (e) { e.style.textAlign = v; markTouched(e); });
        Array.prototype.forEach.call(p.querySelectorAll('[data-ta]'), function (x) {
          x.classList.toggle('on', x === b);
        });
        syncPanel(); drawHi();
      };
    });

    p.querySelector('#sl-apply').onclick = function () {
      if (!S.sel.length) return;
      var e0 = S.sel[0];
      var v  = p.querySelector('#sl-text').value;
      if (/<[a-z][\s\S]*>/i.test(v)) e0.innerHTML = v;   // keeps <strong>, <em>, <a>, <br>
      else e0.textContent = v;
      markTouched(e0); syncPanel(); drawHi();
    };

    p.querySelector('#sl-revert').onclick = function () {
      S.sel.forEach(function (e) {
        var o = S.orig.get(e);
        if (o) {
          e.innerHTML = o.html; e.style.fontSize = o.fontSize;
          e.style.textTransform = o.textTransform; e.style.textAlign = o.textAlign;
        }
        var s = state(e); s.dx = 0; s.dy = 0; s.scale = 1; applyTransform(e);
      });
      syncPanel(); drawHi();
    };

    p.querySelector('#sl-reset').onclick = function () {
      S.orig.forEach(function (o, e) {
        e.innerHTML = o.html; e.style.transform = o.transform; e.style.fontSize = o.fontSize;
        e.style.textTransform = o.textTransform; e.style.textAlign = o.textAlign;
        var s = state(e); s.dx = 0; s.dy = 0; s.scale = 1;
      });
      S.deleted.slice().reverse().forEach(function (x) {
        if (x.parent) x.parent.insertBefore(x.el, x.next || null);
      });
      S.deleted = [];
      S.sel = []; S.touched = []; syncPanel(); drawHi();
    };

    p.querySelector('#sl-copyall').onclick = function () { copy(api.capture(true),  this); };
    p.querySelector('#sl-copyone').onclick = function () { copy(api.capture(false), this); };
  }

  function copy(txt, btn) {
    var label = btn.textContent;
    function ok() { btn.textContent = 'Copied ✓'; setTimeout(function () { btn.textContent = label; }, 1400); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(ok, function () { window.prompt('Copy this:', txt); });
    } else { window.prompt('Copy this:', txt); }
  }

  /* ---------------- capture ---------------- */

  function captureOne(e) {
    var s = state(e), lines = [];
    lines.push('where: ' + pathOf(e));
    lines.push('starts-with: "' + fingerprint(e) + '"');
    lines.push('--');
    var css = [];
    if (s.dx || s.dy || s.scale !== 1) {
      var t = [];
      if (s.dx || s.dy) t.push('translate(' + s.dx + 'px, ' + s.dy + 'px)');
      if (s.scale !== 1) t.push('scale(' + s.scale.toFixed(3) + ')');
      css.push('transform: ' + t.join(' ') + ';');
    }
    if (e.style.fontSize)      css.push('font-size: ' + e.style.fontSize + ';');
    if (e.style.textTransform) css.push('text-transform: ' + e.style.textTransform + ';');
    if (e.style.textAlign)     css.push('text-align: ' + e.style.textAlign + ';');
    lines.push(css.length ? css.join('\n') : '(no css change)');
    var o = S.orig.get(e);
    if (o && o.html !== e.innerHTML) {
      lines.push('--');
      if (e.children.length) {
        lines.push('html: ' + e.innerHTML.replace(/\s+/g, ' ').trim());
      } else {
        lines.push('text: "' + (e.textContent || '').replace(/"/g, '\\"') + '"');
      }
    }
    return lines.join('\n');
  }

  /* ---------------- public api ---------------- */

  var api = {
    init: function (opts) {
      for (var k in (opts || {})) S.opts[k] = opts[k];
      if (!S.opts.enabled) return;

      document.addEventListener('pointerdown', onDown, true);
      window.addEventListener('scroll', drawHi, true);
      window.addEventListener('resize', drawHi);

      document.addEventListener('keydown', function (ev) {
        var tag = (ev.target.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        var k = (ev.key || '').toUpperCase();
        if (k === S.opts.hotkey.toUpperCase() && (!S.opts.shift || ev.shiftKey)) {
          ev.preventDefault(); api.toggle();
        }
        if (ev.key === 'Escape') { S.sel = []; arm(false); syncPanel(); drawHi(); }
      });

      console.log('%c Style Lab v3 — Shift+' + S.opts.hotkey + ' to open ',
        'background:#00E5FF;color:#0B0D10;padding:2px 6px;border-radius:3px');
    },

    open:  function () { S.on = true;  buildPanel().style.display = ''; arm(true); syncPanel(); },
    close: function () {
      S.on = false;
      if (S.panel) S.panel.style.display = 'none';
      arm(false);
      while (S.his.length) S.his.pop().remove();
      clearGuides();
    },
    toggle: function () { S.on ? api.close() : api.open(); },

    capture: function (all) {
      var list  = all ? S.touched.filter(changed) : S.sel;
      var dels  = all ? S.deleted : [];
      var parts = list.map(captureOne).concat(dels.map(function (d) {
        return 'where: ' + d.path + '\nstarts-with: "' + d.fp + '"\n--\nDELETE THIS ELEMENT';
      }));
      if (!parts.length) return 'STYLE LAB \u00b7 HTML target\n(nothing to capture)';
      return 'STYLE LAB \u00b7 HTML target  \u00b7  ' + parts.length +
             ' edit' + (parts.length > 1 ? 's' : '') +
             '\n\n' + parts.join('\n\n===\n\n');
    }
  };

  global.StyleLab = api;
})(window);
