'use strict';
/*
 * Link2Drive — Google Drive client (v1.0).
 *
 * Only what the tool needs, implemented on the standard Drive v3
 * resumable-upload protocol with plain fetch (zero npm dependencies —
 * checklist #25, dependency hygiene):
 *
 *   1. exchangeCode / refreshAccessToken — OAuth token endpoint.
 *   2. createResumableSession — POST uploadType=resumable, returns the
 *      session URI from the Location header.
 *   3. uploadChunk — PUT one chunk with a Content-Range header; Drive
 *      answers 308 (Resume Incomplete) for all but the last chunk and
 *      200/201 with the file JSON for the final one.
 *   4. cancelSession — DELETE the session URI.
 *
 * Chunk sizes must be a multiple of 256 KiB (262144) except the final
 * chunk; the transfer module uses 8 MiB.
 *
 * Client id/secret come from env (GOOGLE_CLIENT_ID /
 * GOOGLE_CLIENT_SECRET) — never hardcoded, never sent to the browser.
 * `fetchImpl` is injectable so tests can run against a mock.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';
const CHUNK_GRANULARITY = 262144; // 256 KiB

function env(name) {
  return String(process.env[name] || '').trim();
}

function oauthConfigured() {
  return !!(env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET') && env('GOOGLE_REDIRECT_URI'));
}

function buildAuthUrl(owner) {
  const params = new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'),
    redirect_uri: env('GOOGLE_REDIRECT_URI'),
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/drive.file',
    access_type: 'offline',
    prompt: 'consent',
    state: owner,
    include_granted_scopes: 'true',
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
}

async function tokenRequest(fetchImpl, fields) {
  const resp = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok || !data || data.error) {
    const e = new Error('Google sign-in failed. Please connect Drive again.');
    e.code = 'OAUTH_FAIL';
    throw e;
  }
  return data;
}

async function exchangeCode(fetchImpl, code) {
  return tokenRequest(fetchImpl, {
    code,
    client_id: env('GOOGLE_CLIENT_ID'),
    client_secret: env('GOOGLE_CLIENT_SECRET'),
    redirect_uri: env('GOOGLE_REDIRECT_URI'),
    grant_type: 'authorization_code',
  });
}

/* Access tokens are cached per refresh token inside this module —
   a serverless instance reuses one token for its ~1 h lifetime. */
const tokenCache = new Map(); // refreshToken -> { accessToken, expiresAt }

async function refreshAccessToken(fetchImpl, refreshToken) {
  const hit = tokenCache.get(refreshToken);
  if (hit && hit.expiresAt > Date.now() + 30000) return hit.accessToken;
  const data = await tokenRequest(fetchImpl, {
    client_id: env('GOOGLE_CLIENT_ID'),
    client_secret: env('GOOGLE_CLIENT_SECRET'),
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const accessToken = data.access_token;
  tokenCache.set(refreshToken, {
    accessToken,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
  });
  return accessToken;
}

async function createResumableSession(fetchImpl, accessToken, meta) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json; charset=UTF-8',
  };
  if (meta.mimeType) headers['X-Upload-Content-Type'] = meta.mimeType;
  if (typeof meta.size === 'number' && meta.size >= 0) {
    headers['X-Upload-Content-Length'] = String(meta.size);
  }
  const resp = await fetchImpl(UPLOAD_BASE + '?uploadType=resumable', {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: meta.name, mimeType: meta.mimeType || undefined }),
  });
  if (resp.status !== 200) {
    const e = new Error('Drive refused the upload (HTTP ' + resp.status + ').');
    e.code = 'DRIVE_SESSION_FAIL';
    throw e;
  }
  const uri = resp.headers.get('location');
  if (!uri) {
    const e = new Error('Drive did not return an upload session.');
    e.code = 'DRIVE_SESSION_FAIL';
    throw e;
  }
  return uri;
}

/**
 * Upload one chunk. `total` may be null while the source size is still
 * unknown; the final chunk must pass the real total.
 * Returns { done, file?, received } — `received` is Drive's confirmed
 * byte count (from the Range header on a 308), which is the source of
 * truth for progress.
 */
async function uploadChunk(fetchImpl, sessionUri, buf, start, total, isFinal) {
  // Zero-byte final chunk: how an empty file (or an exact-multiple file
  // whose size was unknown) is committed — Content-Range: bytes */total.
  if (buf.length === 0 && isFinal) {
    const resp = await fetchImpl(sessionUri, {
      method: 'PUT',
      headers: { 'Content-Length': '0', 'Content-Range': 'bytes */' + (total || 0) },
    });
    if (resp.status === 200 || resp.status === 201) {
      const file = await resp.json().catch(() => null);
      return { done: true, file, received: total || 0 };
    }
    const e = new Error('Drive upload failed (HTTP ' + resp.status + ').');
    e.code = 'DRIVE_UPLOAD_FAIL';
    e.status = resp.status;
    throw e;
  }
  const end = start + buf.length - 1;
  const range = 'bytes ' + start + '-' + end + '/' + (total === null || total === undefined ? '*' : total);
  const resp = await fetchImpl(sessionUri, {
    method: 'PUT',
    headers: {
      'Content-Length': String(buf.length),
      'Content-Range': range,
    },
    body: buf,
  });
  if (resp.status === 200 || resp.status === 201) {
    const file = await resp.json().catch(() => null);
    return { done: true, file, received: total !== null && total !== undefined ? total : end + 1 };
  }
  if (resp.status === 308) {
    const rangeHeader = resp.headers.get('range') || '';
    const m = rangeHeader.match(/bytes=0-(\d+)/);
    return { done: false, received: m ? Number(m[1]) + 1 : end + 1 };
  }
  const e = new Error('Drive upload failed (HTTP ' + resp.status + ').');
  e.code = 'DRIVE_UPLOAD_FAIL';
  e.status = resp.status;
  throw e;
}

async function cancelSession(fetchImpl, sessionUri) {
  try {
    await fetchImpl(sessionUri, { method: 'DELETE' });
  } catch (e) { /* best effort — the session expires on its own */ }
}

module.exports = {
  CHUNK_GRANULARITY,
  oauthConfigured,
  buildAuthUrl,
  exchangeCode,
  refreshAccessToken,
  createResumableSession,
  uploadChunk,
  cancelSession,
};
