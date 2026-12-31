(function(){
'use strict';

/* =====================================================================
 *  常量 & 状态
 * ===================================================================== */
/* 本版只保留「敌对」一类：中立、友军图标在引擎里直接丢弃，不计数也不报警 */
var HOSTILE_COLOR = '#ff4d2e';
var PREF_KEY = 'eve-local-alert:prefs';

var state = {
  mode: 'none',          // none | live（live = 已共享窗口画面）
  srcEl: null,
  srcW: 0, srcH: 0,
  stream: null,
  region: null,          // {x,y,w,h} 源像素坐标
  preview: null,         // 拖动中的临时选区
  view: { sx:1, sy:1, dw:0, dh:0 },
  fps: 1,               // 固定 1 帧/秒
  sensitivity: 6,
  volume: 0.8,
  muted: false,          // 已消音（只对消音那一刻的敌对数量生效）
  mutedBase: 0,          // 消音时的敌对数量；红色数量一变就解除消音并重新开始警报
  stale: false,
  paused: false,         // 暂停识别（保留共享画面与选区）
  tracks: new Map(),
  nextTrackId: 1,
  counts: { hostile:0 },
  lastSuccessAt: 0,      // performance.now 基准
  lastSuccessWall: 0,    // Date.now 基准
  lastMs: 0,
  lastIconCount: 0,
  lastVideoTime: -1,
  lastVideoFrameAt: 0,
  loopTimer: null,
  mutedReason: ''
};

var drag = null;
var loopTimer = null;
var active = false;              // 合并为单页后，仅在切到「本地预警」时运行
var uiTimer = null;
var localTickWorker = null;
var localTickWorkerUrl = '';
var tickFallbackTimer = null;

function $(id){ return document.getElementById(id); }
function clamp(v,a,b){ return v<a?a:(v>b?b:v); }
function round(v){ return Math.round(v); }

/* =====================================================================
 *  识别引擎（纯 JS：强掩膜分割 + 致密方窗 + 淡图标字形回推 + 颜色分类）
 * ===================================================================== */
var Engine = (function(){
  var STRONG = 20;           // 强前景阈值（0-255 亮度差）
  var stackBuf = null;

  function rgbHue(r,g,b){
    var mx = Math.max(r,g,b), mn = Math.min(r,g,b), d = mx-mn;
    if(d === 0) return 0;
    var h;
    if(mx === r) h = ((g-b)/d) % 6;
    else if(mx === g) h = (b-r)/d + 2;
    else h = (r-g)/d + 4;
    h *= 60; if(h < 0) h += 360;
    return h;
  }

  function analyze(data, W, H, contrastTh){
    var N = W*H, i, x, y, p;
    if(N < 64) return [];

    /* 1. 背景色：采样中位数 */
    var step = Math.max(1, Math.floor(Math.sqrt(N/6000)));
    var sr = [], sg = [], sb = [];
    for(y=0; y<H; y+=step){
      for(x=0; x<W; x+=step){
        p = (y*W+x)*4;
        sr.push(data[p]); sg.push(data[p+1]); sb.push(data[p+2]);
      }
    }
    sr.sort(function(a,b){return a-b;}); sg.sort(function(a,b){return a-b;}); sb.sort(function(a,b){return a-b;});
    var bgR = sr[sr.length>>1], bgG = sg[sg.length>>1], bgB = sb[sb.length>>1];

    /* 2. 与背景的差异图 */
    var diff = new Uint8Array(N);
    for(i=0, p=0; i<N; i++, p+=4){
      var d0 = data[p]-bgR, d1 = data[p+1]-bgG, d2 = data[p+2]-bgB;
      var m = d0<0?-d0:d0;
      var v = d1<0?-d1:d1; if(v>m) m=v;
      v = d2<0?-d2:d2; if(v>m) m=v;
      diff[i] = m>255?255:m;
    }

    /* 3. 强掩膜连通域 */
    var mask = new Uint8Array(N);
    for(i=0;i<N;i++) mask[i] = diff[i] > STRONG ? 1 : 0;
    var vis = new Uint8Array(N);
    if(!stackBuf || stackBuf.length < N) stackBuf = new Int32Array(N);
    var stack = stackBuf;
    var comps = [];
    for(i=0;i<N;i++){
      if(!mask[i] || vis[i]) continue;
      var sp = 0; stack[sp++] = i; vis[i] = 1;
      var minx = W, maxx = 0, miny = H, maxy = 0, area = 0;
      while(sp > 0){
        var q = stack[--sp]; area++;
        var qy = (q/W)|0, qx = q - qy*W;
        if(qx < minx) minx = qx; if(qx > maxx) maxx = qx;
        if(qy < miny) miny = qy; if(qy > maxy) maxy = qy;
        if(qx > 0){ var n1 = q-1; if(mask[n1] && !vis[n1]){ vis[n1]=1; stack[sp++]=n1; } }
        if(qx < W-1){ var n2 = q+1; if(mask[n2] && !vis[n2]){ vis[n2]=1; stack[sp++]=n2; } }
        if(qy > 0){ var n3 = q-W; if(mask[n3] && !vis[n3]){ vis[n3]=1; stack[sp++]=n3; } }
        if(qy < H-1){ var n4 = q+W; if(mask[n4] && !vis[n4]){ vis[n4]=1; stack[sp++]=n4; } }
      }
      comps.push(minx, miny, maxx, maxy, area);
    }

    /* 4. 组件分类：亮点图标 / 致密方窗 / 淡图标字形 */
    var bright = [], glyphs = [];
    for(var ci=0; ci<comps.length; ci+=5){
      var x0 = comps[ci], y0 = comps[ci+1], x1 = comps[ci+2], y1 = comps[ci+3], cArea = comps[ci+4];
      var cw = x1-x0+1, ch = y1-y0+1, fill = cArea/(cw*ch);
      if(cw <= 40 && ch <= 40 && cArea >= 5) glyphs.push([x0,y0,x1,y1,cArea]);
      if(cw < 6 || ch < 6 || cw > 80 || ch > 80) continue;
      var asp = cw/ch;
      if(asp >= 0.72 && asp <= 1.45 && fill >= 0.75){ bright.push([x0,y0,x1,y1,0]); continue; }
      /* 粘连 / 带光晕的图标：在包围盒里找最密的方形子窗 */
      if(Math.min(cw,ch) >= 6 && fill >= 0.30 && cw*ch <= 6400){
        var iw = cw+1;
        var integ = new Int32Array((cw+1)*(ch+1));
        for(y=0;y<ch;y++){
          var rowSum = 0;
          for(x=0;x<cw;x++){
            rowSum += mask[(y0+y)*W + (x0+x)];
            integ[(y+1)*iw + (x+1)] = integ[y*iw + (x+1)] + rowSum;
          }
        }
        var best = null;
        for(var s = Math.min(cw,ch); s >= 6 && !best; s--){
          for(var j=0; j<=ch-s; j++){
            for(var k2=0; k2<=cw-s; k2++){
              var sum = integ[(j+s)*iw+(k2+s)] - integ[j*iw+(k2+s)] - integ[(j+s)*iw+k2] + integ[j*iw+k2];
              var dens = sum/(s*s);
              if(dens >= 0.85 && (!best || s > best[2] || (s === best[2] && dens > best[3]))) best = [x0+k2, y0+j, s, dens];
            }
          }
          if(best && best[2] === s) break;
        }
        if(best) bright.push([best[0], best[1], best[0]+best[2]-1, best[1]+best[2]-1, 0]);
      }
    }

    /* 5. 图标尺寸中位数（用于回推淡图标的完整方框） */
    var S = 13;
    if(bright.length){
      var sizes = bright.map(function(b){ return ((b[3]-b[1]+1)+(b[2]-b[0]+1))/2; }).sort(function(a,b){return a-b;});
      S = Math.round(sizes[sizes.length>>1]);
    }
    S = clamp(S, 8, 64);

    /* 6. 淡图标：把小小的白色字形组件还原成 S×S 的图标框 */
    var gc = glyphs.filter(function(g){
      return (g[2]-g[0]+1) <= S*0.9 && (g[3]-g[1]+1) <= S*0.65 && g[4] >= 5;
    });
    var used = new Array(gc.length), glyphRects = [];
    for(i=0;i<gc.length;i++){
      if(used[i]) continue; used[i] = true;
      var g = gc[i], gcx = (g[0]+g[2])/2, gcy = (g[1]+g[3])/2;
      var gx0 = g[0], gx1 = g[2], gy0 = g[1], gy1 = g[3];
      for(var j2=i+1;j2<gc.length;j2++){
        if(used[j2]) continue;
        var g2 = gc[j2], c2x = (g2[0]+g2[2])/2, c2y = (g2[1]+g2[3])/2;
        if(Math.abs(c2y-gcy) <= S*0.95 && Math.abs(c2x-gcx) <= S*0.9){
          used[j2] = true;
          if(g2[0]<gx0) gx0=g2[0]; if(g2[2]>gx1) gx1=g2[2];
          if(g2[1]<gy0) gy0=g2[1]; if(g2[3]>gy1) gy1=g2[3];
        }
      }
      var ccx = (gx0+gx1)/2, ccy = (gy0+gy1)/2;
      var rx0 = Math.round(ccx - S/2 + 0.5), ry0 = Math.round(ccy - S/2 + 0.5);
      glyphRects.push([rx0, ry0, rx0+S-1, ry0+S-1, 1]);
    }

    /* 7. 候选图标：对比度、淡图标覆盖率、颜色分类 */
    var rects = bright.concat(glyphRects);
    var cands = [];
    for(var ri=0; ri<rects.length; ri++){
      var r = rects[ri];
      var rx = Math.max(0, r[0]), ry = Math.max(0, r[1]);
      var rx1 = Math.min(W-1, r[2]), ry1 = Math.min(H-1, r[3]);
      var rw = rx1-rx+1, rh = ry1-ry+1;
      if(rw < 6 || rh < 6) continue;
      var faint = r[4] === 1;
      var sumD = 0, cnt = 0, covN = 0, total = 0;
      var chromas = [], pix = [];
      for(y=ry; y<=ry1; y++){
        for(x=rx; x<=rx1; x++){
          var idx = y*W + x, pp = idx*4, dd = diff[idx]; total++;
          if(dd >= 9) covN++;
          var rr = data[pp], gg = data[pp+1], bb = data[pp+2];
          var mn = rr<gg ? (rr<bb?rr:bb) : (gg<bb?gg:bb);
          if(mn > 150) continue;                       // 跳过白色字形
          sumD += dd; cnt++;
          var mx2 = rr>gg ? (rr>bb?rr:bb) : (gg>bb?gg:bb);
          chromas.push(mx2-mn); pix.push(rr,gg,bb);
        }
      }
      if(cnt < 8) continue;
      var meanD = sumD/cnt;
      if(meanD < contrastTh) continue;
      if(faint && (covN/total) < 0.55) continue;       // 淡图标必须有均匀的浅色底

      /* 取色度最高的 20% 像素求平均色（黑底彩字形也能取到字形颜色） */
      var kk = Math.max(8, Math.floor(cnt*0.2));
      var order = new Array(chromas.length);
      for(i=0;i<order.length;i++) order[i] = i;
      order.sort(function(a,b){ return chromas[b]-chromas[a]; });
      var sr2=0, sg2=0, sb2=0, topc=0;
      for(i=0;i<kk;i++){
        var oi = order[i];
        sr2 += pix[oi*3]; sg2 += pix[oi*3+1]; sb2 += pix[oi*3+2]; topc += chromas[oi];
      }
      topc /= kk;
      /* 只保留红色系敌对：灰色（中立）和绿／蓝／紫（友军）在此直接丢弃，不进入候选、不计数、不报警 */
      if(topc < 14) continue;                          // 色度太低 → 中立（灰），忽略
      var hue = rgbHue(sr2/kk, sg2/kk, sb2/kk);
      var isHostile = (hue >= 325 || hue < 65 || (hue >= 150 && hue < 188));
      if(!isHostile) continue;                         // 绿／蓝／紫等其他色相 → 友军，忽略
      cands.push({ x:rx, y:ry, w:rw, h:rh, meanD:meanD, cls:'hostile', hue:hue, topc:topc });
    }

    /* 8. 去重（淡图标框与亮点框重叠时保留大的那个） */
    cands.sort(function(a,b){ return b.w*b.h - a.w*a.h; });
    var keep = [];
    for(i=0;i<cands.length;i++){
      var c = cands[i], dup = false;
      var ccx2 = c.x + c.w/2, ccy2 = c.y + c.h/2;
      for(var ki=0; ki<keep.length; ki++){
        var kp = keep[ki], kx = kp.x + kp.w/2, ky = kp.y + kp.h/2;
        if(Math.abs(ccx2-kx) < 0.6*Math.max(c.w,kp.w) && Math.abs(ccy2-ky) < 0.6*Math.max(c.h,kp.h)){ dup = true; break; }
      }
      if(!dup) keep.push(c);
    }
    keep.sort(function(a,b){ return (a.y + a.h/2) - (b.y + b.h/2); });

    /* 9. 按行聚合：同一行的多个敌对图标只算一名敌对飞行员（此时候选已全部是敌对） */
    var rows = [];
    for(i=0;i<keep.length;i++){
      var cc = keep[i], yc = cc.y + cc.h/2, placed = false;
      for(j2=0;j2<rows.length;j2++){
        var rw2 = rows[j2];
        if(Math.abs(rw2.yc - yc) <= 0.55*Math.max(rw2.h, cc.h) &&
           !(cc.x > rw2.x + rw2.w + 2 || cc.x + cc.w + 2 < rw2.x)){
          rw2.items.push(cc);
          var nn = rw2.items.length;
          rw2.yc = (rw2.yc*(nn-1) + yc)/nn;
          rw2.x = Math.min(rw2.x, cc.x);
          rw2.w = Math.max(rw2.x + rw2.w, cc.x + cc.w) - rw2.x;
          rw2.h = Math.max(rw2.h, cc.h);
          placed = true; break;
        }
      }
      if(!placed) rows.push({ yc:yc, x:cc.x, w:cc.w, h:cc.h, items:[cc] });
    }
    var out = [];
    for(i=0;i<rows.length;i++){
      var rr2 = rows[i];
      out.push({ yc: rr2.yc, h: rr2.h, items: rr2.items });
    }
    out.sort(function(a,b){ return a.yc - b.yc; });
    return out;
  }

  return { analyze: analyze };
})();

/* =====================================================================
 *  画面源管理
 * ===================================================================== */
var videoEl, overlayEl, overlayCtx, cropCanvas, cropCtx;

/* 共享窗口选好后，Chrome 会把被选中的窗口抬到最前面；
   这里把焦点拉回本页面并持续约 2 秒，让用户停留在网页上继续框选，不被选中的窗口盖住 */
var focusKeeper = null;
function bringPageToFront(){
  if(focusKeeper){ clearInterval(focusKeeper); focusKeeper = null; }
  var until = performance.now() + 2200, stable = 0;
  function pull(){
    try { window.focus(); } catch(e){}
    if(document.hasFocus()) stable++; else stable = 0;
    if(stable >= 3 || performance.now() > until){
      if(focusKeeper){ clearInterval(focusKeeper); focusKeeper = null; }
    }
  }
  pull();
  focusKeeper = setInterval(pull, 160);
}

function toast(msg, ms){
  var t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._tm); toast._tm = setTimeout(function(){ t.classList.remove('show'); }, ms || 2400);
}

function resetTracking(){
  state.tracks.clear(); state.counts = { hostile:0 };
  state.lastIconCount = 0; state.lastMs = 0;
  alarmStop();
  if(state.muted) state.muted = false;
  state.mutedBase = 0;
}

/* 目前只有一种画面源：共享的窗口画面（live） */
function applySource(mode, el, w, h){
  state.mode = mode; state.srcEl = el; state.srcW = w; state.srcH = h;
  state.region = null; state.preview = null; state.stale = false; state.paused = false;
  state.lastSuccessAt = 0; state.lastSuccessWall = 0; state.lastVideoTime = -1; state.lastVideoFrameAt = performance.now();
  resetTracking();
  videoEl.hidden = false; videoEl.style.display = 'block';
  $('viewport').style.display = 'block';
  $('stageEmpty').style.display = 'none';
  layoutViewport();
  syncControls();
  render();
}

/* 暂停/恢复识别：保留共享画面与选区，暂停时停止采集与报警 */
function setPaused(v, silent){
  if(state.mode === 'none') return;
  v = !!v;
  if(state.paused === v){ render(); return; }
  state.paused = v;
  state.stale = false;
  state.lastSuccessAt = 0; state.lastSuccessWall = 0;
  if(!v){
    state.lastVideoFrameAt = performance.now();
    state.lastVideoTime = -1;
  }
  resetTracking();
  drawOverlay();
  render();
  if(!silent) toast(v ? '已暂停识别 · 滑块切回「开启」恢复' : '已开启识别');
}

async function startShare(){
  if(!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia){
    toast('当前浏览器不支持窗口共享，请使用桌面版 Chrome 或 Edge 打开本页面'); return;
  }
  Audio_.unlock();
  var stream = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 10 }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    });
  } catch(err){
    if(err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) toast('已取消共享窗口');
    else toast('无法开始共享：' + (err && err.message ? err.message : err));
    return;
  }
  if(!active){ try { stream.getTracks().forEach(function(t){ t.stop(); }); } catch(e){} return; }
  bringPageToFront();   /* 选完共享窗口立刻把焦点拉回本页，停留在网页上 */
  stopStreamOnly();
  state.stream = stream;
  videoEl.srcObject = stream;
  try { await videoEl.play(); } catch(e){}
  var track = stream.getVideoTracks()[0];
  if(track){
    track.addEventListener('ended', function(){
      if(state.stream === stream) onShareEnded();
    });
  }
  var ready = function(){
    if(!videoEl.videoWidth){ setTimeout(ready, 120); return; }
    applySource('live', videoEl, videoEl.videoWidth, videoEl.videoHeight);
    toast('已共享画面 · 请在画面上拖动框选图标列', 3200);
  };
  ready();
}

function onShareEnded(){
  stopStreamOnly();
  if(state.mode === 'live'){
    state.mode = 'none'; state.srcEl = null; state.region = null; state.preview = null;
    state.paused = false;
    resetTracking(); state.stale = false;
    showEmpty();
    render();
    toast('共享已停止');
  }
}

function stopStreamOnly(){
  if(state.stream){
    try { state.stream.getTracks().forEach(function(t){ t.stop(); }); } catch(e){}
    state.stream = null;
  }
  try { videoEl.srcObject = null; } catch(e){}
}

function stopSource(){
  stopStreamOnly();
  state.mode = 'none'; state.srcEl = null; state.srcW = 0; state.srcH = 0;
  state.region = null; state.preview = null; state.stale = false; state.paused = false;
  resetTracking();
  showEmpty();
  render();
}

function showEmpty(){
  $('viewport').style.display = 'none';
  $('stageEmpty').style.display = '';
  var cv = overlayEl; cv.width = 1; cv.height = 1;
}

/* =====================================================================
 *  选区管理
 * ===================================================================== */
function normalizeRect(x0,y0,x1,y1){
  var ax = clamp(Math.min(x0,x1), 0, state.srcW), bx = clamp(Math.max(x0,x1), 0, state.srcW);
  var ay = clamp(Math.min(y0,y1), 0, state.srcH), by = clamp(Math.max(y0,y1), 0, state.srcH);
  return { x: Math.round(ax), y: Math.round(ay), w: Math.round(bx-ax), h: Math.round(by-ay) };
}

function clampRegion(r){
  var w = clamp(Math.round(r.w), 1, state.srcW), h = clamp(Math.round(r.h), 1, state.srcH);
  var x = clamp(Math.round(r.x), 0, state.srcW - w), y = clamp(Math.round(r.y), 0, state.srcH - h);
  return { x:x, y:y, w:w, h:h };
}

function setRegion(r, reset){
  if(!r || state.mode === 'none') return;
  var nr = clampRegion(r);
  var old = state.region;
  var bigChange = !old || Math.abs(old.x-nr.x) > 8 || Math.abs(old.y-nr.y) > 8 ||
                  Math.abs(old.w-nr.w) > 8 || Math.abs(old.h-nr.h) > 8;
  state.region = nr;
  if(reset && state.paused){
    /* 重新框选后自动恢复开启，符合“拖动完成即开始识别” */
    state.paused = false; state.stale = false;
    state.lastSuccessAt = 0; state.lastSuccessWall = 0;
    state.lastVideoFrameAt = performance.now(); state.lastVideoTime = -1;
  }
  if(reset || bigChange) resetTracking();
  syncInputs(); syncControls(); drawOverlay(); render();
}

function clearRegion(msg){
  state.region = null; state.preview = null;
  resetTracking();
  syncInputs(); syncControls(); drawOverlay(); render();
  if(msg) toast(msg);
}

function nudge(dx, dy){
  if(!state.region) return;
  var r = state.region;
  var nx = clamp(r.x + dx, 0, state.srcW - r.w), ny = clamp(r.y + dy, 0, state.srcH - r.h);
  if(nx === r.x && ny === r.y) return;
  /* 小位移不重置跟踪（跟踪与图标对比有约半个图标的容差，位移 1-10px 仍可匹配） */
  state.region = { x:nx, y:ny, w:r.w, h:r.h };
  syncInputs(); drawOverlay(); render();
}

function syncInputs(){
  var r = state.region;
  var dis = !r;
  ['inX','inY','inW','inH'].forEach(function(id){ $(id).disabled = dis; });
  if(r){ $('inX').value = r.x; $('inY').value = r.y; $('inW').value = r.w; $('inH').value = r.h; }
  else { $('inX').value = 0; $('inY').value = 0; $('inW').value = 0; $('inH').value = 0; }
}

function applyInputs(){
  if(state.mode === 'none') return;
  var x = parseInt($('inX').value,10), y = parseInt($('inY').value,10);
  var w = parseInt($('inW').value,10), h = parseInt($('inH').value,10);
  if(!isFinite(x)||!isFinite(y)||!isFinite(w)||!isFinite(h)){ toast('请输入有效的坐标和宽高'); return; }
  if(w < 6 || h < 6){ toast('选区宽高至少为 6 像素'); return; }
  if(x < 0 || y < 0 || x+w > state.srcW || y+h > state.srcH){ toast('选区超出画面范围（' + state.srcW + ' × ' + state.srcH + '）'); return; }
  setRegion({x:x, y:y, w:w, h:h});
  toast('已应用区域 ' + x + ', ' + y + ' · ' + w + ' × ' + h);
}

/* =====================================================================
 *  视图与叠加层
 * ===================================================================== */
function layoutViewport(){
  if(state.mode === 'none' || !state.srcW){ return; }
  var box = $('stageInner');
  var cs = getComputedStyle(box);
  var padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
  var padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
  var availW = Math.max(40, box.clientWidth - padL - padR - 20);
  var availH = Math.max(40, box.clientHeight - padT - padB - 20);
  var scale = Math.min(availW/state.srcW, availH/state.srcH);
  scale = Math.max(scale, 0.05);
  var dw = Math.max(1, Math.floor(state.srcW*scale)), dh = Math.max(1, Math.floor(state.srcH*scale));
  var vp = $('viewport');
  vp.style.width = dw + 'px'; vp.style.height = dh + 'px';
  state.view = { sx: dw/state.srcW, sy: dh/state.srcH, dw: dw, dh: dh };
  var dpr = Math.min(window.devicePixelRatio || 1, 2);
  overlayEl.width = Math.max(1, Math.round(dw*dpr));
  overlayEl.height = Math.max(1, Math.round(dh*dpr));
  overlayEl._dpr = dpr;
  drawOverlay();
}

function drawOverlay(){
  if(state.mode === 'none' || !state.srcW) return;
  var ctx = overlayCtx, dpr = overlayEl._dpr || 1;
  var W = state.view.dw, H = state.view.dh, sx = state.view.sx, sy = state.view.sy;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  var r = state.preview || state.region;
  var paused = !!state.paused;
  if(r){
    /* 选区外部压暗 */
    ctx.fillStyle = 'rgba(2, 6, 3, 0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(r.x*sx, r.y*sy, r.w*sx, r.h*sy);
    ctx.fill('evenodd');
  }
  if(r){
    /* 选区边框（监控中荧光绿，暂停时黄色） */
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = paused ? '#ffd666' : '#2bff8a';
    ctx.shadowColor = paused ? 'rgba(255,214,102,.65)' : 'rgba(43,255,138,.7)'; ctx.shadowBlur = 8;
    ctx.strokeRect(r.x*sx + 0.5, r.y*sy + 0.5, r.w*sx - 1, r.h*sy - 1);
    ctx.shadowBlur = 0;
    /* 8 个手柄 */
    if(!state.preview){
      var hs = handlePoints(r);
      for(var i=0;i<hs.length;i++){
        var hx = hs[i].x*sx, hy = hs[i].y*sy;
        ctx.fillStyle = paused ? '#fff3cc' : '#e2ffee';
        ctx.strokeStyle = paused ? '#9a7b2b' : '#147a44';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.rect(hx-4, hy-4, 8, 8);
        ctx.fill(); ctx.stroke();
      }
    }
  }
  /* 已跟踪敌对飞行员的识别框（只给敌对图标画框，中立／友军不显示） */
  var now = performance.now();
  state.tracks.forEach(function(t){
    if(now - t.lastSeen > 1400) return;
    var col = HOSTILE_COLOR;
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.92;
    for(var k=0;k<t.items.length;k++){
      var it = t.items[k];
      ctx.strokeRect(it.x*sx - 1, it.y*sy - 1, it.w*sx + 2, it.h*sy + 2);
    }
    ctx.globalAlpha = 1;
  });
}

function handlePoints(r){
  var x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  var mx = (x0+x1)/2, my = (y0+y1)/2;
  return [
    { k:'nw', x:x0, y:y0 }, { k:'n', x:mx, y:y0 }, { k:'ne', x:x1, y:y0 },
    { k:'e', x:x1, y:my }, { k:'se', x:x1, y:y1 }, { k:'s', x:mx, y:y1 },
    { k:'sw', x:x0, y:y1 }, { k:'w', x:x0, y:my }
  ];
}

/* =====================================================================
 *  指针交互：拖动新建 / 移动 / 8 向缩放
 * ===================================================================== */
function toSrc(e){
  var rc = overlayEl.getBoundingClientRect();
  return {
    x: (e.clientX - rc.left) / rc.width * state.srcW,
    y: (e.clientY - rc.top) / rc.height * state.srcH
  };
}

function hitHandle(p){
  if(!state.region) return null;
  var r = state.region;
  var rc = overlayEl.getBoundingClientRect();
  var tolX = 11 / (rc.width / state.srcW);
  var tolY = 11 / (rc.height / state.srcH);
  /* 小选区时收窄容差，避免整块都被手柄“吃掉” */
  var tol = Math.min(Math.max(tolX, tolY), Math.max(3, 0.26 * Math.min(r.w, r.h)));
  var hs = handlePoints(r);
  for(var i=0;i<hs.length;i++){
    if(Math.abs(p.x - hs[i].x) <= tol && Math.abs(p.y - hs[i].y) <= tol) return hs[i].k;
  }
  return null;
}

function insideRect(p, r){
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

function onPointerDown(e){
  if(state.mode === 'none' || !state.srcW) return;
  if(e.button !== undefined && e.button !== 0) return;
  Audio_.unlock();
  e.preventDefault();
  overlayEl.setPointerCapture(e.pointerId);
  var p = toSrc(e);
  var type = 'new', orig = null;
  if(state.region){
    var h = hitHandle(p);
    if(h){ type = h; orig = { x:state.region.x, y:state.region.y, w:state.region.w, h:state.region.h }; }
    else if(insideRect(p, state.region)){ type = 'move'; orig = { x:state.region.x, y:state.region.y, w:state.region.w, h:state.region.h }; }
  }
  drag = { type: type, sx: p.x, sy: p.y, orig: orig, lx: p.x, ly: p.y, moved: 0 };
  if(type === 'new'){ state.preview = { x:p.x, y:p.y, w:0, h:0 }; }
}

function onPointerMove(e){
  if(state.mode === 'none' || !state.srcW) return;
  var p;
  if(!drag){
    /* 仅更新鼠标指针样式 */
    p = toSrc(e);
    var cur = 'crosshair';
    if(state.region){
      var hh = hitHandle(p);
      if(hh){ cur = (hh === 'n' || hh === 's') ? 'ns-resize' : (hh === 'e' || hh === 'w') ? 'ew-resize' : (hh === 'nw' || hh === 'se') ? 'nwse-resize' : 'nesw-resize'; }
      else if(insideRect(p, state.region)) cur = 'move';
    }
    if(overlayEl.style.cursor !== cur) overlayEl.style.cursor = cur;
    return;
  }
  e.preventDefault();
  p = toSrc(e);
  drag.moved += Math.abs(p.x - drag.lx) + Math.abs(p.y - drag.ly);
  drag.lx = p.x; drag.ly = p.y;
  var r;
  if(drag.type === 'new'){
    r = normalizeRect(drag.sx, drag.sy, p.x, p.y);
    state.preview = r;
  } else if(drag.type === 'move'){
    var o = drag.orig;
    r = { x: clamp(o.x + (p.x - drag.sx), 0, state.srcW - o.w), y: clamp(o.y + (p.y - drag.sy), 0, state.srcH - o.h), w: o.w, h: o.h };
    state.preview = r;
  } else {
    var o2 = drag.orig;
    var l = o2.x, t = o2.y, rr = o2.x + o2.w, bb = o2.y + o2.h;
    var MIN = 6;
    if(drag.type.indexOf('w') >= 0) l = clamp(p.x, 0, rr - MIN);
    if(drag.type.indexOf('e') >= 0) rr = clamp(p.x, l + MIN, state.srcW);
    if(drag.type.indexOf('n') >= 0) t = clamp(p.y, 0, bb - MIN);
    if(drag.type.indexOf('s') >= 0) bb = clamp(p.y, t + MIN, state.srcH);
    r = { x: Math.round(l), y: Math.round(t), w: Math.round(rr - l), h: Math.round(bb - t) };
    state.preview = r;
  }
  drawOverlay();
}

function onPointerUp(e){
  if(!drag) return;
  var d = drag; drag = null;
  try { overlayEl.releasePointerCapture(e.pointerId); } catch(err){}
  var r = state.preview;
  state.preview = null;
  if(d.type === 'new'){
    if(!r || r.w < 5 || r.h < 5){
      /* 单击画面但未拖出选区：不暂停识别 */
      drawOverlay();
      return;
    }
    setRegion(r, true);
    return;
  }
  /* 已有选区上的“单击”（没有实际拖动距离）：不暂停识别 */
  if(d.moved < 3){
    /* 已有选区上的单击不算暂停，保持当前监控状态 */
    drawOverlay();
    return;
  }
  if(r){ setRegion(r, false); }
  drawOverlay();
}

/* =====================================================================
 *  跟踪（跨帧保持，容忍图标闪烁）
 * ===================================================================== */
var HOLD_MS = 2600, EXPIRE_MS = 3000;

/* 引擎只输出敌对行：每个跟踪目标就是一名敌对飞行员 */
function updateTracks(rows, now){
  var tracks = state.tracks;
  for(var i=0;i<rows.length;i++){
    var row = rows[i], best = null, bestDy = 1e9;
    tracks.forEach(function(t){
      var dy = Math.abs(t.yc - row.yc);
      var tol = 0.55 * Math.max(t.h, row.h);
      if(dy <= tol && dy < bestDy){ best = t; bestDy = dy; }
    });
    if(best){
      best.yc = row.yc; best.h = row.h; best.items = row.items;
      best.hits++; best.lastSeen = now;
    } else {
      var nid = state.nextTrackId++;
      tracks.set(nid, {
        id: nid, yc: row.yc, h: row.h, items: row.items,
        hits: 1, firstSeen: now, lastSeen: now
      });
    }
  }
  tracks.forEach(function(t, id){
    if(now - t.lastSeen > EXPIRE_MS) tracks.delete(id);
  });

  var hostile = 0;
  tracks.forEach(function(t){
    if(t.hits < 2) return;
    if(now - t.lastSeen > HOLD_MS) return;
    hostile++;
  });
  state.counts = { hostile: hostile };
}

/* =====================================================================
 *  主循环
 * ===================================================================== */
function sensitivityToContrast(v){ return 24 - 2*v; }   // 1 -> 22（严格）, 6 -> 12（默认）, 10 -> 4（宽松）

function tick(){
  if(!active || state.paused) return;
  if(state.mode === 'none' || !state.region || !state.srcEl) return;

  var now = performance.now();

  if(state.mode === 'live'){
    var v = state.srcEl;
    if(!v || v.readyState < 2 || !v.videoWidth){ checkStale(now); return; }
    if(v.currentTime !== state.lastVideoTime){
      state.lastVideoTime = v.currentTime;
      state.lastVideoFrameAt = now;
    }
    if(now - state.lastVideoFrameAt > 5000){ setStale(true); return; }
  }

  var r = state.region, W = r.w, H = r.h;
  if(!cropCanvas) cropCanvas = document.createElement('canvas');
  if(cropCanvas.width !== W || cropCanvas.height !== H){ cropCanvas.width = W; cropCanvas.height = H; cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true }); }
  try {
    cropCtx.drawImage(state.srcEl, r.x, r.y, W, H, 0, 0, W, H);
  } catch(err){ checkStale(now); return; }

  var imgData;
  try { imgData = cropCtx.getImageData(0, 0, W, H); }
  catch(err){ setStale(true); return; }

  var t0 = performance.now();
  var rows;
  try { rows = Engine.analyze(imgData.data, W, H, sensitivityToContrast(state.sensitivity)); }
  catch(err){ console.error(err); return; }
  state.lastMs = performance.now() - t0;

  /* 引擎坐标（选区本地）→ 源坐标 */
  for(var i=0;i<rows.length;i++){
    var rr = rows[i];
    rr.yc += r.y;
    for(var k=0;k<rr.items.length;k++){ rr.items[k].x += r.x; rr.items[k].y += r.y; }
  }
  state.lastIconCount = rows.length;
  state.lastSuccessAt = now; state.lastSuccessWall = Date.now();
  if(state.stale) setStale(false);

  updateTracks(rows, now);
  evaluateAlarm();
  drawOverlay();
  render();
}

function checkStale(now){
  if(state.lastSuccessAt && now - state.lastSuccessAt > 5000) setStale(true);
}

function setStale(v){
  if(state.mode === 'live' && !state.region) return;
  if(state.stale === v) return;
  state.stale = v;
  if(v){
    resetTracking();
    state.lastIconCount = 0;
  }
  render();
}

/* =====================================================================
 *  声音报警
 * ===================================================================== */
var Audio_ = {
  ctx: null, master: null,
  ensure: function(){
    if(this.ctx) return true;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if(!AC) return false;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = state.volume;
      this.master.connect(this.ctx.destination);
    } catch(e){ return false; }
    return true;
  },
  unlock: function(){
    if(!this.ensure()) return;
    if(this.ctx.state === 'suspended'){ try { this.ctx.resume(); } catch(e){} }
  },
  running: function(){ return !!(this.ctx && this.ctx.state === 'running'); },
  burst: function(){
    if(!this.ensure()) return false;
    var c = this.ctx;
    if(c.state === 'suspended'){ try { c.resume(); } catch(e){} }
    this.master.gain.value = state.volume;
    var t0 = c.currentTime + 0.03;
    var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2800; lp.Q.value = 0.7;
    lp.connect(this.master);
    var beeps = 3, gap = 0.27;
    for(var i=0;i<beeps;i++){
      var t = t0 + i*gap;
      var osc = c.createOscillator(); osc.type = 'square';
      osc.frequency.setValueAtTime(i % 2 ? 660 : 880, t);
      var g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.32, t + 0.012);
      g.gain.setValueAtTime(0.32, t + 0.135);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      osc.connect(g); g.connect(lp);
      osc.start(t); osc.stop(t + 0.22);
    }
    return true;
  }
};

var alarm = { active:false, timer:null, nextAt:0, count:0 };

function alarmStart(){
  alarm.active = true; alarm.count = 0;
  fireAlarm();
  alarm.timer = setInterval(function(){
    if(alarm.active && performance.now() >= alarm.nextAt) fireAlarm();
  }, 200);
}
function fireAlarm(){
  if(!alarm.active) return;
  alarm.count++;
  alarm.nextAt = performance.now() + 3000;
  Audio_.burst();
}
function alarmStop(){
  alarm.active = false;
  if(alarm.timer){ clearInterval(alarm.timer); alarm.timer = null; }
}

function threatCount(){
  return state.counts.hostile;
}

function evaluateAlarm(){
  var threat = threatCount();
  var live = state.mode === 'live';
  var canRing = live && !state.stale && !!state.region;
  if(threat <= 0){
    if(state.muted) state.muted = false;
    state.mutedBase = 0;
    alarmStop();
  } else {
    /* 消音只对点击消音那一刻的敌对数量生效：之后红色数量只要发生变化（变多或变少），
       就立刻解除消音并重新开始一轮警报，不再等清零 */
    if(state.muted && threat !== state.mutedBase){
      state.muted = false;
      state.mutedBase = 0;
      alarmStop();
      if(canRing) toast('敌对数量已变化，自动恢复提示音');
    }
    if(!canRing || state.muted){
      alarmStop();
    } else if(!alarm.active){
      alarmStart();
    }
  }
}

function onMuteClick(){
  if(threatCount() <= 0) return;
  state.muted = true;
  state.mutedBase = threatCount();   // 记住消音时的敌对数量
  alarmStop();
  render();
  toast('已消音 · 敌对数量变化后自动恢复提示音');
}

function onPreviewClick(){
  Audio_.unlock();
  var ok = Audio_.burst();
  if(!ok) toast('当前浏览器不支持音频播放');
}

/* =====================================================================
 *  界面渲染
 * ===================================================================== */
function fmtRel(now){
  if(!state.lastSuccessAt) return '—';
  var diff = Math.max(0, (now - state.lastSuccessAt)/1000);
  var d = new Date(state.lastSuccessWall);
  var hh = ('0'+d.getHours()).slice(-2), mm = ('0'+d.getMinutes()).slice(-2), ss = ('0'+d.getSeconds()).slice(-2);
  var rel = diff < 1.5 ? '刚刚' : (Math.round(diff) + ' 秒前');
  return rel + ' · ' + hh + ':' + mm + ':' + ss;
}

function render(){
  var hasSrc = state.mode !== 'none';
  var hasRegion = !!state.region;
  var live = state.mode === 'live';
  var stale = live && state.stale;
  var paused = hasSrc && state.paused;
  var now = performance.now();

  /* --- 状态胶囊（已合并设置菜单里的状态提示） --- */
  var threat = threatCount();
  var tone = 'idle', st = '待共享 · 尚未监控';
  if(state.mode === 'live'){
    if(paused){ tone = 'paused'; st = '已暂停 · 滑块切回「开启」恢复'; }
    else if(!hasRegion){ tone = 'wait'; st = '已共享 · 拖动框选图标列'; }
    else if(stale){ tone = 'stale'; st = '结果已过期 · 请重新共享'; }
    else if(threat > 0 && state.muted){ tone = 'muted'; st = '已消音 · 敌对数量变化后自动恢复提示音'; }
    else if(threat > 0){ tone = 'ring'; st = '检测到敌对'; }
    else { tone = 'live'; st = '监控中'; }
  }
  $('statusPill').setAttribute('data-tone', tone);
  $('statusText').textContent = st;

  $('sourceInfo').textContent = hasSrc ? ('共享画面 ' + state.srcW + ' × ' + state.srcH) : '';

  /* --- 计数器（仅敌对） --- */
  var c = state.counts;
  var counting = hasRegion && !stale && !paused;
  $('cntHostile').textContent = counting ? c.hostile : '—';
  var ringing = alarm.active && !state.muted;
  $('hostilePill').classList.toggle('alerting', ringing && c.hostile > 0);
  $('hostilePill').classList.toggle('stale', stale);
  updateTimeTexts(now);
  $('fpsMeta').textContent = state.fps + ' fps';
  $('engineMeta').textContent = hasRegion && state.lastSuccessAt
    ? ('本地识别引擎 · ' + state.lastMs.toFixed(1) + ' ms/帧 · 本帧检出敌对 ' + state.lastIconCount + ' 名')
    : '本地识别引擎 · 就绪';
  $('staleWarn').classList.toggle('show', stale);
  $('idleHint').style.display = (!hasRegion && !stale && !paused) ? '' : 'none';
  $('idleHint').textContent = state.mode === 'live' && !hasRegion ? '已共享窗口 · 请在左侧画面拖动框选图标列' : '待共享 · 尚未监控';

  /* --- 星图侧栏卡片摘要 --- */
  var cardSum = $('localCardSum');
  if(cardSum){
    var sumTxt = '未共享';
    if(state.mode === 'live'){
      if(paused) sumTxt = '已暂停';
      else if(stale) sumTxt = '结果过期';
      else if(threat > 0) sumTxt = '检测到敌对 · ' + threat;
      else if(!hasRegion) sumTxt = '待框选';
      else sumTxt = '监控中';
    }
    cardSum.textContent = sumTxt;
    cardSum.classList.toggle('ca-alarm', live && !paused && threat > 0);
  }

  /* --- 报警设置文案 --- */
  $('btnMute').disabled = !(counting && threat > 0 && !state.muted && live);
  syncControls();
}

var _lastSuccessTxt = '';
function updateTimeTexts(now){
  var el = $('lastSuccess'), txt = fmtRel(now === undefined ? performance.now() : now);
  if(el && _lastSuccessTxt !== txt){ _lastSuccessTxt = txt; el.textContent = txt; }
}

function syncControls(){
  var hasSrc = state.mode !== 'none';
  var hasRegion = !!state.region;
  var paused = hasSrc && state.paused;
  $('btnCoords').disabled = !hasSrc;
  $('btnClearRegion').disabled = !hasRegion;
  $('btnApply').disabled = !hasSrc;
  ['inX','inY','inW','inH'].forEach(function(id){ $(id).disabled = !hasSrc; });
  var pauseWrap = $('pauseToggleWrap'), pauseInput = $('pauseToggle'), pauseLabel = $('pauseLabel');
  if(pauseWrap){
    pauseWrap.hidden = !hasSrc;
    pauseWrap.classList.toggle('is-paused', paused);
  }
  if(pauseInput){
    pauseInput.checked = !paused;
    pauseInput.disabled = !hasSrc;
  }
  if(pauseLabel) pauseLabel.textContent = paused ? '暂停' : '开启';
  var fh = $('footerHint');
  if(fh) fh.textContent = !hasSrc
    ? '选择共享窗口，开始监控本地频道'
    : (paused
        ? '已暂停识别 · 滑块切回「开启」继续监控'
        : (!hasRegion
            ? '在画面上按住并拖动，只框选名字左侧的状态图标列（拖动完成即开始识别）'
            : '拖动选区边缘或角落可微调；方向键 1px，Shift＋方向键 10px；也可改上方坐标后点「应用区域」'));
}

/* =====================================================================
 *  偏好保存
 * ===================================================================== */
function loadPrefs(){
  try {
    var p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    if(typeof p.sensitivity === 'number') state.sensitivity = clamp(p.sensitivity, 1, 10);
    if(typeof p.volume === 'number') state.volume = clamp(p.volume, 0, 1);
  } catch(e){}
}
function savePrefs(){
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({
      sensitivity: state.sensitivity,
      volume: state.volume
    }));
  } catch(e){}
}

function syncPrefsUI(){
  $('volume').value = Math.round(state.volume * 100);
  $('volVal').textContent = Math.round(state.volume * 100) + '%';
  $('sensRange').value = state.sensitivity;
  $('sensVal').textContent = state.sensitivity;
}

/* =====================================================================
 *  识别循环：合并单页后按模式启动 / 暂停；用 Web Worker 定时器，
 *  标签页切到后台时也保持 1 秒一拍（主线程定时器仅作兜底）
 * ===================================================================== */
function tickFallback(){
  if(!active || localTickWorker || tickFallbackTimer) return;
  tickFallbackTimer = setTimeout(function(){
    tickFallbackTimer = null;
    if(!active || localTickWorker) return;
    tick();
    tickFallback();
  }, 1000);
}
function startLocalLoop(){
  if(!active) return;
  if(localTickWorker || loopTimer) return;
  var worker = null, url = '';
  try {
    if(typeof Worker !== 'undefined' && typeof Blob !== 'undefined'){
      url = URL.createObjectURL(new Blob(['setInterval(function(){postMessage(1)},1000);'], { type: 'text/javascript' }));
      worker = new Worker(url);
      localTickWorker = worker; localTickWorkerUrl = url;
      worker.onmessage = function(){ if(active) tick(); };
      worker.onerror = function(){
        try { worker.terminate(); } catch(e){}
        if(localTickWorker === worker){
          localTickWorker = null;
          try { URL.revokeObjectURL(url); } catch(e){}
          localTickWorkerUrl = '';
          tick();
          tickFallback();
        }
      };
    }
  } catch(e){
    if(worker){ try { worker.terminate(); } catch(_e){} }
    if(url){ try { URL.revokeObjectURL(url); } catch(_e){} }
    localTickWorker = null; localTickWorkerUrl = '';
  }
  tick();
  if(!localTickWorker) tickFallback();
}
function stopLocalLoop(){
  if(tickFallbackTimer){ clearTimeout(tickFallbackTimer); tickFallbackTimer = null; }
  if(localTickWorker){ try { localTickWorker.terminate(); } catch(e){} localTickWorker = null; }
  if(localTickWorkerUrl){ try { URL.revokeObjectURL(localTickWorkerUrl); } catch(e){} localTickWorkerUrl = ''; }
  if(loopTimer){ clearTimeout(loopTimer); loopTimer = null; }
}
function updateClock(){
  var now = performance.now();
  if(state.mode === 'live' && !state.paused && state.region && state.lastSuccessAt && now - state.lastSuccessAt > 5000 && !state.stale){ setStale(true); }
  updateTimeTexts(now);
}
function pauseLocal(){
  active = false;
  stopLocalLoop();
  if(uiTimer){ clearInterval(uiTimer); uiTimer = null; }
  if(focusKeeper){ clearInterval(focusKeeper); focusKeeper = null; }
  if(typeof videoEl !== 'undefined' && videoEl){ stopSource(); }
}
function resumeLocal(){
  if(active) return;
  active = true;
  if(!uiTimer) uiTimer = setInterval(updateClock, 1000);
  resetTracking();
  render();
  startLocalLoop();
  layoutViewport();
}
window.LocalAlert = {
  pause: pauseLocal,
  resume: resumeLocal,
  relayout: function(){ layoutViewport(); },
  isActive: function(){ return active; },
  isMonitoring: function(){ return state.mode === 'live'; }
};

/* =====================================================================
 *  事件绑定 & 初始化
 * ===================================================================== */
function init(){
  videoEl = $('video'); overlayEl = $('overlay');
  overlayCtx = overlayEl.getContext('2d');

  loadPrefs();
  syncPrefsUI();

  /* 空态大按钮 / 右侧卡片按钮：选择共享窗口 */
  $('btnShare2').addEventListener('click', startShare);
  var shareCardBtn = $('btnShareCard');
  if(shareCardBtn) shareCardBtn.addEventListener('click', startShare);
  $('pauseToggle').addEventListener('change', function(e){ setPaused(!e.target.checked); });
  $('btnClearRegion').addEventListener('click', function(){ if(state.region) clearRegion('已清除区域 · 请重新框选图标列'); });
  $('btnCoords').addEventListener('click', function(){
    if(state.mode === 'none') return;
    $('inX').focus(); $('inX').select();
  });
  $('btnApply').addEventListener('click', applyInputs);
  ['inX','inY','inW','inH'].forEach(function(id){
    $(id).addEventListener('keydown', function(e){ if(e.key === 'Enter') applyInputs(); });
  });

  /* 报警设置 */
  $('volume').addEventListener('input', function(e){
    state.volume = clamp(+e.target.value/100, 0, 1);
    $('volVal').textContent = Math.round(state.volume*100) + '%';
    if(Audio_.master) Audio_.master.gain.value = state.volume;
    savePrefs();
  });
  $('btnPreview').addEventListener('click', onPreviewClick);
  $('btnMute').addEventListener('click', onMuteClick);

  /* 灵敏度（在报警设置卡内） */
  $('sensRange').addEventListener('input', function(e){
    state.sensitivity = clamp(+e.target.value, 1, 10);
    $('sensVal').textContent = state.sensitivity;
  });
  $('sensRange').addEventListener('change', function(){
    savePrefs(); resetTracking(); render();
    toast('灵敏度已设为 ' + state.sensitivity + '，已清除旧结果重新识别');
  });

  /* 叠加层交互 */
  overlayEl.addEventListener('pointerdown', onPointerDown);
  overlayEl.addEventListener('pointermove', onPointerMove);
  overlayEl.addEventListener('pointerup', onPointerUp);
  overlayEl.addEventListener('pointercancel', onPointerUp);
  overlayEl.addEventListener('contextmenu', function(e){ e.preventDefault(); });

  /* 键盘微调 */
  document.addEventListener('keydown', function(e){
    var tag = (e.target && e.target.tagName || '').toLowerCase();
    if(tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if(!active || !state.region || state.mode === 'none') return;
    var d = 0, dx = 0, dy = 0;
    if(e.key === 'ArrowLeft') dx = -1;
    else if(e.key === 'ArrowRight') dx = 1;
    else if(e.key === 'ArrowUp') dy = -1;
    else if(e.key === 'ArrowDown') dy = 1;
    else return;
    if(e.shiftKey){ dx *= 10; dy *= 10; }
    e.preventDefault();
    nudge(dx, dy);
  });

  /* 窗口尺寸变化 */
  var layoutRaf = 0;
  function scheduleLayout(){
    if(layoutRaf) return;
    layoutRaf = requestAnimationFrame(function(){
      layoutRaf = 0;
      layoutViewport();
    });
  }
  window.addEventListener('resize', scheduleLayout);
  if(window.ResizeObserver){
    try { new ResizeObserver(scheduleLayout).observe($('stageInner')); } catch(e){}
  }

  /* 右侧菜单已并入星图侧栏的「本地预警」卡片，由页面模式切换统一切换显示 */
  /* 音频在首次手势时解锁 */
  document.addEventListener('pointerdown', function once(){ Audio_.unlock(); document.removeEventListener('pointerdown', once); }, true);

  /* 识别循环由模式切换控制：resumeLocal() 启动，pauseLocal() 暂停 */
  resetTracking();
  render();
}

if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

})();
