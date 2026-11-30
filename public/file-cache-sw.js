/* File cache (service worker): the large files a scene needs (3D models, the avatar, textures) and
   the app's own build files, kept on the device after the first visit, so later visits (browser and
   the Android app's WebView) load them from the device instead of the network.
     - Build files (/assets/<name>-<hash>.js|css|...): never change under the same name: cache first.
     - Models / textures (the file server, /dataFiles): served from the cache at once, and checked
       against the server in the background (a changed file is stored for the next visit).
   Everything else (pages, API calls, map tiles) goes to the network as before. */

const CACHE = "xme-files-v1";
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
        return null;
    }
    if (/\/controller\/files\//.test(path) && MODEL_FILE.test(path)) return "revalidate";
    return null;
}

async function fromNetwork(request, cache) {
    const response = await fetch(request);
    // Only complete, readable responses (not opaque / partial / errors).
    if (response.ok && response.status === 200 && response.type !== "opaque") {
        cache.put(request, response.clone()).catch(() => {});
    }
    return response;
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
