'use strict';
/*
 * GET /api/auth-start?owner=<id> — begin the Google Drive connection.
 * 302-redirects the browser to Google's consent screen. The owner id
 * rides in OAuth `state` and is validated again at the callback.
 */
const drive = require('./_drive');
const api = require('./_api');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    res.status(405).json({ ok: false, error: 'GET only' });
    return;
  }
  const owner = (req.query && req.query.owner) || '';
  if (!api.validOwner(owner)) {
    res.status(400).json({ ok: false, error: 'Invalid owner id' });
    return;
  }
  if (!drive.oauthConfigured()) {
    res.status(503).json({ ok: false, error: 'Drive is not configured on the server yet (see SETUP.md).' });
    return;
  }
  res.writeHead(302, { Location: drive.buildAuthUrl(owner) });
  res.end();
};
