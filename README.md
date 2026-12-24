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
- S-Bahn map (Leaflet + OpenStreetMap) with nearby stations, pan/zoom and a recenter button.
- Optional live S-Bahn train positions via the geOps realtime WebSocket API — click the
  "Add a geOps key" hint on the map card (or the settings gear), paste your key and press
  Enter. Free for non-commercial use from support@geops.io.

## Data sources

- **Departures, delays and stops:** the MVG API that mvg.de uses. Not a documented public API,
  so it can change without notice.
- **Live S-Bahn positions:** the geOps realtime API (needs a personal key). Without a key the
  map still works, just without trains.
- **Map:** © OpenStreetMap contributors, from tile.openstreetmap.org. For a public release with
  significant traffic, use a commercial tile provider instead.

## Tests

```sh
node --test test/port.test.mjs   # unit tests for the ported logic (no network)
node --test test/live.test.mjs   # integration tests against the live MVG API
```

The unit tests run the same cases as the original widget's test suite against the ported
functions in `app.js`.

## Project layout

- `index.html` — page structure
- `styles.css` — the widget's blue-gradient design
- `app.js` — MVG API client, geOps WebSocket client, geo math, state and rendering
- `test/` — unit and live integration tests
