# MVV proxy (Cloudflare Worker)

A ~60-line Cloudflare Worker that forwards departure requests to MVV's EFA
endpoint (`efa-alt.mvv-muenchen.de`) and adds the `Access-Control-Allow-Origin`
header the EFA server does not send. Without it, a static web app cannot read
MVV data from the browser (CORS).

It is **locked down**: only `GET` requests are accepted, only one upstream
host/path is contacted, and only a whitelist of query parameters is forwarded.
It is not an open proxy.

## Why

The mvg.de API used by the app does not include regional district buses (e.g.
lines 217/220/221/224 at Unterhaching, or bus 220 at Unterhaching Freibad).
MVV's EFA endpoint has them and uses the same stop IDs (`de:09184:...`), but
sends no CORS headers. This worker bridges that gap.

Note: the EFA endpoint is undocumented and unofficial. If MVV changes or
blocks it, the proxy stops working; the app falls back to MVG-only data.
MVV's official API is currently closed beta (trias@mvv-muenchen.de).

## Deploy (dashboard, no CLI needed)

1. Log in at https://dash.cloudflare.com (free account) and open **Workers & Pages**
   (left sidebar, or under **Compute**).
2. Click **+ Create application**. In the menu that opens, click **Start with Hello World!**
   (the globe icon — not "Upload your static files", that is for websites).
3. Enter a **Worker name**, e.g. `transit-board-mvv-proxy` (lowercase letters, digits, dashes),
   and click **Deploy** (or **Create and deploy**). This creates a starter "Hello World"
   worker and opens its page — the starter code is replaced in the next step.
4. On the worker's page, click **</> Edit code** (top right). The code editor opens.
5. Select all the example code (Ctrl+A / Cmd+A), delete it, and paste the complete contents
   of [`index.js`](index.js). Click **Deploy** (top right of the editor) and wait for the
   success message.
6. Find the worker URL: go back to the worker's overview page (click its name). The URL is
   shown there and under **Settings → Domains & Routes**, and looks like
   `https://transit-board-mvv-proxy.<your-account-subdomain>.workers.dev`.
7. Test it in the browser — open this URL (replace the host with yours):

   ```
   https://transit-board-mvv-proxy.<your-account-subdomain>.workers.dev/?type_dm=stop&name_dm=de:09184:2376&mode=direct
   ```

   Expected: JSON containing `"stopEvents"` with bus line `220` (Unterhaching Freibad).
8. In the Transit Board web app, open **Settings → MVV proxy URL**, paste the **base** worker
   URL (just `https://...workers.dev`, without the `?type_dm=...` query string), and save.
   The app appends the stop parameters itself.

## Deploy from Git (no code editor, phone-friendly)

If the dashboard code editor is awkward on your device (e.g. on a phone), deploy
straight from this repository — no copying code, only a browser sign-in:

1. In **Workers & Pages → Create application**, choose **From Git repository**.
2. Authorize Cloudflare to access GitHub (browser sign-in) and select the
   `datre/transit-board-web` repository.
3. Configure the build (labels may vary slightly):
   - **Production branch:** `main` (after merging the PR) or the PR branch
     `vibe/fair-departures-8dd224` if you want to deploy before merging
   - **Root directory:** `/worker`
   - **Build command:** leave empty (this Worker has no build step)
   - **Deploy command:** `npx wrangler deploy`
4. Deploy. Cloudflare builds `worker/index.js` using `worker/wrangler.toml`;
   future pushes to that branch redeploy automatically.
5. Copy the `workers.dev` URL from the worker's overview page and paste it into
   the app's **Settings → MVV proxy URL** (base URL only, no query string).

## Deploy (wrangler CLI, optional)

```sh
npm install -g wrangler
wrangler login
cd worker
wrangler deploy index.js --name transit-board-mvv-proxy
```

## Test

```sh
curl "https://<your-worker>.workers.dev/?type_dm=stop&name_dm=de:09184:2376&mode=direct"
```

Should return JSON with `stopEvents` for Unterhaching Freibad (bus 220).
