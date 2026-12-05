import { loadGoogleMaps } from "../../../components/project-map/ProjectGoogleWebGLMap";

// Ground heights from the Google Elevation API for a scene area (scene JSON `terrain.elevation`):
//   { provider: "google", bounds: { minX, maxX, minZ, maxZ }, spacing: 10, blend: 80,
//     pads: [{ c: [x, z], a: angleDeg, s: [along, depth], h, blend? } or { p: [[x, z], ...], h, blend? }],
//     roads: [{ w: width, p: [[x, z], ...], h?: [y, ...] }],
//     platform: { p: [[x, z], ...], h, blend }, platforms: [{ p, h, blend }, ...] }
// Bounds are scene metres (x east, z south). Heights are sampled on a `spacing` grid, fetched when the
// scene loads and kept in memory only (Google's terms do not allow storing them). Inside the bounds they
// replace the worldwide/region elevation, blending back to it over `blend` metres at the edge.
// Pads: level ground under each building (rectangle centred at c, turned by a like the asset's Angle,
// size along x depth), at scene height h; the ground eases back to Google's over PAD_BLEND metres.

export const GOOGLE_ELEVATION_ATTRIBUTION = "Elevation © Google";

const MAX_PER_REQUEST = 512;
const CONCURRENCY = 4;
const TIMEOUT_MS = 20000;
const PAD_MARGIN = 1.5; // metres of level ground beyond each pad edge
const PAD_BLEND = 8; // metres to ease from the pad level back to the natural ground

const ROAD_STEP = 4; // metres between smoothed height samples along a road
const ROAD_SMOOTH = 6; // samples each side in the moving average (±24 m)
const ROAD_BLEND = 12; // metres to ease from the road level back to the natural ground

const smoothstep =(t) => t * t * (3 - 2 * t);
const cache = new Map(); // config key -> Promise<Float32Array> (this page session only)

// The Elevation web service does not answer browser (CORS) requests; in the browser it is used
// through the Maps JavaScript API's ElevationService (same key, billed as Elevation API requests).
async function fetchHeights(points, signal) {
    const maps = await Promise.race([
        loadGoogleMaps(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Google Maps JavaScript API did not load")), TIMEOUT_MS)),
    ]);
    const { ElevationService } = maps.importLibrary ? await maps.importLibrary("elevation") : maps;
    const service = new ElevationService();
    const heights = new Float32Array(points.length);
    const chunks = [];
    for (let i = 0; i < points.length; i += MAX_PER_REQUEST) chunks.push(i);
    let next = 0;
    const worker = async () => {
        while (next < chunks.length) {
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            const start = chunks[next++];
            const locations = points.slice(start, start + MAX_PER_REQUEST).map(({ lat, lon }) => ({ lat, lng: lon }));
            let results = null;
            for (let attempt = 0; !results; attempt++) {
                try {
                    ({ results } = await service.getElevationForLocations({ locations }));
                } catch (error) {
                    // Short bursts can hit the per-second limit: wait and retry a few times.
                    if (attempt >= 3 || !/OVER_QUERY_LIMIT|UNKNOWN_ERROR/.test(String(error?.code || error?.message))) throw error;
                    await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
                }
            }
            if (results.length !== locations.length || results.some((result) => !Number.isFinite(result?.elevation))) {
                throw new Error("Google elevation returned incomplete height samples");
            }
            results.forEach((result, k) => { heights[start + k] = result.elevation; });
        }
    };
    // A key the Maps JavaScript API rejects (e.g. ApiTargetBlockedMapError) never answers: give up
    // after TIMEOUT_MS so the scene starts with the built-in elevation instead of waiting forever.
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Google elevation timed out (is the Maps JavaScript API allowed for the key?)")), TIMEOUT_MS);
    });
    try {
        await Promise.race([Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker)), timeout]);
    } finally {
        clearTimeout(timer);
    }
    return heights;
}

function preparePads(pads = []) {
    return pads.map(({ c, a, s, h, p, blend = PAD_BLEND }) => {
        if (p?.length >= 3) {
            const xs = p.map(([x]) => x);
            const zs = p.map(([, z]) => z);
            return {
                p, h, blend,
                minX: Math.min(...xs) - blend, maxX: Math.max(...xs) + blend,
                minZ: Math.min(...zs) - blend, maxZ: Math.max(...zs) + blend,
            };
        }
        const t = (a * Math.PI) / 180;
        const halfAlong = s[0] / 2 + PAD_MARGIN;
        const halfDepth = s[1] / 2 + PAD_MARGIN;
        const reach = Math.hypot(halfAlong, halfDepth) + blend;
        // Along-row axis [cos t, -sin t], depth axis [sin t, cos t] (scene x/z).
        return {
            x: c[0], z: c[1], cos: Math.cos(t), sin: Math.sin(t), halfAlong, halfDepth, h, blend,
            minX: c[0] - reach, maxX: c[0] + reach, minZ: c[1] - reach, maxZ: c[1] + reach,
        };
    });
}

function polygonDistance(poly, x, z) {
    let inside = false;
    let nearest = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, zi] = poly[i];
        const [xj, zj] = poly[j];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
        const dx = xj - xi;
        const dz = zj - zi;
        const t = Math.max(0, Math.min(1, ((x - xi) * dx + (z - zi) * dz) / (dx * dx + dz * dz || 1)));
        nearest = Math.min(nearest, Math.hypot(x - xi - t * dx, z - zi - t * dz));
    }
    return inside ? 0 : nearest;
}

/** A platform's height grid -> height(x, z), bilinear, clamped to the grid; null without a valid grid. */
function gridSurface(grid) {
    if (!grid || !(grid.step > 0) || !(grid.nx > 1) || !(grid.nz > 1) || grid.h?.length !== grid.nx * grid.nz) return null;
    const { x0, z0, step, nx, nz, h } = grid;
    return (x, z) => {
        const fx = Math.min(nx - 1, Math.max(0, (x - x0) / step));
        const fz = Math.min(nz - 1, Math.max(0, (z - z0) / step));
        const c = Math.min(nx - 2, Math.floor(fx));
        const r = Math.min(nz - 2, Math.floor(fz));
        const tx = fx - c;
        const tz = fz - r;
        const k = r * nx + c;
        return (h[k] * (1 - tx) + h[k + 1] * tx) * (1 - tz) + (h[k + nx] * (1 - tx) + h[k + nx + 1] * tx) * tz;
    };
}

const featherWeight =(distance, blend) => distance <= 0 ? 1 : distance >= blend ? 0 : 1 - smoothstep(distance / blend);

/** Road polylines -> short segments carrying smoothed centreline heights (metres above sea level). */
function prepareRoads(roads = [], natural, anchorElevation = 0) {
    const segments = [];
    for (const road of roads) {
        if (road.p.length < 2) continue;
        // Heights at the given points: the road's own (`h`, scene y: estate streets get the level of
        // the lots beside them) or else Google's.
        const given = road.p.map((_, i) => (Number.isFinite(road.h?.[i]) ? road.h[i] + anchorElevation : null));
        const fixedGrade = given.every((value) => value !== null);
        // Resample the centreline every ROAD_STEP metres.
        const pts = [];
        let h = [];
        for (let i = 0; i < road.p.length - 1; i++) {
            const [ax, az] = road.p[i];
            const [bx, bz] = road.p[i + 1];
            const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / ROAD_STEP));
            for (let k = 0; k < n; k++) {
                const x = ax + ((bx - ax) * k) / n;
                const z = az + ((bz - az) * k) / n;
                const start = given[i];
                const end = given[i + 1];
                pts.push([x, z]);
                if (start !== null && end !== null) h.push(start + ((end - start) * k) / n);
                else h.push((k === 0 ? start : null) ?? natural(x, z));
            }
        }
        pts.push(road.p[road.p.length - 1]);
        h.push(given.at(-1) ?? natural(...road.p.at(-1)));
        // Moving average of the heights along the road (±ROAD_SMOOTH samples, a few passes).
        for (let pass = 0; pass < 3; pass++) {
            h = h.map((value, i) => {
                if (value === null) return null;
                let sum = 0;
                let count = 0;
                for (let j = Math.max(0, i - ROAD_SMOOTH); j <= Math.min(h.length - 1, i + ROAD_SMOOTH); j++) {
                    if (h[j] === null) continue;
                    sum += h[j];
                    count++;
                }
                return sum / count;
            });
        }
        const half = road.w / 2;
        const blend = Number.isFinite(road.blend) && road.blend > 0 ? road.blend : ROAD_BLEND;
        const reach = half + blend;
        for (let i = 0; i < pts.length - 1; i++) {
            if (h[i] === null || h[i + 1] === null) continue;
            const [ax, az] = pts[i];
            const [bx, bz] = pts[i + 1];
            const dx = bx - ax;
            const dz = bz - az;
            segments.push({
                ax, az, dx, dz, lengthSq: dx * dx + dz * dz || 1, ha: h[i], hb: h[i + 1], half, blend, fixedGrade,
                minX: Math.min(ax, bx) - reach, maxX: Math.max(ax, bx) + reach,
                minZ: Math.min(az, bz) - reach, maxZ: Math.max(az, bz) + reach,
            });
        }
    }
    return segments;
}

const SEAM_STEP = 20; // metres between offset samples along the edge of the Google area
const SEAM_SMOOTH = 4; // samples each side in the moving average along the edge (±80 m)
const SEAM_FADE = 400; // metres outside the Google area over which the offset fades out
const FILL_EDGE_STEP = 10; // metres between ground samples along the edge of a filled platform
const FILL_STEP = 16; // metres between the heights of a filled platform's grid
const GROUND_ROAD_STEP = 10; // metres between ground samples along a road levelled from the ground

/**
 * The seam between Google's heights and the base elevation (region / AWS): the two differ by several
 * metres on average (the base is lower), which made a step or slope along the whole edge of the Google
 * area. Measures that difference along the edge (median over a strip just inside it, smoothed along
 * the edge) and returns seamAt(x, z) -> metres to add to the base: the measured offset inside and at
 * the edge, fading out over SEAM_FADE metres outside it. Null without samples.
 */
function measureSeam(bounds, blend, natural, baseAt) {
    const { minX, maxX, minZ, maxZ } = bounds;
    const width = maxX - minX;
    const depth = maxZ - minZ;
    const perimeter = 2 * (width + depth);
    // Boundary point and inward normal at perimeter position s (clockwise from the north-west corner).
    const pointAt = (s) => {
        if (s < width) return [minX + s, minZ, 0, 1];
        if (s < width + depth) return [maxX, minZ + (s - width), -1, 0];
        if (s < 2 * width + depth) return [maxX - (s - width - depth), maxZ, 0, -1];
        return [minX, maxZ - (s - 2 * width - depth), 1, 0];
    };
    const count = Math.ceil(perimeter / SEAM_STEP);
    let offsets = [];
    for (let i = 0; i < count; i++) {
        const [bx, bz, nx, nz] = pointAt(i * SEAM_STEP);
        const diffs = [];
        for (let d = 10; d <= blend + 40; d += 10) {
            for (let t = -40; t <= 40; t += 20) {
                const x = bx + nx * d - nz * t;
                const z = bz + nz * d + nx * t;
                const base = baseAt(x, z);
                const google = natural(x, z);
                if (Number.isFinite(base) && Number.isFinite(google)) diffs.push(google - base);
            }
        }
        diffs.sort((a, b) => a - b);
        offsets.push(diffs.length ? diffs[diffs.length >> 1] : null);
    }
    if (offsets.every((value) => value === null)) return null;
    const known = offsets.filter((value) => value !== null);
    const mean = known.reduce((sum, value) => sum + value, 0) / known.length;
    offsets = offsets.map((value) => value ?? mean);
    for (let pass = 0; pass < 2; pass++) {
        offsets = offsets.map((_, i) => {
            let sum = 0;
            for (let k = -SEAM_SMOOTH; k <= SEAM_SMOOTH; k++) sum += offsets[(i + k + count) % count];
            return sum / (2 * SEAM_SMOOTH + 1);
        });
    }
    const offsetAt = (s) => {
        const f = (((s / SEAM_STEP) % count) + count) % count;
        const i = Math.floor(f);
        const t = f - i;
        return offsets[i] * (1 - t) + offsets[(i + 1) % count] * t;
    };
    // Perimeter position of the boundary point (on the box edge) nearest to x, z.
    const positionOf = (bx, bz) => {
        if (bz === minZ) return bx - minX;
        if (bx === maxX) return width + (bz - minZ);
        if (bz === maxZ) return width + depth + (maxX - bx);
        return 2 * width + depth + (maxZ - bz);
    };
    const seamAt = (x, z) => {
        const cx = Math.min(maxX, Math.max(minX, x));
        const cz = Math.min(maxZ, Math.max(minZ, z));
        if (cx !== x || cz !== z) {
            const outside = Math.hypot(x - cx, z - cz);
            if (outside >= SEAM_FADE) return 0;
            return offsetAt(positionOf(cx, cz)) * (1 - smoothstep(outside / SEAM_FADE));
        }
        const toEdge = Math.min(x - minX, maxX - x, z - minZ, maxZ - z);
        if (toEdge === z - minZ) return offsetAt(positionOf(x, minZ));
        if (toEdge === maxX - x) return offsetAt(positionOf(maxX, z));
        if (toEdge === maxZ - z) return offsetAt(positionOf(x, maxZ));
        return offsetAt(positionOf(minX, z));
    };
    return { seamAt, mean, min: Math.min(...known), max: Math.max(...known) };
}

/**
 * Loads the heights; resolves to { heightAt(x, z, baseElevation) -> metres above sea level, bounds }
 * or null when the config does not ask for Google elevation. When the API fails, the pads still
 * apply over the base elevation (`google: false`). With baseAt(x, z) (the base elevation at a scene
 * point, metres above sea level, or null), the seam at the edge of the Google area is evened out.
 */
export async function loadGoogleElevation(config, frame, anchorElevation, { signal, baseAt } = {}) {
    if (config?.provider !== "google" || !config.bounds) return null;
    const { minX, maxX, minZ, maxZ } = config.bounds;
    const spacing = config.spacing ?? 10;
    const nx = Math.ceil((maxX - minX) / spacing) + 1;
    const nz = Math.ceil((maxZ - minZ) / spacing) + 1;

    const cacheKey = JSON.stringify([frame.sceneToGeo(0, 0), config.bounds, spacing]);
    if (!cache.has(cacheKey)) {
        const points = [];
        for (let r = 0; r < nz; r++) {
            for (let c = 0; c < nx; c++) points.push(frame.sceneToGeo(minX + c * spacing, minZ + r * spacing));
        }
        const request = fetchHeights(points, signal);
        cache.set(cacheKey, request);
        request.catch(() => cache.delete(cacheKey));
    }
    let grid = null;
    try {
        grid = await cache.get(cacheKey);
    } catch (error) {
        if (error.name === "AbortError") throw error;
        // Buildings stand at their pad levels, so keep the pads on the built-in ground.
        console.warn("[terrain] Google elevation unavailable; building pads on the built-in elevation", error);
    }
    return createLocalElevation(config, anchorElevation, grid, { baseAt });
}

/** Combines the sampled elevation grid with the scene's graded surfaces. */
export function createLocalElevation(config, anchorElevation, grid = null, { baseAt = null } = {}) {
    const { minX, maxX, minZ, maxZ } = config.bounds;
    const spacing = config.spacing ?? 10;
    const blend = config.blend ?? 80;
    const nx = Math.ceil((maxX - minX) / spacing) + 1;
    const nz = Math.ceil((maxZ - minZ) / spacing) + 1;
    const influence = { minX, maxX, minZ, maxZ };
    const include = (minX, maxX, minZ, maxZ) => {
        influence.minX = Math.min(influence.minX, minX);
        influence.maxX = Math.max(influence.maxX, maxX);
        influence.minZ = Math.min(influence.minZ, minZ);
        influence.maxZ = Math.max(influence.maxZ, maxZ);
    };
    // Pads bucketed on a coarse grid, so each height query only checks the few pads nearby.
    const BUCKET = 50;
    const buckets = new Map();
    for (const pad of preparePads(config.pads)) {
        include(pad.minX, pad.maxX, pad.minZ, pad.maxZ);
        for (let bx = Math.floor(pad.minX / BUCKET); bx <= Math.floor(pad.maxX / BUCKET); bx++) {
            for (let bz = Math.floor(pad.minZ / BUCKET); bz <= Math.floor(pad.maxZ / BUCKET); bz++) {
                const k = `${bx},${bz}`;
                if (!buckets.has(k)) buckets.set(k, []);
                buckets.get(k).push(pad);
            }
        }
    }
    const NO_PADS = [];

    const natural = (x, z) => {
        if (!grid || x < minX || x > maxX || z < minZ || z > maxZ) return null;
        const fx = (x - minX) / spacing;
        const fz = (z - minZ) / spacing;
        const c = Math.min(nx - 2, Math.floor(fx));
        const r = Math.min(nz - 2, Math.floor(fz));
        const tx = fx - c;
        const tz = fz - r;
        const g = (cc, rr) => grid[rr * nx + cc];
        return (g(c, r) * (1 - tx) + g(c + 1, r) * tx) * (1 - tz) + (g(c, r + 1) * (1 - tx) + g(c + 1, r + 1) * tx) * tz;
    };

    const seam = grid && baseAt && config.seam !== false ? measureSeam(config.bounds, blend, natural, baseAt) : null;
    if (seam) {
        include(minX - SEAM_FADE, maxX + SEAM_FADE, minZ - SEAM_FADE, maxZ + SEAM_FADE);
        console.info(`[terrain] Google / base elevation seam: offset ${seam.mean.toFixed(1)} m on average (${seam.min.toFixed(1)} to ${seam.max.toFixed(1)} m), blended out over ${SEAM_FADE} m`);
    }

    // Main roads: Google's surface model has bumps on them (vehicles, medians, trees beside them), so
    // each road gets the Google heights smoothed along its centreline and is level across its width.
    // Level platform (config.platform: { p: polygon, h: scene y, blend }): the estate is graded flat;
    // the ground eases back to the natural heights over `blend` metres outside it.
    // More level areas can be given as config.platforms (same shape); later ones go on top.
    // Instead of one level h, a platform may carry a height grid (developed land around the map: its
    // ground smoothed to the street levels, without the bumps of buildings and trees in the elevation
    // data): grid { x0, z0, step, nx, nz, h: [row-major, nx per row] }, scene metres.
    const platforms = [config.platform, ...(config.platforms || [])].filter((p) => p?.p?.length >= 3).map((platform) => {
        const reach = platform.blend ?? 60;
        const xs = platform.p.map(([x]) => x);
        const zs = platform.p.map(([, z]) => z);
        const box = { minX: Math.min(...xs) - reach, maxX: Math.max(...xs) + reach, minZ: Math.min(...zs) - reach, maxZ: Math.max(...zs) + reach };
        include(box.minX, box.maxX, box.minZ, box.maxZ);
        // fill "edges": the ground inside is filled in from the ground around its edge when the map loads
        // (a hill the elevation data shows where the land is level): levelAt is set further below.
        if (platform.fill === "edges") return { ...platform, ...box, reach, levelAt: null };
        const surface = gridSurface(platform.grid);
        // datum "base": heights taken from the base elevation (built from the region), so they move
        // with the seam offset like the ground around them; otherwise scene heights set by hand.
        const onBase = platform.datum === "base";
        const level = surface || (() => platform.h);
        return { ...platform, ...box, reach, levelAt: (x, z) => level(x, z) + (onBase && seam ? seam.seamAt(x, z) : 0) };
    });

    const roadBuckets = new Map();
    const addRoadSegments = (segments) => {
        for (const segment of segments) {
            if (segment.fixedGrade) include(segment.minX, segment.maxX, segment.minZ, segment.maxZ);
            for (let bx = Math.floor(segment.minX / BUCKET); bx <= Math.floor(segment.maxX / BUCKET); bx++) {
                for (let bz = Math.floor(segment.minZ / BUCKET); bz <= Math.floor(segment.maxZ / BUCKET); bz++) {
                    const k = `${bx},${bz}`;
                    if (!roadBuckets.has(k)) roadBuckets.set(k, []);
                    roadBuckets.get(k).push(segment);
                }
            }
        }
    };
    // Roads with h: "ground" are levelled from the finished ground further below.
    addRoadSegments(prepareRoads((config.roads || []).filter((road) => road.h !== "ground"), natural, anchorElevation));

    /** Ground in metres above sea level, with site grading independent of the sampled grid edge. */
    const heightAt = (x, z, base) => {
        if (x < influence.minX || x > influence.maxX || z < influence.minZ || z > influence.maxZ) return base;
        const edge = Math.min(x - minX, maxX - x, z - minZ, maxZ - z);
        const gridWeight = grid && edge > 0 ? (blend > 0 ? smoothstep(Math.min(1, edge / blend)) : 1) : 0;
        let ground = seam ? base + seam.seamAt(x, z) : base;
        if (gridWeight > 0) ground += (natural(x, z) - ground) * gridWeight;
        for (const platform of platforms) {
            if (!platform.levelAt || x < platform.minX || x > platform.maxX || z < platform.minZ || z > platform.maxZ) continue;
            const w = featherWeight(polygonDistance(platform.p, x, z), platform.reach);
            if (w > 0) ground = ground * (1 - w) + (platform.levelAt(x, z) + anchorElevation) * w;
        }
        // Where roads meet (ramps, merges, the median between carriageways) their levels are mixed,
        // weighted towards the nearest road: picking a single road made saw-tooth ridges.
        let roadWeight = 0;
        let mixWeight = 0;
        let mixHeight = 0;
        for (const s of roadBuckets.get(`${Math.floor(x / BUCKET)},${Math.floor(z / BUCKET)}`) ?? NO_PADS) {
            if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
            const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.lengthSq));
            const distance = Math.hypot(x - (s.ax + t * s.dx), z - (s.az + t * s.dz)) - s.half;
            if (distance >= s.blend) continue;
            const weight = featherWeight(distance, s.blend) * (s.fixedGrade ? 1 : gridWeight);
            const w4 = weight ** 4;
            mixWeight += w4;
            mixHeight += w4 * (s.ha + (s.hb - s.ha) * t);
            if (weight > roadWeight) roadWeight = weight;
        }
        if (roadWeight > 0) ground = ground * (1 - roadWeight) + (mixHeight / mixWeight) * roadWeight;
        // Strongest pad wins (pads only touch at their edges).
        let padWeight = 0;
        let padHeight = 0;
        for (const pad of buckets.get(`${Math.floor(x / BUCKET)},${Math.floor(z / BUCKET)}`) ?? NO_PADS) {
            if (x < pad.minX || x > pad.maxX || z < pad.minZ || z > pad.maxZ) continue;
            let outside;
            if (pad.p) outside = polygonDistance(pad.p, x, z);
            else {
                const dx = x - pad.x;
                const dz = z - pad.z;
                const along = Math.abs(dx * pad.cos - dz * pad.sin) - pad.halfAlong;
                const depth = Math.abs(dx * pad.sin + dz * pad.cos) - pad.halfDepth;
                outside = Math.hypot(Math.max(0, along), Math.max(0, depth));
            }
            const weight = featherWeight(outside, pad.blend);
            if (weight > padWeight) {
                padWeight = weight;
                padHeight = pad.h + anchorElevation;
            }
        }
        if (padWeight > 0) ground = ground * (1 - padWeight) + padHeight * padWeight;
        return ground;
    };

    // Filled platforms: the ground along the edge (everything above applied: Google, the seam, roads,
    // other platforms), interpolated inwards (inverse distance squared) on a FILL_STEP grid. Computed
    // in memory on every load (nothing derived from Google's heights is stored). Needs baseAt.
    for (const platform of platforms) {
        if (platform.fill !== "edges") continue;
        if (!baseAt) {
            platform.levelAt = null;
            continue;
        }
        const ring = [];
        const points = platform.p;
        for (let i = 0; i < points.length; i++) {
            const [ax, az] = points[i];
            const [bx, bz] = points[(i + 1) % points.length];
            const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / FILL_EDGE_STEP));
            for (let k = 0; k < n; k++) {
                const x = ax + ((bx - ax) * k) / n;
                const z = az + ((bz - az) * k) / n;
                const base = baseAt(x, z);
                if (Number.isFinite(base)) ring.push([x, z, heightAt(x, z, base) - anchorElevation]);
            }
        }
        if (ring.length < 3) continue;
        // A little smoothing along the edge (a road crossing it is a short spike in the edge heights).
        const smoothed = ring.map((_, i) => {
            let sum = 0;
            for (let k = -2; k <= 2; k++) sum += ring[(i + k + ring.length) % ring.length][2];
            return sum / 5;
        });
        const x0 = platform.minX;
        const z0 = platform.minZ;
        const nx = Math.ceil((platform.maxX - x0) / FILL_STEP) + 1;
        const nz = Math.ceil((platform.maxZ - z0) / FILL_STEP) + 1;
        const h = new Float32Array(nx * nz);
        for (let r = 0; r < nz; r++) {
            for (let c = 0; c < nx; c++) {
                const x = x0 + c * FILL_STEP;
                const z = z0 + r * FILL_STEP;
                let weights = 0;
                let sum = 0;
                for (let i = 0; i < ring.length; i++) {
                    const w = 1 / (((ring[i][0] - x) ** 2 + (ring[i][1] - z) ** 2) || 1);
                    weights += w;
                    sum += w * smoothed[i];
                }
                h[r * nx + c] = sum / weights;
            }
        }
        platform.levelAt = gridSurface({ x0, z0, step: FILL_STEP, nx, nz, h });
    }

    // Roads levelled from the ground (h: "ground", e.g. a road along the edge of the Google area, where
    // one side followed Google's heights and the other the base elevation): the ground along the
    // centreline every GROUND_ROAD_STEP metres, smoothed over ±smooth metres, then level across the
    // road's width like the other roads. Computed in memory on every load.
    if (baseAt) {
        for (const road of (config.roads || []).filter((r) => r.h === "ground" && r.p?.length >= 2)) {
            const pts = [];
            for (let i = 0; i < road.p.length - 1; i++) {
                const [ax, az] = road.p[i];
                const [bx, bz] = road.p[i + 1];
                const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / GROUND_ROAD_STEP));
                for (let k = 0; k < n; k++) pts.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
            }
            pts.push(road.p[road.p.length - 1]);
            const raw = pts.map(([x, z]) => {
                const base = baseAt(x, z);
                return Number.isFinite(base) ? heightAt(x, z, base) - anchorElevation : null;
            });
            if (raw.some((value) => value === null)) continue;
            const reach = Math.max(1, Math.round((road.smooth ?? 60) / GROUND_ROAD_STEP));
            const h = raw.map((_, i) => {
                let sum = 0;
                let count = 0;
                for (let j = Math.max(0, i - reach); j <= Math.min(raw.length - 1, i + reach); j++) {
                    sum += raw[j];
                    count++;
                }
                return sum / count;
            });
            addRoadSegments(prepareRoads([{ ...road, p: pts, h }], natural, anchorElevation));
        }
    }

    return { heightAt, bounds: config.bounds, google: Boolean(grid) };
}

/**
 * Bridges built with a region sit on that region's (old) ground. With Google heights the roads they
 * join may be higher or lower, so each deck is shifted along its length (linearly between its ends)
 * until both ends meet the new ground; where the deck spans a road it keeps at least its old clearance
 * (up to MIN_CLEARANCE). The stored ground under each point (piers, shading) is updated too.
 * Returns new region objects; the ground itself is not changed.
 */
export function fitBridgesToGround(regions, localElevation, frame, anchorElevation, regionToScene) {
    const MIN_CLEARANCE = 5.5;
    return regions.map((region) => {
        if (!region.bridges?.length) return region;
        const toScene = regionToScene(region, frame, anchorElevation);
        const ref = region.referenceElevation;
        const bridges = region.bridges.map((bridge) => {
            const points = bridge.points;
            if (points.length < 2 || points[0][3] === undefined) return bridge;
            const ground = points.map(([x, z, , oldGround]) => {
                const p = toScene(x, z, 0);
                return localElevation.heightAt(p.x, p.z, oldGround + ref) - ref;
            });
            if (ground.every((height, i) => Math.abs(height - points[i][3]) < 0.001)) return bridge;
            const along = [0];
            for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
            const length = along[along.length - 1] || 1;
            const last = points.length - 1;
            const d0 = ground[0] - points[0][2];
            const d1 = ground[last] - points[last][2];
            let deck = points.map(([, , y, oldGround], i) => {
                let value = y + d0 + ((d1 - d0) * along[i]) / length;
                const clearance = y - oldGround;
                if (clearance > 2) value = Math.max(value, ground[i] + Math.min(clearance, MIN_CLEARANCE));
                return value;
            });
            const MAX_GRADE = 0.08;
            // Away from the roads it crosses, the deck climbs from its ends at most MAX_GRADE: the
            // old clearance kept everywhere left decks high near an end that the new ground brought
            // down (a 5 m drop over the last 20 m). Over a road crossing beneath, the clearance stays.
            const crossings = (bridge.ground || []).filter((road) => road.points?.length >= 2);
            const crossesAt = (x, z, hx, hz) => {
                const hl = Math.hypot(hx, hz) || 1;
                return crossings.some((road) => road.points.some((p, k) => {
                    if (!k) return false;
                    const [x1, z1] = road.points[k - 1];
                    const dx = p[0] - x1;
                    const dz = p[1] - z1;
                    const l = Math.hypot(dx, dz) || 1;
                    if (Math.abs((dx * hz - dz * hx) / (l * hl)) < 0.3) return false; // runs along the deck
                    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (l * l)));
                    return Math.hypot(x - x1 - t * dx, z - z1 - t * dz) <= road.half + 2;
                }));
            };
            const overRoad = points.map(([x, z], i) => {
                const prev = points[Math.max(0, i - 1)];
                const next = points[Math.min(last, i + 1)];
                return crossesAt(x, z, next[0] - prev[0], next[1] - prev[1]);
            });
            // (Only with the roads known: without them every point would count as off the roads.)
            for (let i = 1; Array.isArray(bridge.ground) && i < last; i++) {
                if (overRoad[i]) continue;
                const fromEnds = Math.min(deck[0] + MAX_GRADE * along[i], deck[last] + MAX_GRADE * (length - along[i]));
                deck[i] = Math.max(Math.min(deck[i], fromEnds), ground[i] + 0.1);
            }
            // The clearance lift above raises only the high points: from the ends the deck would step
            // up onto them (a ~1 m step near each end). Ramp up to them at most MAX_GRADE instead
            // (both directions; the end points stay on the ground).
            for (let i = last - 1; i >= 1; i--) deck[i] = Math.max(deck[i], deck[i + 1] - MAX_GRADE * (along[i + 1] - along[i]));
            for (let i = 1; i <= last - 1; i++) deck[i] = Math.max(deck[i], deck[i - 1] - MAX_GRADE * (along[i] - along[i - 1]));
            // Smooth the clamped deck a little, ends fixed on the ground.
            for (let pass = 0; pass < 2; pass++) {
                deck = deck.map((value, i) => (i === 0 || i === last ? value : (deck[i - 1] + value * 2 + deck[i + 1]) / 4));
            }
            // Where the deck runs close to the ground (the ends, coming down onto the road), the
            // ground between the ~8 m deck points can rise above the straight deck between them and
            // poke through it: there, extra points every NEAR_GROUND_STEP metres keep the deck
            // NEAR_GROUND_LIFT above the actual ground.
            const NEAR_GROUND = 1.5;
            const NEAR_GROUND_STEP = 2;
            const NEAR_GROUND_LIFT = 0.25;
            // Ground under the centre and both deck edges (a bank across the road is higher on one side).
            const half = (bridge.width ?? 8) / 2;
            const groundUnder = (px, pz, dirX, dirZ, base) => {
                const l = Math.hypot(dirX, dirZ) || 1;
                const ox = (-dirZ / l) * half;
                const oz = (dirX / l) * half;
                let high = -Infinity;
                for (const s of [0, 1, -1]) {
                    const p = toScene(px + ox * s, pz + oz * s, 0);
                    high = Math.max(high, localElevation.heightAt(p.x, p.z, base + ref) - ref);
                }
                return high;
            };
            const out = [];
            for (let i = 0; i < points.length; i++) {
                const [x, z] = points[i];
                const prev = points[Math.max(0, i - 1)];
                const next = points[Math.min(last, i + 1)];
                let d = deck[i];
                if (i > 0 && i < last && d - ground[i] <= NEAR_GROUND) d = Math.max(d, groundUnder(x, z, next[0] - prev[0], next[1] - prev[1], points[i][3]) + NEAR_GROUND_LIFT);
                out.push([x, z, d, ground[i]]);
                if (i === last) break;
                const [nx, nz] = points[i + 1];
                if (Math.min(deck[i] - ground[i], deck[i + 1] - ground[i + 1]) > NEAR_GROUND) continue;
                const steps = Math.floor(Math.hypot(nx - x, nz - z) / NEAR_GROUND_STEP);
                for (let k = 1; k < steps; k++) {
                    const t = k / steps;
                    const px = x + (nx - x) * t;
                    const pz = z + (nz - z) * t;
                    const p = toScene(px, pz, 0);
                    const g = localElevation.heightAt(p.x, p.z, points[i][3] + ref) - ref;
                    const high = groundUnder(px, pz, nx - x, nz - z, points[i][3]);
                    const dt = deck[i] + (deck[i + 1] - deck[i]) * t;
                    out.push([px, pz, Math.max(dt, high + NEAR_GROUND_LIFT), g]);
                }
            }
            // The same end grade over the final points (with the extra near-ground ones): nothing
            // added after the limit above may make a step up just inside an end.
            if (Array.isArray(bridge.ground) && out.length > 2) {
                const s = [0];
                for (let j = 1; j < out.length; j++) s.push(s[j - 1] + Math.hypot(out[j][0] - out[j - 1][0], out[j][1] - out[j - 1][1]));
                const total = s[s.length - 1];
                const start = out[0][2];
                const end = out[out.length - 1][2];
                for (let j = 1; j < out.length - 1; j++) {
                    const a = out[j - 1];
                    const b = out[j + 1];
                    if (crossesAt(out[j][0], out[j][1], b[0] - a[0], b[1] - a[1])) continue;
                    const cap = Math.min(start + MAX_GRADE * s[j], end + MAX_GRADE * (total - s[j]));
                    out[j][2] = Math.max(Math.min(out[j][2], cap), out[j][3] + 0.1);
                }
            }
            return { ...bridge, points: out };
        });
        return { ...region, bridges };
    });
}
