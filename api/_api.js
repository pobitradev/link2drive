'use strict';
/*
 * Link2Drive — shared API helpers (v1.0).
 *
 * Owner identity: the browser generates a random 32-hex-char owner id
 * and keeps it in localStorage. It is a bearer capability for a
 * single-user tool: only the browser holding it can use the Drive
 * connection made from that browser. It is validated strictly
 * server-side on every request (checklist #5), and it is never logged.
 *
 * Refresh-token resolution order:
 *   1. Upstash store (l2d:rt:<owner>) when configured.
 *   2. The httpOnly `l2d_rt` cookie — the no-Upstash fallback written
 *      by the OAuth callback. HttpOnly + Secure + SameSite=Lax
 *      (checklist #20), so page JavaScript can never read the token.
 */

const store = require('./_store');

const OWNER_RE = /^[A-Za-z0-9-]{16,64}$/;
const TOKEN_COOKIE = 'l2d_rt';

function validOwner(owner) {
  return typeof owner === 'string' && OWNER_RE.test(owner);
}

async function readBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  if (!body || typeof body !== 'object') {
    // Fallback: read the raw stream (local dev server / non-Vercel hosts).
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      body = raw ? JSON.parse(raw) : {};
    } catch (e) { body = {}; }
  }
  return body;
}

function parseCookies(req) {
  const out = {};
  const header = (req.headers && (req.headers.cookie || req.headers.Cookie)) || '';
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 1) continue;
    const k = part.slice(0, idx).trim();
    let v = part.slice(idx + 1).trim();
    try { v = decodeURIComponent(v); } catch (e) { /* keep raw */ }
    out[k] = v;
  }
  return out;
}

/** The owner's refresh token from the store, or the cookie fallback. */
async function resolveRefreshToken(req, owner) {
  if (store.redisAvailable() && validOwner(owner)) {
    const t = await store.getRefreshToken(owner).catch(() => null);
    if (t) return t;
  }
  const cookies = parseCookies(req);
  return cookies[TOKEN_COOKIE] || null;
}

async function hasConnection(req, owner) {
  return !!(await resolveRefreshToken(req, owner));
}

function tokenCookieHeader(refreshToken) {
  const maxAge = 180 * 24 * 60 * 60; // 180 days
  return TOKEN_COOKIE + '=' + encodeURIComponent(refreshToken) +
    '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=' + maxAge;
}

function clearTokenCookieHeader() {
  return TOKEN_COOKIE + '=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
}

module.exports = {
  OWNER_RE,
  TOKEN_COOKIE,
  validOwner,
  readBody,
  parseCookies,
  resolveRefreshToken,
  hasConnection,
  tokenCookieHeader,
  clearTokenCookieHeader,
};
