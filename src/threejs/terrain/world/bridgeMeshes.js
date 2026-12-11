import * as THREE from "three";
import { groundMaterial } from "./groundMaterial";
import { applyWetSurface } from "./wetSurface";

// 3D bridges (flyovers, viaducts, footbridges) from the regions' bridges.json, built by the
// backend's scripts/terrain/steps/bridges.mjs: a deck along the centreline at the computed
// height with a generated road surface (asphalt, edge lines, lane markings), side faces,
// underside, parapets and piers. The ground photo under raised decks is erased by the terrain
// (see bridgeImageryMasks / WorldTerrain imageryMasks), so the road is not painted twice.

const METERS_PER_DEGREE_LAT = 110574;
const EDGE_MARGIN = 300; // metres; regionOverlay blends regions into raw elevation over 250 m
const TEXTURE_LENGTH = 9; // metres of deck per repeat of the road texture: 3 m dash, 6 m gap (as the 3D streets)
// Deck at least this far above the ground is erased from the photo. Lower, the road runs on an
// embankment / abutment and the photo shows it in the right place: erasing it (it was 1.5 m) cut
// the approach roads and filled them with the ground beside them.
const RAISED = 3;
const MASK_MARGIN = 6; // metres of ground photo erased beyond each raised deck edge

/** Bridges near a region's edge are left out: there its corrected ground (and ramps) fade out. */
export const isBridgeShown = (region, bridge) =>
    bridge.points?.length >= 2
    && !bridge.points.some(([x, z]) => Math.min(x - region.minX, region.maxX - x, z - region.minZ, region.maxZ - z) < EDGE_MARGIN);

/** Nearest point on a polyline of [x, z, ...] points: { distance, index, t } (segment index, fraction). */
function nearestOnLine(points, x, z) {
    let best = { distance: Infinity, index: 0, t: 0 };
    for (let i = 0; i < points.length - 1; i++) {
        const [x1, z1] = points[i];
        const [x2, z2] = points[i + 1];
        const dx = x2 - x1;
        const dz = z2 - z1;
        const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (dx * dx + dz * dz || 1)));
        const distance = Math.hypot(x - x1 - t * dx, z - z1 - t * dz);
        if (distance < best.distance) best = { distance, index: i, t };
    }
    return best;
}

const TWIN_MAX_GAP = 4; // metres between the decks' edges for two bridges to count as one structure

/**
 * Twin bridges (one per carriageway, side by side in OSM) are one structure in reality: here they
 * got different heights from the ground under each (one floating at an end, the other dipping into
 * the bank) and a gap between them. Each pair gets a common height profile (the higher of the two at
 * each point, so neither cuts into the ground) and is widened to close the gap.
 * Returns new region objects.
 */
export function joinTwinBridges(regions) {
    return regions.map((region) => {
        const bridges = (region.bridges || []).map((bridge) => ({ ...bridge, points: bridge.points.map((p) => [...p]) }));
        if (bridges.length < 2) return region;
        const original = bridges.map((bridge) => bridge.points.map((p) => [...p]));
        const heading = (points) => {
            const [x1, z1] = points[0];
            const [x2, z2] = points[points.length - 1];
            const l = Math.hypot(x2 - x1, z2 - z1) || 1;
            return [(x2 - x1) / l, (z2 - z1) / l];
        };
        for (let a = 0; a < bridges.length; a++) {
            for (let b = a + 1; b < bridges.length; b++) {
                const A = bridges[a];
                const B = bridges[b];
                if (A.points.length < 2 || B.points.length < 2 || (A.layer ?? 1) !== (B.layer ?? 1)) continue;
                const [ax, az] = heading(original[a]);
                const [bx, bz] = heading(original[b]);
                if (Math.abs(ax * bx + az * bz) < 0.95) continue; // not parallel
                // Centre-line spacing at A's middle points (where both run side by side).
                const mid = original[a].slice(1, -1);
                if (!mid.length) continue;
                const spacing = mid.map(([x, z]) => nearestOnLine(original[b], x, z).distance);
                const gap = Math.max(...spacing) - (A.width + B.width) / 2;
                if (gap > TWIN_MAX_GAP || Math.min(...spacing) < 1) continue;
                // Common profile: each point takes the higher of its own deck and the twin's beside it.
                const deckAt = (points, x, z) => {
                    const { index, t } = nearestOnLine(points, x, z);
                    return points[index][2] + (points[index + 1][2] - points[index][2]) * t;
                };
                A.points.forEach((p) => { p[2] = Math.max(p[2], deckAt(original[b], p[0], p[1])); });
                B.points.forEach((p) => { p[2] = Math.max(p[2], deckAt(original[a], p[0], p[1])); });
                // Close the gap: each deck reaches the middle between them.
                const centres = Math.max(...spacing);
                A.width = Math.max(A.width, centres); // edges meet (overlapping tops would z-fight)
                B.width = Math.max(B.width, centres);
                A.twin = B.id;
                B.twin = A.id;
            }
        }
        return { ...region, bridges };
    });
}

// ---- Smoothing ------------------------------------------------------------------------------------

const LINE_CONTROL_SPACING = 60; // metres between spline control points: wiggles shorter than this go
const DECK_SMOOTH_PASSES = 8;
const DECK_MAX_LOWER = 0.6; // metres a deck point may come down while smoothing (keeps clearance)

/** Uniform cubic B-spline basis weights at t in [0, 1). */
const bsplineWeights = (t) => {
    const t2 = t * t;
    const t3 = t2 * t;
    return [(1 - 3 * t + 3 * t2 - t3) / 6, (4 - 6 * t2 + 3 * t3) / 6, (1 + 3 * t + 3 * t2 - 3 * t3) / 6, t3 / 6];
};

/** Solves the small dense system A x = b (Gaussian elimination with pivoting); A is modified. */
function solve(A, b) {
    const n = b.length;
    for (let c = 0; c < n; c++) {
        let pivot = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[pivot][c])) pivot = r;
        [A[c], A[pivot]] = [A[pivot], A[c]];
        [b[c], b[pivot]] = [b[pivot], b[c]];
        const d = A[c][c] || 1e-12;
        for (let r = c + 1; r < n; r++) {
            const f = A[r][c] / d;
            if (!f) continue;
            for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
            b[r] -= f * b[c];
        }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let sum = b[r];
        for (let k = r + 1; k < n; k++) sum -= A[r][k] * x[k];
        x[r] = sum / (A[r][r] || 1e-12);
    }
    return x;
}

/**
 * A polyline of [x, z] smoothed by a least-squares cubic B-spline with a control point every
 * LINE_CONTROL_SPACING metres: hand-traced wiggles of a metre or two go, ramp curves stay (no
 * shrinking as with repeated averaging). The ends stay where they are (they meet the roads on the
 * ground). Returns the smoothed positions of the same points.
 */
function smoothLine(points) {
    const s = [0];
    for (let i = 1; i < points.length; i++) s.push(s[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    const length = s[s.length - 1];
    const spans = Math.max(1, Math.round(length / LINE_CONTROL_SPACING));
    if (points.length < 4 || length < 2 * LINE_CONTROL_SPACING / 3) return points.map((p) => [p[0], p[1]]);
    const count = spans + 3;
    const basis = s.map((value) => {
        const u = Math.min(spans - 1e-9, (value / length) * spans);
        const span = Math.floor(u);
        return { span, w: bsplineWeights(u - span) };
    });
    const fit = (axis) => {
        const A = Array.from({ length: count }, () => new Array(count).fill(0));
        const b = new Array(count).fill(0);
        basis.forEach(({ span, w }, i) => {
            const weight = i === 0 || i === points.length - 1 ? 1e4 : 1; // ends pinned
            for (let a = 0; a < 4; a++) {
                b[span + a] += weight * w[a] * points[i][axis];
                for (let c = 0; c < 4; c++) A[span + a][span + c] += weight * w[a] * w[c];
            }
        });
        for (let k = 0; k < count; k++) A[k][k] += 1e-6; // keep it solvable with few points per span
        const control = solve(A, b);
        return basis.map(({ span, w }) => w.reduce((sum, weight, a) => sum + weight * control[span + a], 0));
    };
    const xs = fit(0);
    const zs = fit(1);
    return points.map((_, i) => [xs[i], zs[i]]);
}

/**
 * OSM bridge centrelines are hand-traced and wiggle a metre or two, so decks had wavy edges (e.g.
 * Persiaran Pusat Bandar over the motorway). Smoothed once, before anything else uses them, so
 * the deck, its piers and the erased strip in the photo all follow the same line. Piers move onto
 * the new line. Returns new region objects.
 */
export function smoothBridgeLines(regions) {
    return regions.map((region) => {
        if (!region.bridges?.length) return region;
        const bridges = region.bridges.map((bridge) => {
            if (!(bridge.points?.length >= 4)) return bridge;
            const line = smoothLine(bridge.points);
            const points = bridge.points.map((p, i) => [line[i][0], line[i][1], ...p.slice(2)]);
            const piers = bridge.piers?.map((pier) => {
                const { index, t } = nearestOnLine(bridge.points, pier[0], pier[1]);
                const a = points[index];
                const b = points[Math.min(points.length - 1, index + 1)];
                return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, ...pier.slice(2)];
            });
            return { ...bridge, points, ...(piers ? { piers } : {}) };
        });
        return { ...region, bridges };
    });
}

/**
 * Deck heights after fitting to the ground and joining twins can step up and down by a metre over a
 * few points (seen as a kink or zigzag in the deck). Interior points are averaged with their
 * neighbours (by distance) a few times; dips fill in, a point comes down at most DECK_MAX_LOWER
 * (clearance over the road beneath stays) and never below the ground it was above. Ends stay.
 */
export function smoothDeckProfiles(regions) {
    return regions.map((region) => {
        if (!region.bridges?.length) return region;
        const bridges = region.bridges.map((bridge) => {
            const P = bridge.points;
            if (!(P?.length >= 3)) return bridge;
            const original = P.map((p) => p[2]);
            const floor = P.map((p, i) => {
                const ground = p[3];
                const lowest = original[i] - DECK_MAX_LOWER;
                return ground !== undefined && original[i] >= ground + 0.25 ? Math.max(lowest, ground + 0.25) : lowest;
            });
            let deck = [...original];
            for (let pass = 0; pass < DECK_SMOOTH_PASSES; pass++) {
                deck = deck.map((value, i) => {
                    if (i === 0 || i === P.length - 1) return value;
                    const before = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]) || 1;
                    const after = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]) || 1;
                    // Linear between the neighbours at this point's position, blended half way.
                    const between = deck[i - 1] + ((deck[i + 1] - deck[i - 1]) * before) / (before + after);
                    return Math.max(floor[i], (value + between) / 2);
                });
            }
            return { ...bridge, points: P.map((p, i) => [p[0], p[1], deck[i], ...p.slice(3)]) };
        });
        return { ...region, bridges };
    });
}

const regionToGeo = (region) => (x, z) => ({
    lat: region.lat - z / METERS_PER_DEGREE_LAT,
    lon: region.lon + x / region.metersPerDegreeLon,
});

/**
 * Raised deck spans as geo polylines, for erasing the bridge from the ground photo:
 * [{ points: [{ lat, lon }, ...], halfWidth, roads }] (halfWidth in metres, with a margin; roads:
 * the ground roads near the deck, [{ half, points: [{ lat, lon }] }], or null when not known).
 * settings (the map's terrain.json `bridgeImagery`), per bridge id: { margin: metres erased beyond
 * the deck edges (a wide shadow in the photo), lowMargin: erase the low ends too, this far beyond the
 * deck edges (off when not set), erase: false to leave the photo alone, raised: metres above the ground a deck must be to be
 * erased (higher: the erased strip stops before a low end), groundHalf: { [ground road id]: half
 * width in metres } where OSM's width is narrower than the carriageway in the photo }.
 */
export function bridgeImageryMasks(regions, settings = {}) {
    const masks = [];
    for (const region of regions) {
        const toGeo = regionToGeo(region);
        for (const bridge of region.bridges || []) {
            if (!isBridgeShown(region, bridge)) continue;
            const own = settings?.[bridge.id] || {};
            // erase: false: the photo is left as it is (no bridge of its own there, only the road the
            // deck follows; the deck carries the same photo, so nothing shows twice from above).
            if (own.erase === false) continue;
            const margin = Number.isFinite(own.margin) ? own.margin : MASK_MARGIN;
            const raised = Number.isFinite(own.raised) ? own.raised : RAISED;
            // Ground roads beside / under the deck (bridges.json `ground`, scene metres): road texture
            // is kept under the deck only on these, everywhere else the ground beside it fills in.
            const roads = Array.isArray(bridge.ground)
                ? bridge.ground.filter((road) => road.points?.length >= 2).map((road) => ({
                    half: own.groundHalf?.[String(road.id).replace(/^w/, "")] ?? own.groundHalf?.[road.id] ?? road.half,
                    skew: road.skew ?? 0,
                    points: road.points.map(([x, z]) => toGeo(x, z)),
                }))
                : null;
            // The deck in runs of raised and low points (the low ones: its ends coming down to the road).
            // Raised: erased `margin` beyond the deck edges, so the photo's own bridge (often a couple of
            // metres off the deck: its parapet lines and its shadow beside it) goes too. Low: the photo's
            // ramp under and just beside the deck goes as well (the 3D deck has taken its place; left,
            // it lay draped down the slope beside the deck where the ground model has no embankment),
            // with a narrower margin, so the road the deck joins stays.
            // Only where asked (lowMargin set): elsewhere the deck's low ends lie on the very road they
            // join, the deck carries that photo, and a filled strip there only left patches on it.
            const lowMargin = Number.isFinite(own.lowMargin) ? own.lowMargin : null;
            // ...but not where the deck lies on the road (lower than lowFrom metres): the ground drawn
            // there pokes through the deck by a few centimetres, and showed the erased fill as a patch.
            const lowFrom = Number.isFinite(own.lowFrom) ? own.lowFrom : 1.5;
            // eraseNear: [ground road ids]: only the deck over those roads is erased (nearMargin metres
            // beyond their half width), e.g. where a flyover crosses a motorway but elsewhere runs above
            // the very road the photo shows on the ground.
            const nearRoads = Array.isArray(own.eraseNear) && Array.isArray(bridge.ground)
                ? bridge.ground.filter((road) => own.eraseNear.includes(String(road.id)) && road.points?.length >= 2)
                : null;
            const nearMargin = Number.isFinite(own.nearMargin) ? own.nearMargin : 10;
            const isNear = (x, z) => !nearRoads || nearRoads.some((road) => {
                for (let i = 0; i < road.points.length - 1; i++) {
                    const [ax, az] = road.points[i];
                    const [bx, bz] = road.points[i + 1];
                    const dx = bx - ax;
                    const dz = bz - az;
                    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
                    if (Math.hypot(x - ax - t * dx, z - az - t * dz) <= road.half + nearMargin) return true;
                }
                return false;
            });
            const P = bridge.points;
            // A strip's ends are round (radius: its half width): at the deck's tips it would reach past
            // the deck onto the road it joins (erased and filled: a smudge). There it stops that far short.
            const trim = (points, half, atStart, atEnd) => {
                const cut = (list) => {
                    let left = half;
                    while (list.length >= 2) {
                        const [a, b] = list;
                        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
                        if (L > left) return [[a[0] + ((b[0] - a[0]) * left) / L, a[1] + ((b[1] - a[1]) * left) / L], ...list.slice(1)];
                        left -= L;
                        list = list.slice(1);
                    }
                    return list;
                };
                let out = points;
                if (atStart) out = cut(out);
                if (atEnd) out = cut(out.slice().reverse()).reverse();
                return out;
            };
            let run = [];
            let runStart = 0;
            let runRaised = null; // true: raised, false: low, "ground": lying on the road (never erased)
            const flush = (end) => {
                if (runRaised === "ground" || (!runRaised && lowMargin === null)) return;
                const half = bridge.width / 2 + (runRaised ? margin : lowMargin);
                const points = trim(run, half, runStart === 0, end === P.length - 1);
                if (points.length >= 2) masks.push({ points: points.map(([x, z]) => toGeo(x, z)), halfWidth: half, roads });
            };
            P.forEach(([x, z, deck, ground], i) => {
                let isRaised = (ground === undefined || deck - ground >= raised) && isNear(x, z);
                if (!isRaised && lowMargin !== null && ground !== undefined && deck - ground < lowFrom) isRaised = "ground";
                if (runRaised !== null && isRaised !== runRaised) {
                    flush(i - 1);
                    run = [run.at(-1)]; // the runs share their boundary point: no gap between them
                    runStart = i - 1;
                }
                runRaised = isRaised;
                run.push([x, z]);
            });
            flush(P.length - 1);
        }
    }
    return masks;
}

let roadTextureCache = new Map();

// Deck road surface in the style of the 3D streets (groundRoads.js): the same asphalt grain and
// colour, 15 cm white lines (solid edge lines, 3 m dashes every 9 m between lanes), so a flyover
// looks like the roads around it rather than a separate model.
const ASPHALT = "#5d5e5b";
const LINE = "rgba(238, 236, 228, 0.95)";
const LINE_WIDTH = 0.15; // metres
const EDGE_INSET = 0.75; // metres from the deck edge to the edge line (inside the parapet)

/** Asphalt with edge lines and dashed lane lines for a deck `width` metres wide, u across, v along. */
function roadTexture(lanes, oneway, width, maxAnisotropy, asphalt = ASPHALT) {
    const key = `${lanes}:${oneway}:${Math.round(width * 4) / 4}:${asphalt}`;
    if (roadTextureCache.has(key)) return roadTextureCache.get(key);
    const canvasWidth = 512;
    const height = 256; // TEXTURE_LENGTH metres
    const perMetre = canvasWidth / width;
    const canvas = document.createElement("canvas");
    canvas.width = canvasWidth;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.fillStyle = asphalt;
    context.fillRect(0, 0, canvasWidth, height);
    const image = context.getImageData(0, 0, canvasWidth, height);
    for (let i = 0; i < image.data.length; i += 4) {
        const noise = (Math.random() - 0.5) * 14;
        image.data[i] += noise;
        image.data[i + 1] += noise;
        image.data[i + 2] += noise;
    }
    context.putImageData(image, 0, 0);
    if (lanes > 0) {
        const line = Math.max(2, LINE_WIDTH * perMetre);
        const left = EDGE_INSET * perMetre;
        const right = canvasWidth - EDGE_INSET * perMetre;
        context.fillStyle = LINE;
        context.fillRect(left - line / 2, 0, line, height);
        context.fillRect(right - line / 2, 0, line, height);
        for (let lane = 1; lane < lanes; lane++) {
            const x = left + ((right - left) * lane) / lanes;
            const centre = !oneway && lane === lanes / 2;
            if (centre) {
                // Two-way road: double solid centre line.
                context.fillRect(x - line * 1.75, 0, line, height);
                context.fillRect(x + line * 0.75, 0, line, height);
            } else {
                context.fillRect(x - line / 2, 0, line, height / 3); // 3 m dash, 6 m gap
            }
        }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = maxAnisotropy;
    roadTextureCache.set(key, texture);
    return texture;
}

/**
 * Deck road surface from the photo, in the deck's own lines: the tarmac colour and its larger
 * shading sampled along the deck (median over +-5 m along, so the photo's dashes, edge lines and
 * cars drop out; samples that are not tarmac-grey, such as grass beside a deck that is off the photo's
 * road, are left out), with fine grain and the deck's own white lines (as roadTexture). deck: { left,
 * right, width, lanes, oneway }; photo: ImageData; toPixel(x, z) -> its [px, py].
 */
function deckPhotoTexture(deck, photo, toPixel, maxAnisotropy, endPhotos = []) {
    const { left, right } = deck;
    const count = left.length;
    const along = [0];
    for (let i = 1; i < count; i++) {
        const mx = (left[i].x + right[i].x - left[i - 1].x - right[i - 1].x) / 2;
        const mz = (left[i].z + right[i].z - left[i - 1].z - right[i - 1].z) / 2;
        along.push(along[i - 1] + Math.hypot(mx, mz));
    }
    const length = along[count - 1];
    if (!(length > 1)) return null;
    let segment = 0;
    const at = (s, t) => {
        // point at s metres along, t across (0 left .. 1 right)
        s = Math.max(0, Math.min(length, s));
        if (s < along[segment]) segment = 0;
        while (segment < count - 2 && along[segment + 1] < s) segment++;
        const span = along[segment + 1] - along[segment] || 1;
        const k = Math.max(0, Math.min(1, (s - along[segment]) / span));
        const lx = left[segment].x + (left[segment + 1].x - left[segment].x) * k;
        const lz = left[segment].z + (left[segment + 1].z - left[segment].z) * k;
        const rx = right[segment].x + (right[segment + 1].x - right[segment].x) * k;
        const rz = right[segment].z + (right[segment + 1].z - right[segment].z) * k;
        return [lx + (rx - lx) * t, lz + (rz - lz) * t];
    };
    const sample = (x, z) => {
        const [px, py] = toPixel(x, z);
        const ix = Math.floor(px), iy = Math.floor(py);
        if (ix < 0 || iy < 0 || ix >= photo.width || iy >= photo.height) return null;
        const i = (iy * photo.width + ix) * 4;
        const r = photo.data[i], g = photo.data[i + 1], b = photo.data[i + 2];
        const lum = 0.3 * r + 0.59 * g + 0.11 * b;
        // tarmac: grey (little colour) and neither white paint nor deep shadow
        if (Math.max(r, g, b) - Math.min(r, g, b) > 26 || lum < 45 || lum > 165) return null;
        return [r, g, b, lum];
    };
    // Tone on a coarse grid: 1 m along, ~1 m across.
    const across = Math.max(3, Math.round(deck.width));
    const steps = Math.ceil(length) + 1;
    const tone = new Float32Array(steps * across * 3);
    const known = new Uint8Array(steps * across);
    const all = [];
    for (let j = 0; j < steps; j++) {
        for (let c = 0; c < across; c++) {
            const t = (c + 0.5) / across;
            const found = [];
            for (let ds = -5; ds <= 5; ds += 1) {
                for (const dt of [-0.4, 0, 0.4]) {
                    const p = at(j + ds, t + dt / deck.width);
                    const v = sample(p[0], p[1]);
                    if (v) found.push(v);
                }
            }
            if (found.length < 6) continue;
            found.sort((a, b) => a[3] - b[3]);
            const m = found[found.length >> 1];
            tone.set(m.slice(0, 3), (j * across + c) * 3);
            known[j * across + c] = 1;
            all.push(m);
        }
    }
    if (all.length < 10) return null;
    all.sort((a, b) => a[3] - b[3]);
    const base = all[all.length >> 1];
    for (let k = 0; k < steps * across; k++) {
        for (let ch = 0; ch < 3; ch++) {
            const v = known[k] ? tone[k * 3 + ch] : base[ch];
            tone[k * 3 + ch] = base[ch] * 0.4 + v * 0.6; // calmer than the photo, its shading kept
        }
    }
    // Canvas: 256 px across, up to 8 px per metre along.
    const width = 256;
    const height = Math.min(4096, Math.max(64, Math.round(length * 8)));
    const perAlong = height / length;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    const image = context.createImageData(width, height);
    const hash = (x, y, k) => {
        let h = (x * 374761393 + y * 668265263 + k * 2147483647) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    for (let y = 0; y < height; y++) {
        const gs = Math.min(steps - 1.001, y / perAlong);
        const j = Math.floor(gs), fj = gs - j;
        for (let x = 0; x < width; x++) {
            const gc = Math.max(0, Math.min(across - 1.001, (x / width) * across - 0.5));
            const c = Math.floor(gc), fc = gc - c;
            const grain = 12 * (hash(x, y, 1) - 0.5) + 7 * (hash(x >> 1, y >> 1, 2) - 0.5);
            const p = (y * width + x) * 4;
            for (let ch = 0; ch < 3; ch++) {
                const v00 = tone[(j * across + c) * 3 + ch], v01 = tone[(j * across + c + 1) * 3 + ch];
                const v10 = tone[((j + 1) * across + c) * 3 + ch], v11 = tone[((j + 1) * across + c + 1) * 3 + ch];
                const v = (v00 * (1 - fc) + v01 * fc) * (1 - fj) + (v10 * (1 - fc) + v11 * fc) * fj;
                image.data[p + ch] = v + grain;
            }
            image.data[p + 3] = 255;
        }
    }
    context.putImageData(image, 0, 0);
    // The deck's own lines: solid edge lines, dashed lane lines (3 m every 9 m), double centre line on a
    // two-way deck.
    const lanes = deck.lanes;
    if (lanes > 0) {
        const perAcross = width / deck.width;
        const line = Math.max(2, LINE_WIDTH * perAcross);
        const leftLine = EDGE_INSET * perAcross;
        const rightLine = width - EDGE_INSET * perAcross;
        context.fillStyle = LINE;
        context.globalAlpha = 0.9;
        context.fillRect(leftLine - line / 2, 0, line, height);
        context.fillRect(rightLine - line / 2, 0, line, height);
        for (let lane = 1; lane < lanes; lane++) {
            const x = leftLine + ((rightLine - leftLine) * lane) / lanes;
            if (!deck.oneway && lane === lanes / 2) {
                context.fillRect(x - line * 1.75, 0, line, height);
                context.fillRect(x + line * 0.75, 0, line, height);
            } else {
                for (let s = 0; s < length; s += TEXTURE_LENGTH) context.fillRect(x - line / 2, s * perAlong, line, 3 * perAlong);
            }
        }
        context.globalAlpha = 1;
    }
    // Where the deck comes down onto the road (its ends), it shows the photo itself, projected from above
    // as the ground road around it is: the join is seamless (same tarmac, the photo's own lines run on).
    // Full photo up to 0.5 m above the ground, the deck's own surface from 4 m up.
    const rise = deck.rise || [];
    const riseAt = (sAlong) => {
        let i = 0;
        while (i < count - 2 && along[i + 1] < sAlong) i++;
        const k = Math.max(0, Math.min(1, (sAlong - along[i]) / (along[i + 1] - along[i] || 1)));
        const a = rise[i] ?? Infinity, b = rise[i + 1] ?? Infinity;
        return Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * k : Infinity;
    };
    const photoWeight = new Float32Array(height);
    let anyPhoto = false;
    for (let y = 0; y < height; y++) {
        const r = riseAt(y / perAlong);
        const t = Math.max(0, Math.min(1, (r - 0.5) / 3.5));
        photoWeight[y] = 1 - t * t * (3 - 2 * t);
        if (photoWeight[y] > 0) anyPhoto = true;
    }
    if (anyPhoto) {
        const painted = context.getImageData(0, 0, width, height);
        segment = 0;
        for (let y = 0; y < height; y++) {
            const w = photoWeight[y];
            if (!w) continue;
            for (let x = 0; x < width; x++) {
                const p = at(y / perAlong, (x + 0.5) / width);
                // Bilinear, as the GPU filters the ground photo beside it (nearest made it blocky); from
                // the sharp photo of this end when loaded: the whole deck's mosaic of a long ramp is a
                // coarse zoom, which blurred the road at the end into the grass beside it (a dark patch).
                let img = null, px = 0, py = 0;
                for (const end of [...endPhotos, { photo, toPixel }]) {
                    [px, py] = end.toPixel(p[0], p[1]);
                    if (px >= 1 && py >= 1 && px < end.photo.width - 1 && py < end.photo.height - 1) { img = end.photo; break; }
                }
                if (!img) continue;
                const fx = px - 0.5, fy = py - 0.5;
                const ix = Math.floor(fx), iy = Math.floor(fy);
                const tx = fx - ix, ty = fy - iy;
                const i00 = (iy * img.width + ix) * 4, i10 = i00 + 4, i01 = i00 + img.width * 4, i11 = i01 + 4;
                const o = (y * width + x) * 4;
                for (let ch = 0; ch < 3; ch++) {
                    const v = (img.data[i00 + ch] * (1 - tx) + img.data[i10 + ch] * tx) * (1 - ty) + (img.data[i01 + ch] * (1 - tx) + img.data[i11 + ch] * tx) * ty;
                    painted.data[o + ch] = painted.data[o + ch] * (1 - w) + v * w;
                }
            }
        }
        context.putImageData(painted, 0, 0);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.anisotropy = maxAnisotropy;
    texture.userData.length = length;
    return texture;
}

export function regionToScene(region, frame, anchorElevation) {
    const yOffset = region.referenceElevation - anchorElevation;
    const toGeo = regionToGeo(region);
    return (x, z, y) => {
        const { lat, lon } = toGeo(x, z);
        const p = frame.rawGeoToScene ? frame.rawGeoToScene(lat, lon) : frame.geoToScene(lat, lon); // the map's data: on the photo
        return new THREE.Vector3(p.x, y + yOffset, p.z);
    };
}

/** Left/right edge points of a centreline at a half width (horizontal offsets only). */
export function edges(points, halfWidth) {
    const left = [];
    const right = [];
    points.forEach((p, i) => {
        const a = points[Math.max(0, i - 1)];
        const b = points[Math.min(points.length - 1, i + 1)];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const length = Math.hypot(dx, dz) || 1;
        const nx = -dz / length;
        const nz = dx / length;
        left.push(new THREE.Vector3(p.x + nx * halfWidth, p.y, p.z + nz * halfWidth));
        right.push(new THREE.Vector3(p.x - nx * halfWidth, p.y, p.z - nz * halfWidth));
    });
    return { left, right };
}

/** Accumulates triangle strips into one geometry. */
export class StripBuilder {
    constructor() {
        this.positions = [];
        this.uvs = [];
        this.indices = [];
    }

    /** A strip between two rows of points of the same length; uvA/uvB: per-point [u, v] (optional). */
    strip(rowA, rowB, uvA, uvB) {
        const base = this.positions.length / 3;
        rowA.forEach((p, i) => {
            this.positions.push(p.x, p.y, p.z);
            this.uvs.push(...(uvA ? uvA[i] : [0, 0]));
        });
        rowB.forEach((p, i) => {
            this.positions.push(p.x, p.y, p.z);
            this.uvs.push(...(uvB ? uvB[i] : [0, 0]));
        });
        const n = rowA.length;
        for (let i = 0; i < n - 1; i++) {
            const a = base + i;
            const b = base + i + 1;
            const c = base + n + i;
            const d = base + n + i + 1;
            this.indices.push(a, c, b, b, c, d);
        }
    }

    build() {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
        geometry.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
        geometry.setIndex(this.indices);
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        return geometry;
    }
}

/** Points moved up by dy: a number, or one value per point. */
const shifted = (points, dy) => points.map((p, i) => new THREE.Vector3(p.x, p.y + (typeof dy === "number" ? dy : dy[i]), p.z));
const smoothstep = (t) => t * t * (3 - 2 * t);
const ON_GROUND = 0.6; // deck within this of the ground lies on it (the ends meeting the approach road)
const GROUND_COVER = 0.1; // metres a deck end lying on the ground stays above it
const LOW_END_HEIGHT = 3; // metres above the ground: lower than this at its ends, the slab under the deck thins out

/** Builds all shown bridges of the given regions. Returns { group, count, dispose }. */
export function buildBridges({ regions, frame, anchorElevation, maxAnisotropy = 8, groundAt = null }) {
    const group = new THREE.Group();
    group.name = "world_bridges";
    group.userData.isTerrain = true;
    const disposables = [];
    // Lit like the ground and the 3D streets (groundMaterial): a plain concrete grey that sits with the
    // photo, not a bright model colour.
    const concrete = groundMaterial({ color: "#9a978f", side: THREE.DoubleSide, shininess: 8 });
    const pierGeometry = new THREE.CylinderGeometry(0.75, 0.85, 1, 12);
    pierGeometry.translate(0, 0.5, 0);
    disposables.push(concrete, pierGeometry);
    const deckMaterials = new Map();
    const decks = []; // the deck tops with their edges, for the photo texture (applyPhoto)

    for (const region of regions) {
        const toScene = regionToScene(region, frame, anchorElevation);
        for (const bridge of region.bridges || []) {
            if (!isBridgeShown(region, bridge)) continue;
            // Where the deck comes down to the ground (the ends), it lies on the ground instead of
            // standing on it as a slab: eased from the ground (y - ground 0) to its own height (from
            // ON_GROUND up), never below the ground. A hard switch at ON_GROUND made a ~1 m step in
            // the deck where it crossed that height (a notch / gap near the bridge ends).
            const deckY = (y, ground) => {
                if (ground === undefined) return y;
                const t = smoothstep(Math.min(1, Math.max(0, (y - ground) / ON_GROUND)));
                return Math.max(ground + 0.08, ground + 0.08 + (y - ground - 0.08) * t);
            };
            const centre = bridge.points.map(([x, z, y, ground]) => toScene(x, z, deckY(y, ground)));
            const { left, right } = edges(centre, bridge.width / 2);
            // Where the deck lies on the ground (its ends), its edges stay just above the ground drawn
            // there: the ground fit follows the centre line only, and the road's cross-fall put the
            // ground up to ~0.3 m over the deck's edge, so it showed through the deck end as a patch.
            if (groundAt) {
                bridge.points.forEach(([, , y, ground], i) => {
                    if (ground === undefined || y - ground > ON_GROUND + 1) return;
                    // the ground's cross-fall from the centre line out to each edge, on the centre's ground
                    const base = ground + region.referenceElevation; // metres above sea level
                    const g0 = groundAt(centre[i].x, centre[i].z, base);
                    const groundY = centre[i].y - deckY(y, ground) + ground; // the centre's ground in scene y
                    for (const side of [left, right]) {
                        const g = groundAt(side[i].x, side[i].z, base);
                        if (!Number.isFinite(g) || !Number.isFinite(g0)) continue;
                        const onGround = groundY + (g - g0) + GROUND_COVER;
                        // lying on the ground: tilted with the road's cross-fall (flat across, its low
                        // side stood up as a lip); higher up the ramp: only lifted where under the ground
                        const k = smoothstep(Math.min(1, Math.max(0, (y - ground) / ON_GROUND)));
                        side[i].y = Math.max(side[i].y * k + onGround * (1 - k), onGround);
                    }
                });
            }
            const thickness = bridge.thickness ?? 1.3;
            // Parapets fade out as the deck comes down to the ground, so the bridge blends into the road.
            const parapet = bridge.points.map(([, , y, ground]) => (bridge.parapet ?? 1.0) * (ground === undefined ? 1 : smoothstep(Math.min(1, Math.max(0, (y - ground - ON_GROUND) / 2.5)))));

            // Deck top: road texture, u across (left 0 .. right 1), v along (metres / repeat).
            let along = 0;
            const vAlong = centre.map((p, i) => {
                if (i) along += Math.hypot(p.x - centre[i - 1].x, p.z - centre[i - 1].z);
                return along / TEXTURE_LENGTH;
            });
            // At the ends, where the deck is still low over the ground, the slab under it thins out with its
            // height (none on the ground, full from LOW_END_HEIGHT up): the deck runs onto the road with
            // no concrete edge or end face standing up. The deck itself stays solid.
            const rise = bridge.points.map(([, , y, ground]) => (ground === undefined ? Infinity : y - ground));
            const slab = centre.map(() => 1);
            for (const [from, step] of [[0, 1], [centre.length - 1, -1]]) {
                let previous = 0;
                for (let i = from; i >= 0 && i < centre.length && rise[i] < LOW_END_HEIGHT; i += step) {
                    // only ever thicker going up the ramp
                    previous = Math.max(previous, smoothstep(Math.min(1, Math.max(0, (rise[i] - 0.3) / (LOW_END_HEIGHT - 0.3)))));
                    slab[i] = Math.min(slab[i], previous);
                }
            }
            const top = new StripBuilder();
            top.strip(left, right, vAlong.map((v) => [0, v]), vAlong.map((v) => [1, v]));
            // Tarmac colour of the photo's road at the bridge ends (bridges.json asphalt, measured from our
            // tiles by scripts/imagery/measure-bridge-asphalt.mjs), so the deck and the road it runs into match.
            const asphalt = bridge.asphalt || ASPHALT;
            const materialKey = `${bridge.lanes ?? 2}:${bridge.oneway}:${Math.round(bridge.width * 4) / 4}:${asphalt}`;
            if (!deckMaterials.has(materialKey)) {
                const map = roadTexture(bridge.lanes ?? 2, bridge.oneway, bridge.width, maxAnisotropy, asphalt);
                // Same material as the 3D street asphalt (wet with puddles in the rain).
                deckMaterials.set(materialKey, applyWetSurface(groundMaterial({ map, side: THREE.DoubleSide }), { puddles: true }));
            }
            const topGeometry = top.build();
            disposables.push(topGeometry);
            const deck = new THREE.Mesh(topGeometry, deckMaterials.get(materialKey));
            decks.push({ mesh: deck, left, right, rise, width: bridge.width, lanes: bridge.lanes ?? 2, oneway: bridge.oneway });

            // Structure: sides, underside, end caps and parapets (concrete).
            const structure = new StripBuilder();
            const depth = slab.map((t) => -Math.max(0.05, thickness * t));
            const leftBottom = shifted(left, depth);
            const rightBottom = shifted(right, depth);
            structure.strip(left, leftBottom);
            structure.strip(right, rightBottom);
            structure.strip(leftBottom, rightBottom);
            structure.strip([left[0], right[0]], [leftBottom[0], rightBottom[0]]);
            structure.strip([left.at(-1), right.at(-1)], [leftBottom.at(-1), rightBottom.at(-1)]);
            const inner = edges(centre, bridge.width / 2 - Math.min(0.25, bridge.width / 4));
            structure.strip(inner.left, shifted(inner.left, parapet));
            structure.strip(inner.right, shifted(inner.right, parapet));
            structure.strip(shifted(inner.left, parapet), shifted(left, parapet));
            structure.strip(shifted(inner.right, parapet), shifted(right, parapet));
            structure.strip(left, shifted(left, parapet));
            structure.strip(right, shifted(right, parapet));
            const structureGeometry = structure.build();
            disposables.push(structureGeometry);
            const body = new THREE.Mesh(structureGeometry, concrete);

            const bridgeGroup = new THREE.Group();
            bridgeGroup.name = `bridge_${bridge.id}`;
            bridgeGroup.userData = { isTerrain: true, highway: bridge.highway, name: bridge.name };
            bridgeGroup.add(deck, body);

            if (bridge.piers?.length) {
                // Each pier runs from the ground to just under the deck as built (the decks are refitted
                // to the finer ground at runtime, so the stored pier heights can be metres off: piers
                // poked up through the deck). Deck and ground come from the nearest point on the line.
                const underDeck = (x, z) => {
                    let best = Infinity;
                    let result = null;
                    const P = bridge.points;
                    for (let i = 0; i < P.length - 1; i++) {
                        const [x1, z1, y1, g1] = P[i];
                        const [x2, z2, y2, g2] = P[i + 1];
                        const dx = x2 - x1;
                        const dz = z2 - z1;
                        const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (dx * dx + dz * dz || 1)));
                        const d = Math.hypot(x - x1 - t * dx, z - z1 - t * dz);
                        if (d < best) {
                            best = d;
                            const ground = g1 === undefined || g2 === undefined ? undefined : g1 + (g2 - g1) * t;
                            result = { deck: deckY(y1, g1) + (deckY(y2, g2) - deckY(y1, g1)) * t, ground };
                        }
                    }
                    return result;
                };
                const placed = [];
                for (const [x, z, topY, bottomY] of bridge.piers) {
                    const at = underDeck(x, z);
                    const top = (at ? at.deck : topY + thickness) - thickness + 0.05; // tucked under the slab
                    const bottom = (at?.ground ?? bottomY) - 0.5; // a little into the ground
                    if (top - bottom < 2) continue; // deck too close to the ground for a pier
                    placed.push([x, z, bottom, top]);
                }
                const piers = new THREE.InstancedMesh(pierGeometry, concrete, Math.max(1, placed.length));
                piers.count = placed.length;
                const matrix = new THREE.Matrix4();
                placed.forEach(([x, z, bottom, top], i) => {
                    matrix.compose(toScene(x, z, bottom), new THREE.Quaternion(), new THREE.Vector3(1, top - bottom, 1));
                    piers.setMatrixAt(i, matrix);
                });
                piers.instanceMatrix.needsUpdate = true;
                piers.computeBoundingSphere();
                bridgeGroup.add(piers);
            }

            bridgeGroup.traverse((object) => {
                if (!object.isMesh) return;
                // The deck top casts none (the slab under it does, where raised): at the ends, where the
                // deck lies on the road, ground poking through by a few centimetres showed as a dark
                // patch in the deck's own shadow; unshadowed, it is the same photo road as the deck.
                object.castShadow = object !== deck;
                object.receiveShadow = true;
                object.raycast = () => {}; // asset picking ignores bridges, like the terrain
            });
            group.add(bridgeGroup);
        }
    }

    let disposed = false;
    return {
        group,
        count: group.children.length,
        /**
         * The satellite photo on the deck tops, as the photo shows each deck from above (its real
         * tarmac, lines and wear): the deck looks like the road it runs into. tileSource(z, x, y) gives
         * { url, crop? } of the photo as downloaded (decks not erased); the generated asphalt stays
         * where a deck's photo cannot be loaded.
         */
        async applyPhoto({ tileSource, maxZoom = 19, signal }) {
            const N0 = 2 ** maxZoom;
            // The photo over [minU..maxU] x [minV..maxV] (unit Web Mercator) at the sharpest zoom
            // whose tiles fit a 2048 px canvas (8 x 8 tiles): { photo: ImageData, toPixel(x, z) }.
            const loadMosaic = async (minU, maxU, minV, maxV) => {
                let z = maxZoom;
                let N = N0;
                while (z > 12 && (Math.floor(maxU * N) - Math.floor(minU * N) + 1 > 8 || Math.floor(maxV * N) - Math.floor(minV * N) + 1 > 8)) {
                    z--;
                    N /= 2;
                }
                const x0 = Math.floor(minU * N), x1 = Math.floor(maxU * N), y0 = Math.floor(minV * N), y1 = Math.floor(maxV * N);
                const canvas = document.createElement("canvas");
                canvas.width = (x1 - x0 + 1) * 256;
                canvas.height = (y1 - y0 + 1) * 256;
                const context = canvas.getContext("2d");
                let loaded = 0;
                await Promise.all([...Array((x1 - x0 + 1) * (y1 - y0 + 1)).keys()].map(async (k) => {
                    const x = x0 + (k % (x1 - x0 + 1));
                    const y = y0 + Math.floor(k / (x1 - x0 + 1));
                    try {
                        const source = tileSource(z, x, y);
                        const response = await fetch(source.url, { signal });
                        if (!response.ok) return;
                        const bitmap = await createImageBitmap(await response.blob());
                        const c = source.crop;
                        if (c) context.drawImage(bitmap, c.x, c.y, c.size, c.size, (x - x0) * 256, (y - y0) * 256, 256, 256);
                        else context.drawImage(bitmap, (x - x0) * 256, (y - y0) * 256, 256, 256);
                        bitmap.close?.();
                        loaded++;
                    } catch (error) {
                        if (error.name === "AbortError") throw error;
                    }
                }));
                if (!loaded) return null;
                return {
                    photo: context.getImageData(0, 0, canvas.width, canvas.height),
                    toPixel: (x, zz) => {
                        const { u, v } = frame.sceneToUnit(x, zz);
                        return [(u * N - x0) * 256, (v * N - y0) * 256];
                    },
                };
            };
            for (const entry of decks) {
                const mesh = entry.mesh;
                if (disposed || signal?.aborted) return;
                const position = mesh.geometry.attributes.position;
                const units = [];
                let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
                for (let i = 0; i < position.count; i++) {
                    const { u, v } = frame.sceneToUnit(position.getX(i), position.getZ(i));
                    units.push(u, v);
                    minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v);
                }
                const main = await loadMosaic(minU, maxU, minV, maxV);
                if (!main || disposed) continue;
                // Sharp photo around each low end, where the deck blends into the photo's road.
                const endPhotos = [];
                const rise = entry.rise || [];
                for (const range of [[0, 1], [entry.left.length - 1, -1]]) {
                    let eMinU = Infinity, eMaxU = -Infinity, eMinV = Infinity, eMaxV = -Infinity;
                    for (let i = range[0]; i >= 0 && i < entry.left.length && (rise[i] ?? Infinity) < 4.5; i += range[1]) {
                        for (const q of [entry.left[i], entry.right[i]]) {
                            const { u, v } = frame.sceneToUnit(q.x, q.z);
                            eMinU = Math.min(eMinU, u); eMaxU = Math.max(eMaxU, u); eMinV = Math.min(eMinV, v); eMaxV = Math.max(eMaxV, v);
                        }
                    }
                    if (!(eMaxU >= eMinU)) continue;
                    const q0 = entry.left[range[0]];
                    const pad = Math.abs(frame.sceneToUnit(q0.x + 4, q0.z).u - frame.sceneToUnit(q0.x, q0.z).u); // 4 m
                    const end = await loadMosaic(eMinU - pad, eMaxU + pad, eMinV - pad, eMaxV + pad);
                    if (disposed) return;
                    if (end) endPhotos.push(end);
                }
                // The deck texture in the deck's own lines (u across, v along), not the photo projected
                // from above: OSM's deck line is often a metre or two off the photo's road, which put
                // the photo's lane lines askew on the deck and grass along its edges. The photo gives the
                // tarmac's colour and its larger shading (its lines, cars and verges taken out); crisp
                // lane lines are painted along the deck itself.
                const texture = deckPhotoTexture(entry, main.photo, main.toPixel, maxAnisotropy, endPhotos);
                if (!texture) continue;
                const uvOld = mesh.geometry.attributes.uv;
                const uv = new Float32Array(position.count * 2);
                for (let i = 0; i < position.count; i++) {
                    uv[2 * i] = uvOld.getX(i);
                    uv[2 * i + 1] = 1 - (uvOld.getY(i) * TEXTURE_LENGTH) / texture.userData.length;
                }
                mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
                // Lit and wetted exactly like the terrain photo around it (worldTerrain.js tile material:
                // no puddles; the puddle shader on a photo turned the deck maroon in the rain).
                const material = applyWetSurface(groundMaterial({ map: texture, side: THREE.DoubleSide }), { puddles: false, strength: 0.5 });
                mesh.material = material;
                disposables.push(texture, material);
            }
        },
        dispose() {
            disposed = true;
            group.removeFromParent();
            for (const item of disposables) item.dispose();
            for (const material of deckMaterials.values()) material.dispose();
            for (const texture of roadTextureCache.values()) texture.dispose();
            roadTextureCache = new Map();
        },
    };
}
