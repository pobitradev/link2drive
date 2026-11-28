/* Link2Drive — transfer-core end-to-end smoke test.
 *
 * A local HTTP server plays the "direct link" (the sandbox's fake-IP DNS
 * makes real public URLs unusable here, and the real SSRF guard rightly
 * blocks loopback — so the happy paths inject a checkUrl that allows
 * ONLY this test server, while one case runs the REAL guard to prove a
 * loopback link is refused end-to-end).
 *
 * Google Drive is a mock implementing the _drive interface: it records
 * the resumable session + every chunk, assembles the bytes, and answers
 * like Drive does (done only when the declared/known total is reached
 * or the final chunk lands). The test asserts the recorded calls and
 * the progress records written to the real (in-memory) store.
 *
 * Run: node tests/test-transfer.mjs  (exit 0 = all pass)
 */
import { createRequire } from 'node:module';
import http from 'node:http';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const guard = require('../api/_guard.js');
const store = require('../api/_store.js');
const { runTransfer } = require('../api/_transfer.js');

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++;
  else { fail++; console.error('FAIL:', label); }
}

/* ------------------------- source server ------------------------- */
function makeBytes(n, seed) {
  const buf = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; buf[i] = x & 0xff; }
  return buf;
}
const FILE = makeBytes(1000000, 42);       // 1 MB, known length
const CHUNKED = makeBytes(300000, 7);      // 300 KB, no length header
const BIG = makeBytes(5000000, 99);        // 5 MB, for the cancel run

const server = http.createServer((req, res) => {
  if (req.url === '/file.bin') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': FILE.length,
      'Content-Disposition': 'attachment; filename="smoke-test.bin"',
    });
    res.end(FILE);
  } else if (req.url === '/redir') {
    res.writeHead(302, { Location: '/file.bin' });
    res.end();
  } else if (req.url === '/chunked') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.write(CHUNKED.subarray(0, 100000));
    setTimeout(() => { res.write(CHUNKED.subarray(100000)); res.end(); }, 20);
  } else if (req.url === '/big.bin') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': BIG.length });
    res.on('error', () => {});
    let off = 0;
    const timer = setInterval(() => {
      const piece = BIG.subarray(off, off + 100000);
      off += piece.length;
      if (piece.length === 0 || off >= BIG.length) { clearInterval(timer); res.end(); }
      else res.write(piece);
    }, 5);
    req.on('close', () => clearInterval(timer));
  } else if (req.url === '/missing') {
    res.writeHead(404); res.end('nope');
  } else {
    res.writeHead(404); res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;

/* --------------------------- mock Drive --------------------------- */
function makeMockDrive(onChunk) {
  const calls = { sessions: [], chunks: [], cancels: 0, parts: [] };
  let sessionCount = 0;
  const drive = {
    async refreshAccessToken() { return 'fake-access-token'; },
    async createResumableSession(fetchImpl, accessToken, meta) {
      sessionCount++;
      calls.sessions.push(meta);
      calls.parts = [];
      return 'mock://session/' + sessionCount;
    },
    async uploadChunk(fetchImpl, sessionUri, buf, start, total, isFinal) {
      calls.chunks.push({ start, length: buf.length, total, isFinal });
      if (onChunk) await onChunk(calls.chunks.length);
      calls.parts.push(Buffer.from(buf)); // chunks arrive sequentially
      const received = start + buf.length;
      const done = isFinal || (typeof total === 'number' && received >= total);
      return { done, received, file: done ? { id: 'mock-file-id', name: 'smoke-test.bin' } : null };
    },
    async cancelSession() { calls.cancels++; },
  };
  return { drive, calls, assembled: () => Buffer.concat(calls.parts) };
}

/* checkUrl that allows only this test server (happy paths). */
const allowTestServer = async (raw) => {
  const u = new URL(raw);
  if (u.origin !== base) throw Object.assign(new Error('nope'), { code: 'BLOCKED_IP' });
  return u;
};

async function newJob(id) {
  await store.putJob({
    id, owner: 'test-owner-0000000001', status: 'queued', filename: null, size: null,
    downloaded: 0, uploaded: 0, speedBps: 0, sourceHost: null, cancelRequested: false,
    createdAt: new Date().toISOString(),
  });
}

/* Progress snapshots: wrap patchJob to record what the UI would see. */
const snapshots = [];
const origPatch = store.patchJob;
store.patchJob = async (id, patch) => {
  const j = await origPatch(id, patch);
  if (j) snapshots.push({ status: j.status, downloaded: j.downloaded, uploaded: j.uploaded, speedBps: j.speedBps });
  return j;
};

const CHUNK = 262144; // 256 KiB — forces 4 chunks for the 1 MB file

/* ------------------------- 1. happy path ------------------------- */
{
  snapshots.length = 0;
  const { drive, calls, assembled } = makeMockDrive();
  await newJob('job-happy-00000000001');
  const job = await runTransfer({
    jobId: 'job-happy-00000000001', url: base + '/file.bin', refreshToken: 'rt',
    store, drive, fetchImpl: fetch, checkUrl: allowTestServer, chunkSize: CHUNK,
  });
  ok(job.status === 'done', 'happy: job done');
  ok(calls.sessions.length === 1, 'happy: one resumable session');
  ok(calls.sessions[0].name === 'smoke-test.bin', 'happy: session filename from Content-Disposition');
  ok(calls.sessions[0].size === FILE.length, 'happy: session declared size');
  ok(calls.chunks.length >= 4, 'happy: multiple chunks (' + calls.chunks.length + ')');
  let contiguous = true, off = 0;
  for (const c of calls.chunks) { if (c.start !== off) contiguous = false; off += c.length; }
  ok(contiguous && off === FILE.length, 'happy: chunk ranges contiguous and complete');
  ok(assembled().equals(FILE), 'happy: assembled bytes identical to source');
  ok(job.uploaded === FILE.length && job.downloaded === FILE.length, 'happy: byte counts exact');
  ok(job.driveFileId === 'mock-file-id', 'happy: drive file id recorded');
  const ups = snapshots.map((s) => s.uploaded);
  ok(ups.every((v, i) => i === 0 || v >= ups[i - 1]), 'happy: uploaded progress never goes backwards');
  ok(snapshots.some((s) => s.speedBps > 0), 'happy: a speed sample was recorded');
}

/* ------------------------- 2. redirect ------------------------- */
{
  const { drive, calls, assembled } = makeMockDrive();
  await newJob('job-redir-00000000001');
  const job = await runTransfer({
    jobId: 'job-redir-00000000001', url: base + '/redir', refreshToken: 'rt',
    store, drive, fetchImpl: fetch, checkUrl: allowTestServer, chunkSize: CHUNK,
  });
  ok(job.status === 'done' && assembled().equals(FILE), 'redirect: followed and bytes identical');
}

/* ---------------------- 3. unknown length ---------------------- */
{
  const { drive, calls, assembled } = makeMockDrive();
  await newJob('job-chunked-000000001');
  const job = await runTransfer({
    jobId: 'job-chunked-000000001', url: base + '/chunked', refreshToken: 'rt',
    store, drive, fetchImpl: fetch, checkUrl: allowTestServer, chunkSize: CHUNK,
  });
  ok(job.status === 'done', 'chunked: done without a Content-Length');
  ok(calls.sessions[0].size === null || calls.sessions[0].size === undefined, 'chunked: session opened without a declared size');
  ok(assembled().equals(CHUNKED), 'chunked: bytes identical');
}

/* ------------------------- 4. cancel ------------------------- */
{
  const jobId = 'job-cancel-0000000001';
  const { drive, calls } = makeMockDrive(async (n) => {
    if (n === 2) await store.patchJob(jobId, { cancelRequested: true }); // the cancel endpoint's write
  });
  await newJob(jobId);
  const job = await runTransfer({
    jobId, url: base + '/big.bin', refreshToken: 'rt',
    store, drive, fetchImpl: fetch, checkUrl: allowTestServer, chunkSize: CHUNK,
  });
  ok(job.status === 'canceled', 'cancel: job marked canceled');
  ok(calls.cancels >= 1, 'cancel: Drive session deleted');
  ok(job.downloaded < BIG.length, 'cancel: stopped before the whole file');
}

/* ------------------------ 5. too large ------------------------ */
{
  const { drive, calls, assembled } = makeMockDrive();
  await newJob('job-large-00000000001');
  const job = await runTransfer({
    jobId: 'job-large-00000000001', url: base + '/file.bin', refreshToken: 'rt',
    store, drive, fetchImpl: fetch, checkUrl: allowTestServer, chunkSize: CHUNK,
    maxBytes: 500000,
  });
  ok(job.status === 'error' && /larger than the size limit/.test(job.error || ''), 'too-large: honest error');
  ok(calls.sessions.length === 0, 'too-large: refused before opening a Drive session');
}

/* ------------------ 6. real guard blocks loopback ------------------ */
{
  const { drive } = makeMockDrive();
  await newJob('job-ssrf-000000000001');
  const job = await runTransfer({
    jobId: 'job-ssrf-000000000001', url: base + '/file.bin', refreshToken: 'rt',
    store, drive, fetchImpl: fetch, chunkSize: CHUNK, // real guard.checkUrl by default
  });
  ok(job.status === 'error' && /private or internal/.test(job.error || ''), 'ssrf: real guard refuses the loopback link');
}

/* ----------------------- 7. source 404 ----------------------- */
{
  const { drive } = makeMockDrive();
  await newJob('job-404-0000000000001');
  const job = await runTransfer({
    jobId: 'job-404-0000000000001', url: base + '/missing', refreshToken: 'rt',
    store, drive, fetchImpl: fetch, checkUrl: allowTestServer, chunkSize: CHUNK,
  });
  ok(job.status === 'error' && /did not deliver/.test(job.error || ''), '404: honest source error');
}

store.patchJob = origPatch;
server.close();
console.log(`test-transfer: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
