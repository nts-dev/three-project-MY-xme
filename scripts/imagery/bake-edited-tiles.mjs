// Bakes edited copies of our downloaded satellite tiles for a map (the downloaded tiles are not
// changed; the copies go to a separate folder with an index.json, "edited": true, which the app
// uses before the downloaded tiles):
//  - Streets (with --streets): the map's 3D streets (world_ground_roads: asphalt, junctions, lane and edge lines,
//    grass verges) are rendered top-down and painted into the photo, from zoom --road-zoom, so the
//    roads in the photo are exactly the 3D ones (straight, in place) also where the 3D street
//    meshes are not drawn (far views on coarser terrain tiles).
//  - Sharper estate (--sharpen <margin m>, default 40; 0: off): over the map's streets (roads.json)
//    plus the margin, zoom 20 tiles enlarged from Esri's zoom 19 (smooth resampling and an unsharp
//    mask) and a light sharpening of the zoom 19 tiles; the app loads our zoom 20 where we have it.
//  - Photo corrections (terrain/<project>/imagery-corrections.json, when present): grids of where the
//    photo content for each scene point really is (the satellite photo is bent or shifted there);
//    the tiles they touch, from --correction-min-zoom 15, are resampled so the photo lines up.
//  - Street markings (terrain/<project>/imagery-markings.json, when present): inside the corrected
//    area, each street's tarmac smoothed along the street and crisp markings painted on (zoom 18+).
//    Along those streets also zoom --street-zoom (default 21, 7.5 cm per pixel; 0: off) tiles, with
//    a synthesised asphalt grain (Esri has no detail that fine); the app loads them for the ground
//    closest to the camera.
//  - Colour (terrain/<project>/imagery-grade.json, when present): every written tile graded per
//    channel, out = a * in + b (Esri's photo here has a yellow-green cast). The plain downloaded
//    tiles get the same grade with grade-tiles.mjs, so the two match.
//  - Flyovers: wherever a raised bridge deck crosses the photo, the deck (and its shadow) is erased
//    and the ground / road beneath filled in, exactly as the terrain does it live
//    (src/threejs/terrain/world/tileImagery.js); the app skips its own erasing on these tiles.
// Re-run after changing the streets (roads.json), bridges (bridges.json, terrain.json
// bridgeImagery) or the bridge smoothing in bridgeMeshes.js. The baked tiles are plain JPEGs: they
// can also be touched up by hand in an image editor. The in-page half is bake-edited-tiles.page.js.
//
// Needs the app running (npm run dev) with the backend, and Firefox.
// cd scripts/imagery && npm install
// node bake-edited-tiles.mjs --files E:/three-project-ws/files [--project 153_L2]
//     [--source terrain/153_L2/imagery] [--out terrain/153_L2/imagery-edited]
//     [--app http://localhost:3001] [--min-zoom 13] [--max-zoom 19]
//     [--streets [--road-zoom 16]] [--preview <folder>: before/after images of
//     the streets' area at zoom 18, no tiles written]
//     [--firefox "C:/Program Files/Mozilla Firefox/firefox.exe"]
import fs from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};
const filesDir = option("files");
const project = option("project", "153_L2");
const source = option("source", `terrain/${project}/imagery`);
const out = option("out", `terrain/${project}/imagery-edited`);
const app = option("app", "http://localhost:3001").replace(/\/+$/, "");
const minZoom = Number(option("min-zoom", 13));
const maxZoom = Number(option("max-zoom", 19));
// --streets: also paint the map's 3D streets into the photo (needs the map's 3D streets on, i.e. not
// options.streetMeshes: false in terrainData.js).
const streets = args.includes("--streets");
const roadZoom = streets ? Number(option("road-zoom", 16)) : Infinity;
const previewDir = option("preview");
const sharpenMargin = Number(option("sharpen", 40));
const sharpZoom = 20;
const streetZoom = Number(option("street-zoom", 21));
const correctionMinZoom = Number(option("correction-min-zoom", 15));
let corrections = null;
let grade = null;

try {
    grade = JSON.parse(await fs.readFile(path.join(filesDir, "terrain", project, "imagery-grade.json"), "utf8"));
} catch (error) {
    if (error.code !== "ENOENT") throw error;
}
const sharp = grade ? (await import("sharp")).default : null;
// out = a * in + b per channel (imagery-grade.json { r: [a, b], g: [a, b], b: [a, b] })
const graded = async (data) => (grade
    ? sharp(data).linear([grade.r[0], grade.g[0], grade.b[0]], [grade.r[1], grade.g[1], grade.b[1]]).jpeg({ quality: 90, mozjpeg: true }).toBuffer()
    : data);
let markings = null;
try {
    markings = JSON.parse(await fs.readFile(path.join(filesDir, "terrain", project, "imagery-markings.json"), "utf8"));
} catch (error) {
    if (error.code !== "ENOENT") throw error;
}
try {
    corrections = JSON.parse(await fs.readFile(path.join(filesDir, "terrain", project, "imagery-corrections.json"), "utf8"));
} catch (error) {
    if (error.code !== "ENOENT") throw error;
}
const firefox = option("firefox", "C:/Program Files/Mozilla Firefox/firefox.exe");
const APRON = 2; // tiles of neighbouring photo around each baked tile (the fill follows roads across edges)
if (!filesDir) {
    console.error("usage: node bake-edited-tiles.mjs --files <backend files folder> [--project 153_L2] [--source ...] [--out ...]");
    process.exit(1);
}
const finalDir = path.join(filesDir, out);
// The sharpened area: the map's streets (scene metres, roads.json) plus the margin.
let sharpRect = null;
if (sharpenMargin > 0) {
    try {
        const { roads } = JSON.parse(await fs.readFile(path.join(filesDir, "terrain", project, "roads.json"), "utf8"));
        const points = roads.flatMap((road) => road.points || []);
        sharpRect = {
            minX: Math.min(...points.map((p) => p[0])) - sharpenMargin, maxX: Math.max(...points.map((p) => p[0])) + sharpenMargin,
            minZ: Math.min(...points.map((p) => p[1])) - sharpenMargin, maxZ: Math.max(...points.map((p) => p[1])) + sharpenMargin,
        };
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
}
const backupDir = `${finalDir}-previous`;
// Baked into a new folder first; an earlier bake (only a folder this script made: its index.json
// says "edited") is kept as <out>-previous when the new one is complete.
const isBaked = async (dir) => {
    try {
        return Boolean(JSON.parse(await fs.readFile(path.join(dir, "index.json"), "utf8")).edited);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
};
if ((await isBaked(finalDir)) === false) throw new Error(`${finalDir} exists and is not a baked folder; choose another --out`);
const outDir = `${finalDir}-new`;
await fs.rm(outDir, { recursive: true, force: true });

const browser = await puppeteer.launch({ browser: "firefox", executablePath: firefox, headless: false, defaultViewport: { width: 800, height: 500 }, protocolTimeout: 900000 });
try {
    let page;
    for (let attempt = 0; attempt < 5 && !page; attempt++) {
        try {
            page = await browser.newPage();
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 3000));
        }
    }
    // ?imagery=online: the map itself need not load our tiles; only its bridge masks are used.
    await page.goto(`${app}/?projectId=${project}&imagery=online`, { waitUntil: "load", timeout: 300000 });
    await page.waitForFunction(() => window.__worldTerrain?.imageryMasks, { timeout: 400000, polling: 1000 });

    // With the 3D streets (built when the Google elevation has loaded).
    if (streets) await page.waitForFunction(() => window.__worldTerrain?.group?.getObjectByName("world_ground_roads"), { timeout: 400000, polling: 1000 });
    await page.addScriptTag({ content: await fs.readFile(new URL("./bake-edited-tiles.page.js", import.meta.url), "utf8") });
    const info = await page.evaluate((options) => window.__bake.setup(options), { source, minZoom, maxZoom, apron: APRON, roadZoom: Number.isFinite(roadZoom) ? roadZoom : 99, sharpRect, sharpZoom, streetZoom, corrections, correctionMinZoom, markings });
    console.log(`${info.masks} raised deck spans; streets: ${info.roads ? "found" : "none"}`);
    if (previewDir) {
        const preview = await page.evaluate(() => window.__bake.preview(18));
        await fs.mkdir(previewDir, { recursive: true });
        for (const name of ["before", "after"]) await fs.writeFile(path.join(previewDir, `streets-${name}.jpg`), Buffer.from(preview[name], "base64"));
        console.log(`preview in ${previewDir}`);
        await browser.close();
        process.exit(0);
    }
    const plan = await page.evaluate(() => window.__bake.plan());

    console.log(`tiles to bake: ${Object.entries(plan.tiles).map(([z, list]) => `${z}: ${list.length}`).join(", ")}`);
    const written = {};
    const painted = {};
    const sharpened = {};
    const correctedTiles = {};
    for (const [z, list] of Object.entries(plan.tiles)) {
        for (const key of list) {
            const [x, y] = key.split("/").map(Number);
            const result = await page.evaluate((z, x, y) => window.__bake.tile(z, x, y), Number(z), x, y);
            if (!result) continue;
            const data = result.data;
            if (result.streets) (painted[z] ||= []).push(key);
            if (result.sharpened) (sharpened[z] ||= []).push(key);
            if (result.corrected) (correctedTiles[z] ||= []).push(key);
            const file = path.join(outDir, z, String(x), `${y}.jpg`);
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(file, await graded(Buffer.from(data, "base64")));
            (written[z] ||= []).push(key);
        }
        await page.evaluate((z) => window.__bake.forget(z), Number(z));
        console.log(`zoom ${z}: ${written[z]?.length || 0} tiles (${painted[z]?.length || 0} with streets painted, ${sharpened[z]?.length || 0} sharpened, ${correctedTiles[z]?.length || 0} corrected)`);
    }

    const zooms = {};
    for (const [z, keys] of Object.entries(written)) {
        const xy = keys.map((key) => key.split("/").map(Number));
        zooms[z] = {
            minX: Math.min(...xy.map((k) => k[0])), maxX: Math.max(...xy.map((k) => k[0])),
            minY: Math.min(...xy.map((k) => k[1])), maxY: Math.max(...xy.map((k) => k[1])),
        };
    }
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, "index.json"), JSON.stringify({
        note: `Edited copies of ${source}: raised bridge decks erased, the photo corrected where imagery-corrections.json says, the estate sharpened (zoom 20 enlarged from 19) and, with --streets, the 3D streets painted on (scripts/imagery/bake-edited-tiles.mjs). Same licence as the source tiles.`,
        edited: true,
        source,
        attribution: plan.attribution,
        format: plan.format,
        createdAt: new Date().toISOString(),
        zooms,
        tiles: written,
        streetsPainted: painted,
        sharpened,
        corrected: correctedTiles,
        grade,
    }, null, 1));
    const total = Object.values(written).reduce((sum, keys) => sum + keys.length, 0);
    if (await isBaked(finalDir)) {
        if ((await isBaked(backupDir)) === false) throw new Error(`${backupDir} exists and is not a baked folder`);
        await fs.rm(backupDir, { recursive: true, force: true });
        await fs.rename(finalDir, backupDir);
    }
    await fs.rename(outDir, finalDir);
    console.log(`done: ${total} edited tiles in ${finalDir}${(await isBaked(backupDir)) ? ` (the earlier bake is in ${backupDir})` : ""}`);
} finally {
    await browser.close();
}
