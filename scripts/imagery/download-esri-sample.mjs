// TEST ONLY: downloads a small sample of Esri World Imagery tiles around one map, so the app can
// load satellite tiles from our own backend (to try self-hosted tiles before we have our own drone
// imagery). Esri's terms do not allow hosting their tiles: keep the result on a local dev backend,
// never deploy it to xme.com.my or put it in the APK, and delete it when our own imagery replaces it.
//
// node scripts/imagery/download-esri-sample.mjs <out-dir> <anchorLat> <anchorLon> <minX> <maxX> <minZ> <maxZ> [minZoom=12] [maxZoom=19]
//   x/z: scene metres from the anchor (x east, z south), as in the scene's terrain.json.
// Writes <out-dir>/{z}/{x}/{y}.jpg and <out-dir>/index.json (the tile ranges per zoom). Already
// downloaded tiles are skipped, so it can be run again after an interruption.
import fs from "node:fs/promises";
import path from "node:path";

const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile";
const EARTH_CIRCUMFERENCE = 40075016.686;
const DELAY_MS = 250; // about 4 tiles a second, one at a time
const MAX_TILES = 5000; // refuse anything that is no longer a small sample

const [outDir, lat, lon, minX, maxX, minZ, maxZ, minZoomArg = "12", maxZoomArg = "19"] = process.argv.slice(2);
if (!maxZ) {
    console.error("usage: node download-esri-sample.mjs <out-dir> <anchorLat> <anchorLon> <minX> <maxX> <minZ> <maxZ> [minZoom] [maxZoom]");
    process.exit(1);
}
const minZoom = Number(minZoomArg);
const maxZoom = Number(maxZoomArg);

// Web Mercator unit square (0..1), the same as src/threejs/terrain/world/webMercator.js.
const geoToUnit = (latDeg, lonDeg) => {
    const s = Math.sin((latDeg * Math.PI) / 180);
    return { u: (lonDeg + 180) / 360, v: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
};
const origin = geoToUnit(Number(lat), Number(lon));
const metersPerUnit = EARTH_CIRCUMFERENCE * Math.cos((Number(lat) * Math.PI) / 180);
const toUnit = (x, z) => ({ u: origin.u + x / metersPerUnit, v: origin.v + z / metersPerUnit });

const northWest = toUnit(Number(minX), Number(minZ));
const southEast = toUnit(Number(maxX), Number(maxZ));
const ranges = {};
let total = 0;
for (let z = minZoom; z <= maxZoom; z++) {
    const n = 2 ** z;
    const range = {
        minX: Math.floor(northWest.u * n), maxX: Math.floor(southEast.u * n),
        minY: Math.floor(northWest.v * n), maxY: Math.floor(southEast.v * n),
    };
    ranges[z] = range;
    total += (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
}
if (total > MAX_TILES) {
    console.error(`${total} tiles: more than the ${MAX_TILES} allowed for a test sample. Use a smaller area.`);
    process.exit(1);
}
console.log(`${total} tiles, zoom ${minZoom}-${maxZoom}`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let done = 0;
let downloaded = 0;
let bytes = 0;
const failed = [];
for (let z = minZoom; z <= maxZoom; z++) {
    const { minX: x0, maxX: x1, minY: y0, maxY: y1 } = ranges[z];
    for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
            done++;
            const file = path.join(outDir, String(z), String(x), `${y}.jpg`);
            try {
                await fs.access(file);
                continue; // already there
            } catch { /* not yet */ }
            try {
                const response = await fetch(`${ESRI}/${z}/${y}/${x}`, { headers: { "User-Agent": "terrain-tile-test/1.0" } });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = Buffer.from(await response.arrayBuffer());
                await fs.mkdir(path.dirname(file), { recursive: true });
                await fs.writeFile(file, data);
                downloaded++;
                bytes += data.length;
            } catch (error) {
                failed.push(`${z}/${x}/${y}: ${error.message}`);
            }
            if (downloaded % 50 === 0) console.log(`${done}/${total}`);
            await sleep(DELAY_MS);
        }
    }
}

// Keep the ranges of earlier runs (rings: a larger area at coarse zooms, a smaller one at sharp
// zooms). Per zoom the larger range wins; one range must contain the other (no gaps in between).
try {
    const previous = JSON.parse(await fs.readFile(path.join(outDir, "index.json"), "utf8")).zooms || {};
    for (const [z, old] of Object.entries(previous)) {
        const now = ranges[z];
        if (!now) { ranges[z] = old; continue; }
        const contains = (a, b) => a.minX <= b.minX && a.maxX >= b.maxX && a.minY <= b.minY && a.maxY >= b.maxY;
        if (contains(old, now)) ranges[z] = old;
        else if (!contains(now, old)) console.warn(`zoom ${z}: the new area does not contain the earlier one; only the new one is listed`);
    }
} catch { /* first run */ }

await fs.writeFile(path.join(outDir, "index.json"), JSON.stringify({
    note: "TEST ONLY: Esri World Imagery sample for local testing. Do not deploy; delete when our own imagery replaces it.",
    source: "esri",
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community",
    format: "{z}/{x}/{y}.jpg",
    downloadedAt: new Date().toISOString(),
    zooms: ranges,
}, null, 2));
console.log(`done: ${downloaded} downloaded (${(bytes / 1048576).toFixed(1)} MB), ${total - downloaded - failed.length} already there, ${failed.length} failed`);
if (failed.length) console.log(failed.slice(0, 20).join("\n"));
