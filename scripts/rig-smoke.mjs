#!/usr/bin/env node
/** Smoke test for the Unstall test rig (run from repo root). */
import { spawn } from 'node:child_process';

const BASE = 'http://127.0.0.1:8787';
const results = [];
const check = (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};

const srv = spawn('node', ['test-rig/server.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await sleep(600);

  // 1. index page
  const idx = await fetch(`${BASE}/`);
  const html = await idx.text();
  check('index page served', idx.status === 200 && html.includes('Unstall test rig'));

  // 2. full download, no stall (stallAfter beyond size), fast rate
  const r1 = await fetch(`${BASE}/file?size=65536&rate=99999&stallAfter=99999999&name=a.bin`);
  const b1 = Buffer.from(await r1.arrayBuffer());
  check('full download complete', r1.status === 200 && b1.length === 65536, `bytes=${b1.length}`);

  // 3. range request mid-file
  const r2 = await fetch(`${BASE}/file?size=65536&rate=99999&stallAfter=99999999&name=b.bin`, {
    headers: { Range: 'bytes=30000-' },
  });
  const b2 = Buffer.from(await r2.arrayBuffer());
  check(
    'range request honored (206)',
    r2.status === 206 && b2.length === 65536 - 30000,
    `status=${r2.status} bytes=${b2.length} content-range=${r2.headers.get('content-range')}`,
  );

  // 4. deterministic payload: range bytes match full download bytes
  const b3 = Buffer.from(
    await (
      await fetch(`${BASE}/file?size=4096&rate=99999&stallAfter=99999999&name=c.bin`)
    ).arrayBuffer(),
  );
  const b4 = Buffer.from(
    await (
      await fetch(`${BASE}/file?size=4096&rate=99999&stallAfter=99999999&name=c.bin`, {
        headers: { Range: 'bytes=1000-' },
      })
    ).arrayBuffer(),
  );
  let same = true;
  for (let i = 0; i < b4.length; i++) {
    if (b3[1000 + i] !== b4[i]) {
      same = false;
      break;
    }
  }
  check('deterministic payload across ranges', same);

  // 5. stall then resume (file spans multiple chunks so the threshold is crossed)
  const t0 = Date.now();
  const b5 = Buffer.from(
    await (
      await fetch(`${BASE}/file?size=100000&rate=99999&stallAfter=30000&stallFor=1&name=d.bin`)
    ).arrayBuffer(),
  );
  const elapsed = Date.now() - t0;
  check(
    'stall holds then resumes',
    b5.length === 100000 && elapsed >= 900 && elapsed < 5000,
    `elapsed=${elapsed}ms bytes=${b5.length}`,
  );

  // 6. hang-forever mode: request must stall and never complete within 2s
  const hang = fetch(`${BASE}/file?size=100000&rate=99999&stallAfter=30000&stallFor=0&name=e.bin`, {
    signal: AbortSignal.timeout(2000),
  });
  let hung = false;
  try {
    const res = await hang;
    await res.arrayBuffer(); // headers arrived; the body must never finish
  } catch {
    hung = true; // aborted by timeout = body never completed = still hanging
  }
  check('hang-forever mode never completes', hung);

  // 7. status endpoint shape
  const st = await (await fetch(`${BASE}/status`)).json();
  check('status endpoint returns array', Array.isArray(st));

  // 8. I-5b (v0.7.0): rate-limit mode — 429 + Retry-After
  const r8 = await fetch(`${BASE}/file?ratelimit=1&retryAfter=2&name=f.bin`);
  check(
    'ratelimit mode answers 429 with Retry-After',
    r8.status === 429 && r8.headers.get('retry-after') === '2',
    `status=${r8.status} retry-after=${r8.headers.get('retry-after')}`,
  );

  // 9. I-5b: Accept-Ranges: none — the honest no-resume server
  const r9 = await fetch(`${BASE}/file?size=4096&rate=99999&noranges=1&name=g.bin`, {
    headers: { Range: 'bytes=1000-' },
  });
  const b9 = Buffer.from(await r9.arrayBuffer());
  check(
    'noranges mode serves 200 with Accept-Ranges: none (no partial content)',
    r9.status === 200 && r9.headers.get('accept-ranges') === 'none' && b9.length === 4096,
    `status=${r9.status} accept-ranges=${r9.headers.get('accept-ranges')} bytes=${b9.length}`,
  );

  // 10. I-5b: heir403 — the first request serves, the second (no session
  // context, exactly what a restart heir looks like) is refused
  const heirUrl = `${BASE}/file?size=4096&rate=99999&stallAfter=99999999&heir403=1&name=h.bin`;
  const r10a = await fetch(heirUrl);
  const b10a = Buffer.from(await r10a.arrayBuffer());
  const r10b = await fetch(heirUrl);
  check(
    'heir403 mode: first request serves, second is 403',
    r10a.status === 200 && b10a.length === 4096 && r10b.status === 403,
    `first=${r10a.status}/${b10a.length}B second=${r10b.status}`,
  );

  // 11. I-5b: killAt — the connection resets mid-body (NETWORK_FAILED in
  // the browser, not a clean stall)
  let killed = false;
  let killedBytes = 0;
  try {
    const r11 = await fetch(
      `${BASE}/file?size=65536&rate=99999&killAt=30000&stallAfter=99999999&name=i.bin`,
    );
    const b11 = Buffer.from(await r11.arrayBuffer());
    killedBytes = b11.length;
    killed = b11.length < 65536; // a short body without the reset is still a pass
  } catch {
    killed = true; // the reset aborts the body — exactly the point
  }
  check('killAt mode resets the connection mid-body', killed, `bytes=${killedBytes}`);

  // 12. I-10: the trickle mode really throttles (scaled to run fast —
  // 64 KB at 64 KB/s ≈ 1 s; the preset's 5 KB/s variant is for the browser)
  const t0t = Date.now();
  const b12 = Buffer.from(
    await (
      await fetch(`${BASE}/file?size=65536&rate=64&stallAfter=99999999&name=j.bin`)
    ).arrayBuffer(),
  );
  const trickleElapsed = Date.now() - t0t;
  check(
    'trickle mode throttles (64 KB at 64 KB/s ≈ 750 ms of chunk cadence)',
    b12.length === 65536 && trickleElapsed >= 700,
    `elapsed=${trickleElapsed}ms bytes=${b12.length}`,
  );

  const failed = results.filter((r) => !r).length;
  console.log(failed === 0 ? '\nALL RIG CHECKS PASSED' : `\n${failed} CHECKS FAILED`);
  srv.kill();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('SMOKE TEST ERROR', err);
  srv.kill();
  process.exit(1);
});
