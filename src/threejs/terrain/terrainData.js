// Terrain height data: loads the tiles written by the backend's scripts/terrain/build-terrain.mjs
// and answers height queries. Other code (placement, player, snapping) should read the ground
// through getTerrainHeightAt rather than raycasting the meshes.
import seriKembangan from "./seriKembangan.json";
import tradestarKenya from "./tradestarKenya.json";
import geoWarp153L2 from "./geoWarp153L2.json";

/** Resolves a scene's `terrain.manifest` (relative to the backend's /files) to a URL. */
export function resolveTerrainUrl(manifestPath) {
    if (/^https?:\/\//i.test(manifestPath)) return manifestPath;
    const apiBase = String(import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");
    return `${apiBase}/files/${String(manifestPath).replace(/^\/+/, "")}`;
}

/** Whether a project opens on a real-world map (its terrain is loaded): 33 (MY Map), 126 and 153_L2. */
export function projectHasMapTerrain(projectId, sceneData) {
    const id = String(projectId ?? "").trim().toUpperCase();
    const level = /_L\d+$/.test(id) ? id : `${id}_L0`;
    return ["33_L0", "126_L0", "153_L2"].includes(level) || Boolean(sceneData?.terrain);
}

export async function loadProjectTerrainConfig(projectId, legacyTerrain, { signal } = {}) {
    const level = String(projectId).trim().toUpperCase();
    if (level === "33_L0") return legacyTerrain ?? seriKembangan;
    // 126: TradeStar Kenya (the building on the real terrain at its location, ground floor -4.6 m).
    if (level === "126_L0") return legacyTerrain ?? tradestarKenya;
    if (level !== "153_L2") return legacyTerrain;
    try {
        const response = await fetch(resolveTerrainUrl("terrain/153_L2/terrain.json"), { signal, cache: "no-cache" });
        if (response.status === 404) return legacyTerrain;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const config = await response.json();
        // True coordinates (GPS, Google) for each point of the map: fitted to Google's roads along
        // every street (geoWarp153L2.json), see createWorldFrame.
        // Imagery from our own backend where it has it (TEST), in order of priority: an OpenAerialMap
        // drone photo drawn over everything (scripts/imagery/geotiff-to-tiles.mjs), our edited copies
        // with the flyover decks erased (scripts/imagery/bake-edited-tiles.mjs) and the Esri satellite
        // sample (scripts/imagery/download-esri-sample.mjs); online imagery elsewhere and on servers
        // without them.
        const imagery = config.imagery
            ? { ...config.imagery, local: config.imagery.local ?? ["imagery/oam-federal-highway", "terrain/153_L2/imagery-edited", "terrain/153_L2/imagery-graded", "terrain/153_L2/imagery"] }
            : config.imagery;
        // TEMPORARY: the 3D street surfaces are off, to check the roads in the (edited) photo
        // tiles on their own (remove streetMeshes: false to show them again).
        return { ...config, imagery, options: { ...(config.options || {}), geoWarp: geoWarp153L2, streetMeshes: false } };
    } catch (error) {
        if (error.name === "AbortError") throw error;
        console.warn("[terrain] Could not load 153_L2 terrain configuration", error);
        return legacyTerrain;
    }
}

export async function loadTerrain(manifestUrl, { signal, onProgress } = {}) {
    const manifestResponse = await fetch(manifestUrl, { signal, cache: "no-cache" });
    if (!manifestResponse.ok) throw new Error(`Terrain manifest ${manifestUrl}: HTTP ${manifestResponse.status}`);
    const manifest = await manifestResponse.json();
    const baseUrl = new URL(".", new URL(manifestUrl, window.location.href));

    let loaded = 0;
    const tiles = await Promise.all(manifest.tiles.map(async (tile) => {
        const response = await fetch(new URL(tile.file, baseUrl), { signal, cache: "no-cache" });
        if (!response.ok) throw new Error(`Terrain tile ${tile.file}: HTTP ${response.status}`);
        const quantised = new Uint16Array(await response.arrayBuffer());
        const range = tile.max - tile.min;
        const heights = new Float32Array(quantised.length);
        for (let i = 0; i < quantised.length; i++) heights[i] = tile.min + (quantised[i] / 65535) * range;
        onProgress?.(++loaded / manifest.tiles.length);
        return { ...tile, heights };
    }));

    return createTerrain(manifest, tiles);
}

export function createTerrain(manifest, tiles) {
    const { samples, tileSize, tilesX, tilesZ, origin } = manifest;
    const cells = samples - 1;
    const step = tileSize / cells;
    const width = tilesX * cells + 1;
    const height = tilesZ * cells + 1;
    const tileByKey = new Map(tiles.map((tile) => [`${tile.column}_${tile.row}`, tile]));

    /** Height at a global grid sample (clamped to the grid). */
    const sample = (column, row) => {
        const c = Math.min(width - 1, Math.max(0, column));
        const r = Math.min(height - 1, Math.max(0, row));
        const tileColumn = Math.min(tilesX - 1, Math.floor(c / cells));
        const tileRow = Math.min(tilesZ - 1, Math.floor(r / cells));
        const tile = tileByKey.get(`${tileColumn}_${tileRow}`);
        if (!tile) return 0;
        return tile.heights[(r - tileRow * cells) * samples + (c - tileColumn * cells)];
    };

    /** Ground height (scene y) at scene x/z, bilinear between samples. */
    const heightAt = (x, z) => {
        const fx = (x - origin.x) / step;
        const fz = (z - origin.z) / step;
        const c = Math.floor(fx);
        const r = Math.floor(fz);
        const tx = fx - c;
        const tz = fz - r;
        const top = sample(c, r) * (1 - tx) + sample(c + 1, r) * tx;
        const bottom = sample(c, r + 1) * (1 - tx) + sample(c + 1, r + 1) * tx;
        return top * (1 - tz) + bottom * tz;
    };

    const contains = (x, z) =>
        x >= origin.x && z >= origin.z && x <= origin.x + tilesX * tileSize && z <= origin.z + tilesZ * tileSize;

    return { manifest, tiles, step, width, height, sample, heightAt, contains };
}

let activeTerrain = null;

/** Store selector: does the loaded scene JSON of `projectId` define terrain? useGame((s) => sceneHasTerrain(s, id)) */
export function sceneHasTerrain(state, projectId) {
    const key = (value) => String(value ?? "").trim().toUpperCase();
    const scene = key(state?.projectSceneKey);
    const project = key(projectId);
    // A project opened by its number (e.g. 125) loads its level scene (125_L0).
    return Boolean(state?.projectSceneData?.terrain) && (scene === project || scene === `${project}_L0`);
}

export function setActiveTerrain(terrain) {
    activeTerrain = terrain;
}

export function clearActiveTerrain(terrain) {
    if (!terrain || activeTerrain === terrain) activeTerrain = null;
}

export function getActiveTerrain() {
    return activeTerrain;
}

/** Ground height at scene x/z, or null when no terrain is loaded or the point is off the map. */
export function getTerrainHeightAt(x, z) {
    if (!activeTerrain || !activeTerrain.contains(x, z)) return null;
    return activeTerrain.heightAt(x, z);
}
