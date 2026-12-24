# Transit Board — Web

A web port of the [Transit Board KDE Plasma widget](https://github.com/datre/kde-transit-app).
Shows live departures and delays for Munich public transport (S-Bahn, U-Bahn, trams and buses).
For S-Bahn stops it also shows a zoomable OpenStreetMap with nearby S-Bahn stations and, if a
geOps key is configured, the live position of S-Bahn trains.

Pure static site — no backend, no build step. The MVG API sends
`Access-Control-Allow-Origin: *`, so the browser can call it directly.

## Run

Serve the folder with any static file server, for example:

```sh
python3 -m http.server 8000
# or: npx serve .
```

Then open http://localhost:8000. Deploy by uploading the files to any static host
(GitHub Pages, Netlify, ...).

## Features

- Search for a stop, station or address; saved stops appear as pills (stored in localStorage).
- Departures refresh every 30 seconds; relative times update every 15 seconds.
- Up to 12 departures, picked round-robin per line and direction so infrequent buses are not
  crowded out by frequent S-Bahn trains (a plain chronological top-N hides them at stops like
  Unterhaching).
- Line badges coloured by transport type, delay badges (on time / late / early / cancelled /
  planned), platform and disruption notes.
- Optional S-Bahn map (Leaflet + OpenStreetMap) with nearby stations, pan/zoom and a recenter
  button — **disabled by default**, enable it in **Settings → Show S-Bahn map**.
- A **Show more** button at the end of the departure list expands it in steps of 12, as often
  as needed, until all upcoming departures are shown. The expansion resets when you switch stops.
- Optional live S-Bahn train positions via the geOps realtime WebSocket API — click the
  "Add a geOps key" hint on the map card (or the settings gear), paste your key and press
  Enter. Free for non-commercial use from support@geops.io.
- Regional buses outside Munich city (e.g. lines 217/220/221 at Unterhaching) via a small
  Cloudflare Worker proxy, enabled by default — see
  [Regional buses](#regional-buses-outside-munich-city) below.

## Regional buses (outside Munich city)

The MVG API only covers Munich city services, DB S-Bahn and a few MVV lines. Regional
district buses are missing from it: at Unterhaching station it knows only S3 and X204,
although lines 217/220/221/224 also stop there, and stops like Unterhaching Freibad return
nothing at all even though bus 220 serves them.

MVV's EFA endpoint has all of these departures and uses the same stop IDs, but sends no CORS
headers, so a static site cannot call it from the browser. The included
[`worker/`](worker/README.md) is a locked-down Cloudflare Worker that proxies exactly that
one endpoint and adds the CORS header.

The app queries both sources and merges them: MVG entries win for lines it knows (they carry
realtime data), and EFA adds only the lines MVG does not have. If the proxy is unreachable,
the app falls back to MVG-only data.

**Default proxy:** out of the box the app uses the project worker
`https://transit-board-web.daniel-treitinger.workers.dev`, so regional buses work without any
setup. Under **Settings → MVV proxy URL** you can paste a different worker URL (e.g. your own
deployment of `worker/`, see its README) or clear the field to disable the MVV source
entirely. Note that the default worker runs on the project owner's free Cloudflare quota;
if it is ever exhausted or down, the app simply shows MVG-only data.

Note: the EFA endpoint is undocumented and unofficial; MVV's official API is closed beta.

## Data sources

- **Departures, delays and stops:** the MVG API that mvg.de uses. Not a documented public API,
  so it can change without notice.
- **Regional buses (optional):** MVV's EFA departure monitor endpoint, via the included
  Cloudflare Worker proxy. Same stop IDs as MVG.
- **Live S-Bahn positions:** the geOps realtime API (needs a personal key). Without a key the
  map still works, just without trains.
- **Map:** © OpenStreetMap contributors, from tile.openstreetmap.org. For a public release with
  significant traffic, use a commercial tile provider instead.

## Tests

```sh
node --test test/port.test.mjs   # unit tests for the ported logic (no network)
node --test test/live.test.mjs   # integration tests against the live MVG and MVV EFA APIs
```

The unit tests run the same cases as the original widget's test suite against the ported
functions in `app.js`.

## Project layout

- `index.html` — page structure
- `styles.css` — the widget's blue-gradient design
- `app.js` — MVG API client, MVV EFA client, geOps WebSocket client, geo math, state and rendering
- `worker/` — locked-down Cloudflare Worker proxy for the MVV EFA endpoint (see its README)
- `test/` — unit and live integration tests
