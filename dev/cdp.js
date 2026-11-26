const fs = require('fs');
const PORT = 9333;
async function list(){
  const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
  return await r.json();
}
async function connect(wsUrl){
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map();
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch(e){ return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const send = (method, params) => new Promise((res) => {
    const i = ++id; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method: method, params: params || {} }));
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); res({ timeout: true }); } }, 20000);
  });
  return { ws, send };
}
(async () => {
  const cmd = process.argv[2];
  const arg = process.argv[3];
  const ts = await list();
  if (process.env.CDP_LIST === '1') { console.log(JSON.stringify(ts.map(t => ({ type: t.type, url: t.url, title: t.title })), null, 1)); return; }
  const target = ts.filter(t => t.type === 'page' && /^https:\/\/127\.0\.0\.1:\d+/.test(t.url))[0] || ts.filter(t => t.type === 'page')[0];
  if (!target) { console.log('NO_TARGET'); return; }
  const { ws, send } = await connect(target.webSocketDebuggerUrl);
  await send('Runtime.enable', {});
  if (cmd === 'inject') {
    const src = fs.readFileSync(arg, 'utf8');
    const a = await send('Page.addScriptToEvaluateOnNewDocument', { source: src });
    const b = await send('Runtime.evaluate', { expression: src, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    console.log('injected addScript=' + JSON.stringify(a.result) + ' eval=' + JSON.stringify(b.result && b.result.result && b.result.result.type || b.error || ''));
  } else if (cmd === 'reload') {
    await send('Page.enable', {});
    const r = await send('Page.reload', { ignoreCache: false });
    console.log('reload ' + JSON.stringify(r.result || r));
  } else if (cmd === 'shot') {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const b64 = r.result && r.result.data;
    if (b64) { fs.writeFileSync(arg, Buffer.from(b64, 'base64')); console.log('shot saved ' + arg + ' (' + Buffer.from(b64, 'base64').length + ' bytes)'); }
    else console.log('shot failed ' + JSON.stringify(r).slice(0, 300));
  } else if (cmd === 'eval' || cmd === 'evalfile') {
    const expression = cmd === 'evalfile' ? fs.readFileSync(arg, 'utf8') : arg;
    const r = await send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.result && r.result.result) console.log(JSON.stringify(r.result.result.value !== undefined ? r.result.result.value : r.result, null, 1).slice(0, 20000));
    else console.log(JSON.stringify(r).slice(0, 3000));
  }
  ws.close();
  setTimeout(function () { process.exit(0); }, 50);
})();