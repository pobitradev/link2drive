'use strict';
/*
 * Link2Drive — storage adapter (v1.0).
 *
 * Two kinds of state live here:
 *   l2d:rt:<owner>     the Google refresh token for one browser owner
 *   l2d:job:<id>       one transfer's progress record (JSON)
 *   l2d:active:<owner> the owner's currently-running job id (concurrency)
 *   l2d:rl:<owner>     rate-limit counter for starting transfers
 *
 * Backend: Upstash Redis over its REST API when configured, from
 * server-side env only (security checklist #3 — nothing secret ever
 * ships to the client):
 *   KV_REST_API_URL + KV_REST_API_TOKEN                   (Vercel KV /
 *                                                          Upstash integration)
 *   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN     (direct Upstash db)
 *
 * When neither pair is set the adapter falls back to an in-process Map.
 * That keeps local development and the test-suite working with zero
 * setup, but on serverless hosting the memory is per-instance and
 * ephemeral — SETUP.md tells the owner Upstash is the recommended mode
 * (the auth layer separately falls back to an httpOnly cookie for the
 * refresh token, so a no-Upstash deploy still connects Drive).
 */

function storeConfig() {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

function redisAvailable() {
  return storeConfig() !== null;
}

/** Run one Redis command via the Upstash REST API. Throws on failure. */
async function redisCmd(args, timeoutMs) {
  const cfg = storeConfig();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 4000);
  try {
    const resp = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error('store HTTP ' + resp.status);
    const data = await resp.json();
    if (!data || data.error) throw new Error('store error');
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

/* In-memory fallback (single instance only — see header). */
const mem = new Map(); // key -> { value, expiresAt|null }
function memGet(key) {
  const row = mem.get(key);
  if (!row) return null;
  if (row.expiresAt && row.expiresAt < Date.now()) { mem.delete(key); return null; }
  return row.value;
}
function memSet(key, value, ttlSec) {
  mem.set(key, { value, expiresAt: ttlSec ? Date.now() + ttlSec * 1000 : null });
}

async function get(key) {
  if (redisAvailable()) {
    const v = await redisCmd(['GET', key]);
    return v === null || v === undefined ? null : String(v);
  }
  return memGet(key);
}

async function set(key, value, ttlSec) {
  if (redisAvailable()) {
    if (ttlSec) await redisCmd(['SET', key, value, 'EX', String(ttlSec)]);
    else await redisCmd(['SET', key, value]);
    return;
  }
  memSet(key, value, ttlSec);
}

async function del(key) {
  if (redisAvailable()) { await redisCmd(['DEL', key]); return; }
  mem.delete(key);
}

/** Increment a counter, setting the TTL only when it is first created. */
async function incrWithTtl(key, ttlSec) {
  if (redisAvailable()) {
    const n = await redisCmd(['INCR', key]);
    if (Number(n) === 1) await redisCmd(['EXPIRE', key, String(ttlSec)]);
    return Number(n);
  }
  const row = mem.get(key);
  const alive = !!row && (!row.expiresAt || row.expiresAt > Date.now());
  const cur = (alive ? Number(row.value) || 0 : 0) + 1;
  mem.set(key, {
    value: String(cur),
    expiresAt: alive ? row.expiresAt : Date.now() + ttlSec * 1000,
  });
  return cur;
}

/* ------------------------------ jobs ------------------------------ */

const JOB_TTL_SEC = 60 * 60; // progress records live an hour, then vanish

async function putJob(job) {
  await set('l2d:job:' + job.id, JSON.stringify(job), JOB_TTL_SEC);
}

async function getJob(id) {
  const raw = await get('l2d:job:' + id);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

async function patchJob(id, patch) {
  const job = await getJob(id);
  if (!job) return null;
  Object.assign(job, patch);
  await putJob(job);
  return job;
}

/* --------------------------- refresh tokens ------------------------ */

async function putRefreshToken(owner, token) {
  await set('l2d:rt:' + owner, token);
}

async function getRefreshToken(owner) {
  return get('l2d:rt:' + owner);
}

async function delRefreshToken(owner) {
  await del('l2d:rt:' + owner);
}

module.exports = {
  redisAvailable,
  get, set, del, incrWithTtl,
  putJob, getJob, patchJob,
  putRefreshToken, getRefreshToken, delRefreshToken,
};
