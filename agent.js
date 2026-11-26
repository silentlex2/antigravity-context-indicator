#!/usr/bin/env node
/**
 * Antigravity Context Indicator - injector
 *
 * Attaches to the Antigravity hub page over Electron DevTools (port 9333 by
 * default), then injects panel.js so the context-usage pill renders inside the
 * composer. Re-injects automatically when panel.js changes on disk, and
 * re-attaches when the app restarts or the page reloads.
 *
 * Requires Node >= 22 (global fetch + global WebSocket).
 *
 *   node agent.js
 *
 * Env:
 *   AGY_CDP_PORT   DevTools port (default 9333)
 *   AGY_PANEL      path to panel.js (default ./panel.js)
 *   AGY_QUIET=1    only log attach/detach/errors
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.AGY_CDP_PORT || 9333);
const PANEL = process.env.AGY_PANEL || path.join(__dirname, 'panel.js');
const LOCK = path.join(__dirname, '.agent.pid');
const RETRY_MS = 3000;
const FETCH_MS = 4000;
const QUIET = process.env.AGY_QUIET === '1';
const HUB_URL = /^https:\/\/127\.0\.0\.1:\d+\//;

function log(m) {
  const t = new Date().toTimeString().slice(0, 8);
  process.stdout.write('[agy-ctx ' + t + '] ' + m + '\n');
}

/* ---- single instance -------------------------------------------------- */
try {
  const old = parseInt(fs.readFileSync(LOCK, 'utf8').trim(), 10);
  if (old && old !== process.pid) {
    try {
      process.kill(old, 0);
      log('already running as pid ' + old + ', exiting');
      process.exit(0);
    } catch (e) { /* stale lock, take over */ }
  }
} catch (e) { /* no lock yet */ }
try { fs.writeFileSync(LOCK, String(process.pid)); } catch (e) {}

/* ---- panel source + hot reload --------------------------------------- */
function mtime() {
  try { return fs.statSync(PANEL).mtimeMs; } catch (e) { return 0; }
}
function readPanel() {
  try { return fs.readFileSync(PANEL, 'utf8'); }
  catch (e) { log('cannot read ' + PANEL + ': ' + e.message); return ''; }
}

const st = { tid: null, sock: null, src: readPanel(), srcMtime: mtime() };

/* ---- CDP target discovery -------------------------------------------- */
async function listTargets() {
  const url = 'http://127.0.0.1:' + PORT + '/json/list';
  const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_MS) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return await r.json();
}

function pick(targets) {
  const pages = (targets || []).filter(function (t) { return t.type === 'page'; });
  return pages.filter(function (t) { return HUB_URL.test(t.url || ''); })[0] || null;
}

async function attach(t) {
  const sock = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise(function (res, rej) {
    sock.onopen = res;
    sock.onerror = function () { rej(new Error('websocket error')); };
  });
  let seq = 0;
  const send = function (method, params) {
    try { sock.send(JSON.stringify({ id: ++seq, method: method, params: params || {} })); } catch (e) {}
  };
  sock.onmessage = function (ev) {
    let m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description)
        || m.params.exceptionDetails.text || '';
      log('page error: ' + String(d).split('\n')[0].slice(0, 240));
    }
  };
  sock.onclose = function () {
    if (st.sock === sock) { st.sock = null; st.tid = null; log('detached'); }
  };
  send('Page.enable');
  send('Runtime.enable');
  send('Page.addScriptToEvaluateOnNewDocument', { source: st.src });
  send('Runtime.evaluate', { expression: st.src, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
  return sock;
}

/* ---- main loop -------------------------------------------------------- */
let missing = 0;
async function tick() {
  const m = mtime();
  if (m !== st.srcMtime) {
    st.src = readPanel();
    st.srcMtime = m;
    log('panel.js changed -> ' + st.src.length + 'B');
    if (st.sock && st.sock.readyState === 1) {
      st.sock.send(JSON.stringify({ id: 990001, method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: st.src } }));
      st.sock.send(JSON.stringify({ id: 990002, method: 'Runtime.evaluate', params: { expression: st.src, returnByValue: true, allowUnsafeEvalBlockedByCSP: true } }));
      log('re-injected into the open page');
    }
  }
  let targets;
  try {
    targets = await listTargets();
  } catch (e) {
    missing++;
    if (!QUIET && missing % 10 === 1) {
      log('no DevTools endpoint on 127.0.0.1:' + PORT + ' (' + e.message + ')');
      log('start Antigravity with --remote-debugging-port=' + PORT);
    }
    return;
  }
  const t = pick(targets);
  if (!t) { missing++; return; }
  missing = 0;
  const alive = st.sock && st.sock.readyState === 1 && st.tid === t.id;
  if (alive) return;
  try {
    st.sock = await attach(t);
    st.tid = t.id;
    log('attached ' + t.url.slice(0, 84) + '  panel=' + st.src.length + 'B');
  } catch (e) {
    log('attach failed: ' + e.message);
    st.sock = null;
    st.tid = null;
  }
}

function bye() {
  try { fs.unlinkSync(LOCK); } catch (e) {}
  process.exit(0);
}
process.on('SIGINT', bye);
process.on('SIGTERM', bye);

log('panel ' + st.src.length + 'B, waiting for the hub page on port ' + PORT);
(async function () {
  for (;;) {
    try { await tick(); } catch (e) { log('tick error: ' + e.message); }
    await new Promise(function (r) { setTimeout(r, RETRY_MS); });
  }
})();
