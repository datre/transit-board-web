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

1. Log in at https://dash.cloudflare.com (free account).
2. Go to **Workers & Pages → Create → Create Worker** (or **Create application → Start with Hello World**).
3. Replace the editor content with the contents of [`index.js`](index.js) and click **Deploy**.
4. Copy the worker URL, e.g. `https://transit-board-mvv-proxy.<your-subdomain>.workers.dev`.
5. In the web app, open **Settings**, paste the URL into **MVV proxy URL**, and save.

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
