/* 单页预警切换：顶部统一为「星系预警 / 本地预警 / 虫洞链 / 虫洞表」
   - 星系预警 / 本地预警是两个互斥的预警模式：点击才切换预警并暂停另一项。
   - 虫洞链 / 虫洞表只切换地图视图，不影响当前正在使用的预警功能。
   - 本地预警屏覆盖星图左侧舞台，复用星图右侧栏与「本地预警」卡片。 */
(function(){
  'use strict';
  if(window.EVEModeSwitch) return;

  var MODE_TITLE = { star: 'EVE网页预警 · 跳跃规划', local: 'EVE网页预警 · 跳跃规划' };
  var MODE_NAME = { star: '星系预警', local: '本地预警' };
  var mode = null;   // 当前预警模式：star（星系预警）/ local（本地预警）
  var view = 'map';  // 当前显示的页面：map / chain / wh / local
  var pendingPrev = null;
  var htmlEl = document.documentElement;
  var app = null, localView = null, modal = null;
  var mapSw = null, localSlot = null, swHome = null, swNext = null;
  var sideEl = null, sideNav = null, stageEl = null, localCard = null;
  var starTabBeforeLocal = '';
  var localTabTimer = 0;
  var localRaf = 0;
  var modalPeerId = '', modalPrev = null, modalPeerMode = '';
  var acceptedPeers = {};
  var channel = null;
  var tabId = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  var peers = {};
  var SCREEN_MODE_KEY = 'wcAlertScreenMode';

  /* 刷新后保留当前预警界面（仅当前标签页生效，避免多标签互相覆盖） */
  function saveScreenMode(m){
    try { sessionStorage.setItem(SCREEN_MODE_KEY, m === 'local' ? 'local' : 'star'); } catch(e){}
  }
  function loadScreenMode(){
    try {
      var v = sessionStorage.getItem(SCREEN_MODE_KEY);
      if(v === 'local' || v === 'star') return v;
    } catch(e){}
    return '';
  }

  function isMobileLayout(){
    return !!(window.matchMedia && window.matchMedia('(max-width: 1060px)').matches);
  }
  /* 手机端只提供星图与塌洞助手：预警与收支助手全部停用并隐藏 */
  function isPhoneView(){
    return !!(window.matchMedia && window.matchMedia('(max-width: 860px)').matches);
  }
  function setScreenAttr(){
    if(htmlEl) htmlEl.setAttribute('data-view-screen', view === 'local' ? 'local' : 'map');
  }

  function tabs(){ return document.querySelectorAll('[data-mode-tab]'); }
  function syncTabs(){
    var list = tabs();
    for(var i = 0; i < list.length; i++){
      var t = list[i];
      var on = t.getAttribute('data-mode-tab') === mode;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.setAttribute('tabindex', on ? '0' : '-1');
    }
  }
  function syncViewTabs(activeSub){
    if(!mapSw) return;
    var list = mapSw.querySelectorAll('button[data-sub]');
    for(var i = 0; i < list.length; i++){
      var b = list[i], sub = b.getAttribute('data-sub');
      if(sub === 'map'){
        b.setAttribute('aria-pressed', activeSub === 'map' ? 'true' : 'false');
      } else {
        b.setAttribute('aria-pressed', activeSub === sub ? 'true' : 'false');
      }
    }
  }

  function restoreMapSw(){
    if(!mapSw || !swHome) return;
    if(mapSw.parentNode !== swHome){
      if(swNext && swNext.parentNode === swHome) swHome.insertBefore(mapSw, swNext);
      else swHome.appendChild(mapSw);
    }
  }
  var pendingSubTimer = 0;
  function triggerMapSub(sub){
    if(!mapSw) return;
    var target = mapSw.querySelector('button[data-sub="' + sub + '"]');
    if(!target) return;
    if(pendingSubTimer){ clearTimeout(pendingSubTimer); pendingSubTimer = 0; }
    // 若切换由同一次点击引发，延后一拍触发，避免嵌套 click() 被浏览器忽略
    pendingSubTimer = setTimeout(function(){
      pendingSubTimer = 0;
      if(view !== sub) return;
      try { target.click(); } catch(e){}
      syncViewTabs(sub);
      requestAnimationFrame(function(){
        try { window.dispatchEvent(new Event('resize')); } catch(e){}
      });
    }, 0);
  }

  /* ---------- 本地预警：星图侧栏标签 / 卡片 / 覆盖舞台 ---------- */
  function ensureLocalNav(){
    if(!sideNav) sideNav = document.getElementById('sideNav');
    if(!sideNav) return null;
    var btn = sideNav.querySelector('.sn[data-card="local"]');
    if(!btn){
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sn';
      btn.dataset.card = 'local';
      btn.title = '本地预警';
      btn.textContent = '本地预警';
    }
    var chatBtn = sideNav.querySelector('.sn[data-card="chatalert"]');
    var lookBtn = sideNav.querySelector('.sn[data-card="look"]');
    var host = null;
    if(chatBtn && chatBtn.parentNode) host = chatBtn.parentNode;
    else if(lookBtn && lookBtn.parentNode) host = lookBtn.parentNode;
    else {
      var groups = sideNav.querySelectorAll('.sn-group');
      host = groups[groups.length - 1] || sideNav.querySelector('.sn-grid') || sideNav;
    }
    var already = false;
    if(btn.parentNode === host){
      if(chatBtn) already = (btn.previousSibling === chatBtn);
      else if(lookBtn) already = (btn.nextSibling === lookBtn);
      else already = true;
    }
    if(!already){
      if(chatBtn && chatBtn.parentNode === host) host.insertBefore(btn, chatBtn.nextSibling);
      else if(lookBtn && lookBtn.parentNode === host) host.insertBefore(btn, lookBtn);
      else host.appendChild(btn);
    }
    return btn;
  }
  function activeStarTab(){
    if(!sideNav) return '';
    var list = sideNav.querySelectorAll('.sn[data-card].on');
    for(var i = 0; i < list.length; i++){
      var k = list[i].dataset.card;
      if(k && k !== 'local') return k;
    }
    return '';
  }
  function restoreStarTab(){
    if(!sideNav) return;
    var key = starTabBeforeLocal || 'measure';
    if(key === 'local') key = 'measure';
    var btn = sideNav.querySelector('.sn[data-card="' + key + '"]');
    if(!btn || btn.hidden || btn.disabled){
      btn = sideNav.querySelector('.sn[data-card="measure"]');
    }
    if(btn && !btn.classList.contains('on')){
      try { btn.click(); } catch(e){}
    }
  }
  function selectLocalTab(){
    if(isMobileLayout()) return false;
    var btn = ensureLocalNav();
    if(!btn) return false;
    if(!btn.classList.contains('on')){
      try { btn.click(); } catch(e){}
    }
    return btn.classList.contains('on');
  }
  function scheduleSelectLocal(){
    if(localTabTimer){ clearTimeout(localTabTimer); localTabTimer = 0; }
    if(view !== 'local' || isMobileLayout()) return;
    var tries = 0;
    function attempt(){
      localTabTimer = 0;
      if(view !== 'local' || isMobileLayout()) return;
      if(selectLocalTab()){
        schedulePosition();
        return;
      }
      if(++tries < 40) localTabTimer = setTimeout(attempt, 60);
    }
    attempt();
  }
  function placeLocalCard(){
    if(!localCard) localCard = document.getElementById('localAlertCard');
    if(!localCard) return;
    if(view === 'local' && isMobileLayout()){
      var layout = localView && localView.querySelector('.layout');
      if(layout && localCard.parentNode !== layout){
        layout.appendChild(localCard);
        localCard.open = true;
      }
      return;
    }
    if(!sideEl) sideEl = document.getElementById('side');
    if(!sideEl) return;
    var host = document.getElementById('sideBody') || sideEl;
    var look = document.getElementById('lookCard');
    if(localCard.parentNode !== host){
      if(look && look.parentNode === host) host.insertBefore(localCard, look);
      else host.appendChild(localCard);
    } else if(look && look.parentNode === host && localCard.nextSibling !== look){
      host.insertBefore(localCard, look);
    }
  }
  function positionLocalOverlay(){
    if(!localView) return;
    if(isMobileLayout() || view !== 'local'){
      localView.style.left = '';
      localView.style.top = '';
      localView.style.width = '';
      localView.style.height = '';
      return;
    }
    if(!stageEl) stageEl = document.getElementById('stage');
    if(!stageEl) return;
    var r = stageEl.getBoundingClientRect();
    if(!r.width || !r.height) return;
    localView.style.left = Math.round(r.left) + 'px';
    localView.style.top = Math.round(r.top) + 'px';
    localView.style.width = Math.round(r.width) + 'px';
    localView.style.height = Math.round(r.height) + 'px';
    if(window.LocalAlert && window.LocalAlert.relayout){
      try { window.LocalAlert.relayout(); } catch(e){}
    }
  }
  function schedulePosition(){
    if(localRaf) cancelAnimationFrame(localRaf);
    localRaf = requestAnimationFrame(function(){
      localRaf = 0;
      positionLocalOverlay();
    });
  }
  function watchLocalNav(){
    ensureLocalNav();
    if(sideNav && window.MutationObserver){
      var mo = new MutationObserver(function(){
        ensureLocalNav();
        if(view === 'local' && !isMobileLayout()) scheduleSelectLocal();
      });
      mo.observe(sideNav, { childList: true });
    }
  }
  function watchStageSize(){
    if(typeof ResizeObserver === 'undefined') return;
    stageEl = document.getElementById('stage');
    if(stageEl){
      try {
        new ResizeObserver(function(){
          if(view === 'local') schedulePosition();
        }).observe(stageEl);
      } catch(e){}
    }
    if(sideEl){
      try {
        new ResizeObserver(function(){
          if(view === 'local') schedulePosition();
        }).observe(sideEl);
      } catch(e){}
    }
  }
  function onViewportResize(){
    if(view === 'local'){
      placeLocalCard();
      if(isMobileLayout()){
        if(localSlot && mapSw && mapSw.parentNode !== localSlot) localSlot.appendChild(mapSw);
        if(mapSw) mapSw.hidden = false;
        if(app) app.classList.add('mode-hidden');
        if(localView) localView.hidden = false;
        positionLocalOverlay();
      } else {
        restoreMapSw();
        if(mapSw) mapSw.hidden = false;
        if(app) app.classList.remove('mode-hidden');
        if(localView) localView.hidden = false;
        scheduleSelectLocal();
        schedulePosition();
      }
    } else {
      placeLocalCard();
    }
  }

  /* 从虫洞链 / 虫洞表进入本地预警前，先让星图退出子视图；
     否则子视图仍显示在舞台上，会盖住或挤偏本地预警覆盖层 */
  function leaveSubViewForLocal(){
    var hasSub = view === 'chain' || view === 'wh' ||
      (app && (app.classList.contains('v-util') || app.classList.contains('v-chain') || app.classList.contains('v-mkt')));
    if(!hasSub) return;
    var mapBtn = mapSw && mapSw.querySelector('button[data-sub="map"]');
    if(mapBtn){
      try { mapBtn.click(); } catch(e){}
    }
    view = 'map';
    setScreenAttr();
    syncViewTabs('map');
  }

  /* 打开星域活跃度详情：本地预警下不切换预警模式，仍保留本地识别，
     只退出本地覆盖层并用星图容器承载活跃度页面 */
  function openActivity(){
    if(isPhoneView()) return;
    showMapView('wh');
    setTimeout(function(){
      view = 'map';
      setScreenAttr();
      syncViewTabs('');
      if(window.WCUtil && window.WCUtil.show) window.WCUtil.show('act');
    }, 40);
  }

  function showLocalView(){
    if(!localView) return;
    if(pendingSubTimer){ clearTimeout(pendingSubTimer); pendingSubTimer = 0; }
    leaveSubViewForLocal();
    var wasLocal = (view === 'local');
    if(!wasLocal && !isMobileLayout()){
      var cur = activeStarTab();
      starTabBeforeLocal = cur || 'measure';
    }
    view = 'local';
    setScreenAttr();
    localView.hidden = false;
    if(isMobileLayout()){
      if(localSlot && mapSw && mapSw.parentNode !== localSlot) localSlot.appendChild(mapSw);
      if(mapSw) mapSw.hidden = false;
      if(app) app.classList.add('mode-hidden');
      placeLocalCard();
      positionLocalOverlay();
    } else {
      restoreMapSw();
      if(mapSw) mapSw.hidden = false;
      if(app) app.classList.remove('mode-hidden');
      placeLocalCard();
      positionLocalOverlay();
      scheduleSelectLocal();
      schedulePosition();
      setTimeout(schedulePosition, 80);
      setTimeout(schedulePosition, 280);
    }
    syncViewTabs('');
    requestAnimationFrame(function(){
      try { window.dispatchEvent(new Event('resize')); } catch(e){}
      schedulePosition();
    });
  }

  function showMapView(sub){
    sub = (sub === 'chain' || sub === 'wh') ? sub : 'map';
    var wasLocal = (view === 'local');
    view = sub;
    setScreenAttr();
    restoreMapSw();
    if(localView){
      localView.hidden = true;
      localView.style.left = '';
      localView.style.top = '';
      localView.style.width = '';
      localView.style.height = '';
    }
    if(app) app.classList.remove('mode-hidden');
    if(mapSw) mapSw.hidden = false;
    placeLocalCard();
    if(wasLocal && !isMobileLayout()) restoreStarTab();
    triggerMapSub(sub);
    syncViewTabs(sub);
    requestAnimationFrame(function(){
      try { window.dispatchEvent(new Event('resize')); } catch(e){}
    });
  }

  function applyMode(next, opts){
    opts = opts || {};
    var phone = isPhoneView();
    if(phone) next = 'star';
    if(next !== 'star' && next !== 'local') next = 'star';
    if(next === mode && !opts.force){
      if(next === 'local') showLocalView();
      else showMapView('map');
      syncTabs();
      return;
    }
    mode = next;
    saveScreenMode(mode);
    htmlEl.setAttribute('data-view-mode', mode);
    document.title = MODE_TITLE[mode];

    if(mode === 'local'){
      showLocalView();
      if(window.WCChatAlert && window.WCChatAlert.pause) window.WCChatAlert.pause();
      if(window.LocalAlert && window.LocalAlert.resume) window.LocalAlert.resume();
    } else {
      showMapView('map');
      if(window.LocalAlert && window.LocalAlert.pause) window.LocalAlert.pause();
      if(!phone && window.WCChatAlert && window.WCChatAlert.resume) window.WCChatAlert.resume();
    }
    syncTabs();
    announce('hello');
    if(!phone && !opts.silent) setTimeout(checkPeers, 320);
  }

  function requestMode(next){
    if(isPhoneView()) return;
    if(next !== 'star' && next !== 'local') return;
    if(next === mode){
      if(next === 'local') showLocalView();
      else showMapView('map');
      syncTabs();
      return;
    }
    pendingPrev = mode;
    applyMode(next);
  }

  /* 地图内「虫洞链 / 虫洞表」视图切换：只换视图，不改动当前预警的暂停/恢复状态 */
  function bindMapSw(){
    if(!mapSw) return;
    // 视图按钮被点击：本地视图下先切到星图容器，保持本地预警继续运行
    mapSw.addEventListener('click', function(e){
      var btn = e.target && e.target.closest ? e.target.closest('button[data-sub]') : null;
      if(!btn || !mapSw.contains(btn)) return;
      var sub = btn.getAttribute('data-sub');
      if(sub !== 'chain' && sub !== 'wh') return;
      if(view === 'local'){
        e.preventDefault();
        e.stopPropagation();
        showMapView(sub);
      }
    }, true);
    // 地图脚本切换完子视图后，记录当前视图并同步按钮高亮
    mapSw.addEventListener('click', function(e){
      var btn = e.target && e.target.closest ? e.target.closest('button[data-sub]') : null;
      if(!btn || !mapSw.contains(btn)) return;
      var sub = btn.getAttribute('data-sub');
      if(sub === 'map' || sub === 'chain' || sub === 'wh'){
        view = sub;
        setScreenAttr();
        syncViewTabs(sub);
      }
    });
  }

  /* ---------- 多标签页同时使用两个预警时的提醒 ---------- */
  function activePeerModes(){
    if(isPhoneView()) return [];
    var now = Date.now(), list = [];
    for(var id in peers){
      if(!Object.prototype.hasOwnProperty.call(peers, id)) continue;
      var p = peers[id];
      if(!p || !p.mode || p.mode === mode) continue;
      if(now - (p.lastSeen || 0) > 10 * 60 * 1000) continue;
      list.push({ id: id, mode: p.mode });
    }
    return list;
  }
  function checkPeers(){
    if(isPhoneView() || !mode) return;
    var list = activePeerModes();
    if(!list.length) return;
    for(var i = 0; i < list.length; i++){
      var id = list[i].id;
      if(acceptedPeers[id]) continue;
      if(!modal.hidden && modalPeerId === id) return;
      openCoexist(id, list[i].mode);
      return;
    }
  }
  function openCoexist(peerId, peerMode){
    if(!modal) return;
    modalPeerId = peerId;
    modalPeerMode = peerMode;
    modalPrev = pendingPrev;
    pendingPrev = null;
    var text = document.getElementById('coexistText');
    if(text){
      text.innerHTML = '检测到另一个标签页正在使用<b>「' + MODE_NAME[peerMode] + '」</b>。' +
        '同时运行两个预警会增加电脑负担，但可以同时使用，不会自动暂停当前预警。';
    }
    var back = document.getElementById('coexistCancel');
    if(back){
      if(modalPrev && modalPrev !== mode){
        back.hidden = false;
        back.textContent = '返回' + MODE_NAME[modalPrev];
      } else {
        back.hidden = true;
      }
    }
    modal.hidden = false;
    var ok = document.getElementById('coexistContinue');
    if(ok) try { ok.focus(); } catch(e){}
  }
  function closeCoexist(){
    if(!modal) return;
    modal.hidden = true;
    modalPeerId = ''; modalPrev = null; modalPeerMode = '';
  }

  function bindModal(){
    modal = document.getElementById('coexistModal');
    if(!modal) return;
    var ok = document.getElementById('coexistContinue');
    var cancel = document.getElementById('coexistCancel');
    if(ok) ok.addEventListener('click', function(){
      if(modalPeerId) acceptedPeers[modalPeerId] = true;
      closeCoexist();
      announce('beat');
    });
    if(cancel) cancel.addEventListener('click', function(){
      var back = modalPrev;
      closeCoexist();
      if(back && back !== mode) applyMode(back, { force: true, silent: true });
    });
    document.addEventListener('keydown', function(e){
      if(e.key === 'Escape' && !modal.hidden){ if(ok) ok.click(); }
    });
  }

  function announce(type){
    if(isPhoneView() || !channel || !mode) return;
    try { channel.postMessage({ type: type || 'hello', id: tabId, mode: mode, ts: Date.now() }); } catch(e){}
  }
  function setupChannel(){
    if(isPhoneView()) return;
    if(typeof BroadcastChannel === 'undefined') return;
    try { channel = new BroadcastChannel('eve-web-assistant-tabs'); } catch(e){ channel = null; return; }
    channel.onmessage = function(ev){
      if(isPhoneView()) return;
      var d = ev.data || {};
      if(!d.id || d.id === tabId) return;
      if(d.type === 'bye'){ delete peers[d.id]; return; }
      if(d.type !== 'hello' && d.type !== 'here' && d.type !== 'beat') return;
      peers[d.id] = { mode: d.mode, lastSeen: Date.now() };
      if(d.type === 'hello'){
        // 只回复当前模式；由发起切换/新打开的标签页负责检查并弹出提醒，避免两个标签页同时弹窗
        announce('here');
      } else if(d.type === 'here'){
        setTimeout(checkPeers, 0);
      }
    };
    try { channel.postMessage({ type: 'bye', id: tabId, mode: mode }); } catch(e){}
  }

  /* 手机端始终停留在星图；若从宽屏切到手机宽度，立即退出预警/虫洞链等视图 */
  function enforcePhoneHome(){
    if(!isPhoneView()) return;
    if(window.WCChatAlert && window.WCChatAlert.pause) window.WCChatAlert.pause();
    if(window.LocalAlert && window.LocalAlert.pause) window.LocalAlert.pause();
    if(mode !== 'star' || view !== 'map'){
      mode = 'star';
      saveScreenMode(mode);
      htmlEl.setAttribute('data-view-mode', mode);
      document.title = MODE_TITLE[mode];
      showMapView('map');
      syncTabs();
    }
    if(localView) localView.hidden = true;
    if(app) app.classList.remove('mode-hidden');
  }

  function init(){
    app = document.getElementById('app');
    localView = document.getElementById('localView');
    mapSw = document.getElementById('mapSw');
    localSlot = document.getElementById('localSwSlot');
    sideEl = document.getElementById('side');
    sideNav = document.getElementById('sideNav');
    stageEl = document.getElementById('stage');
    localCard = document.getElementById('localAlertCard');
    if(mapSw){
      swHome = mapSw.parentNode;
      swNext = mapSw.nextSibling;
    }
    bindModal();
    setupChannel();

    var list = tabs();
    for(var i = 0; i < list.length; i++){
      list[i].addEventListener('click', function(){
        requestMode(this.getAttribute('data-mode-tab'));
      });
    }
    bindMapSw();

    // 初始子视图按地图脚本初始化后的状态记录（默认沿用地图中的当前子视图）
    if(mapSw){
      var pressed = mapSw.querySelector('button[data-sub="chain"][aria-pressed="true"]') ? 'chain' :
                    mapSw.querySelector('button[data-sub="wh"][aria-pressed="true"]') ? 'wh' : 'map';
      view = pressed;
    }

    // 本地预警卡片标签与舞台尺寸监听
    watchLocalNav();
    watchStageSize();
    window.addEventListener('resize', function(){
      enforcePhoneHome();
      onViewportResize();
      schedulePosition();
    });
    // 本地预警屏折叠右侧栏后，点击星图的「展开工具」按钮时优先恢复本地预警卡片
    document.addEventListener('click', function(e){
      if(view !== 'local' || isMobileLayout() || isPhoneView()) return;
      var t = e.target && e.target.closest ? e.target.closest('#toolsOpen') : null;
      if(!t) return;
      e.preventDefault();
      if(e.stopImmediatePropagation) e.stopImmediatePropagation();
      e.stopPropagation();
      scheduleSelectLocal();
      schedulePosition();
    }, true);

    var initial = 'star';
    if(!isPhoneView()){
      try {
        var q = new URLSearchParams(location.search);
        if(q.get('mode') === 'local' || location.hash === '#local') initial = 'local';
        else if(q.get('mode') === 'star') initial = 'star';
        else {
          var savedMode = loadScreenMode();
          if(savedMode) initial = savedMode;
        }
      } catch(e){}
    }
    applyMode(initial, { force: true });
    window.addEventListener('pagehide', function(){ announce('bye'); });
    window.addEventListener('beforeunload', function(){ announce('bye'); });
    if(!isPhoneView()) setInterval(function(){ announce('beat'); }, 15000);
  }

  window.EVEModeSwitch = {
    getMode: function(){ return mode; },
    getView: function(){ return view; },
    setMode: requestMode,
    setView: function(sub){
      if(isPhoneView()){
        if(sub !== 'map') return;
        showMapView('map');
        return;
      }
      if(sub === 'local'){ if(mode === 'local') showLocalView(); } else showMapView(sub);
    },
    openActivity: openActivity,
    _debug: { applyMode: applyMode, peers: peers, checkPeers: checkPeers }
  };

  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else setTimeout(init, 0);
})();
