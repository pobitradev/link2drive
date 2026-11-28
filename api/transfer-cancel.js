'use strict';
/*
 * POST /api/transfer-cancel { id, owner } — ask a running transfer to
 * stop. Ownership is verified exactly like transfer-status (IDOR).
 * The transfer loop notices the flag between chunks, deletes the
 * partial Drive upload session, and marks the job canceled.
 */
const store = require('./_store');
const api = require('./_api');
const { publicJob } = require('./_jobview');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'POST only' });
    return;
  }
  const body = await api.readBody(req);
  const id = typeof body.id === 'string' ? body.id : '';
  const owner = typeof body.owner === 'string' ? body.owner : '';
  if (!api.validOwner(owner) || !/^[A-Za-z0-9-]{16,64}$/.test(id)) {
    res.status(400).json({ ok: false, error: 'Invalid request' });
    return;
  }
  const job = await store.getJob(id).catch(() => null);
  if (!job || job.owner !== owner) {
    res.status(404).json({ ok: false, error: 'Transfer not found' });
    return;
  }
  if (job.status === 'running' || job.status === 'starting' || job.status === 'queued') {
    await store.patchJob(id, { cancelRequested: true });
  }
  const updated = await store.getJob(id);
  res.status(200).json({ ok: true, job: publicJob(updated) });
};
