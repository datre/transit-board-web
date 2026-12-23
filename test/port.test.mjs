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
    Date
};
vm.createContext(sandbox);
vm.runInContext(source + `
;globalThis.__exports = {
    distanceMeters, mercatorToLatLon, pointAlongLine, fractionAt,
    vehicleStyle, clockTime, relativeTime, delayStatus,
    mvgToStop, mvgToDeparture, offsetPosition,
    geopsBboxCommand, geopsParseEvents, geopsVehiclePosition
};`, sandbox);

const {
    distanceMeters, mercatorToLatLon, pointAlongLine, fractionAt,
    vehicleStyle, clockTime, relativeTime, delayStatus,
    mvgToDeparture, geopsBboxCommand, geopsParseEvents, geopsVehiclePosition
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
