(function () {
  'use strict';

  /* ============================================================
   * 虫洞质量计算器浮游窗：展开 / 最小化 / 拖动 / 宽度调整 / 视口钳制
   * 内部计算页面放在 wh-calc.html，通过 iframe 隔离样式与脚本
   * ============================================================ */
  var layer = document.getElementById('whLayer');
  if (!layer) return;
  var fab = document.getElementById('whFab');
  var win = document.getElementById('whWin');
  var head = document.getElementById('whHead');
  var minBtn = document.getElementById('whMinBtn');
  var settingsBtn = document.getElementById('whSettingsBtn');
  var frame = document.getElementById('whFrame');
  var resizer = document.getElementById('whResize');
  var POS_KEY = 'wcmap:whPos';
  var WIDTH_KEY = 'wcmap:whW';
  var HEIGHT_KEY = 'wcmap:whH';
  var DEFAULT_W = 860;
  var MIN_W = 520;
  var MAX_W = 1080;
  var BASE_MIN_H = 320; /* 仅作内容未测量时的兜底；实际最小高度随页面内容变化 */
  var frameContentH = 0;
  var open = false;
  var frameLoaded = false;
  var frameReady = false;
  var pendingCalc = null;
  var pendingSettings = false;
  var savedPos = null;
  var savedW = null;
  var savedH = null;

  try {
    var rawPos = localStorage.getItem(POS_KEY);
    if (rawPos) {
      var parsedPos = JSON.parse(rawPos);
      if (parsedPos && typeof parsedPos.x === 'number' && typeof parsedPos.y === 'number') savedPos = parsedPos;
    }
  } catch (e) { /* localStorage 不可用时忽略持久化位置 */ }
  try {
    var rawW = localStorage.getItem(WIDTH_KEY);
    if (rawW != null && rawW !== '') {
      var parsedW = Number(rawW);
      if (isFinite(parsedW) && parsedW > 0) savedW = parsedW;
    }
  } catch (e) { /* localStorage 不可用时忽略持久化宽度 */ }
  try {
    var rawH = localStorage.getItem(HEIGHT_KEY);
    if (rawH != null && rawH !== '') {
      var parsedH = Number(rawH);
      if (isFinite(parsedH) && parsedH > 0) savedH = parsedH;
    }
  } catch (e) { /* localStorage 不可用时忽略持久化高度 */ }

  function clampWidth(w) {
    var cap = Math.max(0, window.innerWidth - 24);
    var min = Math.min(MIN_W, cap);
    var max = Math.max(min, Math.min(MAX_W, cap));
    var n = Number(w);
    if (!isFinite(n) || n <= 0) n = Math.min(DEFAULT_W, max);
    return Math.round(Math.min(max, Math.max(min, n)));
  }

  function applyWidth(w, save) {
    var cw = clampWidth(w);
    win.style.setProperty('--wh-w', cw + 'px');
    if (save) {
      try { localStorage.setItem(WIDTH_KEY, String(cw)); } catch (e) { /* ignore */ }
    }
    return cw;
  }

  function getMinHeight() {
    if (win.hidden) return BASE_MIN_H;
    if (frameContentH > 0) {
      var headH = head ? head.getBoundingClientRect().height : 0;
      var border = Math.max(0, win.offsetHeight - win.clientHeight);
      return Math.max(BASE_MIN_H, Math.ceil(headH + frameContentH + border));
    }
    return BASE_MIN_H;
  }

  function clampHeight(h, top) {
    var t = (typeof top === 'number' && isFinite(top)) ? top : win.getBoundingClientRect().top;
    var avail = Math.max(0, window.innerHeight - Math.max(0, t) - 12);
    var min = Math.min(getMinHeight(), avail);
    var max = Math.max(min, avail);
    var n = Number(h);
    if (!isFinite(n) || n <= 0) n = Math.min(680, window.innerHeight - 86);
    return Math.round(Math.min(max, Math.max(min, n)));
  }

  function applyHeight(h, save) {
    var ch = clampHeight(h);
    win.style.setProperty('--wh-h', ch + 'px');
    if (save) {
      try { localStorage.setItem(HEIGHT_KEY, String(ch)); } catch (e) { /* ignore */ }
    }
    return ch;
  }

  function clampPos(x, y) {
    var r = win.getBoundingClientRect();
    var w = r.width || clampWidth(savedW || DEFAULT_W);
    var h = r.height || clampHeight(savedH || Math.min(680, window.innerHeight - 86));
    var maxX = Math.max(0, window.innerWidth - w);
    var maxY = Math.max(0, window.innerHeight - h);
    return { x: Math.min(Math.max(0, x), maxX), y: Math.min(Math.max(0, y), maxY) };
  }

  function applyPos(x, y, save) {
    var p = clampPos(x, y);
    win.style.left = Math.round(p.x) + 'px';
    win.style.top = Math.round(p.y) + 'px';
    win.style.right = 'auto';
    win.style.bottom = 'auto';
    if (save) {
      try { localStorage.setItem(POS_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ }
    }
    return p;
  }

  function defaultPos() {
    var r = win.getBoundingClientRect();
    var w = r.width || clampWidth(savedW || DEFAULT_W);
    var h = r.height || clampHeight(savedH || Math.min(680, window.innerHeight - 86));
    if (window.innerWidth <= 620) return { x: 12, y: 62 };
    return { x: (window.innerWidth - w) / 2, y: Math.max(52, (window.innerHeight - h) / 2) };
  }

  applyWidth(savedW || DEFAULT_W, false);
  applyHeight(savedH || Math.min(680, window.innerHeight - 86), false);

  function loadFrame() {
    if (frameLoaded || !frame) return;
    var src = frame.dataset.src || 'wh-calc.html';
    var v = window.WC_HASH && window.WC_HASH['wh-calc.html'];
    frameLoaded = true;
    frame.src = src + (v ? '?v=' + v : '');
  }

  function postToFrame(msg) {
    if (!frame || !frame.contentWindow) return;
    try { frame.contentWindow.postMessage(msg, '*'); } catch (e) { /* ignore */ }
  }

  function positionOnOpen() {
    applyWidth(savedW || DEFAULT_W, false);
    applyHeight(savedH || Math.min(680, window.innerHeight - 86), false);
    var p = savedPos || defaultPos();
    applyPos(p.x, p.y, false);
    requestAnimationFrame(function () {
      var r = win.getBoundingClientRect();
      applyPos(r.left, r.top, false);
    });
  }

  function setOpen(next) {
    open = !!next;
    if (open) {
      loadFrame();
      win.hidden = false;
      fab.hidden = true;
      fab.setAttribute('aria-expanded', 'true');
      positionOnOpen();
    } else {
      win.hidden = true;
      fab.hidden = false;
      fab.setAttribute('aria-expanded', 'false');
      if (settingsBtn) settingsBtn.setAttribute('aria-expanded', 'false');
      pendingSettings = false;
      postToFrame({ type: 'wh-close-layers' });
    }
  }

  fab.addEventListener('click', function () { setOpen(true); });
  minBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    setOpen(false);
    try { fab.focus({ preventScroll: true }); } catch (e2) { /* ignore */ }
  });
  if (settingsBtn) {
    settingsBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var wasLoaded = frameLoaded;
      loadFrame();
      if (!wasLoaded) { pendingSettings = true; return; }
      postToFrame({ type: 'wh-open-settings' });
    });
  }
  if (frame) {
    frame.addEventListener('load', function () {
      frameReady = true;
      postToFrame({ type: 'wh-close-layers' });
      if (pendingCalc) {
        var calcMsg = pendingCalc;
        pendingCalc = null;
        postToFrame(calcMsg);
      }
      if (pendingSettings) {
        pendingSettings = false;
        postToFrame({ type: 'wh-open-settings' });
      }
    });
  }

  /* 地图里的虫洞编号调用：按该虫洞的总质量切换计算器，并展开浮窗 */
  function openWithBase(code, baseE) {
    var n = Number(baseE);
    if (!(n > 0) || !isFinite(n)) return;
    var msg = { type: 'wh-set-base', code: String(code || ''), base: n };
    loadFrame();
    setOpen(true);
    if (frameReady) postToFrame(msg);
    else pendingCalc = msg;
  }
  window.WCWormholeWindow = { openWithBase: openWithBase };
  window.addEventListener('message', function (e) {
    var d = e.data || {};
    if (d.type === 'wh-content-height') {
      var hh = Number(d.height);
      if (isFinite(hh) && hh > 0) {
        hh = Math.ceil(hh);
        if (Math.abs(hh - frameContentH) > 0.5) {
          frameContentH = hh;
          /* 以基准高度重新钳制：内容撑高时自动增长，折叠后回缩；手动拖拽的高度保存在 savedH */
          if (open) applyHeight(savedH || Math.min(680, window.innerHeight - 86), false);
        }
      }
    } else if (d.type === 'wh-settings-state' && settingsBtn) {
      settingsBtn.setAttribute('aria-expanded', d.open ? 'true' : 'false');
    } else if (d.type === 'wh-close') {
      setOpen(false);
    }
  });

  /* 点击浮窗以外区域自动最小化为虫洞图标 */
  document.addEventListener('pointerdown', function (e) {
    if (!open) return;
    if (e.button !== undefined && e.button !== 0) return;
    var t = e.target;
    if (t && t.closest && (t.closest('#whWin') || t.closest('#whFab'))) return;
    setOpen(false);
  }, true);

  /* 标题栏拖动；按钮上按下不触发拖动 */
  var drag = null;
  head.addEventListener('pointerdown', function (e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button')) return;
    var r = win.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    try { head.setPointerCapture(e.pointerId); } catch (e2) { /* ignore */ }
    e.preventDefault();
  });
  head.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    applyPos(e.clientX - drag.dx, e.clientY - drag.dy, false);
    e.preventDefault();
  });
  function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    try { head.releasePointerCapture(drag.id); } catch (e2) { /* ignore */ }
    drag = null;
    var r = win.getBoundingClientRect();
    var p = applyPos(r.left, r.top, true);
    savedPos = p;
  }
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);
  head.addEventListener('dblclick', function (e) {
    if (e.target && e.target.closest && e.target.closest('button')) return;
    setOpen(false);
  });

  /* 右下角拖动同时调整宽高：最小宽度 520，最小高度随页面内容变化，最大 1080，并记住尺寸 */
  var resizeDrag = null;
  if (resizer) {
    resizer.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      var r = win.getBoundingClientRect();
      resizeDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, w: r.width, h: r.height, left: r.left, top: r.top };
      resizer.classList.add('is-dragging');
      try { resizer.setPointerCapture(e.pointerId); } catch (e2) { /* ignore */ }
      e.preventDefault();
      e.stopPropagation();
    });
    resizer.addEventListener('pointermove', function (e) {
      if (!resizeDrag || e.pointerId !== resizeDrag.id) return;
      var cw = clampWidth(resizeDrag.w + (e.clientX - resizeDrag.x));
      applyWidth(cw, false);
      var ch = clampHeight(resizeDrag.h + (e.clientY - resizeDrag.y), resizeDrag.top);
      applyHeight(ch, false);
      applyPos(resizeDrag.left, resizeDrag.top, false);
      e.preventDefault();
    });
    function endResize(e) {
      if (!resizeDrag || (e && e.pointerId !== resizeDrag.id)) return;
      try { resizer.releasePointerCapture(resizeDrag.id); } catch (e2) { /* ignore */ }
      resizeDrag = null;
      resizer.classList.remove('is-dragging');
      var r = win.getBoundingClientRect();
      savedW = applyWidth(r.width, true);
      savedH = applyHeight(r.height, true);
      savedPos = applyPos(r.left, r.top, true);
    }
    resizer.addEventListener('pointerup', endResize);
    resizer.addEventListener('pointercancel', endResize);
  }

  window.addEventListener('resize', function () {
    if (!open) return;
    applyWidth(savedW || DEFAULT_W, false);
    applyHeight(savedH || Math.min(680, window.innerHeight - 86), false);
    var r = win.getBoundingClientRect();
    applyPos(r.left, r.top, false);
  });
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && open && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var t = e.target;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      setOpen(false);
    }
  });

  /* 浮窗内事件不干扰地图快捷键 / 拖动 / 滚轮 */
  layer.addEventListener('keydown', function (e) { e.stopPropagation(); });
  layer.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  layer.addEventListener('wheel', function (e) { e.stopPropagation(); }, { passive: true });
})();
