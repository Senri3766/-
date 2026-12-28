/* Pip-Boy 3000 MARK IV theme override (local offline Chinese build).
   Matched to the local EVE warning page UI palette (#2bff8a / #a6ffcb / #c9ffdc on #040805).
   UI chrome stays phosphor green, while functional map/layer colours keep the original
   distinct palette (security spectrum, sovereignty, routes, hubs, alerts). No extra network access. */
(function () {
  'use strict';
  var doc = document.documentElement;

  function forceAttrs() {
    doc.setAttribute('data-theme', 'graphite');
    doc.removeAttribute('data-accent');
    var m = doc.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', '#040805');
  }
  forceAttrs();

  var T = window.WCTheme;
  if (!T) return;

  // Lock the theme selector to the Pip-Boy look; keep the text-size option working.
  var origGet = T.get.bind(T);
  var origSet = T.set.bind(T);
  T.get = function () {
    var v = origGet() || {};
    return { t: 'graphite', a: '', cvd: !!v.cvd, fz: v.fz || '' };
  };
  T.set = function (o) {
    var n = {};
    if (o) for (var k in o) n[k] = o[k];
    n.t = 'graphite';
    n.a = '';
    origSet(n);
    forceAttrs();
  };

  var origPal = T.pal.bind(T);
  T.pal = function () {
    var p = origPal() || {};
    var q = {};
    var cvd = !!(origGet() || {}).cvd;
    for (var k in p) q[k] = p[k];
    // Green CRT screen/chrome only; all data colours below stay distinct.
    q.bg = '#040805';
    q.ink = '#dcffe9';
    q.spark = '#f2fff7';
    q.halo = 'rgba(3, 7, 4, 0.92)';
    q.empire = '#0a1710';
    q.off = '#06100a';
    q.good = cvd ? '#4aa3ff' : '#5fae7b';
    q.bad = cvd ? '#ff6257' : '#e0675c';
    q.alarm = '#d94840';
    q.amber = '#d39a45';
    q.iskB = '#62c6f2';
    q.iskH = ['#fff4bd', '#ffcf4d', '#e39a24'];
    q.iskGlow = 'rgba(255, 196, 64, 0.8)';
    q.rainbow = [95, 66];
    q.hub = { turnur: '#58b39f', thera: '#b08ad8', chain: '#e0a040' };
    q.route = { short: cvd ? '#f0b24a' : '#6ea8dc', safe: cvd ? '#4aa3ff' : '#5fae7b' };
    q.poch = '#d0606b';
    q.pochFill = '#a84a54';
    q.camp = '#d9822b';
    q.inc = '#8fc24a';
    q.avoid = cvd ? '#ff6257' : '#e0675c';
    q.npc = '#8c9186';
    q.neutral = '#a7b3aa';
    q.heat = ['#43413e', '#8c7650', '#e0873a', '#e23b2e', '#9e0a12'];
    q.gate = '150, 147, 141';
    q.gateA = [0.4, 0.24];
    q.region = 'rgba(228, 225, 219, 0.55)';
    q.regionPoch = 'rgba(214, 120, 128, 0.9)';
    q.cons = 'rgba(185, 200, 190, 0.85)';
    q.sysHi = 'rgba(205, 215, 208, 0.85)';
    q.sysLo = 'rgba(236, 243, 238, 0.95)';
    q.land = [0.07, 0.035];
    q.soften = 0.28;
    q.indieSat = 40;
    q.caps = false;
    q.glow = false;
    q.chart = {
      line: '#6ea8dc', band: 'rgba(110, 168, 220, 0.12)', vol: '#3d6a93',
      volOn: '#6ea8dc', grid: '#1a3324', surface: '#06100a', cross: '#d9e6dd'
    };
    q.heatUp = cvd ? ['#1e3a8a', '#1d4ed8', '#2563eb', '#3b82f6'] : ['#004c3d', '#00614d', '#00765c', '#00886a'];
    q.heatDown = ['#672a24', '#852f28', '#a5342b', '#bf372e'];
    q.heatMid = '#24352a';
    q.heatNone = '#07130c';
    q.sec = cvd ? ['#a855f7', '#fb923c', '#f97316', '#ea580c', '#c2410c', '#93c5fd', '#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8', '#1e40af'] : ['#8d3264', '#731f1f', '#bb1116', '#ce440f', '#dc6d07', '#f3fd82', '#71e554', '#60dba3', '#4ecef8', '#399aeb', '#2c75e1'];
    q.accent = '#2bff8a';
    return q;
  };
})();