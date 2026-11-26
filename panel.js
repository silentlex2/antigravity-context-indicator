
/*!
 * Antigravity Context Indicator - panel
 * 注入到 Antigravity hub 页面：上下文占用胶囊 + 分组明细浮层。
 * 数据来自 ConnectRPC GetCascadeTrajectory 里的 contextWindowMetadata，不做估算。
 * 零依赖，由 agent.js 通过 CDP 注入（document-start + 当前页）。
 */
(function () {
  if (window.__AGY_CTX_PANEL__ === '2.10') return;
  window.__AGY_CTX_PANEL__ = '2.10';
  window.__AGY_CTX_INSTANCES__ = window.__AGY_CTX_INSTANCES__ || [];
  while (window.__AGY_CTX_INSTANCES__.length) { try { window.__AGY_CTX_INSTANCES__.pop()(); } catch (e) {} }

  var SVC = '/exa.language_server_pb.LanguageServerService/';
  var POLL_MS = 4000;
  var S = { cid: null, steps: 0, cw: null, groups: [], total: 0, cap: 0, err: null, busy: false, openGroups: {} };
  var IDLE_SETTLE = 10000;
  var lastFull = 0, lastStepAt = 0, dirty = false, fetches = 0;
  window.__AGY_CTX_STATE__ = function () { return { total: S.total, cap: S.cap, steps: S.steps, fetches: fetches, lastFullAgo: Date.now() - lastFull, dirty: dirty }; };
  window.__AGY_CTX_DEBUG__ = { rewind: function (n) { S.steps = Math.max(0, Number(n) || 0); return S.steps; } };

  function cid() { var m = location.pathname.match(/\/c\/([0-9a-fA-F-]{20,})/); return m ? m[1] : null; }
  function csrf() { return (window.__APP_CONFIG__ || {}).csrfToken || ''; }
  function rpcText(method, body) {
    return fetch(SVC + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-codeium-csrf-token': csrf() },
      body: JSON.stringify(body || {})
    }).then(function (r) { if (!r.ok) throw new Error(method + ' ' + r.status); return r.text(); });
  }
  function rpcJson(method, body) { return rpcText(method, body).then(function (t) { return JSON.parse(t); }); }

  function extractLastCw(text) {
    var key = '"contextWindowMetadata"';
    var at = text.lastIndexOf(key);
    if (at < 0) return null;
    var i = text.indexOf('{', at + key.length);
    if (i < 0) return null;
    var depth = 0, inStr = false, esc = false;
    for (var k = i; k < text.length; k++) {
      var ch = text[k];
      if (inStr) {
        if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { try { return JSON.parse(text.slice(i, k + 1)); } catch (e) { return null; } } }
    }
    return null;
  }

  function applyCw(cw) {
    if (!cw) return;
    S.cw = cw;
    S.total = Number(cw.estimatedTokensUsed) || 0;
    S.cap = Number(cw.maxContextTokens) || S.cap;
    var tb = cw.tokenBreakdown || {};
    S.groups = (tb.groups || []).slice();
    if (tb.totalTokens) S.total = Number(tb.totalTokens) || S.total;
  }

  function refetch() {
    if (!S.cid) return Promise.resolve();
    lastFull = Date.now();
    fetches++;
    return rpcText('GetCascadeTrajectory', { cascadeId: S.cid }).then(function (t) {
      var cw = extractLastCw(t);
      t = null;
      if (cw) applyCw(cw);
      dirty = false;
    });
  }

  function poll() {
    if (S.busy) return Promise.resolve();
    var id = cid();
    if (!id) { S.cid = null; S.cw = null; S.groups = []; render(); return Promise.resolve(); }
    S.busy = true;
    var p;
    if (S.cid !== id) {
      S.cid = id; S.steps = 0; S.cw = null; S.groups = []; dirty = false; lastFull = 0;
      p = rpcJson('GetCascadeTrajectorySteps', { cascadeId: id, stepOffset: 0 }).then(function (j) {
        S.steps = (j.steps || []).length;
        lastStepAt = Date.now();
        return refetch();
      });
    } else {
      p = rpcJson('GetCascadeTrajectorySteps', { cascadeId: id, stepOffset: S.steps }).then(function (j) {
        var n = (j.steps || []).length;
        if (n) {
          S.steps += n;
          lastStepAt = Date.now();
          dirty = true;
        }
        if (n) render();
        if (dirty && (Date.now() - lastStepAt > IDLE_SETTLE)) return refetch();
      });
    }
    return p.catch(function (e) { S.err = String(e.message || e).slice(0, 100); })
      .then(function () { S.busy = false; render(); });
  }

  var PALETTE = ['#4285f4', '#a259ff', '#12b5cb', '#f9ab00', '#e8710a', '#1e8e3e', '#d93025', '#7cb342'];
  function colorAt(i) { return PALETTE[i % PALETTE.length]; }
  function fmt(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 2) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + 'k';
    return String(n);
  }
  function pctColor(p) { return p >= 90 ? '#d93025' : p >= 70 ? '#e8710a' : '#1e8e3e'; }
  function el(tag, txt) { var e = document.createElement(tag); if (txt != null) e.textContent = txt; return e; }

  var pill = null, pop = null;

  function ensurePill() {
    if (pill) return;
    pill = el('div');
    pill.className = 'agy-ctx-pill';
    pill.title = '上下文占用';
    pill.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    pill.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    pill.addEventListener('click', function (e) { e.stopPropagation(); e.preventDefault(); togglePop(); });
  }

  function findAnchorGroup() {
    var cands = document.querySelectorAll('span,div');
    for (var i = 0; i < cands.length; i++) {
      var e = cands[i];
      if (e.children.length === 0 && (e.textContent || '').trim() === (window.__AGY_CTX_ANCHOR__ || '极速')) {
        var btn = e.closest('button') || e.parentElement;
        var group = btn && btn.parentElement;
        if (group && group.children.length) return { group: group, btn: btn };
      }
    }
    return null;
  }

  function styleInline() {
    pill.style.cssText = 'display:flex;align-items:center;gap:5px;height:22px;padding:0 3px;margin-right:4px;' +
      'border-radius:6px;font:500 12px/1 system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer;user-select:none;' +
      'color:inherit;background:transparent;border:0;box-shadow:none;flex:0 0 auto;transition:background .12s,opacity .2s;' +
      'opacity:' + (dirty ? '0.55' : '1') + ';';
    if (!pill.__hoverWired) {
      pill.__hoverWired = true;
      pill.addEventListener('mouseenter', function () { pill.style.background = 'color-mix(in srgb, currentColor 10%, transparent)'; });
      pill.addEventListener('mouseleave', function () { pill.style.background = 'transparent'; });
    }
  }
  function styleFloat() {
    pill.style.cssText = 'position:fixed;right:26px;bottom:96px;z-index:2147483000;display:flex;align-items:center;gap:6px;' +
      'padding:4px 9px;border-radius:999px;font:600 11px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer;' +
      'border:1px solid rgba(0,0,0,.10);background:rgba(255,255,255,.94);color:#3c4043;box-shadow:0 1px 3px rgba(0,0,0,.10);' +
      'backdrop-filter:blur(6px);user-select:none;';
  }

  function mount() {
    if (!document.body) return;
    if (!cid()) { if (pill) pill.style.display = 'none'; if (pop) pop.style.display = 'none'; return; }
    ensurePill();
    Array.prototype.slice.call(document.querySelectorAll('.agy-ctx-pill')).forEach(function (n) { if (n !== pill) n.remove(); });
    Array.prototype.slice.call(document.querySelectorAll('.agy-ctx-pop')).forEach(function (n) { if (n !== pop) n.remove(); });
    var a = findAnchorGroup();
    if (a) {
      styleInline();
      if (pill.parentElement !== a.group || a.group.firstElementChild !== pill) {
        a.group.insertBefore(pill, a.group.firstElementChild);
      }
    } else {
      styleFloat();
      if (pill.parentElement !== document.body) document.body.appendChild(pill);
    }
    pill.style.display = 'flex';
  }

  function render() {
    mount();
    if (!pill) return;
    var has = S.total > 0 && S.cap > 0;
    var pct = has ? (S.total / S.cap) * 100 : 0;
    while (pill.firstChild) pill.removeChild(pill.firstChild);
    var dot = el('span');
    dot.style.cssText = 'width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:' + (has ? pctColor(pct) : '#c4c7c5') + ';';
    pill.appendChild(dot);
    pill.appendChild(el('span', has ? (fmt(S.total) + ' / ' + fmt(S.cap) + ' · ' + pct.toFixed(1) + '%') : '上下文 —'));
    pill.style.opacity = dirty ? '0.55' : '1';
    if (pop && pop.style.display !== 'none') { fillPop(); placePop(); }
  }

  function row(label, value, opts) {
    opts = opts || {};
    var d = el('div');
    d.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:12px;line-height:1.9;' + (opts.strong ? 'font-weight:600;' : '') + (opts.click ? 'cursor:pointer;' : '');
    if (opts.color) {
      var sw = el('span');
      sw.style.cssText = 'width:8px;height:8px;border-radius:2px;flex:0 0 auto;background:' + opts.color + ';';
      d.appendChild(sw);
    }
    var a = el('span', label);
    a.style.cssText = 'flex:1 1 auto;color:' + (opts.strong ? '#202124' : '#5f6368') + ';';
    var b = el('span', value);
    b.style.cssText = 'flex:0 0 auto;color:#202124;font-variant-numeric:tabular-nums;' + (opts.strong ? 'font-weight:600;' : '');
    d.appendChild(a); d.appendChild(b);
    if (opts.click) d.addEventListener('click', opts.click);
    return d;
  }

  function fillPop() {
    if (!pop) return;
    while (pop.firstChild) pop.removeChild(pop.firstChild);
    var pct = S.cap ? (S.total / S.cap) * 100 : 0;

    var head = el('div');
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:baseline;gap:14px;margin-bottom:7px;';
    var t = el('div', '上下文占用');
    t.style.cssText = 'font:600 12.5px/1.4 system-ui;color:#202124;';
    var v = el('div', fmt(S.total) + ' / ' + fmt(S.cap) + '  (' + pct.toFixed(1) + '%)');
    v.style.cssText = 'font:600 12px/1.4 system-ui;color:' + pctColor(pct) + ';font-variant-numeric:tabular-nums;';
    head.appendChild(t); head.appendChild(v);
    pop.appendChild(head);

    var bar = el('div');
    bar.style.cssText = 'display:flex;height:6px;border-radius:3px;overflow:hidden;background:rgba(0,0,0,.07);margin-bottom:10px;';
    var cap = S.cap || 1;
    S.groups.forEach(function (g, i) {
      var w = Math.max(0.8, (Number(g.numTokens) || 0) / cap * 100);
      var seg = el('div');
      seg.style.cssText = 'width:' + w + '%;background:' + colorAt(i) + ';';
      seg.title = g.name + ': ' + Number(g.numTokens || 0).toLocaleString() + ' tokens';
      bar.appendChild(seg);
    });
    pop.appendChild(bar);

    S.groups.forEach(function (g, i) {
      var kids = g.children || [];
      var open = !!S.openGroups[g.name];
      pop.appendChild(row(g.name, Number(g.numTokens || 0).toLocaleString(), {
        color: colorAt(i),
        click: kids.length ? function () { S.openGroups[g.name] = !open; fillPop(); placePop(); } : null
      }));
      if (open) {
        var max = Math.min(kids.length, 12);
        for (var j = 0; j < max; j++) {
          var kid = row('   ' + kids[j].name, Number(kids[j].numTokens || 0).toLocaleString(), {});
          kid.style.paddingLeft = '16px'; kid.style.fontSize = '11.5px'; kid.style.color = '#80868b';
          pop.appendChild(kid);
        }
        if (kids.length > max) {
          var more = row('   … 共 ' + kids.length + ' 项', '', {});
          more.style.paddingLeft = '16px';
          pop.appendChild(more);
        }
      }
    });

    var div = el('div');
    div.style.cssText = 'height:1px;background:rgba(0,0,0,.07);margin:7px 0;';
    pop.appendChild(div);
    pop.appendChild(row('总计', (S.total).toLocaleString(), { strong: true }));

    if (S.err) {
      var errLine = el('div', S.err);
      errLine.style.cssText = 'margin-top:6px;font-size:10.5px;color:#d93025;';
      pop.appendChild(errLine);
    }
  }

  function placePop() {
    if (!pop || !pill) return;
    var r = pill.getBoundingClientRect();
    var w = pop.offsetWidth || 290;
    var left = Math.min(Math.max(8, r.left), window.innerWidth - w - 10);
    pop.style.left = Math.round(left) + 'px';
    pop.style.right = 'auto';
    pop.style.bottom = Math.round(window.innerHeight - r.top + 8) + 'px';
    pop.style.top = 'auto';
  }

  function togglePop() {
    if (!pop) {
      pop = el('div');
      pop.className = 'agy-ctx-pop';
      pop.style.cssText = 'position:fixed;z-index:2147483001;min-width:272px;max-width:330px;max-height:70vh;overflow:auto;' +
        'padding:11px 13px;border-radius:12px;background:rgba(255,255,255,.985);border:1px solid rgba(0,0,0,.10);' +
        'box-shadow:0 8px 28px rgba(0,0,0,.16);font-family:system-ui,-apple-system,Segoe UI,sans-serif;backdrop-filter:blur(10px);';
      document.body.appendChild(pop);
      document.addEventListener('mousedown', function (e) {
        if (pop && pop.style.display !== 'none' && !pop.contains(e.target) && !(pill && pill.contains(e.target))) pop.style.display = 'none';
      }, true);
    }
    var show = pop.style.display === 'none' || !pop.style.display;
    pop.style.display = show ? 'block' : 'none';
    if (show) { fillPop(); placePop(); poll(); }
  }

  var mo = null, moTimer = null;
  function watch() {
    if (mo || !document.body) return;
    mo = new MutationObserver(function () {
      if (moTimer) return;
      moTimer = setTimeout(function () { moTimer = null; mount(); }, 400);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  var timer = null, resizeHandler = function () { placePop(); };
  window.__AGY_CTX_INSTANCES__.push(function () {
    if (timer) clearInterval(timer);
    if (mo) { mo.disconnect(); mo = null; }
    if (moTimer) { clearTimeout(moTimer); moTimer = null; }
    window.removeEventListener('resize', resizeHandler);
    if (pill && pill.parentNode) pill.parentNode.removeChild(pill);
    if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
    pill = null; pop = null;
  });
  setTimeout(function () { watch(); poll(); timer = setInterval(function () { if (!document.hidden) poll(); }, POLL_MS); }, 1000);
  window.addEventListener('resize', resizeHandler);
})();
