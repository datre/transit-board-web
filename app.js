"use strict";

/* Transit Board — web port of the KDE Plasma widget.
 * Data: MVG API (departures, stops) · geOps WebSocket (live S-Bahn, optional) · OpenStreetMap (tiles).
 */

// ---------------------------------------------------------------------------
// Geo helpers (ported from contents/code/geo.js)
// ---------------------------------------------------------------------------

const EARTH_RADIUS = 6378137;

function distanceMeters(lat1, lon1, lat2, lon2) {
    const toRadians = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRadians;
    const dLon = (lon2 - lon1) * toRadians;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
        + Math.cos(lat1 * toRadians) * Math.cos(lat2 * toRadians) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * EARTH_RADIUS * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function mercatorToLatLon(mercatorX, mercatorY) {
    return {
        latitude: (2 * Math.atan(Math.exp(mercatorY / EARTH_RADIUS)) - Math.PI / 2) * 180 / Math.PI,
        longitude: mercatorX / EARTH_RADIUS * 180 / Math.PI
    };
}

function pointAlongLine(coordinates, fraction) {
    if (!coordinates || coordinates.length === 0) return null;
    const lengths = [];
    let total = 0;
    for (let i = 1; i < coordinates.length; i++) {
        const length = Math.hypot(coordinates[i][0] - coordinates[i - 1][0], coordinates[i][1] - coordinates[i - 1][1]);
        lengths.push(length);
        total += length;
    }
    if (total === 0 || fraction <= 0) return coordinates[0];
    let remaining = Math.min(1, fraction) * total;
    for (let segment = 0; segment < lengths.length; segment++) {
        if (remaining <= lengths[segment] || segment === lengths.length - 1) {
            const t = lengths[segment] > 0 ? Math.min(1, remaining / lengths[segment]) : 0;
            const from = coordinates[segment];
            const to = coordinates[segment + 1];
            return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
        }
        remaining -= lengths[segment];
    }
    return coordinates[coordinates.length - 1];
}

function fractionAt(timeIntervals, nowMs) {
    if (!timeIntervals || timeIntervals.length === 0) return null;
    const last = timeIntervals[timeIntervals.length - 1];
    if (nowMs < timeIntervals[0][0] || nowMs > last[0]) return null;
    for (let i = 0; i < timeIntervals.length - 1; i++) {
        const from = timeIntervals[i];
        const to = timeIntervals[i + 1];
        if (nowMs >= from[0] && nowMs < to[0]) {
            return from[1] + (to[1] - from[1]) * (nowMs - from[0]) / (to[0] - from[0]);
        }
    }
    return last[1];
}

// ---------------------------------------------------------------------------
// Display helpers (ported from contents/code/transit.js)
// ---------------------------------------------------------------------------

const VEHICLE_STYLES = {
    SBAHN: { label: "S-Bahn", short: "S", color: "#008D4F" },
    UBAHN: { label: "U-Bahn", short: "U", color: "#0065AE" },
    TRAM: { label: "Tram", short: "T", color: "#B1316E" },
    BUS: { label: "Bus", short: "Bus", color: "#5B6B7A" }
};

function vehicleStyle(type) {
    const key = String(type || "");
    return VEHICLE_STYLES[key] || { label: key || "Transit", short: key || "?", color: "#6F7F8C" };
}

function pad(value) {
    return (value < 10 ? "0" : "") + value;
}

function clockTime(ms) {
    const date = new Date(ms);
    return pad(date.getHours()) + ":" + pad(date.getMinutes());
}

function relativeTime(departure, nowMs) {
    const minutes = Math.round((departure.expectedMs - nowMs) / 60000);
    if (minutes <= 0) return "Now";
    if (minutes >= 60) return clockTime(departure.expectedMs);
    return minutes + " min";
}

function delayStatus(departure) {
    if (departure.cancelled) return { text: "Cancelled", tone: "bad" };
    if (!departure.realtime) return { text: "Planned", tone: "neutral" };
    if (departure.delayMinutes > 0) return { text: "+" + departure.delayMinutes + " min", tone: "late" };
    if (departure.delayMinutes < 0) return { text: departure.delayMinutes + " min", tone: "early" };
    return { text: "On time", tone: "good" };
}

// ---------------------------------------------------------------------------
// MVG API (ported from contents/code/mvg.js)
// ---------------------------------------------------------------------------

const MVG_BASE_URL = "https://www.mvg.de/api/bgw-pt/v3/";
const NETWORK_ID = "mvg";

async function mvgRequest(path, query) {
    const response = await fetch(MVG_BASE_URL + path + "?" + query);
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
}

function mvgToStop(item) {
    return {
        network: NETWORK_ID,
        id: item.globalId,
        name: item.name,
        place: item.place || "",
        latitude: Number(item.latitude),
        longitude: Number(item.longitude),
        transportTypes: item.transportTypes || []
    };
}

async function searchStops(query) {
    const items = await mvgRequest("locations", "query=" + encodeURIComponent(query));
    if (!Array.isArray(items)) throw new Error("Unexpected response");
    return items
        .filter((item) => item.globalId && item.transportTypes && item.transportTypes.length > 0)
        .map(mvgToStop);
}

const PROBE_METERS = 1000;

function offsetPosition(latitude, longitude, northMeters, eastMeters) {
    return {
        latitude: latitude + northMeters / 111320,
        longitude: longitude + eastMeters / (111320 * Math.cos(latitude * Math.PI / 180))
    };
}

async function nearbyStations(stop) {
    const offsets = [[0, 0], [PROBE_METERS, 0], [-PROBE_METERS, 0], [0, PROBE_METERS], [0, -PROBE_METERS]];
    const found = {};
    let lastError = null;
    await Promise.all(offsets.map(async (offset) => {
        const probe = offsetPosition(stop.latitude, stop.longitude, offset[0], offset[1]);
        try {
            const items = await mvgRequest("stations/nearby",
                "latitude=" + probe.latitude + "&longitude=" + probe.longitude);
            if (!Array.isArray(items)) throw new Error("Unexpected response");
            items.forEach((item) => {
                if (item.globalId && !found[item.globalId]) found[item.globalId] = mvgToStop(item);
            });
        } catch (error) {
            lastError = error;
        }
    }));
    const stations = Object.values(found).filter((station) => station.id !== stop.id);
    if (stations.length === 0 && lastError !== null) throw lastError;
    stations.forEach((station) => {
        station.distance = distanceMeters(stop.latitude, stop.longitude, station.latitude, station.longitude);
    });
    stations.sort((a, b) => a.distance - b.distance);
    return stations;
}

function mvgToDeparture(item) {
    const realtime = !!item.realtime;
    const planned = Number(item.plannedDepartureTime);
    const notes = (item.infos || []).concat(item.messages || []);
    const note = notes.length > 0 ? notes[0] : "";
    return {
        line: item.label || "",
        type: item.transportType || "",
        destination: item.destination || "",
        plannedMs: planned,
        expectedMs: Number(item.realtimeDepartureTime || planned),
        realtime: realtime,
        delayMinutes: realtime && item.delayInMinutes !== undefined && item.delayInMinutes !== null
            ? Number(item.delayInMinutes) : 0,
        cancelled: !!item.cancelled,
        replacement: !!item.sev,
        platform: item.platform !== undefined && item.platform !== null ? String(item.platform) : "",
        platformChanged: !!item.platformChanged,
        info: typeof note === "string" ? note : String(note.message || "")
    };
}

async function fetchDepartures(stop) {
    const items = await mvgRequest("departures",
        "globalId=" + encodeURIComponent(stop.id) + "&limit=50");
    if (!Array.isArray(items)) throw new Error("Unexpected response");
    const seen = {};
    return items
        .map(mvgToDeparture)
        .sort((a, b) => a.expectedMs - b.expectedMs)
        .filter((departure) => {
            const key = departure.line + "|" + departure.destination + "|" + departure.plannedMs;
            if (seen[key]) return false;
            seen[key] = true;
            return true;
        });
}

// ---------------------------------------------------------------------------
// MVV EFA (regional buses via the optional CORS proxy in worker/)
//
// The mvg.de API does not include regional district buses. MVV's EFA endpoint
// has them and uses the same stop globalIds, but sends no CORS headers, so the
// browser can only reach it through the locked-down Cloudflare Worker. When no
// proxy URL is configured this source is simply not queried.
// ---------------------------------------------------------------------------

function mapEfaType(product) {
    const name = String(product && product.name || "").toLowerCase();
    if (name.indexOf("s-bahn") !== -1 || name.indexOf("sbahn") !== -1) return "SBAHN";
    if (name.indexOf("u-bahn") !== -1 || name.indexOf("ubahn") !== -1) return "UBAHN";
    if (name.indexOf("tram") !== -1 || name.indexOf("straßenbahn") !== -1) return "TRAM";
    if (name.indexOf("bus") !== -1) return "BUS";
    if (name.indexOf("bahn") !== -1 || name.indexOf("train") !== -1) return "BAHN";
    return "";
}

function efaToDeparture(event) {
    const transportation = event.transportation || {};
    const plannedRaw = event.departureTimePlanned || event.departureTimeBaseTimetable || "";
    const estimatedRaw = event.departureTimeEstimated || "";
    const plannedMs = Date.parse(plannedRaw);
    const estimatedMs = Date.parse(estimatedRaw);
    const realtime = estimatedRaw.length > 0 && !isNaN(estimatedMs);
    const locationProps = event.location && event.location.properties || {};
    return {
        line: transportation.disassembledName || transportation.number || "",
        type: mapEfaType(transportation.product),
        destination: transportation.destination ? transportation.destination.name || "" : "",
        plannedMs: plannedMs,
        expectedMs: realtime ? estimatedMs : plannedMs,
        realtime: realtime,
        delayMinutes: realtime && !isNaN(plannedMs) ? Math.round((estimatedMs - plannedMs) / 60000) : 0,
        cancelled: !!event.cancelled,
        replacement: false,
        platform: locationProps.platform ? String(locationProps.platform) : "",
        platformChanged: false,
        info: ""
    };
}

async function fetchEfaDepartures(stop, proxyUrl) {
    const url = new URL(proxyUrl);
    url.searchParams.set("type_dm", "stop");
    url.searchParams.set("name_dm", stop.id);
    url.searchParams.set("mode", "direct");
    const response = await fetch(url);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    const events = Array.isArray(data.stopEvents) ? data.stopEvents : [];
    const seen = {};
    return events
        .map(efaToDeparture)
        .filter((departure) => !isNaN(departure.plannedMs))
        .filter((departure) => {
            const key = departure.line + "|" + departure.destination + "|" + departure.plannedMs;
            if (seen[key]) return false;
            seen[key] = true;
            return true;
        })
        .sort((a, b) => a.expectedMs - b.expectedMs);
}

// MVG and EFA overlap on S-Bahn and some MVV lines. Prefer the MVG entry for
// any line it knows (it carries realtime data) and add only the lines MVG does
// not have — that is how regional district buses show up without duplicates.
function mergeDepartures(mvgList, efaList) {
    const knownLines = new Set(mvgList.map((departure) => departure.line));
    const additions = efaList.filter((departure) => !knownLines.has(departure.line));
    return mvgList.concat(additions).sort((a, b) => a.expectedMs - b.expectedMs);
}

// ---------------------------------------------------------------------------
// geOps realtime (ported from contents/code/geops.js)
// ---------------------------------------------------------------------------

const GEOPS_ENDPOINT = "wss://api.geops.io/tracker-ws/v1/";
const GEOPS_STALE_MS = 120000;

function geopsSocketUrl(apiKey) {
    return GEOPS_ENDPOINT + "?key=" + encodeURIComponent(apiKey);
}

function geopsBboxCommand(bounds, zoom) {
    return "BBOX " + [bounds.left, bounds.bottom, bounds.right, bounds.top].map(Math.round).join(" ")
        + " " + zoom + " mots=rail";
}

function geopsParseEvents(text) {
    let message;
    try {
        message = JSON.parse(text);
    } catch (error) {
        return [];
    }
    if (!message || typeof message !== "object") return [];
    if (message.source === "buffer" && Array.isArray(message.content)) {
        return message.content.reduce(
            (events, inner) => (inner ? events.concat(geopsParseMessage(inner)) : events), []);
    }
    return geopsParseMessage(message);
}

function geopsParseMessage(message) {
    if (message.source === "deleted_vehicles" && typeof message.content === "string") {
        return [{ type: "deleted", id: message.content }];
    }
    const feature = message.content;
    if (feature && feature.type === "Feature" && feature.geometry && feature.properties
        && feature.properties.train_id) {
        return [{ type: "vehicle", id: feature.properties.train_id, feature: feature }];
    }
    return [];
}

function geopsVehiclePosition(feature, nowMs) {
    const props = feature.properties;
    const name = props.line && props.line.name ? String(props.line.name) : "";
    if (!/^S\s?\d/.test(name)) return null;
    const intervals = (props.time_intervals || []).filter(
        (item) => Array.isArray(item) && typeof item[0] === "number" && typeof item[1] === "number");
    const fraction = fractionAt(intervals, nowMs);
    if (fraction === null) return null;
    const point = pointAlongLine(feature.geometry.coordinates, fraction);
    if (!point) return null;
    const position = mercatorToLatLon(point[0], point[1]);
    return {
        id: props.train_id,
        line: name.replace(/\s+/g, ""),
        latitude: position.latitude,
        longitude: position.longitude,
        delayMinutes: Math.round((props.delay || 0) / 60000),
        cancelled: props.state === "JOURNEY_CANCELLED"
    };
}

// ---------------------------------------------------------------------------
// Application state
// ---------------------------------------------------------------------------

const STORAGE_STOPS = "transitboard.stops";
const STORAGE_SELECTED = "transitboard.selectedIndex";
const STORAGE_GEOPS_KEY = "transitboard.geopsApiKey";
const STORAGE_MVV_PROXY = "transitboard.mvvProxyUrl";
const STORAGE_MAP = "transitboard.mapEnabled";
const DEFAULT_MVV_PROXY = "https://transit-board-web.daniel-treitinger.workers.dev";
const DISPLAY_DEPARTURE_CAP = 12;

// Absent key (never configured) means "use the default"; an explicitly stored
// empty string means the user opted out, and any other value overrides it.
function resolveMvvProxyUrl(stored) {
    return stored === null || stored === undefined ? DEFAULT_MVV_PROXY : stored;
}

// The map is opt-in: only the explicit string "true" enables it.
function resolveMapEnabled(stored) {
    return stored === "true";
}

const state = {
    stops: [],
    selectedIndex: 0,
    departures: [],
    nearbyStations: [],
    departuresLoading: false,
    departuresError: "",
    lastUpdatedMs: 0,
    nowMs: Date.now(),
    searchOpen: false,
    searchResults: [],
    searchMessage: "",
    geopsKey: localStorage.getItem(STORAGE_GEOPS_KEY) || "",
    mvvProxyUrl: resolveMvvProxyUrl(localStorage.getItem(STORAGE_MVV_PROXY)),
    mapEnabled: resolveMapEnabled(localStorage.getItem(STORAGE_MAP)),
    departuresShown: DISPLAY_DEPARTURE_CAP,
    liveVehicles: {},
    liveStatus: "",
    vehicleNowMs: Date.now()
};

let departuresRequestId = 0;
let nearbyRequestId = 0;
let searchRequestId = 0;
let searchDebounceTimer = null;
let bboxDebounceTimer = null;
let liveSocket = null;
let reconnectTimer = null;
let map = null;
let mapStationLayer = null;
let mapVehicleLayer = null;
let lastBboxCommand = "";

function currentStop() {
    return state.selectedIndex < state.stops.length ? state.stops[state.selectedIndex] : null;
}

function servesSBahn(stop) {
    return stop !== null && stop !== undefined && stop.transportTypes.indexOf("SBAHN") !== -1;
}

function showMap() {
    return state.mapEnabled && servesSBahn(currentStop());
}

function liveEnabled() {
    return showMap() && state.geopsKey.length > 0;
}

function upcomingDepartures() {
    return state.departures.filter((departure) => departure.expectedMs >= state.nowMs - 60000);
}

// A purely chronological top-N lets frequent lines (e.g. S-Bahn) crowd out
// infrequent ones (e.g. regional buses), which then seem to be missing.
// Instead pick round-robin per line+direction so every line stays visible,
// then show the selection in chronological order. Input must be sorted by
// expectedMs; the result is sorted by expectedMs as well.
function selectDisplayDepartures(departures, cap) {
    const groups = new Map();
    departures.forEach((departure) => {
        const key = departure.line + "|" + departure.destination;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(departure);
    });
    const queues = Array.from(groups.values());
    const selected = [];
    for (let round = 0; selected.length < cap; round++) {
        const offers = queues.filter((queue) => round < queue.length).map((queue) => queue[round]);
        if (offers.length === 0) break;
        offers.sort((a, b) => a.expectedMs - b.expectedMs);
        for (const offer of offers) {
            if (selected.length >= cap) break;
            selected.push(offer);
        }
    }
    return selected.sort((a, b) => a.expectedMs - b.expectedMs);
}

function saveStops() {
    localStorage.setItem(STORAGE_STOPS, JSON.stringify(state.stops));
    localStorage.setItem(STORAGE_SELECTED, String(state.selectedIndex));
}

function loadStops() {
    try {
        const list = JSON.parse(localStorage.getItem(STORAGE_STOPS) || "[]");
        state.stops = Array.isArray(list) ? list : [];
    } catch (error) {
        state.stops = [];
    }
    const selected = parseInt(localStorage.getItem(STORAGE_SELECTED) || "0", 10);
    state.selectedIndex = Math.max(0, Math.min(isNaN(selected) ? 0 : selected, state.stops.length - 1));
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

async function loadDepartures() {
    const stop = currentStop();
    if (stop === null) {
        state.departures = [];
        state.departuresLoading = false;
        renderDepartures();
        return;
    }
    const requestId = ++departuresRequestId;
    state.departuresLoading = true;
    renderDepartures();
    const proxyUrl = state.mvvProxyUrl;
    const [mvgResult, efaResult] = await Promise.allSettled([
        fetchDepartures(stop),
        proxyUrl ? fetchEfaDepartures(stop, proxyUrl) : Promise.resolve(null)
    ]);
    if (requestId !== departuresRequestId) return;
    const mvgList = mvgResult.status === "fulfilled" ? mvgResult.value : null;
    const efaList = efaResult.status === "fulfilled" ? efaResult.value : null;
    if (mvgList === null && efaList === null) {
        state.departures = [];
        state.departuresError = "Departures are unavailable right now. Check your connection and try again.";
    } else {
        // Either source may fail independently; show whatever answered.
        state.departuresError = "";
        state.lastUpdatedMs = Date.now();
        state.nowMs = state.lastUpdatedMs;
        state.departures = mergeDepartures(mvgList || [], efaList || []);
    }
    state.departuresLoading = false;
    renderDepartures();
    renderHeader();
}

async function loadNearbyStations() {
    const stop = currentStop();
    if (!servesSBahn(stop)) return;
    const requestId = ++nearbyRequestId;
    try {
        const list = await nearbyStations(stop);
        if (requestId !== nearbyRequestId) return;
        state.nearbyStations = list.filter(servesSBahn).slice(0, 6);
    } catch (error) {
        if (requestId !== nearbyRequestId) return;
        state.nearbyStations = [];
    }
    renderMap();
}

function refreshStop() {
    state.departures = [];
    state.departuresError = "";
    state.nearbyStations = [];
    state.lastUpdatedMs = 0;
    state.departuresShown = DISPLAY_DEPARTURE_CAP;
    loadDepartures();
    loadNearbyStations();
    renderAll();
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function closeSearch() {
    state.searchOpen = false;
    state.searchResults = [];
    state.searchMessage = "";
    searchRequestId++;
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    renderSearch();
}

async function runSearch(text) {
    const query = text.trim();
    if (query.length < 2) {
        state.searchResults = [];
        state.searchMessage = query.length > 0 ? "Type at least 2 characters" : "";
        renderSearch();
        return;
    }
    const requestId = ++searchRequestId;
    state.searchResults = [];
    state.searchMessage = "Searching...";
    renderSearch();
    try {
        const places = await searchStops(query);
        if (requestId !== searchRequestId) return;
        state.searchMessage = places.length > 0 ? "" : "No matching stops found.";
        state.searchResults = places;
    } catch (error) {
        if (requestId !== searchRequestId) return;
        state.searchMessage = "Search failed. Try again.";
    }
    renderSearch();
}

function onSearchInput(text) {
    searchRequestId++;
    state.searchResults = [];
    const length = text.trim().length;
    state.searchMessage = length > 0 && length < 2 ? "Type at least 2 characters" : "";
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    if (length >= 2) {
        state.searchMessage = "Searching...";
        searchDebounceTimer = setTimeout(() => runSearch(text), 400);
    }
    renderSearch();
}

function addStop(place) {
    let index = state.stops.findIndex((stop) => stop.id === place.id);
    if (index === -1) {
        state.stops.push(place);
        index = state.stops.length - 1;
    }
    state.selectedIndex = index;
    saveStops();
    closeSearch();
    document.getElementById("search-input").value = "";
    refreshStop();
}

function removeStop(index) {
    state.stops.splice(index, 1);
    state.selectedIndex = Math.max(0, Math.min(index, state.stops.length - 1));
    saveStops();
    teardownLive();
    refreshStop();
}

function selectStop(index) {
    if (index === state.selectedIndex) return;
    state.selectedIndex = index;
    saveStops();
    teardownLive();
    refreshStop();
}

// ---------------------------------------------------------------------------
// Live S-Bahn vehicles (geOps WebSocket)
// ---------------------------------------------------------------------------

function teardownLive() {
    if (liveSocket) {
        liveSocket.onclose = null;
        liveSocket.close();
        liveSocket = null;
    }
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    state.liveVehicles = {};
    lastBboxCommand = "";
    renderLiveStatus();
    renderMapVehicles();
}

function connectLive() {
    teardownLive();
    if (!liveEnabled()) {
        renderLiveStatus();
        return;
    }
    renderLiveStatus("Connecting to live feed...");
    liveSocket = new WebSocket(geopsSocketUrl(state.geopsKey));

    liveSocket.onopen = () => {
        sendBbox();
        renderLiveStatus();
    };
    liveSocket.onmessage = (event) => handleLiveMessage(event.data);
    liveSocket.onclose = () => {
        state.liveVehicles = {};
        renderLiveStatus();
        renderMapVehicles();
        if (liveEnabled() && !reconnectTimer) {
            reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                connectLive();
            }, 30000);
        }
    };
    liveSocket.onerror = () => {
        renderLiveStatus();
    };
}

function handleLiveMessage(text) {
    const items = geopsParseEvents(text);
    if (items.length === 0) return;
    const now = Date.now();
    for (const key of Object.keys(state.liveVehicles)) {
        if (state.liveVehicles[key].seen < now - GEOPS_STALE_MS) delete state.liveVehicles[key];
    }
    for (const item of items) {
        if (item.type === "vehicle") {
            state.liveVehicles[item.id] = { feature: item.feature, seen: now };
        } else if (item.type === "deleted") {
            delete state.liveVehicles[item.id];
        }
    }
    renderLiveStatus();
    renderMapVehicles();
}

function liveVehiclesView() {
    const result = [];
    for (const key of Object.keys(state.liveVehicles)) {
        const position = geopsVehiclePosition(state.liveVehicles[key].feature, state.vehicleNowMs);
        if (position !== null) result.push(position);
    }
    return result;
}

function sendBbox() {
    if (!liveSocket || liveSocket.readyState !== WebSocket.OPEN || !map) return;
    const bounds = map.getBounds();
    const sw = bounds.getSouthWest();
    const ne = bounds.getNorthEast();
    const toMercator = (lat, lon) => [
        EARTH_RADIUS * lon * Math.PI / 180,
        EARTH_RADIUS * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))
    ];
    const [left, bottom] = toMercator(sw.lat, sw.lng);
    const [right, top] = toMercator(ne.lat, ne.lng);
    lastBboxCommand = geopsBboxCommand({ left, bottom, right, top }, map.getZoom());
    liveSocket.send(lastBboxCommand);
}

function onMapMove() {
    if (bboxDebounceTimer) clearTimeout(bboxDebounceTimer);
    bboxDebounceTimer = setTimeout(sendBbox, 300);
}

// ---------------------------------------------------------------------------
// Map (Leaflet + OpenStreetMap)
// ---------------------------------------------------------------------------

function initMap() {
    if (map) return;
    const stop = currentStop();
    const center = stop
        ? [stop.latitude, stop.longitude]
        : [48.137245, 11.575421];
    map = L.map("map", {
        center: center,
        zoom: 14,
        minZoom: 11,
        maxZoom: 17,
        zoomControl: true,
        attributionControl: true
    });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© OpenStreetMap contributors"
    }).addTo(map);
    mapStationLayer = L.layerGroup().addTo(map);
    mapVehicleLayer = L.layerGroup().addTo(map);
    map.on("moveend zoomend", onMapMove);

    const recenterControl = L.Control.extend({
        options: { position: "topright" },
        onAdd: () => {
            const btn = L.DomUtil.create("button", "recenter-btn");
            btn.innerHTML = "◎";
            btn.title = "Center on stop";
            btn.setAttribute("aria-label", "Center on stop");
            L.DomEvent.disableClickPropagation(btn);
            L.DomEvent.on(btn, "click", () => recenterMap());
            return btn;
        }
    });
    map.addControl(new recenterControl());
}

function recenterMap() {
    const stop = currentStop();
    if (map && stop) map.setView([stop.latitude, stop.longitude], 14);
}

function renderMap() {
    const stop = currentStop();
    const card = document.getElementById("map-card");
    if (!showMap()) {
        card.hidden = true;
        teardownLive();
        if (map) {
            map.remove();
            map = null;
            mapStationLayer = null;
            mapVehicleLayer = null;
        }
        return;
    }
    card.hidden = false;
    initMap();
    // Leaflet needs a nudge when the container becomes visible again.
    setTimeout(() => { if (map) map.invalidateSize(); }, 0);
    if (stop) map.setView([stop.latitude, stop.longitude], 14);

    mapStationLayer.clearLayers();
    const stations = [{
        name: stop.name,
        latitude: stop.latitude,
        longitude: stop.longitude,
        current: true
    }].concat(state.nearbyStations.map((station) => ({
        name: station.name,
        latitude: station.latitude,
        longitude: station.longitude,
        current: false
    })));
    stations.forEach((station) => {
        const dotSize = station.current ? 14 : 9;
        const icon = L.divIcon({
            className: "station-marker",
            html: `<div class="station-dot${station.current ? " current" : ""}" style="width:${dotSize}px;height:${dotSize}px"></div>`
                + `<div class="station-label${station.current ? " current" : ""}">${escapeHtml(station.name)}</div>`,
            iconSize: [dotSize, dotSize],
            iconAnchor: [dotSize / 2, dotSize / 2]
        });
        L.marker([station.latitude, station.longitude], { icon: icon, interactive: false })
            .addTo(mapStationLayer);
    });
    renderMapVehicles();
    renderLiveStatus();
    if (liveEnabled() && !liveSocket) connectLive();
    if (!liveEnabled()) teardownLive();
}

function renderMapVehicles() {
    if (!map || !mapVehicleLayer) return;
    mapVehicleLayer.clearLayers();
    liveVehiclesView().forEach((vehicle) => {
        const icon = L.divIcon({
            className: "vehicle-marker",
            html: `<span class="vehicle-badge${vehicle.delayMinutes > 0 ? " delayed" : ""}">${escapeHtml(vehicle.line)}</span>`,
            iconSize: null
        });
        L.marker([vehicle.latitude, vehicle.longitude], { icon: icon, interactive: false })
            .addTo(mapVehicleLayer);
    });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[ch]);
}

function renderHeader() {
    const stop = currentStop();
    document.getElementById("stop-name").textContent = stop !== null ? stop.name : "Transit Board";
    let subtitle;
    if (stop === null) {
        subtitle = "Add a stop to see departures";
    } else if (state.lastUpdatedMs > 0) {
        subtitle = "Updated " + clockTime(state.lastUpdatedMs);
    } else {
        subtitle = "Loading departures...";
    }
    document.getElementById("subtitle").textContent = subtitle;
    document.getElementById("btn-refresh").disabled = stop === null;
    document.getElementById("btn-remove").disabled = stop === null;
}

function renderSearch() {
    const section = document.getElementById("search-section");
    section.hidden = !state.searchOpen;
    const message = document.getElementById("search-message");
    message.hidden = !state.searchOpen || state.searchMessage.length === 0;
    message.textContent = state.searchMessage;
    const list = document.getElementById("search-results");
    list.innerHTML = "";
    if (!state.searchOpen) return;
    state.searchResults.forEach((place) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.className = "search-result";
        const chips = place.transportTypes.map((type) => {
            const style = vehicleStyle(type);
            return `<span class="chip" style="background:${style.color}">${escapeHtml(style.short)}</span>`;
        }).join("");
        btn.innerHTML =
            `<svg class="result-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`
            + `<span class="result-text"><span class="result-name">${escapeHtml(place.name)}</span>`
            + `<span class="result-place">${escapeHtml(place.place)}</span></span>`
            + `<span class="result-chips">${chips}</span>`;
        btn.addEventListener("click", () => addStop(place));
        li.appendChild(btn);
        list.appendChild(li);
    });
}

function renderPills() {
    const nav = document.getElementById("stop-pills");
    nav.hidden = state.stops.length === 0;
    nav.innerHTML = "";
    state.stops.forEach((stop, index) => {
        const btn = document.createElement("button");
        btn.className = "stop-pill" + (index === state.selectedIndex ? " selected" : "");
        btn.textContent = stop.name;
        btn.setAttribute("aria-label", "Show departures for " + stop.name);
        btn.addEventListener("click", () => selectStop(index));
        nav.appendChild(btn);
    });
}

function renderDepartures() {
    const stop = currentStop();
    const upcoming = upcomingDepartures();
    document.getElementById("upcoming-count").textContent =
        upcoming.length > 0 ? upcoming.length + " upcoming" : "";

    const errorBanner = document.getElementById("departures-error");
    errorBanner.hidden = state.departuresError.length === 0;
    errorBanner.textContent = state.departuresError;

    const empty = document.getElementById("departures-empty");
    if (stop === null) {
        empty.hidden = false;
        empty.textContent = "Search for a stop to see its departures.";
    } else if (upcoming.length === 0 && !state.departuresLoading && state.departuresError.length === 0) {
        empty.hidden = false;
        if (state.departures.length === 0 && state.mvvProxyUrl.length === 0
            && stop.transportTypes.indexOf("BUS") !== -1) {
            empty.textContent = "No departures in the MVG data for this stop. Regional buses outside "
                + "Munich city are not included — add an MVV proxy URL in settings to see them.";
        } else {
            empty.textContent = "No upcoming departures.";
        }
    } else {
        empty.hidden = true;
    }

    const list = document.getElementById("departures-list");
    list.innerHTML = "";
    const displayed = selectDisplayDepartures(upcoming, state.departuresShown);
    displayed.forEach((departure) => {
        const style = vehicleStyle(departure.type);
        const status = delayStatus(departure);
        let subline = "";
        let sublineIsInfo = false;
        if (departure.info) {
            subline = departure.info;
            sublineIsInfo = true;
        } else if (departure.platform) {
            subline = "Platform " + departure.platform + (departure.platformChanged ? " (changed)" : "");
        } else if (departure.replacement) {
            subline = "Replacement service";
        }

        const li = document.createElement("li");
        li.className = "departure-row";
        li.innerHTML =
            `<span class="departure-line-badge" style="background:${style.color}"><span>${escapeHtml(departure.line)}</span></span>`
            + `<span class="departure-main">`
            + `<span class="departure-destination">${escapeHtml(departure.destination)}</span>`
            + (subline ? `<span class="departure-subline${sublineIsInfo ? " info" : ""}">${escapeHtml(subline)}</span>` : "")
            + `</span>`
            + `<span class="departure-time">`
            + `<span class="departure-relative">${escapeHtml(relativeTime(departure, state.nowMs))}</span>`
            + `<span class="departure-abs-row">`
            + `<span class="departure-clock">${clockTime(departure.expectedMs)}</span>`
            + `<span class="delay-badge ${status.tone}">${escapeHtml(status.text)}</span>`
            + `</span></span>`;
        list.appendChild(li);
    });

    const showMoreBtn = document.getElementById("show-more");
    const remaining = upcoming.length - displayed.length;
    showMoreBtn.hidden = remaining <= 0;
    if (remaining > 0) {
        showMoreBtn.textContent = "Show more (" + remaining + " remaining)";
    }
}

function renderLiveStatus(explicit) {
    const el = document.getElementById("live-status");
    const hint = document.getElementById("geops-hint");
    hint.hidden = !(showMap() && state.geopsKey.length === 0 && explicit === undefined);
    if (!showMap()) {
        el.textContent = "";
        return;
    }
    if (explicit !== undefined) {
        el.textContent = explicit;
        return;
    }
    if (state.geopsKey.length === 0) {
        el.textContent = "";
        return;
    }
    if (liveSocket && liveSocket.readyState === WebSocket.OPEN) {
        const count = liveVehiclesView().length;
        el.textContent = count === 1 ? "1 S-Bahn live" : count + " S-Bahn live";
        return;
    }
    if (liveSocket && liveSocket.readyState === WebSocket.CONNECTING) {
        el.textContent = "Connecting to live feed...";
        return;
    }
    el.textContent = "Live feed unavailable";
}

function renderAttribution() {
    let text = "Departures by MVG";
    if (state.mvvProxyUrl.length > 0) text += " · regional buses by MVV";
    if (state.geopsKey.length > 0 && showMap()) text += " · live trains by geOps";
    if (showMap()) text += " · Map © OpenStreetMap contributors";
    document.getElementById("attribution").textContent = text;
}

function renderAll() {
    renderHeader();
    renderSearch();
    renderPills();
    renderDepartures();
    renderMap();
    renderAttribution();
}

// ---------------------------------------------------------------------------
// Settings modal
// ---------------------------------------------------------------------------

function openSettings() {
    document.getElementById("geops-key").value = state.geopsKey;
    document.getElementById("mvv-proxy").value = state.mvvProxyUrl;
    document.getElementById("map-enabled").checked = state.mapEnabled;
    document.getElementById("settings-modal").hidden = false;
    document.getElementById("geops-key").focus();
}

function closeSettings() {
    document.getElementById("settings-modal").hidden = true;
}

function saveSettings() {
    state.geopsKey = document.getElementById("geops-key").value.trim();
    if (state.geopsKey.length > 0) {
        localStorage.setItem(STORAGE_GEOPS_KEY, state.geopsKey);
    } else {
        localStorage.removeItem(STORAGE_GEOPS_KEY);
    }
    state.mvvProxyUrl = document.getElementById("mvv-proxy").value.trim();
    // Store even when empty: an explicit opt-out must not fall back to the default.
    localStorage.setItem(STORAGE_MVV_PROXY, state.mvvProxyUrl);
    state.mapEnabled = document.getElementById("map-enabled").checked;
    localStorage.setItem(STORAGE_MAP, state.mapEnabled ? "true" : "false");
    closeSettings();
    renderAttribution();
    if (liveEnabled()) {
        connectLive();
    } else {
        teardownLive();
    }
    renderLiveStatus();
    refreshStop();
}

// ---------------------------------------------------------------------------
// Timers and wiring
// ---------------------------------------------------------------------------

function startTimers() {
    // Departures refresh every 30 s.
    setInterval(() => {
        if (currentStop() !== null) loadDepartures();
    }, 30000);
    // Relative times update every 15 s.
    setInterval(() => {
        state.nowMs = Date.now();
        renderDepartures();
        renderHeader();
    }, 15000);
    // Live vehicle positions interpolate every 2 s.
    setInterval(() => {
        if (liveEnabled()) {
            state.vehicleNowMs = Date.now();
            renderMapVehicles();
            renderLiveStatus();
        }
    }, 2000);
    // WebSocket keepalive ping every 10 s.
    setInterval(() => {
        if (liveSocket && liveSocket.readyState === WebSocket.OPEN) liveSocket.send("PING");
    }, 10000);
}

function init() {
    loadStops();

    document.getElementById("btn-search").addEventListener("click", () => {
        if (state.searchOpen) {
            closeSearch();
        } else {
            state.searchOpen = true;
            renderSearch();
            document.getElementById("search-input").focus();
        }
    });
    document.getElementById("btn-refresh").addEventListener("click", loadDepartures);
    document.getElementById("btn-remove").addEventListener("click", () => {
        if (currentStop() !== null) removeStop(state.selectedIndex);
    });
    document.getElementById("btn-settings").addEventListener("click", openSettings);
    document.getElementById("geops-hint").addEventListener("click", openSettings);
    document.getElementById("btn-settings-cancel").addEventListener("click", closeSettings);
    document.getElementById("btn-settings-save").addEventListener("click", saveSettings);
    const settingsKeyHandler = (event) => {
        if (event.key === "Enter") saveSettings();
        else if (event.key === "Escape") closeSettings();
    };
    document.getElementById("geops-key").addEventListener("keydown", settingsKeyHandler);
    document.getElementById("mvv-proxy").addEventListener("keydown", settingsKeyHandler);
    document.getElementById("show-more").addEventListener("click", () => {
        state.departuresShown += DISPLAY_DEPARTURE_CAP;
        renderDepartures();
    });
    document.getElementById("settings-modal").addEventListener("click", (event) => {
        if (event.target.id === "settings-modal") closeSettings();
    });

    const searchInput = document.getElementById("search-input");
    searchInput.addEventListener("input", () => onSearchInput(searchInput.value));
    searchInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
            runSearch(searchInput.value);
        } else if (event.key === "Escape") {
            closeSearch();
        }
    });

    startTimers();
    refreshStop();
}

document.addEventListener("DOMContentLoaded", init);
