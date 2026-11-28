'use strict';
/*
 * POST /api/transfer { owner, url } — start a server-side transfer.
 *
 * This invocation stays open for the whole transfer (that is how a
 * serverless function "runs" the job) while the browser polls
 * /api/transfer-status for progress. The response is the final job
 * state.
 *
 * Defenses, in order (security checklist):
 *   - owner id strictly validated; the Drive connection must exist
 *     for THIS owner (a bare URL alone can do nothing).
 *   - rate limit: at most 3 transfer starts per owner per 10 minutes
 *     (checklist #9-style throttling on a sensitive endpoint).
 *   - one running transfer per owner at a time.
 *   - the URL itself is fetched only through the SSRF guard inside
 *     the transfer core; here we only check shape and length.
 *   - the full URL is never logged and never stored — the job record
 *     keeps only the source hostname.
 */
const crypto = require('crypto');
const store = require('./_store');
const drive = require('./_drive');
const api = require('./_api');
const { runTransfer, maxBytesFromEnv } = require('./_transfer');
const { publicJob } = require('./_jobview');

const STARTS_PER_WINDOW = 3;
const WINDOW_SEC = 600;
const ACTIVE_TTL_SEC = 1800;

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'POST only' });
    return;
  }
  const body = await api.readBody(req);
  const owner = typeof body.owner === 'string' ? body.owner : '';
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  if (!api.validOwner(owner)) {
    res.status(400).json({ ok: false, error: 'Invalid owner id' });
    return;
  }
  if (!url || url.length > 2048) {
    res.status(400).json({ ok: false, error: 'Paste a download link first.' });
    return;
  }
  const refreshToken = await api.resolveRefreshToken(req, owner);
  if (!refreshToken) {
    res.status(401).json({ ok: false, error: 'Connect Google Drive first.' });
    return;
  }

  const starts = await store.incrWithTtl('l2d:rl:' + owner, WINDOW_SEC).catch(() => 0);
  if (starts > STARTS_PER_WINDOW) {
    res.status(429).json({ ok: false, error: 'Too many transfers started. Wait a few minutes and try again.' });
    return;
  }
  const activeId = await store.get('l2d:active:' + owner).catch(() => null);
  if (activeId) {
    const active = await store.getJob(activeId).catch(() => null);
    if (active && (active.status === 'running' || active.status === 'starting' || active.status === 'queued')) {
      res.status(409).json({ ok: false, error: 'A transfer is already running. Cancel it or wait for it to finish.', job: publicJob(active) });
      return;
    }
  }

  // The browser generates the job id so it can poll progress while
  // this request is still open. It must be a fresh id — an existing
  // job under a different owner is never overwritten (IDOR).
  const requestedId = typeof body.jobId === 'string' ? body.jobId : '';
  const id = /^[A-Za-z0-9-]{16,64}$/.test(requestedId) ? requestedId : crypto.randomUUID();
  const clash = await store.getJob(id).catch(() => null);
  if (clash && clash.owner !== owner) {
    res.status(409).json({ ok: false, error: 'Please try again.' });
    return;
  }
  let sourceHost = null;
  try { sourceHost = new URL(url).hostname || null; } catch (e) { /* guard reports it properly */ }
  const job = {
    id,
    owner,
    status: 'queued',
    filename: null,
    size: null,
    downloaded: 0,
    uploaded: 0,
    speedBps: 0,
    sourceHost,
    cancelRequested: false,
    createdAt: new Date().toISOString(),
  };
  await store.putJob(job);
  await store.set('l2d:active:' + owner, id, ACTIVE_TTL_SEC).catch(() => {});

  try {
    const finalJob = await runTransfer({
      jobId: id,
      url,
      refreshToken,
      store,
      drive,
      fetchImpl: fetch,
      maxBytes: maxBytesFromEnv(),
    });
    res.status(200).json({ ok: true, job: publicJob(finalJob) });
  } finally {
    await store.del('l2d:active:' + owner).catch(() => {});
  }
};
