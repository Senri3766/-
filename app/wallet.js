(function () {
  'use strict';

  /* ============================================================
   * 浮游窗：展开 / 最小化为钱包 logo / 标题栏拖动 / 视口钳制
   * ============================================================ */
  var layer = document.getElementById('walletLayer');
  if (!layer) return;
  var fab = document.getElementById('walletFab');
  var win = document.getElementById('walletWin');
  var head = document.getElementById('walletHead');
  var minBtn = document.getElementById('walletMinBtn');
  var POS_KEY = 'wcmap:walletPos';
  var WIDTH_KEY = 'wcmap:walletW';
  var HEIGHT_KEY = 'wcmap:walletH';
  var MIN_W = 500;
  var MAX_W = 1080;
  var BASE_MIN_H = 240; /* 仅作内容未测量时的兜底；实际最小高度随页面内容变化 */
  var open = false;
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
    if (!isFinite(n) || n <= 0) n = min;
    return Math.round(Math.min(max, Math.max(min, n)));
  }

  function applyWidth(w, save) {
    var cw = clampWidth(w);
    win.style.setProperty('--wl-w', cw + 'px');
    win.classList.toggle('wl-wide', cw >= 720);
    win.classList.toggle('wl-xwide', cw >= 920);
    if (save) {
      try { localStorage.setItem(WIDTH_KEY, String(cw)); } catch (e) { /* ignore */ }
    }
    return cw;
  }

  var bodyEl = document.getElementById('walletBody');

  /* 内容自然高度：临时把窗口高度压到 0，读 .wallet-body 的 scrollHeight 后立即还原 */
  function measureWalletContentHeight() {
    if (win.hidden || !bodyEl) return 0;
    var prevHeight = win.style.height;
    var prevScroll = bodyEl.scrollTop;
    win.style.height = '0px';
    var h = bodyEl.scrollHeight;
    win.style.height = prevHeight;
    bodyEl.scrollTop = prevScroll;
    return Math.ceil(h);
  }

  function getMinHeight() {
    if (win.hidden) return BASE_MIN_H;
    var bodyH = measureWalletContentHeight();
    if (!bodyH) return BASE_MIN_H;
    var headH = head ? head.getBoundingClientRect().height : 0;
    var footEl = win.querySelector('.wl-foot');
    var footH = footEl ? footEl.getBoundingClientRect().height : 0;
    var border = Math.max(0, win.offsetHeight - win.clientHeight);
    return Math.max(BASE_MIN_H, Math.ceil(headH + bodyH + footH + border));
  }

  function clampHeight(h, top) {
    var t = (typeof top === 'number' && isFinite(top)) ? top : win.getBoundingClientRect().top;
    var avail = Math.max(0, window.innerHeight - Math.max(0, t) - 12);
    var needMin = getMinHeight();
    var min = Math.min(needMin, avail);
    var max = Math.max(min, avail);
    var n = Number(h);
    if (!isFinite(n) || n <= 0) n = min;
    return Math.round(Math.min(max, Math.max(min, n)));
  }

  function applyHeight(h, save) {
    var ch = clampHeight(h);
    win.style.setProperty('--wl-h', ch + 'px');
    if (save) {
      try { localStorage.setItem(HEIGHT_KEY, String(ch)); } catch (e) { /* ignore */ }
    }
    return ch;
  }

  /* 页面内容变动（展开估价、解析结果、切换开关等）后同步最小高度，避免内容被截断 */
  var minSyncTimer = 0;
  function syncMinHeight() {
    minSyncTimer = 0;
    if (!open || win.hidden) return;
    /* 高度始终贴合当前内容：展开时自动增高，折叠/清空后同步回缩，最高不超过当前视口可用高度 */
    var target = clampHeight(getMinHeight());
    if (Math.abs(win.getBoundingClientRect().height - target) > 0.5) applyHeight(target, false);
  }
  function scheduleMinHeight() {
    if (!open || win.hidden || minSyncTimer) return;
    minSyncTimer = requestAnimationFrame(syncMinHeight);
  }
  if (bodyEl) {
    if (window.MutationObserver) {
      new MutationObserver(scheduleMinHeight).observe(bodyEl, {
        childList: true, subtree: true, characterData: true,
        attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open']
      });
    }
    if (window.ResizeObserver) {
      new ResizeObserver(scheduleMinHeight).observe(bodyEl);
    }
  }

  function clampPos(x, y) {
    var r = win.getBoundingClientRect();
    var w = r.width || clampWidth(savedW || MIN_W);
    var h = r.height || clampHeight(savedH || Math.min(650, window.innerHeight - 86));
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
    var w = r.width || clampWidth(savedW || MIN_W);
    var h = r.height || clampHeight(savedH || Math.min(650, window.innerHeight - 86));
    if (window.innerWidth <= 560) return { x: 12, y: 62 };
    return { x: (window.innerWidth - w) / 2, y: Math.max(58, (window.innerHeight - h) / 2) };
  }

  applyWidth(savedW || MIN_W, false);
  applyHeight(savedH || Math.min(650, window.innerHeight - 86), false);

  function positionOnOpen() {
    applyWidth(savedW || MIN_W, false);
    applyHeight(getMinHeight(), false);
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
      win.hidden = false;
      fab.hidden = true;
      fab.setAttribute('aria-expanded', 'true');
      positionOnOpen();
      scheduleMinHeight();
    } else {
      win.hidden = true;
      fab.hidden = false;
      fab.setAttribute('aria-expanded', 'false');
    }
  }

  fab.addEventListener('click', function () { setOpen(true); });
  minBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    setOpen(false);
    try { fab.focus({ preventScroll: true }); } catch (e2) { /* ignore */ }
  });

  /* 点击浮窗以外区域自动最小化为钱包 logo（使用捕获阶段，避免被浮窗内 stopPropagation 影响） */
  document.addEventListener('pointerdown', function (e) {
    if (!open) return;
    if (e.button !== undefined && e.button !== 0) return;
    var t = e.target;
    if (t && t.closest && (t.closest('#walletWin') || t.closest('#walletFab'))) return;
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

  /* 右下角拖动同时调整宽高：最小宽度 500，最小高度随页面内容变化，最大 1080，并记住尺寸 */
  var resizer = document.getElementById('walletResize');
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
    applyWidth(savedW || MIN_W, false);
    applyHeight(getMinHeight(), false);
    var r = win.getBoundingClientRect();
    applyPos(r.left, r.top, false);
    scheduleMinHeight();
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

  /* ============================================================
   * 钱包日志解析与统计（完整迁移原「EVE钱包日志」页面逻辑）
   * ============================================================ */

  // ---------- 纯解析逻辑（不依赖 DOM） ----------
  function parseAmount(s) {
    if (s == null) return 0;
    var cleaned = String(s).replace(/[^\d-]/g, '');
    if (!cleaned) return 0;
    var n = parseInt(cleaned, 10);
    return isNaN(n) ? 0 : n;
  }

  function parseDateTime(s) {
    var m = String(s).match(/(\d{4})[.\/-](\d{2})[.\/-](\d{2})\s+(\d{2}:\d{2})/);
    if (m) return { date: m[1] + '.' + m[2] + '.' + m[3], time: m[4] };
    var m2 = String(s).match(/(\d{4})[.\/-](\d{2})[.\/-](\d{2})/);
    if (m2) return { date: m2[1] + '.' + m2[2] + '.' + m2[3], time: '' };
    return null;
  }

  function extractOwner(desc, amount) {
    if (!desc) return null;
    // 玩家捐助：按金额正负判断是「转出方」还是「转入方」的钱包
    var donate = desc.match(/(.+?)\s*将现金存入\s*(.+?)\s*的账户/);
    if (donate) {
      return amount < 0 ? donate[1].trim() : donate[2].trim();
    }
    var patterns = [
      /\[原因\]\s*(.+?)\s*因在/,
      /(.+?)\s*完成星空会每日目标/,
      /赏金池转移给\s*(.+?)\s*$/,
      /市场：.+?从\s*(.+?)\s*那里购买了物品/,
      /(.+?)\s*授权的市场契约金/,
      /(.+?)\s*为飞船.+?投保/,
      /对\s*(.+?)\s*保险赔付/,
      /对\s*(.+?)\s*的服务给予报酬/,
      /搭建行星设施：\s*(.+?)\s*$/,
      /由\s*(.+?)\s*从.+?出口/,
      /给予\s*(.+?)\s*的任务酬劳/
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = desc.match(patterns[i]);
      if (m && m[1] && m[1].trim()) return m[1].trim();
    }
    return null;
  }

  function extractDonationRecipient(desc) {
    if (!desc) return null;
    var m = desc.match(/(.+?)\s*将现金存入\s*(.+?)\s*的账户/);
    return m ? m[2].trim() : null;
  }

  function parseLine(raw) {
    var line = raw.trim();
    if (!line) return null;
    var dtRaw, type, amountStr, balanceStr, desc;
    var parts = line.split('\t');
    if (parts.length >= 4) {
      dtRaw = parts[0].trim();
      type = parts[1].trim();
      amountStr = parts[2];
      balanceStr = parts[3] || '';
      desc = parts.slice(4).join('\t').trim();
    } else {
      // 兜底：把空格分隔的粘贴也尽量解析
      var m = line.match(/^(\d{4}[.\/-]\d{2}[.\/-]\d{2}\s+\d{2}:\d{2})\s+(.+?)\s+(-?[\d,]+)\s*(?:星币|ISK)\s+(-?[\d,]+)\s*(?:星币|ISK)\s*(.*)$/);
      if (!m) return null;
      dtRaw = m[1].trim();
      type = m[2].trim();
      amountStr = m[3];
      balanceStr = m[4];
      desc = m[5].trim();
    }
    var dt = parseDateTime(dtRaw);
    if (!dt || !type) return null;
    return { date: dt.date, time: dt.time, type: type, amount: parseAmount(amountStr), balance: parseAmount(balanceStr), desc: desc };
  }

  function parseLog(text) {
    var lines = String(text || '').split(/\r?\n/);
    var txs = [];
    var currentOwner = null;
    for (var i = 0; i < lines.length; i++) {
      var t = parseLine(lines[i]);
      if (!t) continue;
      var owner = extractOwner(t.desc, t.amount);
      if (owner) { t.owner = owner; currentOwner = owner; }
      else { t.owner = currentOwner || '未识别'; }
      txs.push(t);
    }
    return txs;
  }

  // 复用同一个数字格式化器，避免每次 toLocaleString 重新构造
  var NF = new Intl.NumberFormat('en-US');
  function fmt(n) {
    var neg = n < 0;
    var abs = Math.abs(n);
    return (neg ? '-' : '') + NF.format(abs);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  // ---------- 状态与渲染 ----------
  var state = { txs: [], dates: [], owners: new Set(), lastText: null };

  function appraisalIsOpen() {
    var body = document.getElementById('appraisalBodyWrap');
    return !!(body && !body.hidden);
  }
  function setAppraisalOpen(nextOpen) {
    var card = document.getElementById('appraisalCard');
    var headEl = document.getElementById('appraisalHead');
    var body = document.getElementById('appraisalBodyWrap');
    if (!card || !headEl || !body) return;
    var openNow = !!nextOpen;
    card.classList.toggle('is-collapsed', !openNow);
    body.hidden = !openNow;
    headEl.setAttribute('aria-expanded', openNow ? 'true' : 'false');
    headEl.title = openNow ? '收起垃圾估价' : '展开垃圾估价';
  }

  // ---------- 本地收益历史（按日期保存） ----------
  var HISTORY_KEY = 'wcmap:walletHistory';
  var historyStore = {};
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function dayKeyOf(d) { return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate()); }
  function parseDayKey(k) {
    var m = String(k || '').match(/^(\d{4})\.(\d{1,2})\.(\d{1,2})$/);
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  function loadHistory() {
    try {
      var raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      var days = parsed && parsed.days ? parsed.days : parsed;
      if (!days || typeof days !== 'object' || Array.isArray(days)) return;
      Object.keys(days).forEach(function (k) {
        if (!parseDayKey(k)) return;
        var e = days[k];
        if (!e || typeof e !== 'object') return;
        var inc = Number(e.income) || 0;
        var exp = Number(e.expense) || 0;
        historyStore[k] = {
          income: inc,
          expense: exp,
          net: inc + exp,
          count: Number(e.count) || 0,
          updated: Number(e.updated) || 0
        };
      });
    } catch (e) { /* localStorage 或旧数据异常时忽略 */ }
  }
  function saveHistory() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify({ version: 1, days: historyStore })); } catch (e) { /* ignore */ }
  }
  function summarizeByDate(txs) {
    var map = new Map();
    for (var i = 0; i < txs.length; i++) {
      var t = txs[i];
      if (!t || !t.date) continue;
      var d = map.get(t.date) || { income: 0, expense: 0, count: 0 };
      if (t.amount > 0) d.income += t.amount;
      else if (t.amount < 0) d.expense += t.amount;
      d.count++;
      map.set(t.date, d);
    }
    var out = {};
    map.forEach(function (v, k) {
      out[k] = { income: v.income, expense: v.expense, net: v.income + v.expense, count: v.count, updated: Date.now() };
    });
    return out;
  }
  function recordHistory(txs) {
    var fresh = summarizeByDate(txs);
    var keys = Object.keys(fresh);
    if (!keys.length) { renderHistory(); return; }
    var changed = false;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], old = historyStore[k], cur = fresh[k];
      if (!old || old.income !== cur.income || old.expense !== cur.expense || old.count !== cur.count) {
        historyStore[k] = cur;
        changed = true;
      }
    }
    if (changed) saveHistory();
    renderHistory();
  }
  function historyGroupData() {
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var DAY_MS = 86400000;
    var map = {};
    Object.keys(historyStore).forEach(function (k) {
      var d = parseDayKey(k);
      if (!d) return;
      var e = historyStore[k];
      if (!e) return;
      // 以今天为基准：最近 7 天按天，7~30 天按周（每 7 天一组），30~365 天按月，超过 1 年按年
      var ageDays = Math.floor((today.getTime() - d.getTime()) / DAY_MS);
      if (ageDays < 0) ageDays = 0;
      var gid, shortLabel, fullLabel, startKey, endKey, sortKey, period;
      if (ageDays < 7) {
        var dk = dayKeyOf(d);
        gid = 'D' + dk;
        shortLabel = dk;
        fullLabel = dk + '（日）';
        startKey = endKey = sortKey = dk;
        period = 'day';
      } else if (ageDays < 30) {
        var wi = Math.floor((ageDays - 7) / 7);
        var endOffset = 7 + wi * 7;
        var startOffset = endOffset + 6;
        var sd = new Date(today.getFullYear(), today.getMonth(), today.getDate() - startOffset);
        var ed = new Date(today.getFullYear(), today.getMonth(), today.getDate() - endOffset);
        var sk = dayKeyOf(sd), ek = dayKeyOf(ed);
        gid = 'W' + ek;
        shortLabel = pad2(sd.getMonth() + 1) + '.' + pad2(sd.getDate()) + '~' + pad2(ed.getMonth() + 1) + '.' + pad2(ed.getDate());
        fullLabel = sk + ' ~ ' + ek + '（周）';
        startKey = sk; endKey = ek; sortKey = ek;
        period = 'week';
      } else if (ageDays < 365) {
        var mk = d.getFullYear() + '.' + pad2(d.getMonth() + 1);
        gid = 'M' + mk;
        shortLabel = mk;
        fullLabel = mk + '（月）';
        startKey = mk + '.01'; endKey = mk + '.31'; sortKey = mk + '.00';
        period = 'month';
      } else {
        var yk = String(d.getFullYear());
        gid = 'Y' + yk;
        shortLabel = yk + '年';
        fullLabel = yk + ' 年';
        startKey = yk + '.01.01'; endKey = yk + '.12.31'; sortKey = yk + '.00.00';
        period = 'year';
      }
      var g = map[gid];
      if (!g) {
        g = map[gid] = {
          id: gid, shortLabel: shortLabel, label: fullLabel, period: period,
          startKey: startKey, endKey: endKey, sortKey: sortKey,
          income: 0, expense: 0, net: 0, count: 0, updated: 0,
          hasToday: period === 'day' && k === dayKeyOf(today)
        };
      }
      g.income += Number(e.income) || 0;
      g.expense += Number(e.expense) || 0;
      g.net += Number(e.net) || 0;
      g.count += Number(e.count) || 0;
      g.updated = Math.max(g.updated, Number(e.updated) || 0);
    });
    var groups = Object.keys(map).map(function (id) { return map[id]; });
    groups.sort(function (a, b) {
      return a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0;
    });
    return groups;
  }

  function renderHistory() {
    var bars = document.getElementById('historyBars');
    var body = document.getElementById('historyBody');
    var summary = document.getElementById('historySummary');
    var hint = document.getElementById('historyHint');
    if (!bars) return;
    var allKeys = Object.keys(historyStore).sort().reverse();
    var clearBtn = document.getElementById('historyClearBtn');
    var confirmEl = document.getElementById('historyConfirm');
    if (summary) summary.textContent = allKeys.length ? '本地保存 · ' + allKeys.length + ' 天' : '本地保存';
    if (clearBtn) {
      clearBtn.disabled = !allKeys.length;
      clearBtn.title = allKeys.length ? '清除所有历史记录' : '暂无历史记录';
    }
    if (!allKeys.length && confirmEl) confirmEl.classList.add('hide');
    var groups = historyGroupData();
    var recent = groups;
    var maxAbs = 0;
    for (var j = 0; j < recent.length; j++) {
      maxAbs = Math.max(maxAbs, Math.abs(Number(recent[j].net) || 0));
    }
    bars.innerHTML = recent.length ? recent.map(function (g) {
      var isToday = !!g.hasToday;
      if (!g.count && !g.income && !g.expense) {
        return '<div class="wl-hist-row is-empty' + (isToday ? ' is-today' : '') + '" title="' + esc(g.label) + ' · 无记录">' +
          '<span class="wl-hist-date">' + esc(g.shortLabel) + '</span>' +
          '<span class="wl-hist-track" aria-hidden="true"></span>' +
          '<span class="wl-hist-val">—</span>' +
        '</div>';
      }
      var net = Number(g.net) || 0;
      var pct = maxAbs > 0 ? Math.min(100, Math.abs(net) / maxAbs * 100) : 0;
      if (pct > 0 && pct < 3) pct = 3;
      var fillCls = net < 0 ? 'neg' : 'pos';
      var rowCls = net < 0 ? 'is-neg' : (net > 0 ? 'is-pos' : 'is-zero');
      var valTxt = (net > 0 ? '+' : '') + fmt(net);
      var tip = esc(g.label) + '：收入 ' + fmt(g.income) + ' 星币，支出 ' + fmt(g.expense) +
        ' 星币，结余 ' + fmt(net) + ' 星币，共 ' + (g.count || 0) + ' 笔';
      return '<div class="wl-hist-row ' + rowCls + (isToday ? ' is-today' : '') + '" title="' + tip + '">' +
        '<span class="wl-hist-date">' + esc(g.shortLabel) + '</span>' +
        '<span class="wl-hist-track" aria-hidden="true"><span class="wl-hist-fill ' + fillCls + '" style="width:' + pct.toFixed(1) + '%"></span></span>' +
        '<span class="wl-hist-val">' + esc(valTxt) + '</span>' +
      '</div>';
    }).join('') : '<div class="wl-hist-empty">暂无历史记录</div>';
    if (hint) {
      hint.textContent = allKeys.length
        ? '最近7天按天；7天至1个月按周；1个月至1年按月；超过1年按年。进度条按最高收益或亏损比例绘制，数据仅保存在本机浏览器。'
        : '暂无历史记录，解析钱包日志后会自动按日期保存到本机浏览器。';
    }
    if (body) {
      if (!groups.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty">暂无历史记录</td></tr>';
      } else {
        body.innerHTML = groups.map(function (g) {
          var net = Number(g.net) || 0;
          return '<tr><td>' + esc(g.label) + '</td>' +
            '<td class="num pos">' + fmt(g.income) + '</td>' +
            '<td class="num neg">' + fmt(g.expense) + '</td>' +
            '<td class="num ' + (net >= 0 ? 'pos' : 'neg') + '">' + fmt(net) + '</td>' +
            '<td class="num">' + (g.count || 0) + '</td></tr>';
        }).join('');
      }
    }
  }
  function historyIsOpen() {
    var body = document.getElementById('historyBodyWrap');
    return !!(body && !body.hidden);
  }
  function setHistoryOpen(nextOpen) {
    var card = document.getElementById('historyCard');
    var headEl = document.getElementById('historyHead');
    var body = document.getElementById('historyBodyWrap');
    if (!card || !headEl || !body) return;
    var openNow = !!nextOpen;
    card.classList.toggle('is-collapsed', !openNow);
    body.hidden = !openNow;
    headEl.setAttribute('aria-expanded', openNow ? 'true' : 'false');
    headEl.title = openNow ? '收起收益历史' : '展开收益历史';
  }
  function showHistoryConfirm() {
    var el = document.getElementById('historyConfirm');
    if (!el) return;
    setHistoryOpen(true);
    el.classList.remove('hide');
    var cancel = document.getElementById('historyConfirmCancel');
    if (cancel) cancel.focus();
  }
  function hideHistoryConfirm(refocus) {
    var el = document.getElementById('historyConfirm');
    if (!el || el.classList.contains('hide')) return;
    el.classList.add('hide');
    if (refocus) {
      var btn = document.getElementById('historyClearBtn');
      if (btn && !btn.disabled) btn.focus();
    }
  }
  function clearAllHistory() {
    historyStore = {};
    try { localStorage.removeItem(HISTORY_KEY); } catch (e) { /* ignore */ }
    hideHistoryConfirm(false);
    renderHistory();
    var active = document.activeElement;
    if (active && active.id === 'historyConfirmOk') active.blur();
  }
  loadHistory();

  // ---------- 垃圾估价（Jita buy 90%） ----------
  var JITA_REGION_ID = 10000002;
  var ESI_BASE_URL = 'https://esi.evetech.net/latest';
  var APPRAISAL_FACTOR = 0.9;
  var appraisalValue = 0;   // 估价总额（已按最高买单 × 90%）
  var appraisalCount = 0;   // 有价格的物品行数

  function appraisalFmt(n) {
    return Math.round(n).toLocaleString('en-US');
  }

  var appraisalBusy = false;      // 正在进行中的估价请求，避免重复并发
  var appraisalPending = false;   // 请求期间输入又变了，结束后补跑一次

  async function runAppraisal() {
    if (appraisalBusy) { appraisalPending = true; return; }
    var inputText = document.getElementById('appraisalInput').value.trim();
    var resultArea = document.getElementById('appraisalResult');
    if (!inputText) { resultArea.innerHTML = '<span class="wl-hint">请先粘贴物品列表。</span>'; return; }
    appraisalBusy = true;
    appraisalPending = false;
    resultArea.innerHTML = '<span class="wl-hint">正在解析并请求 ESI 估价（Jita buy 90%），请稍候…</span>';

    // 解析，支持三种格式：
    //   A. 游戏内机库/仓库复制：名称* + 空白/Tab + 数量（数量可省略，按 1 件计）
    //   B. 契约格式：数量 x 名称
    //   C. 纯物品名列表（每行按 1 件计）
    var lines = inputText.split(/\r?\n/);
    var starRegex = /^(.+?)\*+\s*(\d*)$/;
    var qtyNameRegex = /^(\d+)\s*[xX×]\s*(.+)$/;
    var tabQtyRegex = /^(.+?)\t+\s*(\d+)$/;
    var agg = new Map();
    var loose = [];
    for (var li = 0; li < lines.length; li++) {
      var s = lines[li].trim();
      if (!s) continue;
      var name = null, qty = 1;
      var sm = s.match(starRegex);
      if (sm) {
        name = sm[1].trim();
        qty = sm[2] ? parseInt(sm[2], 10) : 1;
      } else {
        var qm = s.match(qtyNameRegex);
        if (qm) {
          qty = parseInt(qm[1], 10);
          name = qm[2].replace(/\*+$/, '').trim();
        } else {
          var tm = s.match(tabQtyRegex);
          if (tm) {
            name = tm[1].replace(/\*+$/, '').trim();
            qty = parseInt(tm[2], 10);
          } else {
            loose.push(s);
            continue;
          }
        }
      }
      if (!qty || qty < 0) qty = 1; // 空数量按 1 件计
      if (name) agg.set(name, (agg.get(name) || 0) + qty);
    }
    // 夹带容器/仓库标题行时只取规范物品行；整段都是纯物品名时才按每行 1 件计
    if (agg.size === 0 && loose.length > 0) {
      for (var lk = 0; lk < loose.length; lk++) {
        var ln = loose[lk].replace(/\*+$/, '').trim();
        if (ln) agg.set(ln, (agg.get(ln) || 0) + 1);
      }
    }
    var items = [];
    agg.forEach(function (qty, name) { items.push({ name: name, qty: qty, typeId: null }); });
    if (items.length === 0) {
      resultArea.innerHTML = '<span class="wl-hint">未能解析出物品，请确认格式为「物品名称* + Tab + 数量」。</span>';
      appraisalBusy = false;
      return;
    }

    try {
      // 1. 解析 type_id：优先用本地中文映射表（完整、可靠），未命中再走 ESI 兜底
      var TYPES = (typeof EVE_TYPES_ZH !== 'undefined') ? EVE_TYPES_ZH : {};
      var normTypes = null;
      var typeKey = function (v) { return String(v || '').replace(/\s+/g, '').toLowerCase(); };
      var findLocalTypeId = function (itemName) {
        if (Object.prototype.hasOwnProperty.call(TYPES, itemName)) return TYPES[itemName];
        if (!normTypes) {
          normTypes = {};
          for (var tk in TYPES) {
            if (Object.prototype.hasOwnProperty.call(TYPES, tk)) normTypes[typeKey(tk)] = TYPES[tk];
          }
        }
        return normTypes[typeKey(itemName)] || null;
      };
      var unresolved = [];
      for (var ii = 0; ii < items.length; ii++) {
        items[ii].typeId = findLocalTypeId(items[ii].name);
        if (!items[ii].typeId) unresolved.push(items[ii].name);
      }
      if (unresolved.length > 0) {
        try {
          var idsRes = await fetch(ESI_BASE_URL + '/universe/ids/?datasource=tranquility&language=zh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(unresolved)
          });
          if (!idsRes.ok) throw new Error('HTTP ' + idsRes.status);
          var idsData = await idsRes.json();
          if (idsData.inventory_types) {
            var esiNames = {};
            for (var ti = 0; ti < idsData.inventory_types.length; ti++) {
              var type = idsData.inventory_types[ti];
              esiNames[typeKey(type.name)] = type.id;
            }
            for (var ij = 0; ij < items.length; ij++) {
              if (!items[ij].typeId) items[ij].typeId = esiNames[typeKey(items[ij].name)] || null;
            }
          }
        } catch (e) { /* 忽略兜底失败 */ }
      }

      // 2. 并发获取吉他买单，取最高买价 × 90%
      var CONCURRENCY = 8;
      var cursor = 0;
      var result = new Array(items.length);
      var worker = async function () {
        while (true) {
          var idx = cursor++;
          if (idx >= items.length) break;
          var item = items[idx];
          if (!item.typeId) { result[idx] = { err: '未找到物品ID' }; continue; }
          try {
            var orders = null;
            for (var attempt = 0; attempt < 2 && orders === null; attempt++) {
              try {
                var res = await fetch(ESI_BASE_URL + '/markets/' + JITA_REGION_ID + '/orders/?type_id=' + item.typeId + '&order_type=buy&datasource=tranquility');
                if (!res.ok) throw new Error('HTTP ' + res.status);
                orders = await res.json();
              } catch (fe) {
                if (attempt === 1) throw fe;
                await new Promise(function (resolve) { setTimeout(resolve, 350); });
              }
            }
            if (Array.isArray(orders) && orders.length > 0) {
              var maxBuy = orders.reduce(function (acc, o) { return o.price > acc ? o.price : acc; }, 0);
              result[idx] = maxBuy > 0 ? { unit: Math.round(maxBuy * APPRAISAL_FACTOR) } : { err: '吉他无买单' };
            } else {
              result[idx] = { err: '吉他无买单' };
            }
          } catch (e) {
            result[idx] = { err: '请求失败' };
          }
        }
      };
      var workers = [];
      for (var w = 0; w < CONCURRENCY; w++) workers.push(worker());
      await Promise.all(workers);

      // 3. 汇总（不逐项列出明细）
      var total = 0, priced = 0, failed = 0;
      for (var ri = 0; ri < items.length; ri++) {
        var r = result[ri];
        if (!r || r.err) {
          failed++;
        } else {
          total += r.unit * items[ri].qty;
          priced++;
        }
      }

      appraisalValue = total;
      appraisalCount = priced;
      resultArea.innerHTML =
        '<div class="section-title" style="margin-top:4px;">估价总额：<span class="tag">' + appraisalFmt(total) + ' 星币</span></div>' +
        '<div class="wl-hint" style="margin-top:4px;">共 ' + items.length + ' 种物品，成功估价 ' + priced + ' 种' + (failed > 0 ? '，未识别 ' + failed + ' 种' : '') + '；未填数量按 1 件计。</div>';
      render();
    } catch (e) {
      resultArea.innerHTML = '<span class="wl-hint">请求 ESI 失败：' + esc(e.message) + '</span>';
    } finally {
      appraisalBusy = false;
      if (appraisalPending) { appraisalPending = false; runAppraisal(); }
    }
  }

  function rebuildDates() {
    var set = new Set(state.txs.map(function (t) { return t.date; }));
    state.dates = Array.from(set).sort().reverse();
    var sel = document.getElementById('dateSelect');
    var prev = sel.value;
    sel.innerHTML = '';
    for (var i = 0; i < state.dates.length; i++) {
      var opt = document.createElement('option');
      opt.value = state.dates[i];
      opt.textContent = state.dates[i];
      sel.appendChild(opt);
    }
    if (state.dates.length === 0) return;
    sel.value = (prev && state.dates.indexOf(prev) >= 0) ? prev : state.dates[0];
  }

  function render() {
    var date = document.getElementById('dateSelect').value;
    var excludeDonation = document.getElementById('excludeDonation').checked;
    var txs = state.txs.filter(function (t) { return t.date === date; });
    if (excludeDonation) {
      var recorded = state.owners;
      txs = txs.filter(function (t) {
        if (t.type !== '玩家捐助') return true;
        var recipient = extractDonationRecipient(t.desc);
        return recipient !== null && recorded.has(recipient);
      });
    }

    var income = 0, expense = 0;
    var catInc = new Map(), catExp = new Map();
    var catIncCnt = new Map(), catExpCnt = new Map();
    var chars = new Map();

    for (var i = 0; i < txs.length; i++) {
      var t = txs[i];
      if (t.amount > 0) {
        income += t.amount;
        catInc.set(t.type, (catInc.get(t.type) || 0) + t.amount);
        catIncCnt.set(t.type, (catIncCnt.get(t.type) || 0) + 1);
      } else if (t.amount < 0) {
        expense += t.amount;
        catExp.set(t.type, (catExp.get(t.type) || 0) + t.amount);
        catExpCnt.set(t.type, (catExpCnt.get(t.type) || 0) + 1);
      }
      var key = t.owner || '未识别';
      if (!chars.has(key)) chars.set(key, { income: 0, expense: 0, count: 0 });
      var c = chars.get(key);
      c.count++;
      if (t.amount > 0) c.income += t.amount; else c.expense += t.amount;
    }

    // 垃圾估价计入收入
    var appraisalOn = document.getElementById('appraisalToggle').checked && appraisalValue > 0;
    if (appraisalOn) {
      var appraisalKey = '垃圾估价（吉他 buy 90%）';
      income += appraisalValue;
      catInc.set(appraisalKey, (catInc.get(appraisalKey) || 0) + appraisalValue);
      catIncCnt.set(appraisalKey, appraisalCount);
    }

    var net = income + expense;

    document.getElementById('sumIncome').textContent = fmt(income) + ' 星币';
    document.getElementById('sumExpense').textContent = fmt(expense) + ' 星币';
    var netEl = document.getElementById('sumNet');
    netEl.textContent = fmt(net) + ' 星币';
    netEl.className = 'value ' + (net >= 0 ? 'net-pos' : 'net-neg');

    // 以下四张表：先拼好 HTML 字符串，再一次性写入
    var incBody = document.getElementById('incomeBody');
    var incSorted = Array.from(catInc.entries()).sort(function (a, b) { return b[1] - a[1]; });
    var html = '';
    if (incSorted.length === 0) {
      html = '<tr><td colspan="3" class="empty">无收入记录</td></tr>';
    } else {
      for (var a = 0; a < incSorted.length; a++) {
        html += '<tr><td>' + esc(incSorted[a][0]) + '</td><td class="num">' + (catIncCnt.get(incSorted[a][0]) || 0) + '</td><td class="num pos">+' + fmt(incSorted[a][1]) + '</td></tr>';
      }
    }
    incBody.innerHTML = html;

    var expBody = document.getElementById('expenseBody');
    var expSorted = Array.from(catExp.entries()).sort(function (a, b) { return a[1] - b[1]; });
    html = '';
    if (expSorted.length === 0) {
      html = '<tr><td colspan="3" class="empty">无支出记录</td></tr>';
    } else {
      for (var b = 0; b < expSorted.length; b++) {
        html += '<tr><td>' + esc(expSorted[b][0]) + '</td><td class="num">' + (catExpCnt.get(expSorted[b][0]) || 0) + '</td><td class="num neg">' + fmt(expSorted[b][1]) + '</td></tr>';
      }
    }
    expBody.innerHTML = html;

    var charBody = document.getElementById('charBody');
    var charSorted = Array.from(chars.entries()).sort(function (a, b) {
      return (b[1].income + b[1].expense) - (a[1].income + a[1].expense);
    });
    html = '';
    if (charSorted.length === 0) {
      html = '<tr><td colspan="5" class="empty">无记录</td></tr>';
    } else {
      for (var ci = 0; ci < charSorted.length; ci++) {
        var name = charSorted[ci][0], cc = charSorted[ci][1];
        var cnet = cc.income + cc.expense;
        html += '<tr><td>' + esc(name) + '</td>' +
          '<td class="num pos">' + (cc.income ? fmt(cc.income) : '0') + '</td>' +
          '<td class="num neg">' + (cc.expense ? fmt(cc.expense) : '0') + '</td>' +
          '<td class="num ' + (cnet >= 0 ? 'pos' : 'neg') + '">' + fmt(cnet) + '</td>' +
          '<td class="num">' + cc.count + '</td></tr>';
      }
    }
    charBody.innerHTML = html;

    // 明细表（按时间倒序）
    var detailBody = document.getElementById('detailBody');
    var sorted = txs.slice().sort(function (a, b) {
      if (a.time < b.time) return 1;
      if (a.time > b.time) return -1;
      return 0;
    });
    html = '';
    for (var di = 0; di < sorted.length; di++) {
      var d = sorted[di];
      html += '<tr><td class="num">' + (d.time || '--') + '</td>' +
        '<td>' + esc(d.type) + '</td>' +
        '<td>' + esc(d.owner || '') + '</td>' +
        '<td class="num ' + (d.amount >= 0 ? 'pos' : 'neg') + '">' + (d.amount >= 0 ? '+' : '') + fmt(d.amount) + '</td>' +
        '<td class="num">' + fmt(d.balance) + '</td>' +
        '<td style="text-align:left;">' + esc(d.desc) + '</td></tr>';
    }
    detailBody.innerHTML = html;
  }

  function run(text) {
    var str = String(text || '');
    if (str === state.lastText) return;   // 内容没变不重复解析
    state.lastText = str;
    state.txs = parseLog(str);
    if (state.txs.length === 0) {
      document.getElementById('hint').textContent = '未识别到有效交易记录，请从游戏内 钱包 → 交易 Ctrl+A 全选，Ctrl+C 复制后粘贴到这里';
      document.getElementById('results').style.display = 'none';
      state.owners = new Set();
      return;
    }
    // 缓存全部角色名集合，render 里筛选捐助时直接复用
    state.owners = new Set(state.txs.map(function (t) { return t.owner; }));
    recordHistory(state.txs);
    var days = new Set(state.txs.map(function (t) { return t.date; })).size;
    document.getElementById('hint').textContent = '已解析 ' + state.txs.length + ' 条交易记录，共 ' + days + ' 天。';
    rebuildDates();
    render();
    document.getElementById('results').style.display = 'block';
  }

  // ---------- 事件绑定 ----------
  document.getElementById('btnParse').addEventListener('click', function () {
    run(document.getElementById('input').value);
  });
  var appraisalHead = document.getElementById('appraisalHead');
  if (appraisalHead) {
    appraisalHead.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('button, label.wl-head-switch, input')) return;
      setAppraisalOpen(!appraisalIsOpen());
    });
    appraisalHead.addEventListener('keydown', function (e) {
      if (e.target !== appraisalHead) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setAppraisalOpen(!appraisalIsOpen());
      }
    });
  }
  var historyHead = document.getElementById('historyHead');
  if (historyHead) {
    historyHead.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      setHistoryOpen(!historyIsOpen());
    });
    historyHead.addEventListener('keydown', function (e) {
      if (e.target !== historyHead) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setHistoryOpen(!historyIsOpen());
      }
    });
  }
  var historyClearBtn = document.getElementById('historyClearBtn');
  if (historyClearBtn) historyClearBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (!Object.keys(historyStore).length) return;
    showHistoryConfirm();
  });
  var historyConfirmCancel = document.getElementById('historyConfirmCancel');
  if (historyConfirmCancel) historyConfirmCancel.addEventListener('click', function () { hideHistoryConfirm(true); });
  var historyConfirmOk = document.getElementById('historyConfirmOk');
  if (historyConfirmOk) historyConfirmOk.addEventListener('click', clearAllHistory);
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'Escape' || e.key === 'Esc')) {
      var el = document.getElementById('historyConfirm');
      if (el && !el.classList.contains('hide')) {
        e.preventDefault();
        hideHistoryConfirm(true);
      }
    }
  });

  document.getElementById('btnClear').addEventListener('click', function () {
    document.getElementById('input').value = '';
    document.getElementById('results').style.display = 'none';
    document.getElementById('hint').textContent = '';
    state = { txs: [], dates: [], owners: new Set(), lastText: null };
    appraisalValue = 0;
    appraisalCount = 0;
    appraisalPending = false;
    document.getElementById('appraisalInput').value = '';
    document.getElementById('appraisalResult').innerHTML = '';
    document.getElementById('appraisalToggle').checked = false;
    setAppraisalOpen(false);
  });

  document.getElementById('dateSelect').addEventListener('change', render);
  document.getElementById('excludeDonation').addEventListener('change', render);
  document.getElementById('appraisalToggle').addEventListener('change', function () {
    if (this.checked) setAppraisalOpen(true);
    render();
  });
  var appraisalDebounce = null;
  document.getElementById('appraisalInput').addEventListener('input', function () {
    clearTimeout(appraisalDebounce);
    appraisalDebounce = setTimeout(function () {
      var tg = document.getElementById('appraisalToggle');
      if (!tg.checked) tg.checked = true;
      runAppraisal();
    }, 600);
  });

  // 粘贴 / 输入统一走 input 事件防抖（浏览器粘贴时也会触发 input），避免 paste+input 双重解析
  var debounceTimer = null;
  document.getElementById('input').addEventListener('input', function () {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () { run(document.getElementById('input').value); }, 250);
  });

  renderHistory();
})();
