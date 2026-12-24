// Transit Board MVV proxy — Cloudflare Worker.
//
// Forwards departure requests to MVV's EFA endpoint and adds the CORS header
// that the EFA server does not send, so the static web app can read the
// response. Locked down to exactly one upstream host and path: this is not an
// open proxy and cannot be used to reach anything else.
//
// Deploy: see README.md in this folder.

const EFA_ORIGIN = "https://efa-alt.mvv-muenchen.de";
const EFA_PATH = "/mvv/XSLT_DM_REQUEST";

// Only these query parameters are forwarded; everything else is dropped.
const ALLOWED_PARAMS = [
    "type_dm",
    "name_dm",
    "mode",
    "itdDate_dm",
    "itdTime_dm",
    "limit",
    "useRealtime"
];

const CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Max-Age": "86400"
};

function jsonResponse(body, status) {
    return new Response(JSON.stringify(body), {
        status: status,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" }
    });
}

export default {
    async fetch(request) {
        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: CORS_HEADERS });
        }
        if (request.method !== "GET") {
            return jsonResponse({ error: "method_not_allowed" }, 405);
        }

        const incoming = new URL(request.url);
        const target = new URL(EFA_ORIGIN + EFA_PATH);
        for (const key of ALLOWED_PARAMS) {
            const value = incoming.searchParams.get(key);
            if (value) target.searchParams.set(key, value);
        }
        // Always request JSON, regardless of what the caller asked for.
        target.searchParams.set("outputFormat", "rapidJSON");

        let upstream;
        try {
            upstream = await fetch(target, {
                headers: { "User-Agent": "TransitBoard-Web/0.2 (personal transit board)" }
            });
        } catch (error) {
            return jsonResponse({ error: "upstream_unreachable" }, 502);
        }

        const body = await upstream.text();
        return new Response(body, {
            status: upstream.status,
            headers: {
                ...CORS_HEADERS,
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store"
            }
        });
    }
};
