'use strict';
/*
 * Link2Drive — transfer core (v1.0).
 *
 * One transfer = fetch a guarded URL on the server, stream it into a
 * Google Drive resumable upload, and keep a progress record in the
 * store up to date while doing it. Nothing is buffered whole in memory:
 * the source body is read in pieces and flushed to Drive in 8 MiB
 * chunks (a multiple of Drive's 256 KiB granularity).
 *
 * Redirects are followed manually inside the fetch loop (never by the
 * HTTP client) and the SSRF guard re-runs on EVERY hop — the same
 * policy _guard.followRedirects implements and the tests pin down.
 * The loop is integrated with the fetch (rather than probing first)
 * so one-time signed links are fetched exactly once.
 *
 * Cancellation: the cancel endpoint sets `cancelRequested` on the job
 * record; the loop checks it between chunks, deletes the Drive upload
 * session, and marks the job canceled. Checked/downloaded-so-far bytes
 * stay in the record so the UI can show an honest final state.
 *
 * Errors are written onto the job record as short, user-safe messages
 * (no internal detail, no full URLs — the record keeps only the source
 * hostname). runTransfer never throws for expected failures; it
 * returns the final job record.
 *
 * All collaborators (store, drive, fetch, guard) are parameters so the
 * test-suite can inject a mock Drive and a local source server.
 */

const guard = require('./_guard');

const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB — multiple of 256 KiB
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

function maxBytesFromEnv() {
  const n = Number(process.env.MAX_FILE_BYTES || 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_BYTES;
}

function friendly(code, fallback) {
  const map = {
    BAD_URL: 'That link is not a valid URL.',
    BAD_SCHEME: 'Only http:// and https:// links are allowed.',
    BLOCKED_HOST: 'That host is not allowed.',
    BLOCKED_IP: 'That link points to a private or internal address, which is not allowed.',
    DNS_FAIL: 'Could not resolve that host name.',
    TOO_MANY_REDIRECTS: 'That link redirects too many times.',
    TOO_LARGE: 'That file is larger than the size limit for this tool.',
    SOURCE_FAIL: 'The download server did not deliver the file.',
    OAUTH_FAIL: 'Google sign-in failed. Please connect Drive again.',
    DRIVE_SESSION_FAIL: 'Drive refused the upload. Please try again.',
    DRIVE_UPLOAD_FAIL: 'The Drive upload failed. Please try again.',
  };
  return map[code] || fallback || 'The transfer failed. Please try again.';
}

async function runTransfer(opts) {
  const {
    jobId,
    url,
    refreshToken,
    store,
    drive,
    fetchImpl,
    checkUrl = guard.checkUrl,
    maxBytes = maxBytesFromEnv(),
    chunkSize = CHUNK_SIZE,
    now = Date.now,
  } = opts;

  const startedAt = now();
  let sessionUri = null;
  let downloaded = 0;
  let uploaded = 0;

  const progress = async (patch) => {
    const elapsed = Math.max(0.001, (now() - startedAt) / 1000);
    await store.patchJob(jobId, Object.assign({
      downloaded,
      uploaded,
      speedBps: Math.round(downloaded / elapsed),
    }, patch));
  };

  try {
    await store.patchJob(jobId, { status: 'starting' });

    /* ---- fetch the source, following redirects under the guard ---- */
    let current = String(url || '');
    let resp = null;
    let finalUrl = '';
    for (let hop = 0; hop <= guard.MAX_REDIRECTS; hop++) {
      const u = await checkUrl(current);
      resp = await fetchImpl(u.toString(), {
        redirect: 'manual',
        headers: { 'User-Agent': 'Link2Drive/1.0 (+server-side transfer tool)' },
      });
      if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
        if (resp.body && resp.body.cancel) { try { await resp.body.cancel(); } catch (e) {} }
        if (hop === guard.MAX_REDIRECTS) {
          const e = new Error('too many redirects'); e.code = 'TOO_MANY_REDIRECTS'; throw e;
        }
        current = new URL(resp.headers.get('location'), u).toString();
        resp = null;
        continue;
      }
      finalUrl = u.toString();
      break;
    }
    if (!resp || resp.status !== 200) {
      const e = new Error('source HTTP ' + (resp ? resp.status : 'none'));
      e.code = 'SOURCE_FAIL';
      throw e;
    }

    const lenHeader = Number(resp.headers.get('content-length') || '');
    const knownSize = Number.isFinite(lenHeader) && lenHeader >= 0 && resp.headers.get('content-length') !== null
      ? lenHeader : null;
    if (knownSize !== null && knownSize > maxBytes) {
      if (resp.body && resp.body.cancel) { try { await resp.body.cancel(); } catch (e) {} }
      const e = new Error('file too large'); e.code = 'TOO_LARGE'; throw e;
    }
    const mimeType = (resp.headers.get('content-type') || '').split(';')[0].trim() || null;
    const filename = guard.filenameFrom(finalUrl, resp.headers.get('content-disposition'));
    let sourceHost = '';
    try { sourceHost = new URL(finalUrl).hostname; } catch (e) { /* already validated */ }

    /* ---- open the Drive resumable session ---- */
    const accessToken = await drive.refreshAccessToken(fetchImpl, refreshToken);
    sessionUri = await drive.createResumableSession(fetchImpl, accessToken, {
      name: filename,
      mimeType,
      size: knownSize,
    });

    await progress({ status: 'running', filename, size: knownSize, sourceHost });

    /* ---- stream source -> Drive in chunks ---- */
    const reader = resp.body.getReader();
    let buffer = Buffer.alloc(0);
    let sent = 0;
    let sourceEnded = false;
    let driveDone = false;
    let finalFile = null;

    const sendChunk = async (buf, isFinal) => {
      const total = isFinal ? downloaded : knownSize;
      const res = await drive.uploadChunk(fetchImpl, sessionUri, buf, sent, total, isFinal);
      sent += buf.length;
      uploaded = res.received;
      await progress({});
      return res;
    };

    const checkCancel = async () => {
      const job = await store.getJob(jobId);
      return !!(job && job.cancelRequested);
    };

    while (!sourceEnded && !driveDone) {
      const { done, value } = await reader.read();
      if (done) { sourceEnded = true; break; }
      if (!value || !value.length) continue;
      downloaded += value.length;
      if (downloaded > maxBytes) {
        const e = new Error('file too large'); e.code = 'TOO_LARGE'; throw e;
      }
      buffer = Buffer.concat([buffer, Buffer.from(value)]);
      while (buffer.length >= chunkSize && !driveDone) {
        const piece = buffer.subarray(0, chunkSize);
        buffer = Buffer.from(buffer.subarray(chunkSize));
        const res = await sendChunk(Buffer.from(piece), false);
        if (res.done) { driveDone = true; finalFile = res.file; break; }
        if (await checkCancel()) {
          await drive.cancelSession(fetchImpl, sessionUri);
          await progress({ status: 'canceled', finishedAt: new Date().toISOString() });
          return store.getJob(jobId);
        }
      }
    }

    if (!driveDone && knownSize !== null && downloaded !== knownSize) {
      const e = new Error('source truncated'); e.code = 'SOURCE_FAIL'; throw e;
    }

    /* Final chunk: whatever remains (possibly zero bytes) commits the file. */
    if (!driveDone) {
      const finalRes = await sendChunk(buffer, true);
      if (!finalRes.done) {
        const e = new Error('drive did not complete'); e.code = 'DRIVE_UPLOAD_FAIL'; throw e;
      }
      finalFile = finalRes.file;
    }
    const file = finalFile || {};
    await progress({
      status: 'done',
      uploaded: downloaded,
      driveFileId: file.id || null,
      driveFileName: file.name || filename,
      finishedAt: new Date().toISOString(),
    });
    return store.getJob(jobId);
  } catch (err) {
    if (sessionUri) {
      try { await drive.cancelSession(fetchImpl, sessionUri); } catch (e) { /* best effort */ }
    }
    await store.patchJob(jobId, {
      status: 'error',
      downloaded,
      uploaded,
      error: friendly(err && err.code, err && err.message),
      finishedAt: new Date().toISOString(),
    }).catch(() => {});
    return store.getJob(jobId);
  }
}

module.exports = { runTransfer, maxBytesFromEnv, CHUNK_SIZE, DEFAULT_MAX_BYTES };
