'use strict';
/*
 * POST /api/auth-disconnect { owner } — forget this browser's Drive
 * connection: deletes the stored refresh token and expires the
 * fallback cookie. (The grant also remains revocable any time from
 * the Google account's "third-party access" page.)
 */
const store = require('./_store');
const api = require('./_api');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'POST only' });
    return;
  }
  const body = await api.readBody(req);
  const owner = typeof body.owner === 'string' ? body.owner : '';
  if (!api.validOwner(owner)) {
    res.status(400).json({ ok: false, error: 'Invalid owner id' });
    return;
  }
  if (store.redisAvailable()) {
    await store.delRefreshToken(owner).catch(() => {});
  }
  res.setHeader('Set-Cookie', api.clearTokenCookieHeader());
  res.status(200).json({ ok: true });
};
