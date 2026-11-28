'use strict';
/*
 * Shared view of a job record for API responses — internal fields
 * (owner, cancelRequested) never leave the server.
 */
function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    filename: job.filename || null,
    size: typeof job.size === 'number' ? job.size : null,
    downloaded: job.downloaded || 0,
    uploaded: job.uploaded || 0,
    speedBps: job.speedBps || 0,
    sourceHost: job.sourceHost || null,
    driveFileId: job.driveFileId || null,
    driveFileName: job.driveFileName || null,
    error: job.error || null,
  };
}

module.exports = { publicJob };
