import { IMAGERY_PROVIDERS } from "../terrainImagery";
import { GOOGLE_MAPS_API_KEY } from "../../../components/project-map/ProjectGoogleWebGLMap";
import { resolveTerrainUrl } from "../terrainData";

// Satellite imagery providers for the world terrain: { url (with {z}/{x}/{y}), maxZoom, attribution }.
//  - "esri": Esri World Imagery (no key).
//  - "google": Google Map Tiles API 2D satellite tiles. Needs the Map Tiles API enabled (with billing)
//    on the key's Google Cloud project; tiles are loaded live (Google's terms do not allow storing
//    them) and the Google attribution must stay visible. Falls back to Esri when no session can be
//    created.
//  - `local: ["<path under the backend's /files>", ...]` (with either provider): our own tiles from the
//    backend, each folder with an index.json listing its tiles:
//     - satellite tiles (scripts/imagery/download-esri-sample.mjs): used where they exist, the
//       provider above only where we have nothing;
//     - drone photos ("overlay": true, scripts/imagery/geotiff-to-tiles.mjs): drawn over the satellite
//       photo where they cover it, and the ground there gets sharper imagery (sharpZoomAt).
//    Where a zoom is missing, a coarser tile of ours is enlarged. Folders a server does not have are
//    skipped. ?imagery=online in the page URL ignores all local tiles (to compare).
//
// Google Map Tiles are switched off: Google refuses satellite and 3D tiles for our billing account
// (registered in the Netherlands, EEA: HTTP 403 "not available for your account and region"). So no
// session is requested at all and every map, including scenes set to "google", uses Esri. To try
// Google tiles again (e.g. with a billing account outside the EEA), build with VITE_GOOGLE_MAP_TILES=1.
export const GOOGLE_MAP_TILES_ENABLED = import.meta.env.VITE_GOOGLE_MAP_TILES === "1";

const esriProvider = (config = {}) => ({
    name: "esri",
    url: IMAGERY_PROVIDERS.esri.url,
    maxZoom: config.maxZoom ?? IMAGERY_PROVIDERS.esri.maxZoom,
    attribution: IMAGERY_PROVIDERS.esri.attribution,
});

async function googleProvider(config, signal) {
    const key = config.key || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || GOOGLE_MAPS_API_KEY;
    const response = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mapType: "satellite", language: config.language || "en-US", region: config.region || "MY" }),
        signal,
    });
    if (!response.ok) throw new Error(`Google Map Tiles createSession: HTTP ${response.status}`);
    const { session } = await response.json();
    return {
        name: "google",
        url: `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(session)}&key=${encodeURIComponent(key)}`,
        maxZoom: config.maxZoom ?? 20,
        attribution: "Imagery © Google",
    };
}

const fillTileUrl = (template, z, x, y) => template.replace("{z}", z).replace("{x}", x).replace("{y}", y);
// A coarser tile is enlarged at most this many zooms (2^5 = 32x: 8 px of it per tile).
const MAX_ENLARGE_ZOOMS = 5;

const onlineOnly = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("imagery") === "online";

/**
 * Map tile z/x/y from the first of the layers with its own tile, or else (zoom by zoom coarser) the
 * first with a coarser one, cropped to its part: { url, crop?, edited? } or null. The order of the
 * layers is their priority (our edited tiles before the downloaded ones).
 */
function layerSource(layers, z, x, y) {
    for (let d = 0; d <= MAX_ENLARGE_ZOOMS && z - d >= 0; d++) {
        const scale = 2 ** d;
        const px = Math.floor(x / scale);
        const py = Math.floor(y / scale);
        const layer = layers.find((candidate) => candidate.has(z - d, px, py));
        if (!layer) continue;
        const url = fillTileUrl(layer.url, z - d, px, py);
        const edited = layer.edited || undefined;
        if (!d) return { url, edited };
        const size = 256 / scale;
        return { url, edited, crop: { x: (x - px * scale) * size, y: (y - py * scale) * size, size } };
    }
    return null;
}

/** One folder of our tiles (localPath under the backend's /files), from its index.json. */
async function loadLocalLayer(localPath, signal) {
    const base = resolveTerrainUrl(localPath).replace(/\/+$/, "");
    const response = await fetch(`${base}/index.json`, { signal, cache: "no-cache" });
    if (!response.ok) throw new Error(`${base}/index.json: HTTP ${response.status}`);
    const index = await response.json();
    const ranges = index.zooms || {};
    // Partial layers (drone photos) list their tiles; full ones only the range per zoom.
    const lists = Object.fromEntries(Object.entries(index.tiles || {}).map(([z, keys]) => [z, new Set(keys)]));
    const zooms = Object.keys(ranges).map(Number);
    return {
        path: localPath,
        overlay: Boolean(index.overlay),
        // Our own edited copies (bridge decks erased, scripts/imagery/bake-edited-tiles.mjs): the
        // terrain does not erase them again.
        edited: Boolean(index.edited),
        url: `${base}/${index.format || "{z}/{x}/{y}.jpg"}`,
        attribution: index.attribution || "",
        minZoom: Math.min(...zooms),
        maxZoom: Math.max(...zooms),
        has(z, x, y) {
            const r = ranges[z];
            if (!r || x < r.minX || x > r.maxX || y < r.minY || y > r.maxY) return false;
            return lists[z] ? lists[z].has(`${x}/${y}`) : true;
        },
    };
}

/** `provider` with our own tile layers from the backend where they exist. */
function withLocalTiles(provider, layers) {
    const bases = layers.filter((layer) => !layer.overlay);
    const overlays = layers.filter((layer) => layer.overlay);
    for (const layer of layers) {
        console.info(`[terrain] ${layer.overlay ? "drone photos" : layer.edited ? "edited satellite tiles" : "satellite tiles"} from our server (${layer.path}, zoom ${layer.minZoom}-${layer.maxZoom})`);
    }
    const online = (z, x, y) => {
        // Never past the provider's deepest zoom (Esri has no zoom 20 here): enlarge that one.
        const d = Math.max(0, z - provider.maxZoom);
        if (!d) return { url: fillTileUrl(provider.url, z, x, y) };
        const scale = 2 ** d;
        const px = Math.floor(x / scale);
        const py = Math.floor(y / scale);
        const size = 256 / scale;
        return { url: fillTileUrl(provider.url, z - d, px, py), crop: { x: (x - px * scale) * size, y: (y - py * scale) * size, size } };
    };
    const attribution = [...overlays.map((layer) => layer.attribution), bases.at(-1)?.attribution || provider.attribution].filter(Boolean).join(" · ");
    return {
        ...provider,
        name: "local",
        online: provider.name,
        url: bases[0]?.url || provider.url,
        /**
         * Where to get map tile z/x/y: { url, crop?, overlays? }. Our satellite tile (or a coarser
         * one of ours, cropped: crop { x, y, size } px, enlarged when drawn), the online provider
         * only where we have none; overlays: drone photos to draw over it, same form.
         */
        tileSource(z, x, y) {
            const source = layerSource(bases, z, x, y) || online(z, x, y);
            const over = [];
            for (const layer of overlays) {
                if (z < layer.minZoom) continue;
                const part = layerSource([layer], z, x, y);
                if (part) over.push(part);
            }
            return over.length ? { ...source, overlays: over } : source;
        },
        /**
         * The satellite photo as downloaded (our tiles without the edited copies, whose raised bridge
         * decks are erased): the decks themselves, as the photo shows them, for the 3D decks.
         */
        plainTileSource(z, x, y) {
            return layerSource(bases.filter((layer) => !layer.edited), z, x, y) || online(z, x, y);
        },
        /**
         * The deepest zoom of our own tiles where they go deeper than the online provider and cover
         * tile z/x/y (drone photos; edited tiles sharpened past Esri's zoom 19), else 0.
         */
        sharpZoomAt(z, x, y) {
            let zoom = 0;
            for (const layer of layers) {
                if (!layer.overlay && layer.maxZoom <= provider.maxZoom) continue;
                if (z < layer.minZoom || z > layer.maxZoom) continue;
                // Covered at the layer's deepest zoom (the middle of the tile there): a terrain tile is
                // coarser than the tiles it shows. Our edited tiles go deeper only along the streets
                // (zoom 21): there any of the tile's sub-tiles counts, then the next zoom up is tried.
                for (let deep = layer.maxZoom; deep > provider.maxZoom && deep >= z && deep > zoom; deep--) {
                    const d = deep - z;
                    const half = d ? 2 ** (d - 1) : 0;
                    let covered = layer.has(deep, x * 2 ** d + half, y * 2 ** d + half);
                    if (!covered && !layer.overlay && d <= 3) {
                        for (let j = 0; j < 2 ** d && !covered; j++) for (let i = 0; i < 2 ** d && !covered; i++) covered = layer.has(deep, x * 2 ** d + i, y * 2 ** d + j);
                    }
                    if (covered) { zoom = deep; break; }
                    if (layer.overlay) break;
                }
            }
            return zoom;
        },
        attribution,
    };
}

async function onlineProvider(config, signal) {
    if (config.provider === "google" && GOOGLE_MAP_TILES_ENABLED) {
        try {
            return await googleProvider(config, signal);
        } catch (error) {
            if (error.name === "AbortError") throw error;
            console.warn("[terrain] Google satellite tiles unavailable (enable the Map Tiles API for the key); using Esri imagery", error);
        }
    }
    return esriProvider(config);
}

/** Resolves a scene's `terrain.imagery` config to a provider; null when imagery is off. */
export async function resolveImageryProvider(config, { signal } = {}) {
    if (!config) return null;
    const provider = await onlineProvider(config, signal);
    const paths = [config.local].flat().filter(Boolean);
    if (!paths.length || onlineOnly()) return provider;
    const loaded = await Promise.allSettled(paths.map((localPath) => loadLocalLayer(localPath, signal)));
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    // Folders this server does not have are skipped.
    const layers = loaded.filter((result) => result.status === "fulfilled").map((result) => result.value);
    return layers.length ? withLocalTiles(provider, layers) : provider;
}
