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
export function createWorldFrame(anchor, geoOffset = null) {
    const origin = geoToUnit(anchor.lat, anchor.lon);
    const metersPerUnit = EARTH_CIRCUMFERENCE * Math.cos(anchor.lat * DEG);
    const [offsetX, offsetZ] = Array.isArray(geoOffset) ? geoOffset.map((v) => Number(v) || 0) : [0, 0];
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
            const p = this.rawGeoToScene(lat, lon);
            return { x: p.x - offsetX, z: p.z - offsetZ };
        },
        sceneToGeo(x, z) {
            return this.rawSceneToGeo(x + offsetX, z + offsetZ);
        },
    };
}

export const tileKey = (z, x, y) => `${z}/${x}/${y}`;
