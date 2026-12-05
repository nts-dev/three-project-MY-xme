/* File cache (service worker): the large files a scene needs (3D models, the avatar, textures) and
   the app's own build files, kept on the device after the first visit, so later visits (browser and
   the Android app's WebView) load them from the device instead of the network.
     - Build files (/assets/<name>-<hash>.js|css|...): never change under the same name: cache first.
     - Models / textures (the file server, /dataFiles, the backend's /files): served from the cache
       at once, and checked against the server in the background (a changed file is stored for the
       next visit).
     - Elevation tiles (AWS Terrain Tiles, open data, fixed per URL): cache first.
   Everything else (pages, API calls, JSON, satellite photo tiles) goes to the network as before. */

const CACHE = "xme-files-v1";
const ELEVATION_TILE = /elevation-tiles-prod\/(terrarium|normal|geotiff)\//i;
const MODEL_FILE = /\.(fbx|glb|gltf|bin|obj|mtl|ktx2|hdr|exr|jpe?g|png|webp|basis|drc|mp3|ogg|wav)$/i;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
        await self.clients.claim();
    })());
});

function kind(request) {
    if (request.method !== "GET" || request.headers.has("range")) return null;
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);
    if (url.origin === self.location.origin) {
        if (/\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.(js|css|woff2?|ttf|png|jpe?g|svg|webp|wasm)$/.test(path)) return "immutable";
        if (/\/dataFiles\//.test(path) && MODEL_FILE.test(path)) return "revalidate";
        if (/\/landing\/[^/]+\.webp$/.test(path)) return "revalidate"; // landing tile photos
        return null;
    }
    if (/\/controller\/files\//.test(path) && MODEL_FILE.test(path)) return "revalidate";
    // The backend (another port / host): its static files (tile photos, terrain data, models).
    if (/\/(api\/)?files\//.test(path) && MODEL_FILE.test(path)) return "revalidate";
    if (ELEVATION_TILE.test(path)) return "immutable";
    return null;
}

async function fromNetwork(request, cache) {
    const response = await fetch(request);
    // Only complete, readable responses (not opaque / partial / errors).
    if (!(response.ok && response.status === 200 && response.type !== "opaque")) return response;
    // Stored whole first, then handed over from the cache: splitting one download between the page and
    // the cache (response.clone()) broke big models in Firefox when the stream hiccuped (a 13 MB FBX).
    // If storing fails (stream error, storage full), the page gets a plain download of its own.
    try {
        await cache.put(request, response);
        const stored = await cache.match(request, { ignoreVary: true });
        if (stored) return stored;
    } catch {
        // fall through to the plain download
    }
    return fetch(request);
}

self.addEventListener("fetch", (event) => {
    const how = kind(event.request);
    if (!how) return;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(event.request, { ignoreVary: true });
        if (cached) {
            if (how === "revalidate") {
                // In the background: the server's copy, stored when it changed (ETag / Last-Modified).
                event.waitUntil((async () => {
                    try {
                        const headers = new Headers();
                        const etag = cached.headers.get("etag");
                        const modified = cached.headers.get("last-modified");
                        if (etag) headers.set("If-None-Match", etag);
                        if (modified) headers.set("If-Modified-Since", modified);
                        const fresh = await fetch(event.request.url, { headers, mode: event.request.mode === "navigate" ? "cors" : event.request.mode, credentials: event.request.credentials });
                        if (fresh.status === 200 && fresh.type !== "opaque") await cache.put(event.request, fresh);
                    } catch {
                        // offline / server down: the cached copy stays
                    }
                })());
            }
            return cached;
        }
        try {
            return await fromNetwork(event.request, cache);
        } catch (error) {
            return Response.error();
        }
    })());
});
