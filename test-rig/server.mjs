#!/usr/bin/env node
/**
 * Unstall test rig — a deliberately misbehaving download server.
 *
 * Zero dependencies (Node >= 20). Run:
 *
 *     npm run rig          # or: node test-rig/server.mjs
 *
 * then open http://127.0.0.1:8787 and start a download that will stall.
 * See test-rig/README.md for the scenario walkthrough.
 *
 * /file query parameters:
 *   size       total bytes                    (default 50 MiB)
 *   rate       throttle in KB/s               (default 256)
 *   stallAfter bytes before the first stall   (default 3 MiB)
 *   stallEvery bytes between further stalls   (default 0 = stall once)
 *   stallFor   seconds to hold the stall      (default 45; 0 = hang forever)
 *   reset      1 = ignore Range requests      (kick restarts from zero)
 *   name       download filename
 */

import http from 'node:http';

const PORT = Number(process.env.PORT || 8787);
const HOST = '127.0.0.1';
const CHUNK = 16 * 1024;
const MIME = 'application/octet-stream';

/** Active streams, keyed by id — served as JSON on /status. */
const streams = new Map();
let seq = 0;

/**
 * Deterministic, random-access payload: byte i = f(i).
 * Range resumes produce the exact same bytes, so a "kicked" download
 * continues mid-file instead of restarting.
 */
function fillChunk(buf, from) {
  for (let i = 0; i < buf.length; i++) {
    buf[i] = (Math.imul((from + i) ^ 0x9e37, 2654435761) >>> 13) & 0xff;
  }
}

function parseParams(url) {
  const q = url.searchParams;
  const num = (key, fallback) => {
    const v = Number(q.get(key));
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    name: (q.get('name') || 'unstall-rig.bin').replace(/[^\w.\-]/g, '_'),
    size: num('size', 50 * 1024 * 1024),
    rate: Math.max(num('rate', 256), 1) * 1024, // KB/s → B/s
    stallAfter: num('stallAfter', 3 * 1024 * 1024),
    stallEvery: num('stallEvery', 0),
    stallFor: num('stallFor', 45) * 1000,
    reset: q.get('reset') === '1',
  };
}

function serveFile(req, res, url) {
  const p = parseParams(url);

  let start = 0;
  let partial = false;
  const range = req.headers.range;
  if (range && !p.reset) {
    const m = /^bytes=(\d+)-/.exec(String(range));
    if (m) {
      start = Number(m[1]);
      partial = true;
    }
  }

  const headers = {
    'Content-Type': MIME,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `attachment; filename="${p.name}"`,
    'Content-Length': String(p.size - start),
  };
  if (partial) headers['Content-Range'] = `bytes ${start}-${p.size - 1}/${p.size}`;
  res.writeHead(partial ? 206 : 200, headers);

  const st = {
    id: ++seq,
    name: p.name,
    size: p.size,
    rate: p.rate,
    reset: p.reset,
    stallFor: p.stallFor,
    stallEvery: p.stallEvery,
    sent: start,
    nextStallAt: p.stallAfter,
    stalling: false,
    hanging: false,
    done: false,
    opened: Date.now(),
  };
  streams.set(st.id, st);
  res.on('close', () => streams.delete(st.id));
  pump(res, st);
}

function pump(res, st) {
  if (res.destroyed) return;
  if (st.sent >= st.size) {
    st.done = true;
    try {
      res.end();
    } catch {
      /* client already gone */
    }
    return;
  }

  // Should we be stalling right now?
  if (st.sent >= st.nextStallAt && !st.stalling) {
    st.stalling = true;
    if (st.stallFor <= 0) {
      // Hang forever: stop sending, keep the socket open. The only way out
      // is the browser cancelling — exactly what Unstall's ladder does.
      st.hanging = true;
      return;
    }
    setTimeout(() => {
      st.stalling = false;
      // Stall again later only if stallEvery is set; otherwise done stalling.
      st.nextStallAt =
        st.stallEvery > 0 ? st.sent + st.stallEvery : Number.MAX_SAFE_INTEGER;
      pump(res, st);
    }, st.stallFor);
    return;
  }

  const n = Math.min(CHUNK, st.size - st.sent);
  const buf = Buffer.allocUnsafe(n);
  fillChunk(buf, st.sent);
  try {
    res.write(buf);
  } catch {
    return;
  }
  st.sent += n;
  setTimeout(() => pump(res, st), Math.max((n / st.rate) * 1000, 1));
}

function serveStatus(res) {
  const out = [...streams.values()].map((s) => ({
    id: s.id,
    name: s.name,
    sent: s.sent,
    size: s.size,
    percent: s.size ? Math.round((s.sent / s.size) * 100) : 0,
    stalled: s.stalling && !s.done,
    hanging: s.hanging,
    reset: s.reset,
    seconds: Math.round((Date.now() - s.opened) / 1000),
  }));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(out, null, 2));
}

function serveIndex(res) {
  const MB = 1024 * 1024;
  const file = (q) => `/file?${q}`;
  const presets = [
    [
      'Recoverable stall — 50 MB @ 256 KB/s, stalls 45 s after 3 MB',
      file(
        `size=${50 * MB}&rate=256&stallAfter=${3 * MB}&stallFor=45&name=rig-recoverable.bin`,
      ),
      'The common case. Unstall kicks it; the rig honors Range, so bytes continue mid-file.',
    ],
    [
      'Flaky link — 50 MB @ 128 KB/s, stalls 30 s every 5 MB',
      file(
        `size=${50 * MB}&rate=128&stallAfter=${5 * MB}&stallEvery=${5 * MB}&stallFor=30&name=rig-flaky.bin`,
      ),
      'Repeated stalls; watch the attempt counter reset on every recovery, then climb again.',
    ],
    [
      'Dead server — 20 MB @ 512 KB/s, hangs forever after 2 MB',
      file(`size=${20 * MB}&rate=512&stallAfter=${2 * MB}&stallFor=0&name=rig-dead.bin`),
      'Nothing recovers this. Unstall must exhaust its attempts, give up, and trip the domain circuit.',
    ],
    [
      'No resume support — 10 MB @ 64 KB/s, ignores Range',
      file(
        `size=${10 * MB}&rate=64&stallAfter=${1 * MB}&stallFor=20&reset=1&name=rig-noresume.bin`,
      ),
      'Every kick restarts the download from zero (a badly-behaved server).',
    ],
    [
      'The overnight monster — 2 GB @ 512 KB/s, stalls 60 s every 100 MB',
      file(
        `size=${2 * 1024 * MB}&rate=512&stallAfter=${100 * MB}&stallEvery=${100 * MB}&stallFor=60&name=rig-2gb.bin`,
      ),
      'The scenario Unstall exists for. Leave it running.',
    ],
  ];
  const rows = presets
    .map(
      ([label, href, note]) => `
      <tr>
        <td><a href="${href}">${label}</a></td>
        <td>${note}</td>
      </tr>`,
    )
    .join('');

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Unstall test rig</title>
<style>
  :root { color-scheme: dark; }
  body { font: 14px/1.6 system-ui, sans-serif; background: #0b1220; color: #e6edf3; max-width: 880px; margin: 32px auto; padding: 0 16px; }
  h1 { font-size: 20px; } h2 { font-size: 15px; margin-top: 28px; color: #8b98a9; text-transform: uppercase; letter-spacing: .8px; }
  a { color: #14b8a6; }
  table { border-collapse: collapse; width: 100%; margin-top: 10px; }
  td { border: 1px solid #1d2a3f; padding: 8px 10px; vertical-align: top; }
  td:last-child { color: #8b98a9; font-size: 12.5px; }
  form { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; align-items: flex-end; }
  label { font-size: 12px; color: #8b98a9; display: flex; flex-direction: column; gap: 2px; }
  input[type=number] { width: 90px; background: #0d1626; color: #e6edf3; border: 1px solid #1d2a3f; border-radius: 6px; padding: 6px 8px; }
  button { background: rgba(20,184,166,.15); color: #14b8a6; border: 1px solid rgba(20,184,166,.5); border-radius: 8px; padding: 8px 16px; cursor: pointer; font-weight: 600; }
  #streams { list-style: none; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  #streams li { border: 1px solid #1d2a3f; border-radius: 8px; padding: 8px 12px; background: #0d1626; font-size: 13px; display: flex; gap: 12px; align-items: baseline; }
  .bar { flex: 1; height: 6px; border-radius: 4px; background: #1d2a3f; overflow: hidden; align-self: center; }
  .bar i { display: block; height: 100%; background: #14b8a6; }
  .flag { color: #f0b429; font-size: 12px; }
  .dead { color: #ef5350; font-size: 12px; }
  code { background: #0d1626; border: 1px solid #1d2a3f; border-radius: 4px; padding: 1px 6px; }
</style>
</head>
<body>
<h1>Unstall test rig</h1>
<p>A local server that throttles downloads and stops sending bytes on purpose,
so you can watch <a href="https://github.com/mohamedahmedzahi/unstall">Unstall</a>
(v0.2.0+) detect the stall and restart the transfer.</p>

<h2>Scenarios</h2>
<table>
  <tr><th>Download</th><th>What to expect</th></tr>${rows}
</table>

<h2>Custom</h2>
<form id="custom">
  <label>size (MB)<input id="c-size" type="number" value="50" min="1"></label>
  <label>rate (KB/s)<input id="c-rate" type="number" value="256" min="1"></label>
  <label>first stall after (MB)<input id="c-after" type="number" value="3" min="0" step="0.5"></label>
  <label>stall every (MB, 0 = once)<input id="c-every" type="number" value="0" min="0" step="0.5"></label>
  <label>stall for (s, 0 = hang)<input id="c-for" type="number" value="45" min="0"></label>
  <label><input id="c-reset" type="checkbox"> ignore Range</label>
  <button type="submit">Download</button>
</form>

<h2>Live streams</h2>
<ul id="streams"><li>waiting…</li></ul>

<script>
  const MB = 1024 * 1024;
  document.getElementById('custom').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = (id) => Number(document.getElementById(id).value) || 0;
    const q = new URLSearchParams({
      size: String(v('c-size') * MB),
      rate: String(v('c-rate')),
      stallAfter: String(v('c-after') * MB),
      stallEvery: String(v('c-every') * MB),
      stallFor: String(v('c-for')),
      name: 'rig-custom.bin',
    });
    if (document.getElementById('c-reset').checked) q.set('reset', '1');
    location.href = '/file?' + q;
  });

  async function poll() {
    try {
      const res = await fetch('/status');
      const streams = await res.json();
      const ul = document.getElementById('streams');
      if (streams.length === 0) { ul.innerHTML = '<li>no active downloads</li>'; return; }
      ul.innerHTML = '';
      for (const s of streams) {
        const li = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = s.name + ' ' + s.percent + '%';
        const bar = document.createElement('span');
        bar.className = 'bar';
        const fill = document.createElement('i');
        fill.style.width = s.percent + '%';
        bar.appendChild(fill);
        li.appendChild(label); li.appendChild(bar);
        if (s.hanging) { const f = document.createElement('span'); f.className = 'dead'; f.textContent = 'hanging (dead)'; li.appendChild(f); }
        else if (s.stalled) { const f = document.createElement('span'); f.className = 'flag'; f.textContent = 'stalled'; li.appendChild(f); }
        if (s.reset) { const f = document.createElement('span'); f.className = 'flag'; f.textContent = 'no-resume'; li.appendChild(f); }
        ul.appendChild(li);
      }
    } catch { /* ignore */ }
  }
  poll();
  setInterval(poll, 2000);
</script>
</body>
</html>`);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') serveIndex(res);
  else if (url.pathname === '/status') serveStatus(res);
  else if (url.pathname === '/file') serveFile(req, res, url);
  else res.writeHead(404).end();
});

server.listen(PORT, HOST, () => {
  console.log(`Unstall test rig listening on http://${HOST}:${PORT}`);
  console.log('Open it in the browser where the extension is loaded, pick a scenario,');
  console.log('and watch the popup — or the service worker console — do the rest.');
});
