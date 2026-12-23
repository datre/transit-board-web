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
    Date
};
vm.createContext(sandbox);
vm.runInContext(source + `
;globalThis.__exports = { searchStops, fetchDepartures, nearbyStations };`, sandbox);

const { searchStops, fetchDepartures, nearbyStations } = sandbox.__exports;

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
