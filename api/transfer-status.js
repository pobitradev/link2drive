'use strict';
/*
 * GET /api/transfer-status?id=<job>&owner=<id> — progress for one job.
 * The job must belong to the requesting owner (checklist #2, IDOR):
 * a job id alone is never enough to read it.
 */
const store = require('./_store');
const api = require('./_api');
const { publicJob } = require('./_jobview');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    res.status(405).json({ ok: false, error: 'GET only' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  const q = req.query || {};
  const id = typeof q.id === 'string' ? q.id : '';
  const owner = typeof q.owner === 'string' ? q.owner : '';
  if (!api.validOwner(owner) || !/^[A-Za-z0-9-]{16,64}$/.test(id)) {
    res.status(400).json({ ok: false, error: 'Invalid request' });
    return;
  }
  const job = await store.getJob(id).catch(() => null);
  if (!job || job.owner !== owner) {
    res.status(404).json({ ok: false, error: 'Transfer not found' });
    return;
  }
  res.status(200).json({ ok: true, job: publicJob(job) });
};
