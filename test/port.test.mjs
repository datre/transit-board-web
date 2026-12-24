import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// Load app.js in a sandbox with browser globals stubbed, then expose the
// ported functions for testing against the original repo's test cases.
const appPath = join(dirname(fileURLToPath(import.meta.url)), "..", "app.js");
const source = readFileSync(appPath, "utf8");

const sandbox = {
    console,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: {
        addEventListener: () => {},
        getElementById: () => ({
            addEventListener: () => {}, hidden: true, textContent: "",
            innerHTML: "", value: "", disabled: false, className: "",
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
    fetch: async () => { throw new Error("network disabled in tests"); },
    WebSocket: class { static OPEN = 1; static CONNECTING = 0; },
    L: {},
    URL,
    Date
};
vm.createContext(sandbox);
vm.runInContext(source + `
;globalThis.__exports = {
    distanceMeters, mercatorToLatLon, pointAlongLine, fractionAt,
    vehicleStyle, clockTime, relativeTime, delayStatus,
    mvgToStop, mvgToDeparture, offsetPosition,
    geopsBboxCommand, geopsParseEvents, geopsVehiclePosition,
    selectDisplayDepartures,
    mapEfaType, efaToDeparture, fetchEfaDepartures, mergeDepartures,
    resolveMvvProxyUrl, DEFAULT_MVV_PROXY, resolveMapEnabled
};`, sandbox);

const {
    distanceMeters, mercatorToLatLon, pointAlongLine, fractionAt,
    vehicleStyle, clockTime, relativeTime, delayStatus,
    mvgToDeparture, geopsBboxCommand, geopsParseEvents, geopsVehiclePosition,
    selectDisplayDepartures,
    mapEfaType, efaToDeparture, fetchEfaDepartures, mergeDepartures,
    resolveMvvProxyUrl, DEFAULT_MVV_PROXY, resolveMapEnabled
} = sandbox.__exports;

// Cross-realm values from the vm sandbox fail deepStrictEqual on prototype
// identity, so round-trip through JSON before structural comparison.
function sameRealm(value) {
    return JSON.parse(JSON.stringify(value));
}

test("mercatorToLatLon round-trips at Marienplatz", () => {
    // EPSG:3857 forwards, then the ported inverse.
    const lat = 48.137245, lon = 11.575421;
    const x = EARTH_RADIUS_FOR_TEST * lon * Math.PI / 180;
    const y = EARTH_RADIUS_FOR_TEST * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
    const back = mercatorToLatLon(x, y);
    assert.ok(Math.abs(back.latitude - lat) < 1e-9);
    assert.ok(Math.abs(back.longitude - lon) < 1e-9);
});
const EARTH_RADIUS_FOR_TEST = 6378137;

test("distanceMeters matches known Marienplatz-Isartor distance", () => {
    const d = distanceMeters(48.137245, 11.575421, 48.1333, 11.5811);
    assert.ok(d > 400 && d < 700, `got ${d}`);
});

test("pointAlongLine and fractionAt interpolate along the route", () => {
    const line = [[0, 0], [10, 0], [10, 10]];
    assert.deepStrictEqual(sameRealm(pointAlongLine(line, 0.5)), [10, 0]);
    assert.deepStrictEqual(sameRealm(pointAlongLine(line, 0.75)), [10, 5]);

    const intervals = [[1000, 0, 0], [2000, 1, 0]];
    assert.equal(fractionAt(intervals, 1500), 0.5);
    assert.equal(fractionAt(intervals, 500), null);
    assert.equal(fractionAt(intervals, 2500), null);
});

test("geOps BBOX command and frame parsing", () => {
    assert.equal(geopsBboxCommand({ left: 1, bottom: 2, right: 3, top: 4 }, 14),
        "BBOX 1 2 3 4 14 mots=rail");

    const feature = {
        type: "Feature",
        geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] },
        properties: { train_id: "sbm_1", line: { name: "S4" }, time_intervals: [[1000, 0, 0], [2000, 1, 0]] }
    };
    const frame = JSON.stringify({
        source: "buffer",
        content: [
            { source: "partial_trajectory_sbm_1_14", content: feature },
            null,
            { source: "deleted_vehicles", content: "sbm_2" }
        ]
    });
    const events = geopsParseEvents(frame);
    assert.deepStrictEqual(sameRealm(events.map((event) => [event.type, event.id])),
        [["vehicle", "sbm_1"], ["deleted", "sbm_2"]]);
    assert.deepStrictEqual(sameRealm(geopsParseEvents("not json")), []);
});

test("geOps vehicle position is S-Bahn only, interpolated, delay in minutes", () => {
    const toMercator = (lat, lon) => [
        6378137 * lon * Math.PI / 180,
        6378137 * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))
    ];
    const [x1, y1] = toMercator(48.13, 11.56);
    const [x2, y2] = toMercator(48.14, 11.58);
    const feature = {
        type: "Feature",
        geometry: { type: "LineString", coordinates: [[x1, y1], [x2, y2]] },
        properties: {
            train_id: "sbm_1",
            line: { name: "S4" },
            delay: 180000,
            state: "DRIVING",
            time_intervals: [[1000, 0, 0], [3000, 1, 0]]
        }
    };
    const position = geopsVehiclePosition(feature, 2000);
    assert.equal(position.line, "S4");
    assert.equal(position.delayMinutes, 3);
    assert.ok(Math.abs(position.longitude - 11.57) < 1e-6);
    assert.ok(position.latitude > 48.13 && position.latitude < 48.14);

    const tram = { ...feature, properties: { ...feature.properties, line: { name: "U3" } } };
    assert.equal(geopsVehiclePosition(tram, 2000), null);
});

test("MVG departure normalisation matches the original", () => {
    const item = {
        label: "S4", transportType: "SBAHN", destination: "Herrsching",
        plannedDepartureTime: 600000, realtimeDepartureTime: 780000,
        realtime: true, delayInMinutes: 3, platform: 2,
        infos: [{ message: "Signal defect" }]
    };
    const d = mvgToDeparture(item);
    assert.equal(d.line, "S4");
    assert.equal(d.delayMinutes, 3);
    assert.equal(d.platform, "2");
    assert.equal(d.info, "Signal defect");
    assert.equal(d.expectedMs, 780000);

    const planned = mvgToDeparture({
        label: "52", transportType: "BUS", destination: "Tierpark",
        plannedDepartureTime: 900000, realtime: false
    });
    assert.equal(planned.realtime, false);
    assert.equal(planned.delayMinutes, 0);
    assert.equal(planned.expectedMs, 900000);
});

test("delay status and relative time follow live data", () => {
    const nowMs = 0;
    const late = { realtime: true, delayMinutes: 3, cancelled: false, expectedMs: 5 * 60000 };
    assert.deepStrictEqual(sameRealm(delayStatus(late)), { text: "+3 min", tone: "late" });
    assert.equal(relativeTime(late, nowMs), "5 min");

    const departed = { realtime: true, delayMinutes: 0, cancelled: false, expectedMs: -10000 };
    assert.equal(relativeTime(departed, nowMs), "Now");

    const cancelled = { realtime: true, delayMinutes: 0, cancelled: true, expectedMs: 60000 };
    assert.equal(delayStatus(cancelled).tone, "bad");
    assert.equal(delayStatus({ realtime: false, cancelled: false }).text, "Planned");

    const far = { realtime: true, delayMinutes: 0, cancelled: false, expectedMs: 90 * 60000 };
    assert.equal(relativeTime(far, nowMs), clockTime(90 * 60000));
});

test("vehicleStyle covers all MVG transport types", () => {
    assert.equal(vehicleStyle("SBAHN").color, "#008D4F");
    assert.equal(vehicleStyle("UBAHN").color, "#0065AE");
    assert.equal(vehicleStyle("TRAM").color, "#B1316E");
    assert.equal(vehicleStyle("BUS").color, "#5B6B7A");
    assert.equal(vehicleStyle("UNKNOWN").color, "#6F7F8C");
});

test("selectDisplayDepartures keeps infrequent lines visible next to frequent ones", () => {
    // 12 frequent S-Bahn departures and 1 infrequent bus, all sorted by time.
    // A chronological top-10 would drop the bus entirely.
    const departures = [];
    for (let i = 0; i < 12; i++) {
        departures.push({ line: "S3", destination: "Holzkirchen", expectedMs: (i + 1) * 60000 });
    }
    departures.push({ line: "X204", destination: "Putzbrunn", expectedMs: 13 * 60000 });
    departures.sort((a, b) => a.expectedMs - b.expectedMs);

    const selected = selectDisplayDepartures(departures, 12);
    assert.ok(selected.some((d) => d.line === "X204"), "bus must not be crowded out");
    assert.ok(selected.length <= 12);
});

test("selectDisplayDepartures is round-robin per line+destination and chronological", () => {
    const departures = [
        { line: "S3", destination: "A", expectedMs: 1000 },
        { line: "S3", destination: "B", expectedMs: 2000 },
        { line: "S3", destination: "A", expectedMs: 3000 },
        { line: "S3", destination: "B", expectedMs: 4000 },
        { line: "S3", destination: "A", expectedMs: 5000 },
        { line: "BUS", destination: "C", expectedMs: 6000 }
    ];
    const selected = selectDisplayDepartures(departures, 4);
    // Round 1 takes the earliest of each of the 3 groups: 1000, 2000, 6000;
    // round 2 takes one more (S3|A at 3000) until the cap of 4 is reached.
    assert.deepStrictEqual(sameRealm(selected.map((d) => d.expectedMs)), [1000, 2000, 3000, 6000]);
    // Same line towards two destinations counts as two groups.
    const both = selectDisplayDepartures(departures, 6);
    assert.ok(both.some((d) => d.destination === "A") && both.some((d) => d.destination === "B"));
});

test("selectDisplayDepartures fills the cap in time order across groups", () => {
    const departures = [
        { line: "S3", destination: "A", expectedMs: 1000 },
        { line: "S3", destination: "B", expectedMs: 2000 },
        { line: "S3", destination: "B", expectedMs: 3000 },
        { line: "S3", destination: "A", expectedMs: 100000 }
    ];
    const selected = selectDisplayDepartures(departures, 3);
    assert.deepStrictEqual(sameRealm(selected.map((d) => d.expectedMs)), [1000, 2000, 3000]);
});

test("selectDisplayDepartures handles empty and below-cap input", () => {
    assert.deepStrictEqual(sameRealm(selectDisplayDepartures([], 12)), []);
    const two = [
        { line: "U3", destination: "Moosach", expectedMs: 2000 },
        { line: "U6", destination: "Garching", expectedMs: 1000 }
    ];
    const selected = selectDisplayDepartures(two, 12);
    assert.equal(selected.length, 2);
    assert.deepStrictEqual(sameRealm(selected.map((d) => d.expectedMs)), [1000, 2000]);
});

const sampleEfaEvent = {
    location: { properties: { stopId: "1002376", platform: "1" } },
    departureTimePlanned: "2026-12-24T04:22:00Z",
    departureTimeBaseTimetable: "2026-12-24T04:22:00Z",
    transportation: {
        disassembledName: "220",
        number: "220",
        product: { id: 4, class: 6, name: "RegionalBus" },
        destination: { id: "1001110", name: "München, Giesing (U) (S)", type: "stop" }
    }
};

test("mapEfaType maps EFA product names to transport types", () => {
    assert.equal(mapEfaType({ name: "RegionalBus" }), "BUS");
    assert.equal(mapEfaType({ name: "Bus" }), "BUS");
    assert.equal(mapEfaType({ name: "S-Bahn" }), "SBAHN");
    assert.equal(mapEfaType({ name: "U-Bahn" }), "UBAHN");
    assert.equal(mapEfaType({ name: "Tram" }), "TRAM");
    assert.equal(mapEfaType({ name: "Regionalbahn" }), "BAHN");
    assert.equal(mapEfaType({ name: "Ship" }), "");
    assert.equal(mapEfaType(undefined), "");
});

test("efaToDeparture maps planned and realtime events", () => {
    const planned = efaToDeparture(sampleEfaEvent);
    assert.equal(planned.line, "220");
    assert.equal(planned.type, "BUS");
    assert.equal(planned.destination, "München, Giesing (U) (S)");
    assert.equal(planned.plannedMs, Date.parse("2026-12-24T04:22:00Z"));
    assert.equal(planned.expectedMs, planned.plannedMs);
    assert.equal(planned.realtime, false);
    assert.equal(planned.delayMinutes, 0);
    assert.equal(planned.platform, "1");

    const realtime = efaToDeparture({
        ...sampleEfaEvent,
        departureTimeEstimated: "2026-12-24T04:25:00Z"
    });
    assert.equal(realtime.realtime, true);
    assert.equal(realtime.delayMinutes, 3);
    assert.equal(realtime.expectedMs, Date.parse("2026-12-24T04:25:00Z"));
});

test("fetchEfaDepartures queries the proxy with the stop globalId and dedupes", async () => {
    const previousFetch = sandbox.fetch;
    let requestedUrl = null;
    sandbox.fetch = async (url) => {
        requestedUrl = String(url);
        return {
            ok: true,
            json: async () => ({
                stopEvents: [
                    sampleEfaEvent,
                    sampleEfaEvent, // exact duplicate from a second platform
                    {
                        ...sampleEfaEvent,
                        departureTimePlanned: "2026-12-24T04:57:00Z",
                        departureTimeBaseTimetable: "2026-12-24T04:57:00Z",
                        transportation: {
                            ...sampleEfaEvent.transportation,
                            destination: { name: "Winning, Riegerweg/Altersheim" }
                        }
                    }
                ]
            })
        };
    };
    try {
        const list = await fetchEfaDepartures({ id: "de:09184:2376" }, "https://proxy.example.workers.dev");
        assert.ok(requestedUrl.startsWith("https://proxy.example.workers.dev/"));
        assert.ok(requestedUrl.includes("name_dm=de%3A09184%3A2376"));
        assert.ok(requestedUrl.includes("type_dm=stop"));
        assert.equal(list.length, 2);
        assert.deepStrictEqual(sameRealm(list.map((d) => d.expectedMs)),
            [Date.parse("2026-12-24T04:22:00Z"), Date.parse("2026-12-24T04:57:00Z")]);
    } finally {
        sandbox.fetch = previousFetch;
    }
});

test("mergeDepartures adds only lines MVG does not know, MVG entries win", () => {
    const mvg = [
        { line: "S3", destination: "Holzkirchen", expectedMs: 1000, realtime: true, source: "mvg" },
        { line: "X204", destination: "Putzbrunn", expectedMs: 2000, realtime: true, source: "mvg" }
    ];
    const efa = [
        { line: "S3", destination: "Holzkirchen", expectedMs: 1000, realtime: false, source: "efa" },
        { line: "X204", destination: "Putzbrunn", expectedMs: 2000, realtime: false, source: "efa" },
        { line: "220", destination: "Giesing", expectedMs: 3000, realtime: false, source: "efa" },
        { line: "217", destination: "Taufkirchen", expectedMs: 500, realtime: false, source: "efa" }
    ];
    const merged = mergeDepartures(mvg, efa);
    assert.deepStrictEqual(sameRealm(merged.map((d) => d.line)), ["217", "S3", "X204", "220"]);
    // The S3/X204 entries are the MVG ones (realtime), not the EFA duplicates.
    assert.equal(merged.find((d) => d.line === "S3").source, "mvg");
    assert.equal(merged.find((d) => d.line === "X204").source, "mvg");
    assert.equal(merged.filter((d) => d.line === "S3").length, 1);
});

test("mergeDepartures handles either source being empty", () => {
    const efaOnly = mergeDepartures([], [{ line: "220", expectedMs: 1000 }]);
    assert.equal(efaOnly.length, 1);
    const mvgOnly = mergeDepartures([{ line: "S3", expectedMs: 1000 }], []);
    assert.equal(mvgOnly.length, 1);
    assert.deepStrictEqual(sameRealm(mergeDepartures([], [])), []);
});

test("resolveMvvProxyUrl: default when unset, override and opt-out respected", () => {
    assert.ok(DEFAULT_MVV_PROXY.startsWith("https://"));
    assert.ok(DEFAULT_MVV_PROXY.endsWith(".workers.dev"));
    assert.equal(resolveMvvProxyUrl(null), DEFAULT_MVV_PROXY);
    assert.equal(resolveMvvProxyUrl(undefined), DEFAULT_MVV_PROXY);
    assert.equal(resolveMvvProxyUrl(""), "", "explicit opt-out stays empty");
    assert.equal(resolveMvvProxyUrl("https://other.example.workers.dev"), "https://other.example.workers.dev");
});

test("resolveMapEnabled: map is opt-in and disabled by default", () => {
    assert.equal(resolveMapEnabled(null), false);
    assert.equal(resolveMapEnabled(undefined), false);
    assert.equal(resolveMapEnabled("false"), false);
    assert.equal(resolveMapEnabled("yes"), false);
    assert.equal(resolveMapEnabled("true"), true);
});

test("selectDisplayDepartures supports repeated expansion beyond the default cap", () => {
    const departures = [];
    for (let i = 0; i < 30; i++) {
        departures.push({ line: "S" + (i % 3), destination: "D" + (i % 2), expectedMs: (i + 1) * 1000 });
    }
    assert.equal(selectDisplayDepartures(departures, 12).length, 12);
    assert.equal(selectDisplayDepartures(departures, 24).length, 24);
    assert.equal(selectDisplayDepartures(departures, 36).length, 30, "capped by what is available");
});
