import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// Integration test against the live MVG API. Run explicitly:
//   node --test test/live.test.mjs
const appPath = join(dirname(fileURLToPath(import.meta.url)), "..", "app.js");
const source = readFileSync(appPath, "utf8");

const sandbox = {
    console,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: {
        addEventListener: () => {},
        getElementById: () => ({
            addEventListener: () => {}, hidden: true, textContent: "",
            innerHTML: "", value: "", disabled: false,
            appendChild: () => {}, setAttribute: () => {}, focus: () => {}
        }),
        createElement: () => ({
            addEventListener: () => {}, appendChild: () => {},
            setAttribute: () => {}, className: "", innerHTML: "", textContent: ""
        })
    },
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch, // real fetch against the live MVG API
    WebSocket: class { static OPEN = 1; static CONNECTING = 0; },
    L: {},
    URL,
    Date
};
vm.createContext(sandbox);
vm.runInContext(source + `
;globalThis.__exports = { searchStops, fetchDepartures, nearbyStations, fetchEfaDepartures, mergeDepartures };`, sandbox);

const { searchStops, fetchDepartures, nearbyStations, fetchEfaDepartures, mergeDepartures } = sandbox.__exports;

test("live: searchStops finds Marienplatz", async () => {
    const results = await searchStops("Marienplatz");
    assert.ok(results.length > 0);
    const marienplatz = results.find((r) => r.id === "de:09162:2");
    assert.ok(marienplatz, "expected Marienplatz main station in results");
    assert.equal(marienplatz.name, "Marienplatz");
    assert.ok(marienplatz.transportTypes.includes("SBAHN"));
    assert.ok(marienplatz.transportTypes.includes("UBAHN"));
    assert.equal(typeof marienplatz.latitude, "number");
});

test("live: fetchDepartures returns sorted, normalised departures", async () => {
    const stop = { id: "de:09162:2" };
    const list = await fetchDepartures(stop);
    assert.ok(list.length > 0);
    for (let i = 1; i < list.length; i++) {
        assert.ok(list[i].expectedMs >= list[i - 1].expectedMs, "sorted by expectedMs");
    }
    const first = list[0];
    assert.equal(typeof first.line, "string");
    assert.equal(typeof first.destination, "string");
    assert.equal(typeof first.expectedMs, "number");
    assert.equal(typeof first.realtime, "boolean");
    assert.equal(typeof first.delayMinutes, "number");
});

test("live: nearbyStations merges probes, nearest first, excludes self", async () => {
    const stop = {
        id: "de:09162:2", name: "Marienplatz",
        latitude: 48.137245, longitude: 11.575421,
        transportTypes: ["SBAHN", "UBAHN", "BUS"]
    };
    const list = await nearbyStations(stop);
    assert.ok(list.length > 0);
    assert.ok(!list.some((s) => s.id === stop.id), "stop itself excluded");
    for (let i = 1; i < list.length; i++) {
        assert.ok(list[i].distance >= list[i - 1].distance, "sorted by distance");
    }
    assert.ok(list[0].distance < 2000, "nearest station within 2 km");
});

// The EFA upstream directly plays the role of the worker here: the worker only
// proxies this endpoint and adds CORS headers, so the data shape is identical.
const EFA_DIRECT = "https://efa-alt.mvv-muenchen.de/mvv/XSLT_DM_REQUEST?outputFormat=rapidJSON";

test("live: EFA has regional buses that MVG does not (Unterhaching Freibad)", async () => {
    const stop = { id: "de:09184:2376" };
    const mvg = await fetchDepartures(stop);
    assert.equal(mvg.length, 0, "MVG has no data for this stop");
    const efa = await fetchEfaDepartures(stop, EFA_DIRECT);
    assert.ok(efa.length > 0, "EFA returns departures for Freibad");
    assert.ok(efa.some((d) => d.line === "220"), "bus 220 serves Freibad");
    assert.ok(efa.every((d) => d.type === "BUS"));
});

// Time-robust: which lines run depends on the hour (e.g. X204 is gone late at
// night), so assert merge properties rather than specific lines being present.
test("live: merged board at Unterhaching station adds regional lines without duplicates", async () => {
    const stop = { id: "de:09184:2310" };
    const [mvg, efa] = await Promise.all([
        fetchDepartures(stop),
        fetchEfaDepartures(stop, EFA_DIRECT)
    ]);
    assert.ok(mvg.length > 0, "MVG returns departures");
    assert.ok(efa.length > 0, "EFA returns departures");
    const merged = mergeDepartures(mvg, efa);
    const mvgLines = new Set(mvg.map((d) => d.line));

    // Every line only EFA knows (the regional buses) must appear in the merge.
    const efaOnlyLines = new Set(efa.map((d) => d.line).filter((line) => !mvgLines.has(line)));
    assert.ok(efaOnlyLines.size > 0, "EFA contributes lines MVG lacks (regional buses)");
    for (const line of efaOnlyLines) {
        assert.ok(merged.some((d) => d.line === line), `EFA-only line ${line} appears in merge`);
    }

    // Lines MVG knows must not be duplicated by EFA; MVG entries win.
    for (const line of mvgLines) {
        assert.equal(
            merged.filter((d) => d.line === line).length,
            mvg.filter((d) => d.line === line).length,
            `${line} not duplicated by EFA`);
    }

    for (let i = 1; i < merged.length; i++) {
        assert.ok(merged[i].expectedMs >= merged[i - 1].expectedMs, "merged list sorted");
    }
});
