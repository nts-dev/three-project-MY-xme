// Street map tiles (Esri World Street Map, Web Mercator, no key) drawn into the top view map's canvas
// for the roadmap layer, centred on a scene point through the terrain map's geo frame.

const TILE_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
const MIN_LEVEL = 2;
const MAX_LEVEL = 19;
const MAX_CACHED = 300;
const BACKGROUND = "#ece8e0";

const cache = new Map(); // "z/x/y" -> { image, ready, failed }
let onTileLoad = null;

function tile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let entry = cache.get(key);
    if (entry) {
        cache.delete(key); // most recently used last
        cache.set(key, entry);
        return entry;
    }
    const image = new Image(); // only drawn, never read back: no CORS needed
    entry = { image, ready: false, failed: false };
    image.onload = () => {
        entry.ready = true;
        onTileLoad?.();
    };
    image.onerror = () => {
        entry.failed = true;
    };
    image.src = TILE_URL(z, x, y);
    cache.set(key, entry);
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
    return entry;
}

/** Called when a tile finishes loading (the map is drawn again). */
export function setRoadmapTileListener(listener) {
    onTileLoad = listener;
}

/**
 * Draws the street map: frame (the terrain map's geo frame), the centre (scene x, z), the half
 * height shown (metres), into a 2D context of width x height device pixels.
 */
export function drawRoadmap(context, width, height, frame, centreX, centreZ, halfHeight) {
    context.fillStyle = BACKGROUND;
    context.fillRect(0, 0, width, height);
    if (!frame) return;
    const { u, v } = frame.sceneToUnit(centreX, centreZ);
    const pixelsPerUnit = (frame.metersPerUnit * (height / 2)) / halfHeight; // device px per Mercator unit
    const level = Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, Math.round(Math.log2(pixelsPerUnit / 256))));
    const count = 2 ** level;
    const size = pixelsPerUnit / count; // a tile in device px
    const originX = width / 2 - u * pixelsPerUnit;
    const originY = height / 2 - v * pixelsPerUnit;
    const x0 = Math.floor(-originX / size);
    const x1 = Math.floor((width - originX) / size);
    const y0 = Math.max(0, Math.floor(-originY / size));
    const y1 = Math.min(count - 1, Math.floor((height - originY) / size));
    context.imageSmoothingEnabled = true;
    for (let ty = y0; ty <= y1; ty += 1) {
        for (let tx = x0; tx <= x1; tx += 1) {
            const left = originX + tx * size;
            const top = originY + ty * size;
            const wrapped = ((tx % count) + count) % count;
            const entry = tile(level, wrapped, ty);
            if (entry.ready) {
                context.drawImage(entry.image, left, top, size + 0.5, size + 0.5);
                continue;
            }
            // Not loaded yet: the enclosing tile one level up, if it is.
            if (level > MIN_LEVEL) {
                const parent = cache.get(`${level - 1}/${wrapped >> 1}/${ty >> 1}`);
                if (parent?.ready) {
                    const sx = (wrapped & 1) * 128;
                    const sy = (ty & 1) * 128;
                    context.drawImage(parent.image, sx, sy, 128, 128, left, top, size + 0.5, size + 0.5);
                }
            }
        }
    }
}
