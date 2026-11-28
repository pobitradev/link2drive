# Link2Drive (Version 1.0)

Paste a **direct download link** — the server downloads the file itself and
uploads it into **your Google Drive**. Your own (slow) internet never touches
the file: the whole transfer happens server-side, with a live progress bar.

Built for Pobitra Biswas. Static frontend + Vercel serverless API routes,
zero npm dependencies (Node standard library only).

## How it works

1. **Connect Google Drive** once (OAuth 2.0, scope `drive.file` — the app can
   only see files it uploads itself). The refresh token is stored server-side
   in Upstash Redis, keyed by a random per-browser owner id kept in that
   browser's localStorage. Without Upstash, the token falls back to an
   httpOnly cookie (see SETUP.md).
2. **Paste a link → Send to Drive.** `POST /api/transfer` fetches the URL on
   the server and streams it into a Google Drive resumable upload in 8 MiB
   chunks (nothing is buffered whole in memory). The browser polls
   `/api/transfer-status` once a second for filename, bytes, speed and %.
3. **Cancel** any time — the partial Drive upload is deleted, nothing
   half-saved remains.

## Security (per Pobitra's standing checklist)

- **SSRF guard on every fetch** (`api/_guard.js`): http/https only; private,
  loopback, link-local and reserved IPs blocked — including the cloud
  metadata address 169.254.169.254; hostnames are DNS-resolved and every
  resolved address must be public; redirects (max 5) are followed manually
  and re-checked at every hop.
- **Secrets server-side only**: Google client secret, refresh tokens and
  store credentials live in env vars / server storage — never in the page.
- **IDOR-safe**: a transfer's progress can only be read or canceled by the
  owner id that started it.
- **Rate limit**: max 3 transfer starts per owner per 10 minutes; one
  running transfer per owner.
- **Size cap**: `MAX_FILE_BYTES` env (default 2 GiB), enforced before the
  download starts (when the size is known) and again while streaming.
- **No URL logging**: job records keep only the source hostname — signed
  query tokens in links never reach logs or storage.
- Security headers on every response (HSTS, CSP, nosniff, frame denial,
  referrer policy) via `vercel.json`; session cookie is HttpOnly + Secure
  + SameSite=Lax.

## Honest limits

- The transfer runs inside one serverless invocation. Vercel caps how long
  a function may run (this project asks for 300 s on `/api/transfer`), so a
  very large file from a slow source can stop part-way. The UI says this in
  the ⓘ note, and a failed transfer never leaves a partial file in Drive.
- Only **direct** links work — pages that need a login, a captcha or a
  "click to download" step can't be fetched.
- Without Upstash, job progress lives in one instance's memory; the Drive
  connection still works via the cookie fallback, but Upstash is the
  recommended mode (SETUP.md).

## Layout

```
index.html / styles.css / app.js / sw.js   the one-page app
api/_guard.js        SSRF guard + filename parsing
api/_store.js        Upstash REST adapter (in-memory fallback)
api/_drive.js        Google OAuth + Drive resumable upload client
api/_transfer.js     the streaming transfer core
api/_api.js          owner validation, token resolution, cookies
api/auth-*.js        connect / callback / status / disconnect
api/transfer*.js     start / status / cancel
tests/               unit + end-to-end smoke tests (npm test)
SETUP.md             the one-time go-live steps for the owner
```

## Develop

```
npm test        # guard + filename + transfer smoke tests
npm run dev     # local server on :8377 (Drive calls need real env to work)
```

Version marker: `<!-- link2drive-version:1.0 -->` in index.html, mirrored by
`L2D_VERSION` in app.js (the page self-checks and reloads once when a newer
deploy is live).
