/* 频道预警：本地 EVE Chatlogs 监听 + 1–5 跳预警（纯本地运行，不上传） */
(function () {
  'use strict';
  if (window.WCChatAlert) return;

  var PREF_KEY = 'eve_chat_alert_v1';
  var DB_NAME = 'eve_chat_alert_fs';
  var INTEL_CMD_NV = ['nv', 'novisual', 'no visual', '未知', '无船', '未探明'];
  var INTEL_CMD_CLR = ['clr', 'clear', '已清空', '清空', '清'];
  var STRIP_PUNCT = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
  var COUNT_RE = /^[xX×]?(\d{1,3})(\+?)(?:人)?$/;
  var GALAXY_CTX_TTL = 5 * 60 * 1000;
  // 打开网页时截取的本地时间：早于该时间（及之后重新开启预警之前）的日志消息不再预警
  var PAGE_START_TS = Date.now();
  // 合并单页后切到「本地预警」时暂停星系预警的日志轮询；已连接状态和授权保留
  var pollingPaused = false;
  // 星系预警卡片上的手动「预警开关」：默认开启；与模式切换暂停分开记录，切回星系预警不会被意外恢复
  var userPaused = false;
  function starPaused() { return pollingPaused || userPaused; }
  var INITIAL_TAIL_BYTES = 512 * 1024;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // 敌对 ID / 玩家名 -> zKillboard（KM 网）搜索页
  function zkillSearchUrl(name) {
    var q = String(name == null ? '' : name).trim();
    if (!q || q === '—' || q === '-') return '';
    return 'https://zkillboard.com/search/' + encodeURIComponent(q) + '/';
  }
  function pilotLinkHTML(name) {
    var raw = String(name == null ? '' : name).trim();
    if (!raw) raw = '—';
    var url = zkillSearchUrl(raw);
    if (!url) return esc(raw);
    return '<a class="ca-km" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" title="在 zKillboard 搜索 ' + esc(raw) + '">' + esc(raw) + '</a>';
  }
  function clamp(v, a, b) {
    v = Number(v);
    return isFinite(v) ? Math.max(a, Math.min(b, v)) : a;
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtClock(d) {
    d = d instanceof Date ? d : new Date(d);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  /* ============================================================
   * 地图数据：星系索引 / 星门邻接表 / 舰船名
   * ============================================================ */
  var MAP = window.WC_MAP || {};
  var SYS = Array.isArray(MAP.s) ? MAP.s : [];
  var IDX_BY_ID = new Map();
  var SYS_BY_KEY = new Map();
  var sysInfo = [];
  var SYS_OPTS = [];

  SYS.forEach(function (row, idx) {
    var info = {
      idx: idx,
      id: row[0],
      name: row[1] || String(row[0]),
      zh: row[2] || '',
      x: Number(row[3]) || 0,
      // 星图纵轴为 -row[4]（与 map.js 中 y:-t[4] 保持一致）
      y: -(Number(row[4]) || 0)
    };
    sysInfo.push(info);
    IDX_BY_ID.set(info.id, idx);
    [info.name, info.zh].forEach(function (k) {
      k = k && String(k).trim().toLowerCase();
      if (k && !SYS_BY_KEY.has(k)) SYS_BY_KEY.set(k, idx);
    });
    SYS_OPTS.push({ idx: idx, name: info.name, zh: info.zh });
  });

  var ADJ = SYS.map(function () { return []; });
  (function buildAdj() {
    var g = Array.isArray(MAP.g) ? MAP.g : [];
    for (var i = 0; i + 1 < g.length; i += 2) {
      var a = g[i], b = g[i + 1];
      if (a >= 0 && a < SYS.length && b >= 0 && b < SYS.length && a !== b) {
        ADJ[a].push(b);
        ADJ[b].push(a);
      }
    }
  })();

  function cleanTokenKey(s) {
    return String(s || '').replace(STRIP_PUNCT, '').trim().toLowerCase();
  }
  function resolveSys(token) {
    var raw = String(token == null ? '' : token).trim();
    if (!raw) return -1;
    var k = raw.toLowerCase();
    if (SYS_BY_KEY.has(k)) return SYS_BY_KEY.get(k);
    var c = cleanTokenKey(raw);
    if (c && SYS_BY_KEY.has(c)) return SYS_BY_KEY.get(c);
    if (/^\d{5,}$/.test(c)) {
      var id = +c;
      if (IDX_BY_ID.has(id)) return IDX_BY_ID.get(id);
    }
    return -1;
  }

  var SHIP_NAME_SET = new Set();
  function loadShipSet() {
    var added = false;
    function addName(v) {
      if (typeof v !== 'string') return;
      v = v.trim().toLowerCase();
      if (v && v.length > 1 && v !== '0') SHIP_NAME_SET.add(v);
    }
    var sh = window.WC_SHIPS;
    if (sh && Array.isArray(sh.t)) {
      added = true;
      for (var i = 0; i < sh.t.length; i++) {
        var row = sh.t[i];
        for (var j = 2; j < row.length; j++) addName(row[j]);
      }
    }
    // 中文船名单独在 WC_SHIPS_ZH 中（如 "圣卒级"），且日志里常省略“级”字（如 "圣卒"）
    var zh = window.WC_SHIPS_ZH;
    if (zh && typeof zh === 'object') {
      added = true;
      Object.keys(zh).forEach(function (k) {
        var v = zh[k];
        addName(v);
        if (typeof v === 'string' && /级$/.test(v.trim())) addName(v.trim().replace(/级$/, ''));
      });
    }
    return added;
  }

  /* ============================================================
   * 偏好与状态
   * ============================================================ */
  function defaultPrefs() {
    return {
      watch: [],
      range: 1,
      channels: [],
      folderName: '',
      cardOpen: true,
      settings: { sound: true, notify: false, autoFollow: false, redSec: 60, yellowSec: 60 }
    };
  }
  function normalizePrefs(raw) {
    var d = defaultPrefs();
    if (!raw || typeof raw !== 'object') return d;
    d.watch = (Array.isArray(raw.watch) ? raw.watch : []).filter(function (v) {
      return typeof v === 'number' && IDX_BY_ID.has(v);
    });
    d.range = clamp(parseInt(raw.range, 10) || 1, 1, 5);
    d.channels = Array.from(new Set((Array.isArray(raw.channels) ? raw.channels : [])
      .filter(function (v) { return typeof v === 'string' && v.trim(); })
      .map(function (v) { return v.trim(); })));
    d.folderName = typeof raw.folderName === 'string' ? raw.folderName : '';
    d.cardOpen = raw.cardOpen !== false;
    var st = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    d.settings.sound = st.sound !== false;
    d.settings.notify = !!st.notify;
    d.settings.autoFollow = !!st.autoFollow;
    d.settings.redSec = clamp(Math.round(Number(st.redSec) || 60), 30, 300);
    d.settings.yellowSec = clamp(Math.round(Number(st.yellowSec) || 60), 30, 300);
    return d;
  }
  function loadPrefs() {
    try { return normalizePrefs(JSON.parse(localStorage.getItem(PREF_KEY) || 'null')); }
    catch (e) { return defaultPrefs(); }
  }
  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        watch: S.watchSystems.map(function (idx) { return sysInfo[idx].id; }),
        range: S.watchRange,
        channels: S.watchChannels,
        folderName: S.folderName || (S.chat && S.chat.name) || '',
        cardOpen: S.cardOpen,
        settings: S.settings
      }));
    } catch (e) {}
  }

  var prefs = loadPrefs();
  var S = {
    watchSystems: prefs.watch.map(function (id) { return IDX_BY_ID.get(id); })
      .filter(function (i) { return i != null; }),
    watchRange: prefs.range,
    watchChannels: prefs.channels.slice(),
    folderName: prefs.folderName,
    cardOpen: prefs.cardOpen,
    settings: prefs.settings,
    activeIntel: new Map(),
    leaveRings: new Map(),
    lastIntelSys: null,
    lastIntelByCtx: new Map(),
    lastIntelByFile: new Map(),
    lastGalaxyByCtx: new Map(),
    intelSeq: 0,
    feed: [],
    pending: new Map(),
    uiDirty: false,
    distCache: new Map(),
    bannerTimer: null,
    bannerHideTimer: null,
    bannerSys: '',
    chat: {
      handle: null,
      name: '',
      connected: false,
      needsPermission: false,
      error: '',
      files: new Map(),
      offsets: new Map(),
      encodings: new Map(),
      channelMap: new Map(),
      uiChannels: [],
      timer: null,
      scanning: false,
      lastListTs: 0,
      lastScan: 0,
      lastFile: '',
      knownOld: new Set(),
      connectedAt: 0,
      sinceByChannel: new Map(),
      // 每个频道当前锁定的活跃日志文件（防止多个角色/会话的重复日志来回切换造成干扰）
      activeFileByChannel: new Map(),
      visBound: false,
      scanWorker: null,
      workerUrl: ''
    }
  };

  /* ============================================================
   * 预警距离（以预警星系为起点，按星门 BFS，1–5 跳）
   * ============================================================ */
  function gateDistancesLimited(start, max) {
    var key = start + ':' + max;
    if (S.distCache.has(key)) return S.distCache.get(key);
    var dist = new Map();
    dist.set(start, 0);
    var q = [start], h = 0;
    while (h < q.length) {
      var u = q[h++], d = dist.get(u);
      if (d >= max) continue;
      var nb = ADJ[u] || [];
      for (var i = 0; i < nb.length; i++) {
        var v = nb[i];
        if (!dist.has(v)) {
          dist.set(v, d + 1);
          q.push(v);
        }
      }
    }
    if (S.distCache.size > 120) S.distCache.clear();
    S.distCache.set(key, dist);
    return dist;
  }

  function nearestWatchFor(sysIdx) {
    var best = null;
    for (var i = 0; i < S.watchSystems.length; i++) {
      var w = S.watchSystems[i];
      if (!sysInfo[w]) continue;
      var d = w === sysIdx ? 0 : gateDistancesLimited(w, S.watchRange).get(sysIdx);
      if (d != null && d <= S.watchRange && (!best || d < best.dist)) {
        best = { dist: d, watchIdx: w, watchName: sysInfo[w].name };
      }
    }
    return best;
  }

  /* ============================================================
   * 情报解析（支持星系/敌对ID/船型/人数任意位置、clr、nv）
   * ============================================================ */
  function splitIntelLine(raw) {
    var s = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').trim();
    if (!s) return { speaker: '', content: '' };
    s = s.replace(/^\[\s*\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s*\]\s*/, '');
    s = s.replace(/^\[\s*\d{1,2}:\d{2}(?::\d{2})?\s*\]\s*/, '');
    var speaker = '';
    var gt = s.indexOf(' > ');
    if (gt >= 0 && gt <= 48) {
      speaker = s.slice(0, gt).trim();
      s = s.slice(gt + 3).trim();
    } else {
      var m = s.match(/^([^<>]{1,40})>\s*(.+)$/);
      if (m && /[A-Za-z0-9\u4e00-\u9fa5]/.test(m[2])) {
        speaker = m[1].trim();
        s = m[2].trim();
      }
    }
    return { speaker: speaker, content: s };
  }

  function isIgnoredChannelNotice(speaker, content) {
    if (/^(EVE\s*系统|EVE\s*System)$/i.test(String(speaker || '').trim())) return true;
    return /频道置顶信息|频道更换为|频道公告|Channel changed to|Channel MOTD/i.test(String(content || ''));
  }

  function pilotKey(v) {
    return String(v == null ? '' : v).replace(/[*＊★☆]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function parseIntelPayload(rawContent) {
    var s = String(rawContent == null ? '' : rawContent).replace(/<[^>]+>/g, ' ').replace(/[\/／|｜]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (!s || /频道更换为|频道置顶信息|频道公告|Channel changed to|Channel MOTD/i.test(s)) return null;
    // 保留带标记的原始 token（如 39P-1J*）用于区分星系与敌对 ID；后续解析使用去掉星号的 token。
    var rawTokens = s.split(' ').filter(function (v) { return v.replace(/[*＊★☆]/g, '') !== ''; });
    var tokens = rawTokens.map(function (v) { return v.replace(/[*＊★☆]/g, ''); });
    var count = '';
    var restTokens = [], restRaw = [];
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      var m = t.match(COUNT_RE);
      if (m && !count && resolveSys(t) < 0) {
        count = m[1] + (m[2] || '');
        continue;
      }
      restTokens.push(t);
      restRaw.push(rawTokens[i]);
    }
    tokens = restTokens;
    rawTokens = restRaw;
    if (!tokens.length) return null;

    function low(v) { return String(v).toLowerCase(); }
    var cleaned = tokens.map(function (v) { return v.replace(STRIP_PUNCT, ''); });

    function splitPilotShip(words, allowUnknown) {
      var ws = words.slice();
      var pilot = ws.join(' ');
      var ship = '未探明';
      var shipFound = false;
      for (var k = Math.min(3, ws.length - 1); k >= 1; k--) {
        var cand = ws.slice(ws.length - k).join(' ');
        var isCnShip = k === 1 && /级$/.test(cand);
        if (SHIP_NAME_SET.has(low(cand)) || isCnShip) {
          var pname = ws.slice(0, ws.length - k).join(' ');
          if (pname) { pilot = pname; ship = cand; shipFound = true; }
          break;
        }
      }
      if (!shipFound && allowUnknown && /^(unknown|未知|未探明)$/i.test(ws[ws.length - 1])) {
        var p2 = ws.slice(0, -1).join(' ');
        if (p2) { pilot = p2; ship = '未探明'; shipFound = true; }
      }
      return { pilot: pilot, ship: ship, shipFound: shipFound };
    }

    // 星系与敌对 ID 区分：按特征给候选星系打分，而不是“第一个命中的词就是星系”。
    // 优先级：系统标记（* / ＊）> 规范大小写一致（如 CAT 与玩家名 black cat 里的 cat 区分）>
    // 位于开头/结尾 > 含数字或连字符的系统名 > 紧邻船型。低置信度候选（玩家名里的 cat）按玩家名处理。
    var cands = [];
    for (var p = 0; p < cleaned.length; p++) {
      if (!cleaned[p]) continue;
      var idx = resolveSys(cleaned[p]);
      if (idx < 0) continue;
      var raw = String(rawTokens[p] || '');
      var clean = cleaned[p];
      var info = sysInfo[idx];
      var hasMark = /[*＊★☆]/.test(raw);
      var sysCanon = String(info.name || '');
      // EVE 情报里常把星系名写成全大写（如 Cat → CAT）；与全小写的玩家名 cat 区分开
      var isExact = clean === sysCanon || clean === sysCanon.toUpperCase() || (!!info.zh && clean === info.zh);
      var hasCode = /[0-9-]/.test(clean);
      // 玩家 ID 里常出现与星系同名的词（如 Cat）：既没有 * 标记、也不是数字/连字符星系名、又不在开头时，按玩家名处理。
      if (!hasMark && !hasCode && p !== 0) continue;
      var prevTok = p > 0 ? tokens[p - 1] : '';
      var nextTok = p + 1 < tokens.length ? tokens[p + 1] : '';
      var prevIsShip = !!prevTok && (SHIP_NAME_SET.has(low(prevTok)) || /级$/.test(prevTok));
      var nextIsShip = !!nextTok && (SHIP_NAME_SET.has(low(nextTok)) || /级$/.test(nextTok));
      var sc = 0;
      if (hasMark) sc += 100;
      if (isExact) sc += 40;
      if (p === 0) sc += 30;
      if (p === tokens.length - 1) sc += 18;
      if (hasCode) sc += 18;
      if (prevIsShip) sc += 15;
      cands.push({ p: p, idx: idx, score: sc, baseScore: sc, nextIsShip: nextIsShip });
    }
    var bestCand = null;
    for (var ci = 0; ci < cands.length; ci++) {
      var c = cands[ci];
      if (c.nextIsShip && (c.baseScore > 0 || cands.length > 1)) c.score += 15;
      if (!bestCand || c.score > bestCand.score) bestCand = c;
    }
    var sysPos = -1, sysIdx = -1;
    if (bestCand && bestCand.score >= 15) { sysPos = bestCand.p; sysIdx = bestCand.idx; }

    if (sysPos < 0) {
      var c0 = tokens[0] ? low(tokens[0]) : '';
      var clrPos = -1;
      for (var cp = 0; cp < tokens.length; cp++) {
        if (INTEL_CMD_CLR.indexOf(low(tokens[cp])) >= 0) { clrPos = cp; break; }
      }
      if (c0 === 'nv' || INTEL_CMD_NV.indexOf(c0) >= 0) {
        var nwords = tokens.slice(1).filter(function (v) { return INTEL_CMD_NV.indexOf(low(v)) < 0; });
        return { kind: 'intel', sysIdx: null, pilot: nwords.length ? nwords.join(' ') : '—', ship: '未探明', nv: true, count: count };
      }
      if (clrPos >= 0) {
        var pwords = tokens.filter(function (v, i2) {
          return i2 !== clrPos && INTEL_CMD_NV.indexOf(low(v)) < 0 && INTEL_CMD_CLR.indexOf(low(v)) < 0;
        });
        return { kind: 'clr', sysIdx: null, pilot: pwords.join(' '), count: count };
      }
      // 没有明确星系但带船型/未探明：按无星系情报返回，由 applyIntelPayload 用同一发言人的最近星系关联
      var nvFlag0 = false, words0 = [];
      for (var q = 0; q < tokens.length; q++) {
        if (INTEL_CMD_NV.indexOf(low(tokens[q])) >= 0) { nvFlag0 = true; continue; }
        words0.push(tokens[q]);
      }
      if (nvFlag0 && words0.length) {
        return { kind: 'intel', sysIdx: null, pilot: words0.join(' '), ship: '未探明', nv: true, count: count };
      }
      var sp0 = splitPilotShip(words0, false);
      if (sp0.shipFound) {
        return { kind: 'intel', sysIdx: null, pilot: sp0.pilot, ship: sp0.ship, nv: false, count: count };
      }
      return null;
    }

    var rest = tokens.filter(function (_, i2) { return i2 !== sysPos; });
    if (!rest.length) return null;
    if (rest.length === 1 && INTEL_CMD_CLR.indexOf(low(rest[0])) >= 0) {
      return { kind: 'clr', sysIdx: sysIdx, pilot: '', count: count };
    }
    var restLow = rest.map(low);
    if (restLow.some(function (v) { return INTEL_CMD_CLR.indexOf(v) >= 0; })) {
      var cwords = rest.filter(function (v, i3) {
        return INTEL_CMD_CLR.indexOf(restLow[i3]) < 0 && INTEL_CMD_NV.indexOf(restLow[i3]) < 0;
      });
      return { kind: 'clr', sysIdx: sysIdx, pilot: cwords.join(' '), count: count };
    }
    var nvFlag = false;
    var words = [];
    for (var w = 0; w < rest.length; w++) {
      if (INTEL_CMD_NV.indexOf(low(rest[w])) >= 0) { nvFlag = true; continue; }
      words.push(rest[w]);
    }
    if (!words.length) {
      if (nvFlag) return { kind: 'intel', sysIdx: sysIdx, pilot: '—', ship: '未探明', nv: true, count: count };
      return null;
    }
    if (nvFlag) return { kind: 'intel', sysIdx: sysIdx, pilot: words.join(' '), ship: '未探明', nv: true, count: count };
    if (words.length < 2 && !(words.length === 1 && (/^\d{4,}$/.test(words[0]) || count))) return null;
    var ws = words.slice();
    var sp = splitPilotShip(ws, true);
    var pilot = sp.pilot, ship = sp.ship, shipFound = sp.shipFound;
    if (!shipFound) {
      // 没写船型（如 “39P-1J*  Tigan Rapanos”）时整段作为敌对 ID，船型记为未探明。
      // 含问号/感叹号或长句的普通聊天不当作情报，避免误报。
      if (!nvFlag && (/[?？!！]/.test(s) || ws.length > 4)) return null;
      pilot = ws.join(' ');
      ship = '未探明';
    }
    if (!pilot) return null;
    return { kind: 'intel', sysIdx: sysIdx, pilot: pilot, ship: ship, nv: false, count: count };
  }

  // 一条消息里同时报多个敌对 ID：通常用 2 个及以上空格分隔，
  // 例如 "39P-1J*  AMCFish  Apple Juice X  Armalin Riraille nv"。
  // 单个空格不能作为分隔（玩家名本身可能带空格），所以只有多空格分段且含独立星系段时才拆成多条目标。
  function parseIntelMulti(rawContent) {
    var raw = String(rawContent == null ? '' : rawContent).replace(/<[^>]+>/g, ' ').trim();
    if (!raw || !/\s{2,}/.test(raw)) return null;
    var segs = raw.split(/\s{2,}/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (segs.length < 2) return null;
    var sysIdx = -1, sysSegPos = -1;
    for (var i = 0; i < segs.length; i++) {
      var gi = parseGalaxyOnly(segs[i]);
      if (gi < 0) continue;
      var tk = segs[i].split(/\s+/), extra = false;
      for (var t = 0; t < tk.length; t++) {
        var c = tk[t].replace(STRIP_PUNCT, '');
        if (!c) continue;
        if (resolveSys(c) === gi) continue;
        if (COUNT_RE.test(c) && resolveSys(c) < 0) continue;
        extra = true;
        break;
      }
      if (!extra) { sysIdx = gi; sysSegPos = i; break; }
    }
    if (sysIdx < 0) return null;
    var globalNv = false, globalCount = '';
    var ids = [];
    for (var j = 0; j < segs.length; j++) {
      var seg = segs[j];
      if (j === sysSegPos) {
        var st = seg.split(/\s+/);
        for (var s1 = 0; s1 < st.length; s1++) {
          var sc = st[s1].replace(STRIP_PUNCT, '');
          var cm = sc.match(COUNT_RE);
          if (cm && resolveSys(sc) < 0 && !globalCount) globalCount = cm[1] + (cm[2] || '');
        }
        continue;
      }
      var ws = seg.split(/\s+/), kept = [];
      for (var w = 0; w < ws.length; w++) {
        if (INTEL_CMD_NV.indexOf(ws[w].toLowerCase()) >= 0) { globalNv = true; continue; }
        kept.push(ws[w]);
      }
      var cleanSeg = kept.join(' ').trim();
      if (!cleanSeg) continue;
      var cm2 = cleanSeg.match(COUNT_RE);
      if (cm2 && resolveSys(cleanSeg) < 0) {
        if (!globalCount) globalCount = cm2[1] + (cm2[2] || '');
        continue;
      }
      ids.push(cleanSeg);
    }
    if (ids.length < 2) return null;
    var sysName = sysInfo[sysIdx].name;
    var out = [];
    for (var k = 0; k < ids.length; k++) {
      var p = parseIntelPayload(sysName + '* ' + ids[k] + (globalNv ? ' nv' : ''));
      if (!p || p.kind !== 'intel' || !p.pilot || p.pilot === '—') continue;
      p.sysIdx = sysIdx;
      if (globalNv) { p.nv = true; p.ship = '未探明'; }
      if (!p.count && globalCount) p.count = globalCount;
      out.push(p);
    }
    return out.length >= 2 ? out : null;
  }

  function extractIntelTokens(rawContent) {
    var s = String(rawContent == null ? '' : rawContent).replace(/<[^>]+>/g, ' ').replace(/[\/／|｜]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    var rawTokens = s.split(' ').filter(function (v) { return v.replace(/[*＊★☆]/g, '') !== ''; });
    var tokens = rawTokens.map(function (v) { return v.replace(/[*＊★☆]/g, ''); });
    return { text: s, rawTokens: rawTokens, tokens: tokens };
  }
  // 只发了一个星系名（如 "39P-1J*"）的消息：记录为该发言人的最近星系，供后续分开发送的敌对 ID 关联。
  function parseGalaxyOnly(rawContent) {
    var p = extractIntelTokens(rawContent);
    if (!p) return -1;
    var found = -1;
    for (var i = 0; i < p.tokens.length; i++) {
      var clean = p.tokens[i].replace(STRIP_PUNCT, '');
      if (!clean) continue;
      if (COUNT_RE.test(clean) && resolveSys(clean) < 0) continue;
      var idx = resolveSys(clean);
      if (idx < 0) return -1;
      if (found >= 0 && found !== idx) return -1;
      found = idx;
    }
    return found;
  }
  // 星系是否有明确标记（* / ＊ / ★ / ☆）或数字、连字符特征；没有的话可能只是玩家 ID 里碰巧同名的词。
  function galaxyTokenIsStrong(rawContent, sysIdx) {
    var p = extractIntelTokens(rawContent);
    if (!p) return false;
    for (var i = 0; i < p.tokens.length; i++) {
      var clean = p.tokens[i].replace(STRIP_PUNCT, '');
      if (!clean || resolveSys(clean) !== sysIdx) continue;
      if (/[*＊★☆]/.test(p.rawTokens[i]) || /[0-9-]/.test(clean)) return true;
    }
    return false;
  }
  function setGalaxyCtx(meta, idx) {
    if (idx == null || idx < 0 || !sysInfo[idx] || !meta || !meta.speaker) return;
    var sk = speakerCtxKey(meta);
    S.lastGalaxyByCtx.set(sk, { idx: idx, ts: Date.now() });
    if (S.lastGalaxyByCtx.size > 300) {
      var first = S.lastGalaxyByCtx.keys().next().value;
      if (first != null) S.lastGalaxyByCtx.delete(first);
    }
  }
  function getGalaxyCtx(meta) {
    if (!meta || !meta.speaker) return null;
    var sk = speakerCtxKey(meta);
    var e = S.lastGalaxyByCtx.get(sk);
    if (!e) return null;
    if (Date.now() - e.ts > GALAXY_CTX_TTL) {
      S.lastGalaxyByCtx.delete(sk);
      return null;
    }
    return e;
  }
  function ctxOf(meta) { return String((meta && (meta.ctxKey || meta.file)) || 'default'); }
  function speakerCtxKey(meta) { return ctxOf(meta) + '\u0001' + String((meta && meta.speaker) || ''); }

  function intelKey(sysIdx, pilot) {
    return String(sysIdx) + '\u0001' + pilotKey(pilot || '');
  }

  function applyIntelPayload(p, raw, meta) {
    if (!p) return false;
    meta = meta || {};
    var sysIdx = p.sysIdx;
    if (sysIdx == null) {
      // 带玩家 ID 但没有星系的 clr：优先按当前目标里的玩家 ID 反查所在星系。
      if (p.kind === 'clr' && p.pilot) {
        var pk = pilotKey(p.pilot), hit = null;
        S.activeIntel.forEach(function (e) {
          if (hit == null && e && pilotKey(e.pilot) === pk) hit = e.sysIdx;
        });
        if (hit != null) sysIdx = hit;
      }
      if (sysIdx == null) {
        // 无星系的后续消息 / 单独 clr：先找同一发言人，再找同一频道，最后才回退到全局。
        var sk = speakerCtxKey(meta), fk = ctxOf(meta);
        var activeSysList = [];
        var activeSysSet = new Set();
        S.activeIntel.forEach(function (e) {
          if (e && e.sysIdx != null && !activeSysSet.has(e.sysIdx)) { activeSysSet.add(e.sysIdx); activeSysList.push(e.sysIdx); }
        });
        if (meta.speaker && S.lastIntelByCtx.has(sk)) sysIdx = S.lastIntelByCtx.get(sk);
        else if (S.lastIntelByFile.has(fk)) sysIdx = S.lastIntelByFile.get(fk);
        else if (S.lastIntelSys != null && (activeSysList.length <= 1 || activeSysSet.has(S.lastIntelSys))) sysIdx = S.lastIntelSys;
        else if (activeSysList.length === 1) sysIdx = activeSysList[0];
      }
      if (sysIdx == null) return false;
    }
    if (p.kind === 'clr') {
      clearIntel(sysIdx, raw, meta, p.pilot || '', p.count || '');
      return true;
    }
    return addIntel(sysIdx, { pilot: p.pilot, ship: p.ship, nv: !!p.nv, count: p.count || '', speaker: meta.speaker || '' }, meta);
  }

  function ingestIntelMessage(raw, meta) {
    var line = splitIntelLine(raw);
    if (!line.content || isIgnoredChannelNotice(line.speaker, line.content)) return false;
    return applyIntelPayload(parseIntelPayload(line.content), raw, meta || {});
  }

  function looksLikeIntelFragment(text) {
    var s = String(text || '').replace(/[*＊★☆]/g, ' ').trim();
    if (!s) return false;
    var parts = s.split(/\s+/);
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i], low = t.toLowerCase();
      if (/^[xX×]?\d{1,3}\+?(?:人)?$/.test(t)) return true;
      if (INTEL_CMD_NV.indexOf(low) >= 0 || INTEL_CMD_CLR.indexOf(low) >= 0) return true;
      if (/级$/.test(t) || SHIP_NAME_SET.has(low)) return true;
    }
    return false;
  }

  function sameIntelPayload(a, b) {
    if (!a || !b) return false;
    return a.kind === b.kind && a.sysIdx === b.sysIdx && (a.pilot || '') === (b.pilot || '') &&
      (a.ship || '') === (b.ship || '') && !!a.nv === !!b.nv && (a.count || '') === (b.count || '');
  }

  function pendingSet(key, val) {
    S.pending.set(key, val);
    if (S.pending.size > 300) {
      var first = S.pending.keys().next().value;
      if (first != null) S.pending.delete(first);
    }
  }

  function ingestIntelLine(raw, meta) {
    meta = meta || {};
    var line = splitIntelLine(raw);
    var content = line.content;
    if (!content || isIgnoredChannelNotice(line.speaker, content)) return false;
    var speaker = line.speaker || '';
    meta.speaker = speaker;
    var key = String(meta.ctxKey || meta.file || 'default') + '\u0001' + speaker;
    var multi = parseIntelMulti(content);
    if (multi) {
      S.pending.delete(key);
      var multiMeta = Object.assign({}, meta, { deferAlert: true, batchId: 'b' + (++S.intelSeq) });
      var entries = [];
      for (var mi = 0; mi < multi.length; mi++) {
        var added = applyIntelPayload(multi[mi], raw, multiMeta);
        if (added && added.sysIdx != null) entries.push(added);
      }
      if (entries.length) {
        var inRange = entries.filter(function (x) { return x.inRange; });
        if (inRange.length) {
          wakeRings();
          triggerAlert(inRange);
          if (S.settings.autoFollow) locateSystem(inRange[0].sysName);
        }
        return true;
      }
      return false;
    }
    var prevGalaxyCtx = getGalaxyCtx(meta);
    var galaxyOnlyIdx = parseGalaxyOnly(content);
    if (galaxyOnlyIdx >= 0 && (galaxyTokenIsStrong(content, galaxyOnlyIdx) || !prevGalaxyCtx || prevGalaxyCtx.idx === galaxyOnlyIdx)) {
      setGalaxyCtx(meta, galaxyOnlyIdx);
    }
    var p0 = parseIntelPayload(content);
    if (p0) {
      var gctx = getGalaxyCtx(meta);
      if (gctx) {
        var needCombine = false;
        if (p0.sysIdx == null) needCombine = true;
        else if (p0.kind !== 'clr' && !galaxyTokenIsStrong(content, p0.sysIdx)) needCombine = true;
        if (needCombine) {
          var pc = parseIntelPayload(sysInfo[gctx.idx].name + '* ' + content);
          if (pc && pc.sysIdx === gctx.idx) p0 = pc;
        }
      }
      var ok = applyIntelPayload(p0, raw, meta);
      if (ok) {
        if (p0.kind === 'intel' && (p0.nv || (p0.ship === '未探明' && !p0.count))) {
          pendingSet(key, { anchor: content, anchorPayload: p0, items: [] });
        } else {
          S.pending.delete(key);
        }
      }
      return ok;
    }
    var st = S.pending.get(key) || { anchor: '', anchorPayload: null, items: [] };
    if (st.anchor) {
      if (!looksLikeIntelFragment(content)) return false;
      st.items.push(content);
      if (st.items.length > 3) st.items = st.items.slice(-3);
      var combined = st.anchor + ' ' + st.items.join(' ');
      var p = parseIntelPayload(combined);
      if (p) {
        if (p.kind === 'clr' || !sameIntelPayload(p, st.anchorPayload)) {
          var ok2 = applyIntelPayload(p, raw, meta);
          if (ok2) {
            if (p.kind === 'clr') S.pending.delete(key);
            else pendingSet(key, { anchor: combined, anchorPayload: p, items: [] });
            return true;
          }
        } else {
          pendingSet(key, { anchor: st.anchor, anchorPayload: st.anchorPayload, items: [] });
        }
      } else {
        pendingSet(key, st);
      }
      return false;
    }
    st.items.push(content);
    if (st.items.length > 3) st.items = st.items.slice(-3);
    // 多条消息拼接：优先采用带星系标记 / 命中最近发言星系 / 更完整的组合，避免把玩家 ID 里的 Cat 当成星系。
    var gctx2 = getGalaxyCtx(meta);
    var bestPk = null, bestComb = '', bestScore = -1;
    for (var k = 2; k <= st.items.length; k++) {
      var comb = st.items.slice(-k).join(' ');
      var pk = parseIntelPayload(comb);
      if (!pk) continue;
      var cs = 4 - k;
      if (pk.sysIdx != null) {
        if (galaxyTokenIsStrong(comb, pk.sysIdx)) cs += 10;
        if (gctx2 && pk.sysIdx === gctx2.idx) cs += 5;
      }
      if (cs > bestScore) { bestScore = cs; bestPk = pk; bestComb = comb; }
    }
    if (bestPk) {
      var ok3 = applyIntelPayload(bestPk, raw, meta);
      if (ok3) {
        if (bestPk.kind === 'intel') pendingSet(key, { anchor: bestComb, anchorPayload: bestPk, items: [] });
        else S.pending.delete(key);
        return true;
      }
    }
    pendingSet(key, st);
    return false;
  }

  /* ============================================================
   * 目标状态 / 播报
   * ============================================================ */
  function pushFeed(e) {
    S.feed.unshift(e);
    if (S.feed.length > 80) S.feed.length = 80;
  }

  function recomputeIntelRanges() {
    var anyActiveRing = false;
    S.activeIntel.forEach(function (entry) {
      var nw = nearestWatchFor(entry.sysIdx);
      entry.dist = nw ? nw.dist : null;
      entry.watchName = nw ? nw.watchName : '';
      entry.inRange = !!nw;
      if (entry.inRange) anyActiveRing = true;
    });
    S.leaveRings.forEach(function (r, idx) {
      if (!nearestWatchFor(idx)) S.leaveRings.delete(idx);
    });
    if (anyActiveRing || S.watchSystems.length || S.leaveRings.size) wakeRings();
    scheduleUI();
  }

  function armIntelExpiry(entry, key) {
    clearTimeout(entry._timer);
    var remain = Math.max(0, (entry.until || Date.now()) - Date.now());
    entry._timer = setTimeout(function () {
      if (S.activeIntel.get(key) !== entry) return;
      S.activeIntel.delete(key);
      scheduleUI();
      if (hasMapRings()) wakeRings();
    }, remain + 40);
  }

  function addIntel(sysIdx, info, meta) {
    meta = meta || {};
    var s = sysInfo[sysIdx];
    if (!s) return;
    var pilot = info.pilot || '—';
    var key = intelKey(sysIdx, pilot);
    var old = S.activeIntel.get(key);
    if (old) clearTimeout(old._timer);
    var nowTs = Date.now();
    var ttl = clamp(S.settings.redSec, 30, 300) * 1000;
    var nw = nearestWatchFor(sysIdx);
    var entry = {
      id: ++S.intelSeq,
      key: key,
      type: 'intel',
      sysIdx: sysIdx,
      sysName: s.name,
      pilot: pilot,
      ship: info.ship || '未探明',
      nv: !!info.nv,
      count: info.count || '',
      groupId: meta.batchId || '',
      ts: nowTs,
      until: nowTs + ttl,
      source: meta.source || 'chatlog',
      file: meta.file || '',
      dist: nw ? nw.dist : null,
      watchName: nw ? nw.watchName : '',
      inRange: !!nw
    };
    S.activeIntel.set(key, entry);
    armIntelExpiry(entry, key);
    S.leaveRings.delete(sysIdx);
    S.lastIntelSys = sysIdx;
    S.lastIntelByFile.set(ctxOf(meta), sysIdx);
    if (meta.speaker) S.lastIntelByCtx.set(speakerCtxKey(meta), sysIdx);
    setGalaxyCtx(meta, sysIdx);
    pushFeed(entry);
    if (entry.inRange) {
      wakeRings();
      if (!meta.deferAlert) {
        triggerAlert(entry);
        if (S.settings.autoFollow) locateSystem(entry.sysName);
      }
    }
    scheduleUI();
    return entry;
  }

  function clearIntel(sysIdx, raw, meta, pilot, count) {
    meta = meta || {};
    var s = sysInfo[sysIdx];
    if (!s) return;
    var all = [];
    S.activeIntel.forEach(function (e, k) {
      if (e && e.sysIdx === sysIdx) all.push({ key: k, entry: e });
    });
    var targets = all;
    var pkey = pilot ? pilotKey(pilot) : '';
    if (pkey) {
      var matched = all.filter(function (x) { return pilotKey(x.entry.pilot) === pkey; });
      if (matched.length) targets = matched;
    }
    targets.forEach(function (x) {
      clearTimeout(x.entry._timer);
      S.activeIntel.delete(x.key);
    });
    var prev = targets.length ? targets[targets.length - 1].entry : null;
    var nw = nearestWatchFor(sysIdx);
    var range = nw || (prev && prev.inRange ? { dist: prev.dist, watchName: prev.watchName } : null);
    S.leaveRings.delete(sysIdx);
    S.lastIntelSys = sysIdx;
    S.lastIntelByFile.set(ctxOf(meta), sysIdx);
    if (meta.speaker) S.lastIntelByCtx.set(speakerCtxKey(meta), sysIdx);
    setGalaxyCtx(meta, sysIdx);
    var entry = {
      id: ++S.intelSeq,
      type: 'clr',
      cleared: true,
      sysIdx: sysIdx,
      sysName: s.name,
      pilot: pilot || (targets.length === 1 && prev ? prev.pilot : ''),
      ship: '',
      count: count || '',
      nv: false,
      ts: Date.now(),
      source: meta.source || 'chatlog',
      file: meta.file || '',
      dist: range ? range.dist : null,
      watchName: range ? range.watchName : '',
      inRange: !!range
    };
    pushFeed(entry);
    if (entry.inRange) {
      S.leaveRings.set(sysIdx, { until: Date.now() + clamp(S.settings.yellowSec, 30, 300) * 1000, ts: Date.now() });
      wakeRings();
      triggerAlert(entry);
    }
    scheduleUI();
  }

  function rangeBadgeText(e) {
    if (!e.inRange) return '范围外';
    if (e.dist === 0) return '预警星系';
    return '距 ' + e.watchName + ' ' + e.dist + ' 跳';
  }

  function bannerText(e, sev) {
    var list = Array.isArray(e) ? e : [e];
    var first = list[0] || {};
    var isLeave = sev === 'leave';
    var rangeTxt = first.inRange ? (first.dist === 0 ? '预警星系' : '距 ' + first.watchName + ' ' + first.dist + ' 跳') : '范围外';
    var counts = [];
    var ships = [];
    list.forEach(function (x) {
      if (x.count && counts.indexOf(x.count) < 0) counts.push(x.count);
      if (!x.nv && x.ship && ships.indexOf(x.ship) < 0) ships.push(x.ship);
    });
    var allNv = list.length > 0 && list.every(function (x) { return !!x.nv; });
    var countTxt = counts.length ? counts.join(' / ') : '';
    var title = '<span class="ca-b-sys">' + esc(first.sysName) + '</span><span class="ca-b-dist">' + esc(rangeTxt) + '</span>' +
      (countTxt && !isLeave ? '<span class="ca-b-cnt">' + esc(countTxt) + ' 人</span>' : '');
    var ids = list.filter(function (x) { return x.pilot; }).map(function (x) { return pilotLinkHTML(x.pilot); });
    var idRow = ids.length
      ? '<div class="ca-b-row"><span class="ca-b-label">敌对 ID：</span><div class="ca-banner-ids">' + ids.join('<span class="ca-b-sep"> · </span>') + '</div></div>'
      : '';
    var meta = [];
    if (isLeave) {
      if (countTxt) meta.push('人数 ' + countTxt);
      meta.push('已离开');
    } else {
      if (allNv) meta.push('未探明');
      else if (ships.length) meta.push(ships.join(' / '));
      if (countTxt) meta.push('人数 ' + countTxt);
    }
    meta.push(fmtClock(new Date(first.ts)));
    var sub = idRow + '<div class="ca-banner-meta">' + meta.map(esc).join(' · ') + '</div>';
    if (isLeave) {
      return { kicker: '目标离开 · 黄色预警', title: title, sub: sub };
    }
    return {
      kicker: allNv ? '未探明目标 · 橙色预警' : '敌对活动 · 红色预警',
      title: title,
      sub: sub
    };
  }

  function triggerAlert(e) {
    var banner = $('caBanner');
    if (!banner) return;
    var list = Array.isArray(e) ? e : [e];
    if (!list.length) return;
    var first = list[0];
    var isLeave = !!(first.cleared || first.type === 'clr');
    var anyDanger = list.some(function (x) { return !x.nv && !x.cleared && x.type !== 'clr'; });
    var sev = isLeave ? 'leave' : (anyDanger ? 'danger' : 'warn');
    var sec = clamp(isLeave ? S.settings.yellowSec : S.settings.redSec, 30, 300);
    var info = bannerText(list, sev);
    var k = $('caBannerKicker'), t = $('caBannerTitle'), sub = $('caBannerSub'), bar = $('caBannerBar');
    if (k) k.textContent = info.kicker;
    if (t) t.innerHTML = info.title;
    if (sub) sub.innerHTML = info.sub;

    banner.className = 'ca-banner ' + sev;
    banner.dataset.kind = sev;
    banner.hidden = false;
    banner.style.setProperty('--ca-dur', sec + 's');
    if (bar) {
      bar.style.animation = 'none';
      void bar.offsetWidth;
      bar.style.animation = 'ca-countdown ' + sec + 's linear forwards';
    }
    void banner.offsetWidth;
    banner.classList.add('show');
    S.bannerSys = first.sysName;

    clearTimeout(S.bannerTimer);
    S.bannerTimer = setTimeout(hideBanner, sec * 1000);
    beep(sev);
    if (list.length > 1 && !isLeave) {
      var merged = Object.assign({}, first, {
        pilot: list.map(function (x) { return x.pilot; }).join(', '),
        ship: list.every(function (x) { return x.nv; }) ? '未探明' : (list[0].ship || '未探明'),
        count: list[0].count || ''
      });
      showNotify(merged, sev);
    } else {
      showNotify(first, sev);
    }
  }

  function hideBanner() {
    clearTimeout(S.bannerTimer);
    S.bannerTimer = null;
    var b = $('caBanner');
    if (!b) return;
    b.classList.remove('show');
    clearTimeout(S.bannerHideTimer);
    S.bannerHideTimer = setTimeout(function () {
      if (b && !b.classList.contains('show')) b.hidden = true;
    }, 260);
  }

  /* ============================================================
   * 地图圈：预警星系绿色高亮圈，跳数内目标红圈，跳数外目标黄圈，
   * clr 离开黄圈（持续 yellowSec）
   * ============================================================ */
  var ringCanvas = null;
  var ringCtx = null;
  var ringRaf = 0;
  var RING_GREEN = '43, 255, 138';
  var RING_RED = '255, 77, 90';
  var RING_YELLOW = '255, 213, 74';

  function ensureRingCanvas() {
    if (ringCanvas && ringCanvas.parentNode) return ringCanvas;
    var map = $('map');
    if (!map || !map.parentNode) return null;
    ringCanvas = $('caRings');
    if (!ringCanvas) {
      ringCanvas = document.createElement('canvas');
      ringCanvas.id = 'caRings';
      ringCanvas.className = 'ca-rings';
      ringCanvas.setAttribute('aria-hidden', 'true');
      map.parentNode.insertBefore(ringCanvas, map.nextSibling);
    }
    ringCtx = ringCanvas.getContext('2d');
    return ringCanvas;
  }

  function hasMapRings() {
    if (S.watchSystems.length) return true;
    if (S.leaveRings.size) return true;
    var any = false;
    S.activeIntel.forEach(function (e) { if (e && e.inRange) any = true; });
    return any;
  }

  function wakeRings() {
    ensureRingCanvas();
    if (!ringCanvas || ringRaf) return;
    ringRaf = requestAnimationFrame(ringTick);
  }

  function drawWatchRing(ctx, sx, sy, r) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(' + RING_GREEN + ',0.24)';
    ctx.lineWidth = 4.2;
    ctx.shadowColor = 'rgba(' + RING_GREEN + ',0.75)';
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(' + RING_GREEN + ',0.95)';
    ctx.lineWidth = 1.8;
    ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.restore();
  }

  function drawRingShape(ctx, sx, sy, color, base, phase, alphaMul) {
    var pulse = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2); // 0 → 1 → 0 呼吸
    var r1 = base + pulse * Math.max(6, base * 0.55);
    var a1 = (0.95 - pulse * 0.5) * alphaMul;
    ctx.save();
    ctx.beginPath();
    ctx.arc(sx, sy, r1, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(' + color + ',' + a1.toFixed(3) + ')';
    ctx.lineWidth = 2.3;
    ctx.shadowColor = 'rgba(' + color + ',0.95)';
    ctx.shadowBlur = 10 + pulse * 8;
    ctx.stroke();
    var r2 = Math.max(4, base * 0.5) + pulse * base * 0.14;
    var a2 = (0.34 + 0.3 * (1 - pulse)) * alphaMul;
    ctx.beginPath();
    ctx.arc(sx, sy, r2, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(' + color + ',' + a2.toFixed(3) + ')';
    ctx.lineWidth = 1.2;
    ctx.shadowBlur = 5;
    ctx.stroke();
    ctx.restore();
  }

  // 上一帧已经由地图绘制同步过的视图；只有视图未变化时，独立呼吸动画才自行绘制
  var ringMapView = null;
  var ringPainted = false;
  var ringExpirySwept = 0;

  function ringView() {
    var view = window.WCMapView && window.WCMapView.get ? window.WCMapView.get() : null;
    if (!view || !(view.w > 2) || !(view.h > 2) || !isFinite(view.k) || view.k <= 0) return null;
    return view;
  }

  function sameRingView(a, b) {
    return !!a && !!b && a.k === b.k && a.ox === b.ox && a.oy === b.oy && a.w === b.w && a.h === b.h;
  }

  function clearRingsCanvas() {
    ensureRingCanvas();
    if (ringCanvas && ringCtx) {
      ringCtx.setTransform(1, 0, 0, 1, 0, 0);
      ringCtx.clearRect(0, 0, ringCanvas.width, ringCanvas.height);
    }
    ringPainted = false;
  }

  function ringTick() {
    ringRaf = 0;
    if (!hasMapRings()) {
      if (ringPainted) clearRingsCanvas();
      return;
    }
    var now = Date.now();
    if (!ringExpirySwept || now - ringExpirySwept > 500) {
      ringExpirySwept = now;
      var intelExpired = false;
      S.activeIntel.forEach(function (e, idx) {
        if (!e || (e.until && e.until <= now)) { clearTimeout(e && e._timer); S.activeIntel.delete(idx); intelExpired = true; }
      });
      if (intelExpired) scheduleUI();
      S.leaveRings.forEach(function (r, idx) {
        if (!r || r.until <= now) S.leaveRings.delete(idx);
      });
    }
    var view = ringView();
    if (!view) {
      if (hasMapRings()) ringRaf = requestAnimationFrame(ringTick);
      return;
    }
    // 地图拖动/缩放时 bt 会先变化、地图下一帧才重绘：
    // 此时若抢先按新视图画圈，圈会跑在地图前面或落后一拍；改为等地图帧完成后由 WCMapFrame 同步绘制。
    var synced = ringMapView;
    if (synced && !sameRingView(view, synced)) {
      ringRaf = requestAnimationFrame(ringTick);
      return;
    }
    paintRings(view, now, (window.performance && performance.now) ? performance.now() : now);
    if (hasMapRings()) ringRaf = requestAnimationFrame(ringTick);
  }

  function paintRings(view, now, perf) {
    ensureRingCanvas();
    if (!ringCanvas || !ringCtx) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var W = Math.round(view.w), H = Math.round(view.h);
    var bw = Math.max(1, Math.round(W * dpr)), bh = Math.max(1, Math.round(H * dpr));
    if (ringCanvas.width !== bw || ringCanvas.height !== bh) {
      ringCanvas.width = bw;
      ringCanvas.height = bh;
    }
    var ctx = ringCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var base = clamp(10 + view.k * 1.8, 11, 28);
    var sec = perf / 1000;
    var watchR = clamp(8 + view.k * 1.15, 9, 19);
    // 先画预警星系的绿色高亮圈（红/黄预警圈在其上叠加）
    S.watchSystems.forEach(function (idx) {
      var info = sysInfo[idx];
      if (!info) return;
      var sx = info.x * view.k + view.ox, sy = info.y * view.k + view.oy;
      if (sx < -80 || sy < -80 || sx > W + 80 || sy > H + 80) return;
      drawWatchRing(ctx, sx, sy, watchR);
    });
    var drawn = new Set();
    S.activeIntel.forEach(function (e) {
      if (!e) return;
      // 未设置预警星系时不存在“跳数外”概念，不画黄圈
      if (!e.inRange && !S.watchSystems.length) return;
      var sysIdx = e.sysIdx;
      var info = sysInfo[sysIdx];
      if (!info) return;
      var sx = info.x * view.k + view.ox, sy = info.y * view.k + view.oy;
      if (sx < -80 || sy < -80 || sx > W + 80 || sy > H + 80) return;
      drawn.add(sysIdx);
      var phase = (sec / 1.6 + (sysIdx % 7) * 0.11) % 1;
      drawRingShape(ctx, sx, sy, e.inRange ? RING_RED : RING_YELLOW, base, phase, 1);
    });
    S.leaveRings.forEach(function (r, idx) {
      if (drawn.has(idx)) return;
      var info = sysInfo[idx];
      if (!info) return;
      var remain = r.until - now;
      if (remain <= 0) return;
      var sx = info.x * view.k + view.ox, sy = info.y * view.k + view.oy;
      if (sx < -80 || sy < -80 || sx > W + 80 || sy > H + 80) return;
      var phase = (sec / 1.6 + (idx % 7) * 0.11) % 1;
      var fade = Math.min(1, remain / 800);
      drawRingShape(ctx, sx, sy, RING_YELLOW, base, phase, fade);
    });
    ringMapView = { k: view.k, ox: view.ox, oy: view.oy, w: view.w, h: view.h };
    ringPainted = true;
  }

  // 地图每完成一帧绘制后立刻调用：用同一视图同步重画预警圈，拖动/缩放时不再滞后
  window.WCMapFrame = function () {
    var view = ringView();
    if (!view) return;
    if (!hasMapRings()) {
      if (ringPainted) clearRingsCanvas();
      ringMapView = null;
      return;
    }
    var now = Date.now();
    paintRings(view, now, (window.performance && performance.now) ? performance.now() : now);
    if (!ringRaf) ringRaf = requestAnimationFrame(ringTick);
  };

  /* ============================================================
   * 提示音 / 浏览器通知
   * ============================================================ */
  var audioCtx = null;
  function ensureAudio() {
    if (!audioCtx) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { audioCtx = null; }
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      try { audioCtx.resume().catch(function () {}); } catch (e) {}
    }
    return audioCtx;
  }
  var BEEP_REPEAT = 3;
  function beep(sev) {
    if (!S.settings.sound) return;
    var ac = ensureAudio();
    if (!ac) return;
    try {
      var now = ac.currentTime;
      var seq = sev === 'leave' ? [560, 440] : (sev === 'warn' ? [640, 520] : [940, 760, 940]);
      var noteGap = 0.15;
      var roundGap = 0.26;
      var roundDur = (seq.length - 1) * noteGap + 0.16 + roundGap;
      for (var r = 0; r < BEEP_REPEAT; r++) {
        var base = now + r * roundDur;
        seq.forEach(function (f, i) {
          var o = ac.createOscillator(), g = ac.createGain();
          o.type = 'triangle';
          o.frequency.value = f;
          var t0 = base + i * noteGap;
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.16, t0 + 0.012);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
          o.connect(g);
          g.connect(ac.destination);
          o.start(t0);
          o.stop(t0 + 0.16);
        });
      }
    } catch (e) {}
  }
  function showNotify(e, sev) {
    if (!S.settings.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      var isLeave = sev === 'leave';
      var distTxt = e.dist === 0 ? '位于预警星系' : (e.inRange ? ('距 ' + e.watchName + ' ' + e.dist + ' 跳内') : '范围外');
      var title = isLeave
        ? ('频道预警 · 目标离开 · ' + e.sysName)
        : (e.nv ? ('频道预警 · 未探明 · ' + e.sysName) : ('频道预警 · ' + e.sysName));
      var body = isLeave
        ? ((e.pilot || '敌对目标') + (e.count ? ' · 人数 ' + e.count : '') + ' · 已离开 · ' + distTxt)
        : (e.pilot + ' · ' + e.ship + (e.count ? ' · 人数 ' + e.count : '') + ' · ' + distTxt);
      var n = new Notification(title, { body: body, tag: 'eve-chat-' + e.sysIdx });
      n.onclick = function () {
        try { window.focus(); locateSystem(e.sysName); } catch (err) {}
        try { n.close(); } catch (err) {}
      };
    } catch (err) {}
  }

  /* ============================================================
   * 本地 EVE Chatlogs（File System Access API + IndexedDB）
   * ============================================================ */
  function idbOpen() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('no indexedDB')); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  async function idbSet(key, val) {
    var db = await idbOpen();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
  }
  async function idbGet(key) {
    var db = await idbOpen();
    return new Promise(function (resolve, reject) {
      var req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function detectUtf16(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return true;
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return false;
    var n = Math.min(bytes.length, 400) & ~1;
    if (n < 8) return false;
    var zEven = 0, zOdd = 0;
    for (var i = 0; i < n; i += 2) {
      if (bytes[i] === 0) zEven++;
      if (bytes[i + 1] === 0) zOdd++;
    }
    return zOdd > zEven && zOdd > n / 10;
  }
  function decodeChatBuffer(buf, utf16) {
    try { return new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(buf).replace(/^\uFEFF/, ''); }
    catch (e) { return ''; }
  }

  function channelFromFileName(name) {
    var base = String(name || '').replace(/\.?txt$/i, '').trim();
    var i = base.indexOf('_');
    if (i > 0) return base.slice(0, i).trim();
    return base;
  }
  function channelWatched(fileName) {
    return S.watchChannels.indexOf(channelFromFileName(fileName)) >= 0;
  }
  // 同频道可能存在多份日志（多个角色/多次会话）：只读取当前最活跃的一份。
  // 已锁定的文件只要仍与最新活跃文件同步更新，就保持不变，避免两个角色的日志来回抖动。
  var FILE_SWITCH_SETTLE_MS = 3000;
  var ACTIVE_FILE_FRESH_MS = 3000;
  function fileCharId(name) {
    var base = String(name || '').replace(/\.?txt$/i, '').trim();
    var i = base.lastIndexOf('_');
    return i > 0 ? base.slice(i + 1).trim() : '';
  }
  function pickLatestPerChannel(files) {
    var groups = new Map();
    Array.from(files || []).forEach(function (info) {
      if (!info || !info.name) return;
      var ch = channelFromFileName(info.name);
      var arr = groups.get(ch);
      if (!arr) { arr = []; groups.set(ch, arr); }
      arr.push(info);
    });
    var best = new Map();
    groups.forEach(function (arr, ch) {
      var newest = arr[0];
      for (var i = 1; i < arr.length; i++) {
        var x = arr[i];
        if (!x || !newest) continue;
        if (x.lastModified > newest.lastModified ||
            (x.lastModified === newest.lastModified && String(x.name) > String(newest.name))) newest = x;
      }
      var lockedName = S.chat.activeFileByChannel && S.chat.activeFileByChannel.get(ch);
      var locked = null;
      if (lockedName) {
        for (var j = 0; j < arr.length; j++) if (arr[j].name === lockedName) { locked = arr[j]; break; }
      }
      var nowMs = Date.now();
      if (locked && newest && locked.name !== newest.name &&
          (nowMs - locked.lastModified) <= ACTIVE_FILE_FRESH_MS &&
          (newest.lastModified - locked.lastModified) <= FILE_SWITCH_SETTLE_MS) {
        best.set(ch, locked);
      } else {
        best.set(ch, newest);
      }
    });
    return Array.from(best.values()).filter(Boolean);
  }
  function clearOffsetsForChannel(ch) {
    Array.from(S.chat.offsets.keys()).forEach(function (name) {
      if (channelFromFileName(name) === ch) S.chat.offsets.delete(name);
    });
    Array.from(S.chat.encodings.keys()).forEach(function (name) {
      if (channelFromFileName(name) === ch) S.chat.encodings.delete(name);
    });
  }
  function requestScan() {
    var ch = S.chat;
    if (starPaused()) return;
    if (!ch.connected || !ch.handle) return;
    if (ch.scanning) {
      clearTimeout(ch.rescanTimer);
      ch.rescanTimer = setTimeout(requestScan, 250);
      return;
    }
    scanChatlogs();
  }
  function toggleWatchChannel(ch) {
    if (!ch) return;
    var i = S.watchChannels.indexOf(ch);
    if (i >= 0) {
      S.watchChannels.splice(i, 1);
      S.chat.sinceByChannel.delete(ch);
    } else {
      S.watchChannels.push(ch);
      // 重新开启该频道预警：只预警此刻之后的新消息，不补播历史
      S.chat.sinceByChannel.set(ch, Date.now());
    }
    clearOffsetsForChannel(ch);
    savePrefs();
    scheduleUI();
    requestScan();
  }
  function setAllWatchChannels(all) {
    if (all) {
      var names = [];
      S.chat.channelMap.forEach(function (_, ch) { if (names.indexOf(ch) < 0) names.push(ch); });
      S.watchChannels.forEach(function (ch) { if (names.indexOf(ch) < 0) names.push(ch); });
      S.watchChannels = names;
    } else {
      S.watchChannels = [];
    }
    S.chat.connectedAt = Date.now();
    S.chat.sinceByChannel.clear();
    S.chat.activeFileByChannel.clear();
    S.chat.offsets.clear();
    S.chat.encodings.clear();
    savePrefs();
    scheduleUI();
    requestScan();
  }

  function chatStatusHTML() {
    if (S.chat.error) return '读取异常：' + esc(S.chat.error);
    if (S.chat.connected) {
      var wc = S.watchChannels.length;
      if (!wc) return '已连接 <b>' + esc(S.chat.name || 'Chatlogs') + '</b>，但尚未选择预警频道 — 请在下方勾选（可多选）。';
      var activeLogs = pickLatestPerChannel(S.chat.files.values())
        .filter(function (f) { return channelWatched(f.name); }).length;
      return '已连接 <b>' + esc(S.chat.name || 'Chatlogs') + '</b> · 预警频道 ' + wc + ' 个 · 当前日志 ' + activeLogs + ' 个 · 最近扫描 ' +
        (S.chat.lastScan ? fmtClock(new Date(S.chat.lastScan)) : '—');
    }
    if (S.chat.needsPermission) {
      return '已记住上次的文件夹 <b>' + esc(S.chat.name || 'Chatlogs') + '</b>，点击「恢复上次连接」重新授权读取。';
    }
    return '选择 EVE 的 <b>Chatlogs</b> 文件夹（…\\Documents\\EVE\\logs\\Chatlogs）。纯本地解析，不上传；首次授权后浏览器会自动记住。';
  }

  async function connectChatlogs() {
    if (!window.showDirectoryPicker) {
      flashMsg('caChatMsg', '当前浏览器不支持本地文件夹授权，请使用 Chrome / Edge 桌面版。', 'err', 5200);
      return;
    }
    try {
      var h = await window.showDirectoryPicker({ id: 'eve-chatlogs', mode: 'read' });
      await idbSet('chatlogs', h).catch(function () {});
      attachNewHandle(h, true);
      flashMsg('caChatMsg', '已连接 Chatlogs · 正在读取最近日志', 'ok', 2600);
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      flashMsg('caChatMsg', '连接文件夹失败：' + ((e && e.message) || e), 'err', 5200);
    }
  }

  function attachNewHandle(h, picked) {
    var name = (h && h.name) || 'Chatlogs';
    var changedFolder = picked && S.folderName && S.folderName !== name;
    if (changedFolder) {
      S.watchChannels = [];
      S.pending.clear();
      S.activeIntel.clear();
      S.leaveRings.clear();
      S.feed.length = 0;
      S.lastIntelSys = null;
      if (S.lastGalaxyByCtx) S.lastGalaxyByCtx.clear();
    }
    S.folderName = name;
    S.chat.handle = h;
    S.chat.name = name;
    S.chat.connected = true;
    S.chat.needsPermission = false;
    S.chat.error = '';
    S.chat.offsets.clear();
    S.chat.encodings.clear();
    S.chat.files.clear();
    S.chat.channelMap.clear();
    S.chat.knownOld.clear();
    S.chat.uiChannels = [];
    S.chat.lastListTs = 0;
    S.chat.connectedAt = Date.now();
    S.chat.sinceByChannel.clear();
    S.chat.activeFileByChannel.clear();
    S.chat.offsets.clear();
    S.chat.encodings.clear();
    savePrefs();
    startChatPolling();
    scheduleUI();
  }

  async function restoreChatPermission() {
    if (!S.chat.handle) {
      flashMsg('caChatMsg', '没有可恢复的文件夹授权', 'err');
      return;
    }
    try {
      var perm = await S.chat.handle.requestPermission({ mode: 'read' });
      if (perm === 'granted') {
        S.chat.connected = true;
        S.chat.needsPermission = false;
        S.chat.error = '';
        S.folderName = S.chat.name || S.folderName;
        savePrefs();
        S.chat.connectedAt = Date.now();
        S.chat.sinceByChannel.clear();
        S.chat.activeFileByChannel.clear();
        S.chat.offsets.clear();
        S.chat.encodings.clear();
        startChatPolling();
        scheduleUI();
      } else {
        flashMsg('caChatMsg', '未获得读取权限', 'err');
      }
    } catch (e) {
      flashMsg('caChatMsg', '授权失败：' + ((e && e.message) || e), 'err');
    }
  }

  async function restoreChatFromDB() {
    try {
      var h = await idbGet('chatlogs');
      if (!h) return;
      S.chat.handle = h;
      S.chat.name = h.name || 'Chatlogs';
      var perm = 'prompt';
      try { perm = await h.queryPermission({ mode: 'read' }); } catch (e) { perm = 'prompt'; }
      if (perm === 'granted') {
        S.folderName = S.chat.name || S.folderName;
        S.chat.connected = true;
        S.chat.needsPermission = false;
        S.chat.connectedAt = Date.now();
        S.chat.sinceByChannel.clear();
        S.chat.activeFileByChannel.clear();
        S.chat.offsets.clear();
        S.chat.encodings.clear();
        startChatPolling();
      } else {
        S.chat.needsPermission = true;
      }
      scheduleUI();
    } catch (e) {}
  }

  function ensureScanWorker() {
    if (S.chat.scanWorker) return;
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined') return;
    try {
      var code = 'setInterval(function(){postMessage(1)},2000);';
      var url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      var w = new Worker(url);
      S.chat.workerUrl = url;
      S.chat.scanWorker = w;
      w.onmessage = function () {
        if (!starPaused() && S.chat.connected) scanChatlogs();
      };
      w.onerror = function () {
        try { w.terminate(); } catch (e) {}
        S.chat.scanWorker = null;
      };
    } catch (e) {
      S.chat.scanWorker = null;
    }
  }

  function startChatPolling() {
    clearInterval(S.chat.timer);
    S.chat.timer = null;
    if (starPaused()) return;
    scanChatlogs();
    // Web Worker 定时器不受后台标签页“隐藏超过 5 分钟后每分钟才检查一次”的节流影响，
    // 配合主线程定时器兜底，切到 EVE 游戏窗口后也能约 2 秒扫描一次。
    ensureScanWorker();
    S.chat.timer = setInterval(function () {
      // 切到游戏窗口后浏览器会隐藏本页，日志扫描仍必须继续，否则预警会中断
      if (!starPaused() && S.chat.connected) scanChatlogs();
    }, 2000);
    if (!S.chat.visBound) {
      S.chat.visBound = true;
      document.addEventListener('visibilitychange', function () {
        if (!starPaused() && !document.hidden && S.chat.connected) requestScan();
      });
      window.addEventListener('focus', function () {
        if (!starPaused() && S.chat.connected) requestScan();
      });
    }
  }
  function stopChatPolling() {
    clearInterval(S.chat.timer);
    S.chat.timer = null;
    clearTimeout(S.chat.rescanTimer);
    S.chat.rescanTimer = null;
    if (S.chat.scanWorker) {
      try { S.chat.scanWorker.terminate(); } catch (e) {}
      S.chat.scanWorker = null;
    }
    if (S.chat.workerUrl) {
      try { URL.revokeObjectURL(S.chat.workerUrl); } catch (e) {}
      S.chat.workerUrl = '';
    }
  }
  function pauseChatPolling() {
    if (pollingPaused) return;
    pollingPaused = true;
    stopChatPolling();
    clearTimeout(S.bannerTimer);
    clearTimeout(S.bannerHideTimer);
    S.bannerTimer = null;
    S.bannerHideTimer = null;
    hideBanner();
    if (typeof ringRaf !== 'undefined' && ringRaf) {
      try { cancelAnimationFrame(ringRaf); } catch (e) {}
      ringRaf = 0;
    }
  }
  function startStarPollingFromNow() {
    if (starPaused() || !S.chat.connected) return;
    // 暂停期间不补播历史：以恢复时刻为新的预警起点，从此刻起只读取新写入的日志
    var now = Date.now();
    S.chat.connectedAt = now;
    S.chat.sinceByChannel.clear();
    S.chat.activeFileByChannel.clear();
    S.chat.offsets.clear();
    S.chat.encodings.clear();
    S.chat.lastListTs = 0;
    startChatPolling();
  }
  function resumeChatPolling() {
    if (!pollingPaused) return;
    pollingPaused = false;
    if (!userPaused) startStarPollingFromNow();
    recomputeIntelRanges();
    scheduleUI();
  }
  function stopStarEffects() {
    stopChatPolling();
    clearTimeout(S.bannerTimer);
    clearTimeout(S.bannerHideTimer);
    S.bannerTimer = null;
    S.bannerHideTimer = null;
    hideBanner();
    if (typeof ringRaf !== 'undefined' && ringRaf) {
      try { cancelAnimationFrame(ringRaf); } catch (e) {}
      ringRaf = 0;
    }
  }
  function syncStarPauseUI() {
    var input = $('caPauseToggle');
    var wrap = $('caPauseWrap');
    var state = $('caPauseState');
    var paused = !!userPaused;
    if (input) input.checked = !paused;
    if (state) state.textContent = paused ? '暂停' : '开启';
    if (wrap) {
      wrap.classList.toggle('is-paused', paused);
      wrap.title = paused ? '已暂停 · 点击开启恢复频道预警' : '开启或暂停频道预警';
    }
  }
  function setUserPaused(v) {
    v = !!v;
    if (userPaused === v) { syncStarPauseUI(); return; }
    userPaused = v;
    if (userPaused) {
      stopStarEffects();
    } else if (!pollingPaused) {
      startStarPollingFromNow();
    }
    syncStarPauseUI();
    updateSummary();
    scheduleUI();
  }

  // 解析 EVE 聊天日志行首时间：[ 2026.12.30 08:48:49 ]（EVE 日志时间戳为 UTC，与本地 Date.now() 比较时要按 UTC 解析）
  function parseChatLineTime(raw) {
    var s = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
    var m = s.match(/^\s*\[\s*(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*\]/);
    if (m) {
      return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    }
    // 兼容只有时分的测试/旧格式，按当前 UTC 日期补齐；跨零点时回退一天
    var t = s.match(/^\s*\[\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*\]/);
    if (t) {
      var now = Date.now(), n = new Date(now);
      var d2 = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), +t[1], +t[2], +(t[3] || 0));
      if (d2 > now + 60 * 1000) d2 -= 24 * 3600 * 1000;
      return d2;
    }
    return null;
  }

  function channelAlertSince(fileName) {
    var ch = channelFromFileName(fileName);
    var ts = S.chat.sinceByChannel && S.chat.sinceByChannel.get(ch);
    if (ts) return ts;
    return S.chat.connectedAt || PAGE_START_TS;
  }

  function chatLineAfter(rawLine, since) {
    var ts = parseChatLineTime(rawLine);
    if (ts == null) return false;
    // 日志时间戳精确到秒：把开始时间向下取整到秒，避免同一秒内写入的新消息被误过滤
    return ts >= Math.floor(since / 1000) * 1000;
  }

  function processChatLine(line, fileName, since) {
    if (!line) return;
    var t = line.trim();
    if (!t) return;
    if (since != null && !chatLineAfter(t, since)) return;
    ingestIntelLine(t, { source: 'chatlog', file: fileName, ctxKey: fileName });
  }

  async function readNewChatFile(info, now) {
    var name = info.name;
    var f;
    try { f = await info.h.getFile(); } catch (e) { return; }
    var since = channelAlertSince(name);
    if (!S.chat.offsets.has(name)) {
      if (now - f.lastModified > 12 * 60 * 1000) return;
      // 首次读取 / 重新开启预警：读取文件尾部，但只处理时间戳不早于预警开始时间的消息
      var utf16 = false;
      if (f.size > 0) {
        try {
          var head = new Uint8Array(await f.slice(0, Math.min(512, f.size)).arrayBuffer());
          utf16 = detectUtf16(head);
        } catch (e) {}
      }
      if (f.size === 0) {
        S.chat.offsets.set(name, 0);
        return;
      }
      S.chat.encodings.set(name, utf16);
      var tailStart = Math.max(0, f.size - INITIAL_TAIL_BYTES);
      if (utf16 && (tailStart & 1)) tailStart--;
      var initBuf;
      try { initBuf = await f.slice(tailStart).arrayBuffer(); } catch (e) { return; }
      var initTxt = decodeChatBuffer(initBuf, utf16);
      var initLs = initTxt.split(/\r?\n/);
      if (tailStart > 0) initLs.shift();
      // 未写完的半个 UTF-16 码元留到下轮读取
      S.chat.offsets.set(name, utf16 && (f.size & 1) ? f.size - 1 : f.size);
      for (var k = 0; k < initLs.length; k++) processChatLine(initLs[k], name, since);
      return;
    }
    var prev = S.chat.offsets.get(name);
    if (f.size > prev) {
      var enc = S.chat.encodings.get(name);
      if (enc === undefined) {
        try {
          var headBytes = new Uint8Array(await f.slice(0, Math.min(512, f.size)).arrayBuffer());
          enc = detectUtf16(headBytes);
        } catch (e) { enc = false; }
        S.chat.encodings.set(name, enc);
      }
      if (enc && (prev & 1)) {
        prev--;
        S.chat.offsets.set(name, prev);
      }
      var chunk;
      try { chunk = await f.slice(prev).arrayBuffer(); } catch (e) { return; }
      // 只消费到最后一个完整换行为止，剩余半行留到下次扫描再解析，避免写入中途截断丢消息
      var bytes = new Uint8Array(chunk);
      var lastNl = -1, bi;
      if (enc) {
        for (bi = bytes.length - 2; bi >= 0; bi -= 2) {
          if (bytes[bi] === 10 && bytes[bi + 1] === 0) { lastNl = bi; break; }
        }
      } else {
        for (bi = bytes.length - 1; bi >= 0; bi--) {
          if (bytes[bi] === 10) { lastNl = bi; break; }
        }
      }
      if (lastNl < 0) return;
      var end = lastNl + (enc ? 2 : 1);
      S.chat.offsets.set(name, prev + end);
      var txt = decodeChatBuffer(chunk.slice(0, end), enc);
      var ls = txt.split(/\r?\n/);
      for (var j = 0; j < ls.length; j++) processChatLine(ls[j], name, since);
    } else if (f.size < prev) {
      // 文件被清空/重建：重新从头部读取（仍按预警开始时间过滤），避免漏掉重建后的新消息
      S.chat.offsets.set(name, 0);
      S.chat.encodings.delete(name);
    }
  }

  async function scanChatlogs() {
    var ch = S.chat;
    if (starPaused()) return;
    if (!ch.connected || !ch.handle || ch.scanning) return;
    ch.scanning = true;
    try {
      var now = Date.now();
      if (ch.lastListTs === 0 || now - ch.lastListTs > 1800) {
        var found = [];
        var channelMap = new Map();
        if (!ch.knownOld) ch.knownOld = new Set();
        for await (var h of ch.handle.values()) {
          var name = h.name || '';
          if (!/\.?txt$/i.test(name)) continue;
          // 已知超过 6 小时的历史日志直接跳过，避免高频扫描时对上千份旧文件重复 getFile；
          // 但已勾选的预警频道必须始终检查（同一份日志放久了之后仍可能继续写入新消息）
          if (ch.knownOld.has(name) && !channelWatched(name)) continue;
          try {
            var f = await h.getFile();
            if (now - f.lastModified < 6 * 3600 * 1000) {
              found.push({ name: name, h: h, lastModified: f.lastModified, size: f.size });
              var cname = channelFromFileName(name);
              var co = channelMap.get(cname);
              if (!co) channelMap.set(cname, { count: 1, last: f.lastModified });
              else { co.count++; if (f.lastModified > co.last) co.last = f.lastModified; }
            } else if (!channelWatched(name)) {
              ch.knownOld.add(name);
            }
          } catch (e) {}
        }
        found.sort(function (a, b) { return b.lastModified - a.lastModified; });
        // 已勾选的预警频道日志始终保留在跟踪列表里，不能被其它频道的最近 60 份日志挤掉
        var watchedFound = [], otherFound = [];
        found.forEach(function (x) {
          if (channelWatched(x.name)) watchedFound.push(x);
          else otherFound.push(x);
        });
        var picked = watchedFound.concat(otherFound.slice(0, 60));
        ch.files = new Map(picked.map(function (x) { return [x.name, x]; }));
        ch.channelMap = new Map(Array.from(channelMap.entries()).sort(function (a, b) { return b[1].last - a[1].last; }));
        ch.lastListTs = now;
      } else {
        var entries = Array.from(ch.files.entries());
        for (var i = 0; i < entries.length; i++) {
          var nm = entries[i][0], info = entries[i][1];
          try {
            var nf = await info.h.getFile();
            info.size = nf.size;
            info.lastModified = nf.lastModified;
            if (now - nf.lastModified >= 6 * 3600 * 1000 && ch.knownOld) ch.knownOld.add(nm);
          } catch (e) {
            ch.files.delete(nm);
          }
        }
      }
      var prevLocked = new Map(ch.activeFileByChannel || []);
      var latestPerChannel = pickLatestPerChannel(ch.files.values());
      var keepNames = new Set(latestPerChannel.map(function (x) { return x.name; }));
      latestPerChannel.forEach(function (info) {
        if (!info) return;
        var c = channelFromFileName(info.name);
        var oldName = prevLocked.get(c);
        if (oldName && oldName !== info.name) {
          var oldId = fileCharId(oldName), newId = fileCharId(info.name);
          if (oldId && newId && oldId !== newId) {
            // 切换到另一个角色的日志：以原角色最后活跃时间为界，只补播之后的新消息，不重播已看过/重复的旧消息
            var oldInfo = ch.files.get(oldName);
            var boundary = oldInfo ? oldInfo.lastModified : Date.now();
            // 日志时间戳只精确到秒：向上取整到下一秒，排除原角色最后同一秒内已经播过的消息；
            // 同时不能早于当前频道的预警开始时间（例如刚刚重新勾选频道），避免把刚开启前的旧消息补播出来
            var swSince = Math.ceil((boundary + 1) / 1000) * 1000;
            var curSince = ch.sinceByChannel.get(c) || ch.connectedAt || PAGE_START_TS;
            ch.sinceByChannel.set(c, Math.max(curSince, swSince));
          }
          // 无论同角色新会话还是切换角色，都按时间基线重新读取新文件，不沿用旧偏移
          ch.offsets.delete(info.name);
          ch.encodings.delete(info.name);
        }
        ch.activeFileByChannel.set(c, info.name);
      });
      Array.from(prevLocked.keys()).forEach(function (c) {
        var still = latestPerChannel.some(function (x) { return x && channelFromFileName(x.name) === c; });
        if (!still) ch.activeFileByChannel.delete(c);
      });
      // 同频道其余重复日志不再读取：清掉旧读取进度，避免多角色互相干扰
      var superseded = Array.from(ch.files.keys()).filter(function (name) { return !keepNames.has(name); });
      superseded.forEach(function (name) {
        ch.offsets.delete(name);
        ch.encodings.delete(name);
      });
      var active = latestPerChannel
        .filter(function (x) { return channelWatched(x.name); })
        .filter(function (x) { return now - x.lastModified < 15 * 60 * 1000 || ch.offsets.has(x.name); })
        .sort(function (a, b) {
          return b.lastModified - a.lastModified || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);
        })
        .slice(0, 24);
      for (var a = 0; a < active.length; a++) await readNewChatFile(active[a], now);
      ch.lastScan = Date.now();
      ch.lastFile = active.length ? active[0].name : '';
      ch.error = '';
    } catch (e) {
      ch.error = (e && e.message) || String(e);
    } finally {
      ch.scanning = false;
      scheduleUI();
    }
  }

  /* ============================================================
   * 界面渲染
   * ============================================================ */
  function flashMsg(id, text, cls, ms) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'ca-msg' + (cls ? ' ' + cls : '');
    clearTimeout(el._caTimer);
    if (ms !== 0) {
      el._caTimer = setTimeout(function () {
        if (el.textContent === text) { el.textContent = ''; el.className = 'ca-msg'; }
      }, ms || 4200);
    }
  }

  function scheduleUI() {
    if (S.uiDirty) return;
    S.uiDirty = true;
    setTimeout(function () {
      S.uiDirty = false;
      renderAll();
    }, 60);
  }

  function updateChatStatusUI() {
    var el = $('caStatus');
    if (el) {
      el.classList.toggle('on', !!S.chat.connected);
      el.classList.toggle('err', !!S.chat.error);
      el.innerHTML = chatStatusHTML();
    }
    var btn = $('caConnectBtn');
    if (btn) btn.textContent = S.chat.connected ? '更换文件夹' : '接入本地 Chatlogs';
    var rb = $('caRestoreBtn');
    if (rb) rb.hidden = !S.chat.needsPermission;
    var rs = $('caRescanBtn');
    if (rs) rs.disabled = !S.chat.connected;
    var st = $('caScanTime');
    if (st) st.textContent = '最近扫描 ' + (S.chat.lastScan ? fmtClock(new Date(S.chat.lastScan)) : '—');
  }

  /* ============================================================
   * 地图左侧「回到预警星系」按钮：单个直接定位，多个弹出菜单选择
   * ============================================================ */
  var jumpBtnEl = null;
  var jumpMenuEl = null;

  function hideJumpMenu() {
    if (jumpMenuEl) jumpMenuEl.hidden = true;
    if (jumpBtnEl) jumpBtnEl.setAttribute('aria-expanded', 'false');
  }

  function renderJumpMenu() {
    if (!jumpMenuEl) return;
    var html = '';
    html += S.watchSystems.map(function (idx) {
      var sy = sysInfo[idx];
      if (!sy) return '';
      var seenGroups = new Set(), cnt = 0;
      S.activeIntel.forEach(function (e) {
        if (!e || !e.inRange || e.watchName !== sy.name) return;
        var gk = activeIntelGroupKey(e);
        if (seenGroups.has(gk)) return;
        seenGroups.add(gk);
        cnt++;
      });
      return '<button type="button" class="ca-jump-item" role="menuitem" data-ca-jump="' + idx + '">' +
        '<span class="ca-jump-name">' + esc(sy.name) + '</span>' +
        (cnt ? '<span class="ca-jump-cnt">' + cnt + ' 个目标</span>' : '') +
      '</button>';
    }).join('');
    jumpMenuEl.innerHTML = html;
  }

  function openJumpMenu() {
    if (!jumpMenuEl || !jumpBtnEl) return;
    renderJumpMenu();
    jumpMenuEl.hidden = false;
    jumpBtnEl.setAttribute('aria-expanded', 'true');
    var r = jumpBtnEl.getBoundingClientRect();
    var mw = jumpMenuEl.offsetWidth || 180;
    var mh = jumpMenuEl.offsetHeight || 180;
    var left = r.right + 8;
    if (left + mw > window.innerWidth - 8) left = Math.max(8, r.left - mw - 8);
    var top = r.top;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - mh - 8);
    jumpMenuEl.style.left = Math.round(left) + 'px';
    jumpMenuEl.style.top = Math.round(top) + 'px';
  }

  function syncWatchJumpButton() {
    if (!jumpBtnEl) return;
    var list = S.watchSystems.filter(function (idx) { return !!sysInfo[idx]; });
    jumpBtnEl.hidden = !list.length;
    jumpBtnEl.classList.toggle('has-many', list.length > 1);
    jumpBtnEl.title = list.length > 1 ? '回到预警星系（' + list.length + ' 个，点击选择）' : '回到预警星系';
    if (!list.length) hideJumpMenu();
    else if (jumpMenuEl && !jumpMenuEl.hidden) renderJumpMenu();
  }

  function goWatchSystem() {
    var list = S.watchSystems.filter(function (idx) { return !!sysInfo[idx]; });
    if (!list.length) { showCtxToast('请先添加预警星系'); return; }
    if (list.length === 1) {
      hideJumpMenu();
      locateSystem(sysInfo[list[0]].name);
      return;
    }
    if (jumpMenuEl && !jumpMenuEl.hidden) hideJumpMenu();
    else openJumpMenu();
  }

  function setupWatchJump() {
    if (jumpBtnEl) return;
    var zoom = document.querySelector('.zoom');
    if (!zoom) return;
    jumpBtnEl = document.createElement('button');
    jumpBtnEl.type = 'button';
    jumpBtnEl.id = 'caGoWatch';
    jumpBtnEl.className = 'ca-go-watch';
    jumpBtnEl.hidden = true;
    jumpBtnEl.title = '回到预警星系';
    jumpBtnEl.setAttribute('aria-label', '回到预警星系');
    jumpBtnEl.setAttribute('aria-haspopup', 'menu');
    jumpBtnEl.setAttribute('aria-expanded', 'false');
    jumpBtnEl.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="4.2"/><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/><path d="M8 1v2.2M8 12.8V15M1 8h2.2M12.8 8H15"/></svg>';
    var zme = $('zme');
    if (zme && zme.parentNode === zoom) zoom.insertBefore(jumpBtnEl, zme);
    else zoom.appendChild(jumpBtnEl);

    jumpMenuEl = document.createElement('div');
    jumpMenuEl.id = 'caJumpMenu';
    jumpMenuEl.className = 'ca-jump-menu';
    jumpMenuEl.setAttribute('role', 'menu');
    jumpMenuEl.hidden = true;
    document.body.appendChild(jumpMenuEl);

    jumpBtnEl.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      goWatchSystem();
    });
    jumpMenuEl.addEventListener('click', function (ev) {
      var item = ev.target.closest ? ev.target.closest('[data-ca-jump]') : null;
      if (!item) return;
      ev.preventDefault();
      ev.stopPropagation();
      var idx = Number(item.getAttribute('data-ca-jump'));
      var sy = sysInfo[idx];
      hideJumpMenu();
      if (sy) locateSystem(sy.name);
    });
    document.addEventListener('click', function (ev) {
      if (!jumpMenuEl || jumpMenuEl.hidden) return;
      if (jumpMenuEl.contains(ev.target) || (jumpBtnEl && (ev.target === jumpBtnEl || jumpBtnEl.contains(ev.target)))) return;
      hideJumpMenu();
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && jumpMenuEl && !jumpMenuEl.hidden) {
        hideJumpMenu();
        ev.stopPropagation();
      }
    });
    document.addEventListener('pointerover', function (ev) {
      if (!jumpMenuEl || jumpMenuEl.hidden) return;
      var btn = ev.target && ev.target.closest ? ev.target.closest('button,a,summary,[role="button"]') : null;
      if (!btn) return;
      if (jumpMenuEl.contains(btn) || (jumpBtnEl && (btn === jumpBtnEl || jumpBtnEl.contains(btn)))) return;
      hideJumpMenu();
    });
    window.addEventListener('resize', hideJumpMenu);
    syncWatchJumpButton();
  }

  function renderSysChips() {
    syncWatchJumpButton();
    var box = $('caSysChips');
    var rangeEl = $('caRange');
    if (rangeEl) rangeEl.value = String(S.watchRange);
    if (!box) return;
    if (!S.watchSystems.length) {
      box.innerHTML = '<div class="ca-empty">尚未设置预警星系。添加后，只有距这些星系 1–5 跳内的情报才会触发提醒。</div>';
      return;
    }
    box.innerHTML = S.watchSystems.map(function (idx) {
      var sy = sysInfo[idx];
      if (!sy) return '';
      return '<span class="ca-chip">' +
        '<button type="button" class="ca-chip-go" data-ca-locate="' + esc(sy.name) + '" title="在地图上定位 ' + esc(sy.name) + '">' + esc(sy.name) + '</button>' +
        '<button type="button" class="ca-chip-x" data-ca-rm="' + idx + '" aria-label="移除 ' + esc(sy.name) + '">×</button>' +
        '</span>';
    }).join('');
  }

  function renderChannels() {
    var box = $('caChanList'), cnt = $('caChanCount'), note = $('caChanNote');
    if (!box) return;
    var list = [];
    S.chat.channelMap.forEach(function (_, ch) { list.push(ch); });
    S.watchChannels.forEach(function (ch) { if (list.indexOf(ch) < 0) list.push(ch); });
    S.chat.uiChannels = list;
    if (cnt) cnt.textContent = S.watchChannels.length ? '已选 ' + S.watchChannels.length + ' 个' : '未选择';
    if (!list.length) {
      box.innerHTML = '<div class="ca-empty">' + (S.chat.connected
        ? '当前文件夹中没有最近 6 小时内的频道日志，请确认已选择 EVE 的 Chatlogs 文件夹。'
        : '连接 Chatlogs 文件夹后会自动列出可用频道，可只选一个，也可多选。') + '</div>';
    } else {
      box.innerHTML = list.map(function (ch) {
        var info = S.chat.channelMap.get(ch);
        var on = S.watchChannels.indexOf(ch) >= 0;
        var meta = info ? (info.count + ' 个日志') : (S.chat.connected ? '无近期日志' : '待连接');
        return '<button type="button" class="ca-chan' + (on ? ' on' : '') + '" data-ca-ch="' + esc(ch) + '" title="' + esc(ch) + '">' +
          '<span class="ca-chan-main"><i class="ck" aria-hidden="true"></i><span class="cn">' + esc(ch) + '</span></span>' +
          '<em>' + esc(meta) + '</em></button>';
      }).join('');
    }
    if (note) {
      note.textContent = S.watchChannels.length
        ? '仅解析所选频道的消息：' + S.watchChannels.join('、')
        : (S.chat.connected ? '尚未选择预警频道：请点击上方频道（可单选或多选），未选择的频道不会被解析。' : '');
    }
  }

  function activeIntelGroupKey(e) {
    return e.groupId ? 'g:' + e.groupId : 'e:' + e.id;
  }

  // 同一条多 ID 预警只归为一个当前目标，内部仍保留每个敌对 ID 的独立记录用于 KM 链接和单独 clr。
  function activeTargetGroups() {
    var map = new Map();
    S.activeIntel.forEach(function (e) {
      var gk = activeIntelGroupKey(e);
      var list = map.get(gk);
      if (!list) { list = []; map.set(gk, list); }
      list.push(e);
    });
    var groups = Array.from(map.values());
    groups.forEach(function (list) {
      list.sort(function (a, b) { return (a.id || 0) - (b.id || 0); });
    });
    groups.sort(function (a, b) {
      var aa = a[0], bb = b[0];
      if (aa.inRange !== bb.inRange) return aa.inRange ? -1 : 1;
      if (aa.inRange && bb.inRange && aa.dist !== bb.dist) return aa.dist - bb.dist;
      var at = 0, bt = 0;
      for (var i = 0; i < a.length; i++) if (a[i].ts > at) at = a[i].ts;
      for (var j = 0; j < b.length; j++) if (b[j].ts > bt) bt = b[j].ts;
      return bt - at;
    });
    return groups;
  }

  function renderActive() {
    var box = $('caActive'), cnt = $('caActiveCnt');
    if (!box) return;
    var groups = activeTargetGroups();
    if (cnt) cnt.textContent = groups.length ? groups.length + ' 个目标' : '';
    if (!groups.length) {
      box.innerHTML = '<div class="ca-empty">暂无预警范围内的目标。' + (S.watchSystems.length ? '' : ' 请先添加预警星系。') + '</div>';
      return;
    }
    box.innerHTML = groups.map(function (list) {
      var e = list[0];
      var allNv = list.every(function (x) { return !!x.nv; });
      var cls = allNv ? 'warn' : 'danger';
      var chName = channelFromFileName(e.file || '') || '本地日志';
      var count = '';
      for (var ci = 0; ci < list.length; ci++) {
        if (list[ci].count) { count = list[ci].count; break; }
      }
      var ships = list.map(function (x) { return x.ship || ''; }).filter(function (x) { return x && x !== '未探明'; });
      var uniqShips = ships.filter(function (v, i, arr) { return arr.indexOf(v) === i; });
      var idsHtml;
      if (uniqShips.length > 1) {
        idsHtml = list.map(function (x) {
          var shipTxt = x.ship && x.ship !== '未探明' ? '<span class="ca-target-ship">（' + esc(x.ship) + '）</span>' : '';
          return pilotLinkHTML(x.pilot || '—') + shipTxt;
        }).join('、');
      } else {
        idsHtml = list.map(function (x) { return pilotLinkHTML(x.pilot || '—'); }).join('、');
        if (uniqShips.length === 1) idsHtml += ' · ' + esc(uniqShips[0]);
      }
      return '<div class="ca-target ' + cls + '">' +
        '<div class="ca-target-top">' +
          '<button type="button" class="ca-sysbtn" data-ca-locate="' + esc(e.sysName) + '" title="在地图上定位">' + esc(e.sysName) + '</button>' +
          '<span class="ca-badge' + (e.inRange ? '' : ' out') + '">' + esc(rangeBadgeText(e)) + '</span>' +
          (count ? '<span class="ca-cnt">' + esc(count) + ' 人</span>' : '') +
          (allNv ? '<span class="ca-nv">未探明</span>' : '') +
        '</div>' +
        '<div class="ca-target-sub">敌对 ID：' + idsHtml + '</div>' +
        '<div class="ca-target-meta">' + esc(fmtClock(new Date(e.ts))) + ' · ' + esc(chName) + '</div>' +
      '</div>';
    }).join('');
  }

  function renderFeed() {
    var box = $('caFeed'), cnt = $('caFeedCnt');
    if (!box) return;
    if (cnt) cnt.textContent = S.feed.length ? S.feed.length + ' 条' : '';
    if (!S.feed.length) {
      box.innerHTML = '<div class="ca-empty">暂无播报记录。</div>';
      return;
    }
    box.innerHTML = S.feed.slice(0, 50).map(function (e) {
      var isLeave = e.type === 'clr';
      var kind = isLeave ? 'leave' : (e.nv ? 'warn' : 'danger');
      var label = isLeave ? '离开' : (e.nv ? '未探明' : '敌对');
      var pilotHtml = e.pilot ? pilotLinkHTML(e.pilot) : '';
      var bodyHtml = isLeave
        ? ((pilotHtml ? pilotHtml + ' · ' : '') + '离开')
        : ((pilotHtml || '—') + (e.ship ? ' · ' + esc(e.ship) : '') + (e.count ? ' · ' + esc(e.count) + '人' : ''));
      return '<div class="ca-feed-item ' + kind + '">' +
        '<span class="ca-feed-time">' + esc(fmtClock(new Date(e.ts))) + '</span>' +
        '<button type="button" class="ca-linkbtn" data-ca-locate="' + esc(e.sysName) + '">' + esc(e.sysName) + '</button>' +
        '<span class="ca-feed-tag">' + esc(label) + '</span>' +
        '<span class="ca-feed-body">' + bodyHtml + '</span>' +
      '</div>';
    }).join('');
  }

  function updateSummary() {
    var n = activeTargetGroups().filter(function (list) { return list[0] && list[0].inRange; }).length;
    var el = $('caCardSum');
    if (el) {
      var txt = '未连接';
      if (S.chat.error) txt = '读取异常';
      else if (userPaused) txt = '已暂停';
      else if (S.chat.connected) {
        if (!S.watchChannels.length) txt = '待选频道';
        else txt = n ? (n + ' 个预警 · ' + S.watchChannels.length + ' 频道') : ('监控 ' + S.watchChannels.length + ' 频道');
      } else if (S.chat.needsPermission) txt = '待授权';
      el.textContent = txt;
      el.classList.toggle('ca-alarm', !userPaused && n > 0);
    }
    var nb = document.querySelector('#sideNav .sn[data-card="chatalert"]');
    if (nb) nb.title = '星系预警' + (userPaused ? ' · 已暂停' : (n ? ' · ' + n + ' 个目标' : ''));
  }

  function renderAll() {
    updateChatStatusUI();
    renderSysChips();
    renderChannels();
    renderActive();
    renderFeed();
    updateSummary();
  }

  function syncSettingsUI() {
    var s = S.settings;
    if ($('caSound')) $('caSound').checked = !!s.sound;
    if ($('caNotify')) $('caNotify').checked = !!s.notify;
    if ($('caFollow')) $('caFollow').checked = !!s.autoFollow;
    if ($('caRedSec')) $('caRedSec').value = String(s.redSec);
    if ($('caYelSec')) $('caYelSec').value = String(s.yellowSec);
    if ($('caRedVal')) $('caRedVal').textContent = s.redSec + ' 秒';
    if ($('caYelVal')) $('caYelVal').textContent = s.yellowSec + ' 秒';
    syncStarPauseUI();
  }

  function addWatchSystems(raw) {
    var msg = $('caSysMsg');
    var parts = String(raw || '').split(/[\s,，;；]+/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (!parts.length) {
      if (msg) { msg.className = 'ca-msg err'; msg.textContent = '请输入星系名称，例如 39P-1J'; }
      return;
    }
    var added = [], bad = [], dup = [];
    parts.forEach(function (p) {
      var idx = resolveSys(p);
      if (idx < 0) { bad.push(p); return; }
      if (S.watchSystems.indexOf(idx) >= 0) { dup.push(sysInfo[idx].name); return; }
      S.watchSystems.push(idx);
      added.push(sysInfo[idx].name);
    });
    var inp = $('caSysIn');
    if (inp) inp.value = '';
    if (added.length) {
      savePrefs();
      recomputeIntelRanges();
    }
    if (msg) {
      if (bad.length) {
        msg.className = 'ca-msg err';
        msg.textContent = '无法识别星系：' + bad.join('、') + (added.length ? '（已添加 ' + added.join('、') + '）' : '');
      } else if (added.length) {
        msg.className = 'ca-msg ok';
        msg.textContent = '已添加预警星系：' + added.join('、');
      } else if (dup.length) {
        msg.className = 'ca-msg';
        msg.textContent = '已在预警列表中：' + dup.join('、');
      } else {
        msg.className = 'ca-msg';
        msg.textContent = '';
      }
    }
    renderSysChips();
    updateSummary();
  }

  /* ============================================================
   * 右键菜单：设为 / 取消预警星系
   * ============================================================ */
  var ctxToastTimer = null;
  function showCtxToast(text) {
    var el = $('caToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'caToast';
      el.className = 'ca-toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(ctxToastTimer);
    ctxToastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  function toggleWatchSystemByIndex(idx) {
    if (idx == null || idx < 0 || !sysInfo[idx]) return false;
    var pos = S.watchSystems.indexOf(idx);
    var added = pos < 0;
    if (added) S.watchSystems.push(idx);
    else S.watchSystems.splice(pos, 1);
    savePrefs();
    recomputeIntelRanges();
    renderSysChips();
    updateSummary();
    syncCtxWatchButton();
    var msg = (added ? '已设为预警星系：' : '已取消预警星系：') + sysInfo[idx].name;
    flashMsg('caSysMsg', msg, added ? 'ok' : '', 3200);
    showCtxToast(msg);
    return true;
  }

  function syncCtxWatchButton() {
    var btn = $('ctxChatAlert');
    if (!btn) return;
    var ctx = window.WCMapCtx;
    var idx = ctx ? ctx.sys : -1;
    if (typeof idx !== 'number' || idx < 0 || idx >= sysInfo.length) {
      if (!btn.hidden) btn.hidden = true;
      return;
    }
    var sy = sysInfo[idx];
    var watched = S.watchSystems.indexOf(idx) >= 0;
    var label = watched ? '取消预警星系' : '设为预警星系';
    if (btn.hidden) btn.hidden = false;
    if (btn.textContent !== label) btn.textContent = label;
    var cls = watched ? 'ca-ctx-watched' : '';
    if (btn.className !== cls) btn.className = cls;
    var title = (watched ? '点击取消预警星系：' : '点击设为预警星系：') + sy.name;
    if (btn.title !== title) btn.title = title;
  }

  function setupCtxMenu() {
    var btn = $('ctxChatAlert');
    if (!btn) {
      var sysBox = $('ctxSys');
      if (!sysBox) return;
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'ctxChatAlert';
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute('data-ctx', 'chatalert');
      btn.textContent = '设为预警星系';
      var titleEl = $('ctxTitle');
      if (titleEl && titleEl.parentNode === sysBox) sysBox.insertBefore(btn, titleEl.nextSibling);
      else sysBox.insertBefore(btn, sysBox.firstChild);
    } else {
      // 确保「设为预警星系」始终位于右键菜单最上方（星系标题下方第一项）。
      var hostBox = btn.parentNode;
      var headEl = $('ctxTitle');
      if (hostBox && hostBox.id === 'ctxSys' && headEl && headEl.parentNode === hostBox && btn.previousElementSibling !== headEl) {
        hostBox.insertBefore(btn, headEl.nextSibling);
      }
    }
    if (!btn.dataset.caBound) {
      btn.dataset.caBound = '1';
      btn.addEventListener('click', function () {
        var idx = window.WCMapCtx ? window.WCMapCtx.sys : -1;
        if (typeof idx === 'number' && idx >= 0) toggleWatchSystemByIndex(idx);
      });
    }
    if (window.MutationObserver && !setupCtxMenu._obs) {
      var ctxEl = $('ctx');
      if (ctxEl) {
        setupCtxMenu._obs = new MutationObserver(function () { syncCtxWatchButton(); });
        setupCtxMenu._obs.observe(ctxEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
      }
    }
    syncCtxWatchButton();
  }

  /* ============================================================
   * 设置模块：把提醒设置挂载到「设置」卡片内
   * ============================================================ */
  var reminderEl = null;
  var reminderObserver = null;
  function mountReminderSettings() {
    var lp = $('lookPop');
    if (!reminderEl) reminderEl = $('caReminderSec');
    if (!lp || !reminderEl) return;
    if (reminderEl.parentNode !== lp) lp.appendChild(reminderEl);
    if (window.MutationObserver && !reminderObserver) {
      reminderObserver = new MutationObserver(function () {
        if (!reminderEl) return;
        var host = $('lookPop');
        if (host && reminderEl.parentNode !== host) host.appendChild(reminderEl);
      });
      reminderObserver.observe(lp, { childList: true });
    }
  }

  function showSysSuggest() {
    var inp = $('caSysIn'), box = $('caSysSug');
    if (!inp || !box) return;
    var q = inp.value.trim().toLowerCase();
    if (!q) { box.hidden = true; box.innerHTML = ''; return; }
    var starts = [], contains = [];
    for (var i = 0; i < SYS_OPTS.length; i++) {
      var o = SYS_OPTS[i];
      var en = o.name.toLowerCase();
      var zh = o.zh ? o.zh.toLowerCase() : '';
      if (en.indexOf(q) === 0 || (zh && zh.indexOf(q) === 0)) {
        starts.push(o);
        if (starts.length >= 8) break;
      } else if (contains.length < 8 && (en.indexOf(q) >= 0 || (zh && zh.indexOf(q) >= 0))) {
        contains.push(o);
      }
    }
    var matches = starts.concat(contains).slice(0, 8);
    if (!matches.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = matches.map(function (o) {
      return '<button type="button" class="ca-sug-item" data-ca-sug="' + esc(o.name) + '">' +
        '<span>' + esc(o.name) + '</span>' + (o.zh && o.zh !== o.name ? '<em>' + esc(o.zh) + '</em>' : '') + '</button>';
    }).join('');
    box.hidden = false;
  }

  function locateSystem(name) {
    if (!name) return;
    if (window.WCMapView && typeof window.WCMapView.locate === 'function' && window.WCMapView.locate(name)) return;
    var q = document.getElementById('q');
    if (!q) return;
    q.value = name;
    q.dispatchEvent(new Event('input', { bubbles: true }));
    setTimeout(function () {
      var ul = document.getElementById('suggest');
      var opt = ul && !ul.hidden && ul.querySelector('li[role="option"], li');
      if (opt) opt.click();
      else {
        q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      }
    }, 120);
  }

  /* ============================================================
   * 交互绑定
   * ============================================================ */
  function openAlertCard() {
    var card = $('chatAlertCard'), side = $('side'), sc = $('sideBody') || side;
    if (!card || !side) return;
    var desktop = !window.matchMedia || window.matchMedia('(min-width: 861px)').matches;
    if (!desktop) {
      if (side.classList.contains('collapsed')) {
        var st = $('sheetToggle');
        if (st) st.click();
      }
      card.open = true;
      setTimeout(function () {
        try { card.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) {}
      }, 90);
      return;
    }
    var scRect = sc.getBoundingClientRect();
    var cr = card.getBoundingClientRect();
    if (card.open && cr.top >= scRect.top && cr.bottom <= scRect.bottom) {
      card.open = false;
      return;
    }
    card.open = true;
    setTimeout(function () {
      var sc = $('sideBody') || $('side');
      var delta = card.getBoundingClientRect().top - sc.getBoundingClientRect().top - 4;
      try { sc.scrollTo({ top: sc.scrollTop + delta, behavior: 'smooth' }); }
      catch (e) { sc.scrollTop = sc.scrollTop + delta; }
    }, 30);
  }
  function ensureNavButton() {
    var nav = $('sideNav');
    if (!nav || nav.querySelector('[data-card="chatalert"]')) return;
    var grid = nav.querySelector('.sn-grid');
    if (!grid) return;
    var groups = grid.querySelectorAll('.sn-group');
    var host = groups[groups.length - 1] || grid;
    // 固定放在「设置」按钮左侧；地图脚本重建侧栏后会再次通过 MutationObserver 挂回。
    var lookBtn = nav.querySelector('[data-card="look"]');
    if (lookBtn && lookBtn.parentNode) host = lookBtn.parentNode;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sn';
    btn.dataset.card = 'chatalert';
    btn.title = '星系预警';
    btn.textContent = '星系预警';
    btn.addEventListener('click', function (ev) {
      var desktop = !window.matchMedia || window.matchMedia('(min-width: 861px)').matches;
      if (desktop) return; // 桌面端交给页面自带的侧栏标签切换逻辑
      ev.preventDefault();
      ev.stopPropagation();
      openAlertCard();
    });
    if (lookBtn && lookBtn.parentNode) host.insertBefore(btn, lookBtn);
    else host.appendChild(btn);
  }
  function watchNav() {
    ensureNavButton();
    var nav = $('sideNav');
    if (nav && window.MutationObserver) {
      var mo = new MutationObserver(function () { ensureNavButton(); });
      mo.observe(nav, { childList: true });
    }
  }

  function onNotifyChange(checked) {
    if (!checked) {
      S.settings.notify = false;
      savePrefs();
      return;
    }
    if (!('Notification' in window)) {
      S.settings.notify = false;
      savePrefs();
      syncSettingsUI();
      flashMsg('caSetMsg', '当前环境不支持浏览器通知', 'err');
      return;
    }
    Notification.requestPermission().then(function (p) {
      if (p === 'granted') {
        S.settings.notify = true;
        savePrefs();
        flashMsg('caSetMsg', '已开启浏览器通知', 'ok', 2400);
      } else {
        S.settings.notify = false;
        savePrefs();
        syncSettingsUI();
        flashMsg('caSetMsg', '未获得通知权限', 'err');
      }
    }, function () {
      S.settings.notify = false;
      savePrefs();
      syncSettingsUI();
      flashMsg('caSetMsg', '通知授权失败', 'err');
    });
  }

  function bindUI() {
    var card = $('chatAlertCard');
    if (card) {
      card.open = !!S.cardOpen;
      card.addEventListener('toggle', function () {
        S.cardOpen = card.open;
        savePrefs();
      });
    }
    var pauseToggle = $('caPauseToggle');
    if (pauseToggle) {
      pauseToggle.addEventListener('change', function () { setUserPaused(!pauseToggle.checked); });
    }
    var connectBtn = $('caConnectBtn');
    if (connectBtn) connectBtn.addEventListener('click', connectChatlogs);
    var restoreBtn = $('caRestoreBtn');
    if (restoreBtn) restoreBtn.addEventListener('click', restoreChatPermission);
    var rescanBtn = $('caRescanBtn');
    if (rescanBtn) {
      rescanBtn.addEventListener('click', function () {
        if (!S.chat.connected) return;
        S.chat.lastListTs = 0;
        requestScan();
      });
    }
    var sysIn = $('caSysIn');
    if (sysIn) {
      sysIn.addEventListener('input', function () {
        var m = $('caSysMsg');
        if (m) { m.textContent = ''; m.className = 'ca-msg'; }
        showSysSuggest();
      });
      sysIn.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          var sug = $('caSysSug');
          if (sug && !sug.hidden && sug.querySelector('.ca-sug-item')) sug.querySelector('.ca-sug-item').click();
          else addWatchSystems(sysIn.value);
          if (sug) { sug.hidden = true; sug.innerHTML = ''; }
        } else if (ev.key === 'Escape') {
          var s = $('caSysSug');
          if (s) { s.hidden = true; s.innerHTML = ''; }
        }
      });
      sysIn.addEventListener('focus', function () { if (sysIn.value.trim()) showSysSuggest(); });
    }
    var sysSug = $('caSysSug');
    if (sysSug) {
      sysSug.addEventListener('click', function (ev) {
        var item = ev.target.closest ? ev.target.closest('[data-ca-sug]') : null;
        if (!item) return;
        addWatchSystems(item.getAttribute('data-ca-sug'));
        sysSug.hidden = true;
        sysSug.innerHTML = '';
        var inp = $('caSysIn');
        if (inp) inp.focus();
      });
    }
    document.addEventListener('click', function (ev) {
      var wrap = ev.target.closest ? ev.target.closest('.ca-sys-inwrap') : null;
      if (!wrap) {
        var box = $('caSysSug');
        if (box) { box.hidden = true; box.innerHTML = ''; }
      }
    });
    var addBtn = $('caAddSys');
    if (addBtn) {
      addBtn.addEventListener('click', function () {
        var inp = $('caSysIn');
        addWatchSystems(inp ? inp.value : '');
        var box = $('caSysSug');
        if (box) { box.hidden = true; box.innerHTML = ''; }
      });
    }
    var rangeSel = $('caRange');
    if (rangeSel) {
      rangeSel.addEventListener('change', function () {
        S.watchRange = clamp(parseInt(rangeSel.value, 10) || 1, 1, 5);
        savePrefs();
        recomputeIntelRanges();
        renderSysChips();
        updateSummary();
      });
    }
    var sysChips = $('caSysChips');
    if (sysChips) {
      sysChips.addEventListener('click', function (ev) {
        var rm = ev.target.closest ? ev.target.closest('[data-ca-rm]') : null;
        if (!rm) return;
        var idx = parseInt(rm.getAttribute('data-ca-rm'), 10);
        var at = S.watchSystems.indexOf(idx);
        if (at >= 0) S.watchSystems.splice(at, 1);
        savePrefs();
        recomputeIntelRanges();
        renderSysChips();
        updateSummary();
        var m = $('caSysMsg');
        if (m) { m.textContent = ''; m.className = 'ca-msg'; }
      });
    }
    var chanList = $('caChanList');
    if (chanList) {
      chanList.addEventListener('click', function (ev) {
        var btn = ev.target.closest ? ev.target.closest('[data-ca-ch]') : null;
        if (!btn) return;
        toggleWatchChannel(btn.getAttribute('data-ca-ch'));
      });
    }
    var chanAll = $('caChanAll');
    if (chanAll) chanAll.addEventListener('click', function () { setAllWatchChannels(true); });
    var chanNone = $('caChanNone');
    if (chanNone) chanNone.addEventListener('click', function () { setAllWatchChannels(false); });

    var soundEl = $('caSound');
    if (soundEl) {
      soundEl.addEventListener('change', function () {
        S.settings.sound = !!soundEl.checked;
        savePrefs();
        if (S.settings.sound) ensureAudio();
      });
    }
    var notifyEl = $('caNotify');
    if (notifyEl) notifyEl.addEventListener('change', function () { onNotifyChange(!!notifyEl.checked); });
    var followEl = $('caFollow');
    if (followEl) {
      followEl.addEventListener('change', function () {
        S.settings.autoFollow = !!followEl.checked;
        savePrefs();
      });
    }
    var redEl = $('caRedSec');
    if (redEl) {
      redEl.addEventListener('input', function () {
        S.settings.redSec = clamp(parseInt(redEl.value, 10) || 60, 30, 300);
        if ($('caRedVal')) $('caRedVal').textContent = S.settings.redSec + ' 秒';
        var ttlMs = S.settings.redSec * 1000;
        S.activeIntel.forEach(function (e, idx) { e.until = e.ts + ttlMs; armIntelExpiry(e, idx); });
        if (hasMapRings()) wakeRings();
        scheduleUI();
        savePrefs();
      });
    }
    var yelEl = $('caYelSec');
    if (yelEl) {
      yelEl.addEventListener('input', function () {
        S.settings.yellowSec = clamp(parseInt(yelEl.value, 10) || 60, 30, 300);
        if ($('caYelVal')) $('caYelVal').textContent = S.settings.yellowSec + ' 秒';
        savePrefs();
      });
    }
    var bClose = $('caBannerClose');
    if (bClose) bClose.addEventListener('click', hideBanner);
    var bLoc = $('caBannerLocate');
    if (bLoc) {
      bLoc.addEventListener('click', function () {
        if (S.bannerSys) locateSystem(S.bannerSys);
      });
    }
    document.addEventListener('click', function (ev) {
      var loc = ev.target.closest ? ev.target.closest('[data-ca-locate]') : null;
      if (!loc) return;
      ev.preventDefault();
      locateSystem(loc.getAttribute('data-ca-locate'));
    });
    function unlockAudio() { ensureAudio(); }
    document.addEventListener('pointerdown', unlockAudio, true);
    document.addEventListener('keydown', unlockAudio, true);
  }

  /* ============================================================
   * 初始化 / 调试接口
   * ============================================================ */
  var inited = false;
  function init() {
    if (inited) return;
    inited = true;
    if (!$('chatAlertCard')) return;
    /* 手机端只保留星图与塌洞助手：不初始化频道预警，也不读取日志或弹窗 */
    if (window.matchMedia && window.matchMedia('(max-width: 860px)').matches) return;
    loadShipSet();
    if (S.settings.notify && (!('Notification' in window) || Notification.permission !== 'granted')) {
      S.settings.notify = false;
      savePrefs();
    }
    bindUI();
    syncSettingsUI();
    renderAll();
    watchNav();
    setupCtxMenu();
    setupWatchJump();
    mountReminderSettings();
    if (S.watchSystems.length) wakeRings();
    restoreChatFromDB();
  }

  window.WCChatAlert = {
    pause: pauseChatPolling,
    resume: resumeChatPolling,
    isPaused: function () { return starPaused(); },
    parseIntelPayload: parseIntelPayload,
    splitIntelLine: splitIntelLine,
    ingestIntelLine: ingestIntelLine,
    ingestIntelMessage: ingestIntelMessage,
    channelFromFileName: channelFromFileName,
    resolveSys: resolveSys,
    locateSystem: locateSystem,
    addWatchSystems: addWatchSystems,
    toggleWatchSystem: toggleWatchSystemByIndex,
    _debug: {
      S: S,
      sysInfo: sysInfo,
      scanChatlogs: scanChatlogs,
      attachNewHandle: attachNewHandle,
      startChatPolling: startChatPolling,
      toggleWatchChannel: toggleWatchChannel,
      setAllWatchChannels: setAllWatchChannels,
      recomputeIntelRanges: recomputeIntelRanges,
      renderAll: renderAll,
      triggerAlert: triggerAlert,
      hideBanner: hideBanner,
      savePrefs: savePrefs,
      setUserPaused: setUserPaused
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 0); });
  } else {
    setTimeout(init, 0);
  }
})();