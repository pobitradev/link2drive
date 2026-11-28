# Link2Drive — one-time setup (for Pobitra)

The code is finished. To make it work live you do **3 short jobs, once**:
(1) deploy the site on Vercel, (2) create a free Google OAuth app, (3) paste
a few values into Vercel. Take it step by step — about 10 minutes total.

You will end up with these values ready to paste:

| Name in Vercel | Where it comes from |
|---|---|
| `GOOGLE_CLIENT_ID` | Google Cloud Console (step 2) |
| `GOOGLE_CLIENT_SECRET` | Google Cloud Console (step 2) |
| `GOOGLE_REDIRECT_URI` | Your site address + `/api/auth-callback` |
| `UPSTASH_REDIS_REST_URL` | Upstash (step 3 — recommended) |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash (step 3 — recommended) |

---

## Step 1 — Deploy on Vercel

1. Go to **vercel.com** and sign in (the account you use for your other sites).
2. Click **Add New → Project**.
3. Choose the GitHub repo **link2drive** and click **Import**.
   (If Vercel asks to install its GitHub app, allow it for this repo.)
4. Framework preset: **Other**. Root directory: leave as-is. Click **Deploy**.
5. When it finishes, note your site address, e.g.
   `https://link2drive-xxxx.vercel.app`
   You can add your own domain later in **Settings → Domains** — if you do,
   use that address everywhere below instead.

> The site will open, but "Connect Google Drive" will not work yet. That is
> normal — the next steps fix it.

## Step 2 — Create the Google OAuth app (free)

This gives the site permission to upload into **your** Drive. You are the
only user.

1. Go to **console.cloud.google.com** and sign in with the Google account
   whose Drive you want to use.
2. Top bar → project dropdown → **New Project**. Name it `Link2Drive`,
   click **Create**, and make sure it is selected.
3. Left menu → **APIs & Services → Library**. Search **Google Drive API**,
   open it, click **Enable**.
4. Left menu → **APIs & Services → OAuth consent screen**.
   - User type: **External** → Create.
   - App name: `Link2Drive`. User support email: your email.
   - Developer contact email: your email. Save and continue.
   - Scopes step: just Save and continue.
   - **Test users** step: click **Add users** and add **your own Gmail
     address**. (This keeps the app in free "testing" mode — no Google
     review needed, and only the emails you list here can ever connect.)
   - Save and continue → Back to dashboard.
5. Left menu → **APIs & Services → Credentials** → **Create Credentials →
   OAuth client ID**.
   - Application type: **Web application**. Name: `Link2Drive web`.
   - Under **Authorized redirect URIs** click **Add URI** and paste exactly:
     `https://YOUR-SITE-ADDRESS/api/auth-callback`
     (replace YOUR-SITE-ADDRESS with the address from Step 1, e.g.
     `link2drive-xxxx.vercel.app` — no trailing slash after `callback`).
   - Click **Create**.
6. A box shows your **Client ID** and **Client secret**. Keep this tab open —
   you will copy both into Vercel in Step 3.

## Step 3 — Paste the values into Vercel (+ Upstash, recommended)

### 3a. Google values

1. In Vercel, open the **link2drive** project → **Settings → Environment
   Variables**.
2. Add these three, one by one (Production environment):
   - `GOOGLE_CLIENT_ID` → the Client ID from Google
   - `GOOGLE_CLIENT_SECRET` → the Client secret from Google
   - `GOOGLE_REDIRECT_URI` → the exact same redirect URI you pasted into
     Google, e.g. `https://link2drive-xxxx.vercel.app/api/auth-callback`
3. Optional: `MAX_FILE_BYTES` → the biggest file allowed, in bytes.
   Default is 2 GiB (`2147483648`). Skip this unless you want a different cap.

### 3b. Upstash (recommended — stores your Drive connection + progress)

You already have an Upstash account from ProxyPulse. You can reuse the same
Upstash database, or make a new free one:

1. Go to **console.upstash.com** → your Redis database (or **Create
   Database** → name it `link2drive`, pick a region near you, create).
2. On the database page, find the **REST API** section and copy the two
   values: **UPSTASH_REDIS_REST_URL** and **UPSTASH_REDIS_REST_TOKEN**.
3. In Vercel → Environment Variables, add both with those exact names.

> **If you skip Upstash:** the site still works. Your Drive connection is
> then stored in a secure httpOnly cookie in your browser instead of the
> server database — it stays connected in that one browser. Progress bars
> are also less reliable on the free hosting plan without Upstash, so this
> step is worth the two minutes.

### 3c. Redeploy

Env vars only apply to new deployments:

1. Vercel → **Deployments** tab → the latest deployment → **⋯ → Redeploy**.

## Step 4 — Use it

1. Open your site. Click **Connect Google Drive**.
2. Sign in with the same Google account you added as a test user.
   Google may show an "unverified app" warning — that is expected for your
   own private app: click **Advanced → Go to Link2Drive**.
3. Back on the site the dot turns green: **Google Drive: connected**.
4. Paste any direct download link → **Send to Drive** → watch the progress →
   the file appears in your Drive.

## If something goes wrong

- **"Server is not configured yet"** on the site → the three Google env
  vars are missing, or you forgot the redeploy (Step 3c).
- **Error 400 / redirect_uri_mismatch** from Google → the redirect URI in
  Google (Step 2.5) and `GOOGLE_REDIRECT_URI` in Vercel must be **character
  for character identical**, including `https://` and no trailing slash.
- **A very large file stops part-way** → hosting time limit, not a bug:
  the server session ended. Smaller files, or files from fast servers,
  complete fine. Nothing partial is left in your Drive.
- **Disconnect** on the site forgets the connection on this server. You can
  also remove the app any time at
  **myaccount.google.com → Security → Your connections to third-party apps**.
