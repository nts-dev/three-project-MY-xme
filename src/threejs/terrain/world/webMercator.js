// Web Mercator ("slippy map") maths for the endless world terrain.
// Unit coordinates: u (west 0 -> east 1), v (north 0 -> south 1), same as map tile pixels.
// Scene: x = east, z = south, y = up, in metres at the anchor latitude.

export const EARTH_CIRCUMFERENCE = 40075016.686;
const DEG = Math.PI / 180;

export function geoToUnit(lat, lon) {
    const sin = Math.sin(lat * DEG);
    return {
        u: (lon + 180) / 360,
        v: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
    };
}

export function unitToGeo(u, v) {
    const n = Math.PI * (1 - 2 * v);
    return { lat: Math.atan(Math.sinh(n)) / DEG, lon: u * 360 - 180 };
}

/**
 * The scene frame: the anchor (lat/lon) is scene 0,0. Mercator is scaled by cos(anchor latitude)
 * so one scene unit is one metre around the anchor (the error grows slowly with distance in
 * latitude: about 0.5% at 100 km near the equator).
 *
 * geoOffset [east, south] metres: where the scene (aligned to its ground photo, Esri) sits apart from
 * true coordinates (GPS, Google's maps, routes and Street View): the true position of a scene point
 * is the photo's position of that point moved by the offset. geoToScene / sceneToGeo are the true
 * conversions (GPS, Google); the photo, terrain and the map's own data (bridges, roads) use
 * unitToScene / sceneToUnit / rawGeoToScene / rawSceneToGeo.
 */
export function createWorldFrame(anchor, geoOffset = null, geoWarp = null) {
    const origin = geoToUnit(anchor.lat, anchor.lon);
    const metersPerUnit = EARTH_CIRCUMFERENCE * Math.cos(anchor.lat * DEG);
    const [offsetX, offsetZ] = Array.isArray(geoWarp?.base)
        ? geoWarp.base.map((v) => Number(v) || 0)
        : Array.isArray(geoOffset) ? geoOffset.map((v) => Number(v) || 0) : [0, 0];
    const offsetAt = makeGeoWarp(geoWarp, offsetX, offsetZ);
    return {
        anchor,
        origin,
        metersPerUnit,
        geoOffset: [offsetX, offsetZ],
        unitToScene: (u, v) => ({ x: (u - origin.u) * metersPerUnit, z: (v - origin.v) * metersPerUnit }),
        sceneToUnit: (x, z) => ({ u: origin.u + x / metersPerUnit, v: origin.v + z / metersPerUnit }),
        rawGeoToScene(lat, lon) {
            const { u, v } = geoToUnit(lat, lon);
            return this.unitToScene(u, v);
        },
        rawSceneToGeo(x, z) {
            const { u, v } = this.sceneToUnit(x, z);
            return unitToGeo(u, v);
        },
        geoToScene(lat, lon) {
            const q = this.rawGeoToScene(lat, lon);
            // The scene point p whose true position is q: p + offset(p) = q (a few steps: the
            // offset changes slowly, at most ~0.3 m per metre).
            let x = q.x - offsetX;
            let z = q.z - offsetZ;
            for (let i = 0; i < 6; i++) {
                const d = offsetAt(x, z);
                x = q.x - d[0];
                z = q.z - d[1];
            }
            return { x, z };
        },
        sceneToGeo(x, z) {
            const d = offsetAt(x, z);
            return this.rawSceneToGeo(x + d[0], z + d[1]);
        },
        /** The offset [east, south] metres from the photo's position to the true one at (x, z). */
        geoOffsetAt: (x, z) => offsetAt(x, z),
    };
}

/**
 * geoWarp: a correction on a grid (fitted to Google's roads along every street of the map) on top
 * of the base offset: { base: [x, z], origin: [x0, z0], cell, nx, nz, dx: [...], dz: [...] }
 * (row-major, nx per row); bilinear between the nodes, the edge nodes' values beyond the grid.
 */
function makeGeoWarp(warp, baseX, baseZ) {
    const ok = warp && Number(warp.cell) > 0 && warp.nx > 1 && warp.nz > 1
        && Array.isArray(warp.dx) && Array.isArray(warp.dz) && warp.dx.length === warp.nx * warp.nz;
    if (!ok) return () => [baseX, baseZ];
    const { origin: [x0, z0], cell, nx, nz, dx, dz } = warp;
    return (x, z) => {
        const fx = Math.min(nx - 1, Math.max(0, (x - x0) / cell));
        const fz = Math.min(nz - 1, Math.max(0, (z - z0) / cell));
        const i = Math.min(nx - 2, Math.floor(fx));
        const j = Math.min(nz - 2, Math.floor(fz));
        const u = fx - i;
        const v = fz - j;
        const k = j * nx + i;
        const w00 = (1 - u) * (1 - v), w10 = u * (1 - v), w01 = (1 - u) * v, w11 = u * v;
        return [
            baseX + w00 * dx[k] + w10 * dx[k + 1] + w01 * dx[k + nx] + w11 * dx[k + nx + 1],
            baseZ + w00 * dz[k] + w10 * dz[k + 1] + w01 * dz[k + nx] + w11 * dz[k + nx + 1],
        ];
    };
}

export const tileKey = (z, x, y) => `${z}/${x}/${y}`;
