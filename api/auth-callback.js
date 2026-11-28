'use strict';
/*
 * GET /api/auth-callback?code=...&state=<owner> — Google sends the
 * browser here after consent. Exchanges the code for tokens, stores
 * the refresh token, and bounces back to the app.
 *
 * Storage (see _api.js): Upstash when configured (keyed by owner);
 * the httpOnly cookie fallback is ALWAYS written as well, so a
 * no-Upstash deploy works and a Redis hiccup never loses the
 * connection. The authorization code itself is single-use and is
 * never stored or logged.
 */
const drive = require('./_drive');
const store = require('./_store');
const api = require('./_api');

module.exports = async (req, res) => {
  const back = (flag) => {
    res.writeHead(302, { Location: '/?drive=' + flag });
    res.end();
  };
  if (req.method !== 'GET') {
    res.status(405).json({ ok: false, error: 'GET only' });
    return;
  }
  const q = req.query || {};
  const owner = q.state || '';
  const code = q.code || '';
  if (!api.validOwner(owner) || !code || !drive.oauthConfigured()) {
    back('error');
    return;
  }
  try {
    const tokens = await drive.exchangeCode(fetch, code);
    if (!tokens.refresh_token) {
      // No refresh token comes back when the user had already granted
      // access without the consent prompt — auth-start forces prompt=
      // consent, so this is rare; treat it as "already connected" if a
      // token is on file, else an error.
      const existing = await api.resolveRefreshToken(req, owner);
      if (!existing) { back('error'); return; }
      back('connected');
      return;
    }
    if (store.redisAvailable()) {
      await store.putRefreshToken(owner, tokens.refresh_token);
    }
    res.setHeader('Set-Cookie', api.tokenCookieHeader(tokens.refresh_token));
    back('connected');
  } catch (e) {
    back('error');
  }
};
