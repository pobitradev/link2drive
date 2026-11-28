'use strict';
/*
 * GET /api/auth-status?owner=<id> — { configured, connected }.
 * `configured` tells the UI whether the server has its Google OAuth
 * env vars at all (so it can point at SETUP.md instead of showing a
 * dead Connect button). `connected` is true when a refresh token is
 * on file for this owner (store or cookie). The token itself is
 * never returned.
 */
const drive = require('./_drive');
const api = require('./_api');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    res.status(405).json({ ok: false, error: 'GET only' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  const owner = (req.query && req.query.owner) || '';
  if (!api.validOwner(owner)) {
    res.status(400).json({ ok: false, error: 'Invalid owner id' });
    return;
  }
  const connected = await api.hasConnection(req, owner);
  res.status(200).json({ ok: true, configured: drive.oauthConfigured(), connected });
};
