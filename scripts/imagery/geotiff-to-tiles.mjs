// Turns a drone orthophoto (GeoTIFF from WebODM, Pix4D, DroneDeploy, ...) into map tiles for the
// terrain: <out-dir>/{z}/{x}/{y}.webp (Web Mercator XYZ, 256 px, transparent outside the photo) and
// <out-dir>/index.json (which tiles exist). The app draws them over the satellite imagery
// (terrain.imagery.local, see src/threejs/terrain/world/imageryProviders.js).
//
// cd scripts/imagery && npm install
// node geotiff-to-tiles.mjs <photo.tif> <out-dir> [--min-zoom 13] [--max-zoom auto] [--attribution "..."]
//
// Reads UTM (EPSG 326xx / 327xx), Web Mercator (3857) and lat/lon (4326) GeoTIFFs; transparency from
// an alpha band, an internal mask or the nodata value.
import fs from "node:fs/promises";
import path from "node:path";
import { fromFile } from "geotiff";
import proj4 from "proj4";
import sharp from "sharp";

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const minZoomArg = Number(option("min-zoom", 13));
const maxZoomArg = option("max-zoom", "auto");
const attribution = option("attribution", "");
const [input, outDir] = args;
if (!input || !outDir) {
    console.error("usage: node geotiff-to-tiles.mjs <photo.tif> <out-dir> [--min-zoom 13] [--max-zoom auto] [--attribution \"...\"]");
    process.exit(1);
}

const TILE = 256;
const EARTH = 40075016.686;

// ---- Source image -------------------------------------------------------------------------------
const tiff = await fromFile(input);
const image = await tiff.getImage(0);
const width = image.getWidth();
const height = image.getHeight();
const directoryValue = (img, name) => (typeof img.fileDirectory.getValue === "function" ? img.fileDirectory.getValue(name) : img.fileDirectory[name]);
// JPEG-compressed drone photos are usually YCbCr: read through readRGB, which converts to RGB.
const ycbcr = directoryValue(image, "PhotometricInterpretation") === 6;
const bands = ycbcr ? 3 : image.getSamplesPerPixel();
const [originX, originY] = image.getOrigin();
const [resX, resY] = image.getResolution();
const geoKeys = image.getGeoKeys();
const epsg = geoKeys.ProjectedCSTypeGeoKey || geoKeys.GeographicTypeGeoKey;
const nodata = image.getGDALNoData();

function projectionFor(code) {
    if (code === 4326) return "EPSG:4326";
    if (code === 3857) return "EPSG:3857";
    if (code >= 32601 && code <= 32660) return `+proj=utm +zone=${code - 32600} +datum=WGS84 +units=m +no_defs`;
    if (code >= 32701 && code <= 32760) return `+proj=utm +zone=${code - 32700} +south +datum=WGS84 +units=m +no_defs`;
    throw new Error(`Unsupported projection EPSG:${code} (reproject to UTM or 3857 first)`);
}
const toSource = proj4("EPSG:4326", projectionFor(epsg));

// Internal mask (a full-size image marked as a mask, as GDAL writes for COGs), when there is no alpha band.
let mask = null;
if (bands < 4) {
    const count = await tiff.getImageCount();
    for (let i = 1; i < count; i++) {
        const candidate = await tiff.getImage(i);
        if ((directoryValue(candidate, "NewSubfileType") & 4) && candidate.getWidth() === width && candidate.getHeight() === height) {
            mask = candidate;
            break;
        }
    }
}
console.log(`${path.basename(input)}: ${width}x${height} px, ${bands} bands${ycbcr ? " (YCbCr)" : ""}, EPSG:${epsg}, ${Math.abs(resX).toFixed(3)} m/px, transparency: ${bands >= 4 ? "alpha band" : mask ? "mask" : nodata !== null ? `nodata ${nodata}` : "none"}`);

// ---- Tile geometry ------------------------------------------------------------------------------
const lonLatToUnit = (lon, lat) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
const unitToLonLat = (u, v) => [u * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI];
const sourcePixel = (u, v) => {
    const [x, y] = toSource.forward(unitToLonLat(u, v));
    return [(x - originX) / resX, (y - originY) / resY];
};

// Bounds of the photo in the unit square (its edges sampled, as the projection bends them).
const fromSource = proj4(projectionFor(epsg), "EPSG:4326");
let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
for (let i = 0; i <= 32; i++) {
    for (const [px, py] of [[(width * i) / 32, 0], [(width * i) / 32, height], [0, (height * i) / 32], [width, (height * i) / 32]]) {
        const [u, v] = lonLatToUnit(...fromSource.forward([originX + px * resX, originY + py * resY]));
        minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
}
const centerLat = unitToLonLat((minU + maxU) / 2, (minV + maxV) / 2)[1];
// Deepest zoom: the first whose pixels are no more than 1.5x the photo's.
const metersPerPixel = (z) => (EARTH * Math.cos((centerLat * Math.PI) / 180)) / (TILE * 2 ** z);
let maxZoom = Number(maxZoomArg);
if (maxZoomArg === "auto") for (maxZoom = 10; maxZoom < 23 && metersPerPixel(maxZoom) > Math.abs(resX) * 1.5; maxZoom++);
const minZoom = Math.min(minZoomArg, maxZoom);
console.log(`zoom ${minZoom}-${maxZoom} (${metersPerPixel(maxZoom).toFixed(3)} m/px at ${maxZoom})`);

// ---- Deepest zoom: resampled from the photo -----------------------------------------------------
const tiles = {}; // zoom -> Set("x/y")
const save = async (z, x, y, rgba) => {
    const file = path.join(outDir, String(z), String(x), `${y}.webp`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await sharp(rgba, { raw: { width: TILE, height: TILE, channels: 4 } }).webp({ quality: 85, alphaQuality: 90 }).toFile(file);
    (tiles[z] ||= new Set()).add(`${x}/${y}`);
};

async function renderTile(z, x, y) {
    const n = 2 ** z;
    // Source pixel of each output pixel, interpolated from the tile's corners (the projection is
    // nearly linear across 256 px).
    const corner = (i, j) => sourcePixel((x + i) / n, (y + j) / n);
    const [a, b, c, d] = [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)];
    const xs = [a[0], b[0], c[0], d[0]];
    const ys = [a[1], b[1], c[1], d[1]];
    const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1);
    const x1 = Math.min(width, Math.ceil(Math.max(...xs)) + 2);
    const y1 = Math.min(height, Math.ceil(Math.max(...ys)) + 2);
    if (x1 <= x0 || y1 <= y0) return false;
    const window = [x0, y0, x1, y1];
    const w = x1 - x0;
    const h = y1 - y0;
    const rgb = await (ycbcr ? image.readRGB({ window, interleave: true }) : image.readRasters({ window, interleave: true }));
    const alpha = mask ? await mask.readRasters({ window, interleave: true }) : null;

    const out = Buffer.alloc(TILE * TILE * 4);
    let any = false;
    for (let j = 0; j < TILE; j++) {
        const fy = (j + 0.5) / TILE;
        for (let i = 0; i < TILE; i++) {
            const fx = (i + 0.5) / TILE;
            const sx = a[0] * (1 - fx) * (1 - fy) + b[0] * fx * (1 - fy) + c[0] * (1 - fx) * fy + d[0] * fx * fy - x0 - 0.5;
            const sy = a[1] * (1 - fx) * (1 - fy) + b[1] * fx * (1 - fy) + c[1] * (1 - fx) * fy + d[1] * fx * fy - y0 - 0.5;
            if (sx < -0.5 || sy < -0.5 || sx > w - 0.5 || sy > h - 0.5) continue;
            // Bilinear between the 4 nearest source pixels (opaque ones only).
            const ix = Math.floor(sx), iy = Math.floor(sy), tx = sx - ix, ty = sy - iy;
            let r = 0, g = 0, bl = 0, weight = 0;
            for (const [ox, oy, wt] of [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]]) {
                const px = Math.min(w - 1, Math.max(0, ix + ox));
                const py = Math.min(h - 1, Math.max(0, iy + oy));
                const k = py * w + px;
                const opaque = bands >= 4 ? rgb[k * bands + 3] > 0
                    : alpha ? alpha[k] > 0
                    : nodata === null || !(rgb[k * bands] === nodata && rgb[k * bands + 1] === nodata && rgb[k * bands + 2] === nodata);
                if (!opaque || wt === 0) continue;
                r += rgb[k * bands] * wt; g += rgb[k * bands + 1] * wt; bl += rgb[k * bands + 2] * wt; weight += wt;
            }
            if (weight < 0.5) continue; // mostly outside the photo
            const o = (j * TILE + i) * 4;
            out[o] = r / weight; out[o + 1] = g / weight; out[o + 2] = bl / weight; out[o + 3] = 255;
            any = true;
        }
    }
    if (any) await save(z, x, y, out);
    return any;
}

{
    const n = 2 ** maxZoom;
    const tx0 = Math.floor(minU * n), tx1 = Math.floor(maxU * n), ty0 = Math.floor(minV * n), ty1 = Math.floor(maxV * n);
    const total = (tx1 - tx0 + 1) * (ty1 - ty0 + 1);
    let done = 0;
    for (let x = tx0; x <= tx1; x++) {
        for (let y = ty0; y <= ty1; y++) {
            await renderTile(maxZoom, x, y);
            if (++done % 200 === 0) console.log(`zoom ${maxZoom}: ${done}/${total}`);
        }
    }
    console.log(`zoom ${maxZoom}: ${tiles[maxZoom]?.size || 0} tiles with photo (of ${total})`);
}

// ---- Coarser zooms: 4 children each, halved -----------------------------------------------------
for (let z = maxZoom - 1; z >= minZoom; z--) {
    const parents = new Set([...(tiles[z + 1] || [])].map((key) => {
        const [x, y] = key.split("/").map(Number);
        return `${x >> 1}/${y >> 1}`;
    }));
    for (const key of parents) {
        const [x, y] = key.split("/").map(Number);
        const children = [];
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            if (!tiles[z + 1].has(`${2 * x + dx}/${2 * y + dy}`)) continue;
            children.push({ input: path.join(outDir, String(z + 1), String(2 * x + dx), `${2 * y + dy}.webp`), left: dx * TILE, top: dy * TILE });
        }
        const rgba = await sharp({ create: { width: 2 * TILE, height: 2 * TILE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
            .composite(children).png().toBuffer()
            .then((mosaic) => sharp(mosaic).resize(TILE, TILE, { kernel: "lanczos3" }).raw().toBuffer());
        await save(z, x, y, rgba);
    }
    console.log(`zoom ${z}: ${tiles[z]?.size || 0} tiles`);
}

// ---- Index --------------------------------------------------------------------------------------
const zooms = {};
const lists = {};
for (const [z, set] of Object.entries(tiles)) {
    const keys = [...set].map((key) => key.split("/").map(Number));
    zooms[z] = {
        minX: Math.min(...keys.map((k) => k[0])), maxX: Math.max(...keys.map((k) => k[0])),
        minY: Math.min(...keys.map((k) => k[1])), maxY: Math.max(...keys.map((k) => k[1])),
    };
    lists[z] = [...set].sort();
}
await fs.writeFile(path.join(outDir, "index.json"), JSON.stringify({
    source: path.basename(input),
    attribution,
    format: "{z}/{x}/{y}.webp",
    overlay: true, // partly transparent: drawn over the satellite imagery
    metersPerPixel: Math.abs(resX),
    createdAt: new Date().toISOString(),
    zooms,
    tiles: lists,
}));
const count = Object.values(tiles).reduce((sum, set) => sum + set.size, 0);
console.log(`done: ${count} tiles in ${outDir}`);
