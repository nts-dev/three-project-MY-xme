// Measures the tarmac colour of the photo's road beyond each bridge end (our graded satellite tiles)
// and stores it in terrain/<project>/bridges.json as "asphalt" (a backup is written first), so the
// 3D deck (src/threejs/terrain/world/bridgeMeshes.js) has the colour of the road it runs into.
//
// cd scripts/imagery && npm install
// node measure-bridge-asphalt.mjs --files E:/three-project-ws/files [--project 153_L2]
//     [--tiles terrain/153_L2/imagery-graded] [--zoom 18]
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};
const filesDir = option("files");
const project = option("project", "153_L2");
const tilesDir = path.join(filesDir || "", option("tiles", `terrain/${project}/imagery-graded`));
const Z = Number(option("zoom", 18));
if (!filesDir) {
    console.error("usage: node measure-bridge-asphalt.mjs --files <backend files folder> [--project 153_L2]");
    process.exit(1);
}
const dir = path.join(filesDir, "terrain", project);
const terrain = JSON.parse(await fs.readFile(path.join(dir, "terrain.json"), "utf8"));
const bridgesFile = path.join(dir, "bridges.json");
const data = JSON.parse(await fs.readFile(bridgesFile, "utf8"));

// Scene metres (x east, z south of the anchor) to Web Mercator.
const DEG = Math.PI / 180;
const sn = Math.sin(terrain.anchor.lat * DEG);
const origin = { u: (terrain.anchor.lon + 180) / 360, v: 0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI) };
const metresPerUnit = 40075016.686 * Math.cos(terrain.anchor.lat * DEG);
const N = 2 ** Z;
const tiles = new Map();
const tile = async (x, y) => {
    const key = `${x}/${y}`;
    if (!tiles.has(key)) tiles.set(key, await sharp(path.join(tilesDir, String(Z), String(x), `${y}.jpg`)).raw().toBuffer().catch(() => null));
    return tiles.get(key);
};
const pixel = async (x, z) => {
    const u = (origin.u + x / metresPerUnit) * N;
    const v = (origin.v + z / metresPerUnit) * N;
    const tx = Math.floor(u);
    const ty = Math.floor(v);
    const d = await tile(tx, ty);
    if (!d) return null;
    const i = (Math.floor((v - ty) * 256) * 256 + Math.floor((u - tx) * 256)) * 3;
    return [d[i], d[i + 1], d[i + 2]];
};
const hex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

let measured = 0;
for (const bridge of data.bridges) {
    const p = bridge.points;
    const samples = [];
    // 3-35 m beyond each end, across the carriageway (2 m in from its edges): plain tarmac only (no
    // lines, cars or verges).
    for (const [end, dir] of [[0, 1], [p.length - 1, -1]]) {
        const a = p[end];
        const b = p[end + dir];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const u = [(a[0] - b[0]) / L, (a[1] - b[1]) / L];
        const n = [-u[1], u[0]];
        for (let s = 3; s < 35; s += 1) {
            for (let k = -(bridge.width / 2 - 2); k <= bridge.width / 2 - 2; k += 0.6) {
                const c = await pixel(a[0] + u[0] * s + n[0] * k, a[1] + u[1] * s + n[1] * k);
                if (!c) continue;
                const lum = (c[0] + c[1] + c[2]) / 3;
                if (lum > 40 && lum < 140 && Math.max(...c) - Math.min(...c) < 28) samples.push(c);
            }
        }
    }
    if (samples.length < 50) continue;
    const median = [0, 1, 2].map((ch) => samples.map((c) => c[ch]).sort((x, y) => x - y)[samples.length >> 1]);
    bridge.asphalt = hex(median);
    measured++;
    console.log(`${bridge.id} ${bridge.highway}: ${bridge.asphalt} (${samples.length} samples)`);
}
await fs.copyFile(bridgesFile, path.join(dir, `bridges.backup-${new Date().toISOString().slice(0, 10)}.json`));
await fs.writeFile(bridgesFile, JSON.stringify(data));
console.log(`${measured} of ${data.bridges.length} bridges measured`);
