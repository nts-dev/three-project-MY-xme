import { getActiveTerrain } from "../../threejs/terrain/terrainData";
import useLiveGps from "../livegps/liveGpsStore";

// Where the scene is in the world, for the sky (sun, moon), the site clock and the weather: the map's
// centre, or, while Live GPS shows the avatar far from the map (the device in another place or
// country), the device's location (rounded to ~1 km, see liveGpsStore awayLocation).

/** { lat, lon } of the scene's place, or null without a map. */
export function sceneLocation() {
    const away = useLiveGps.getState().awayLocation;
    if (away) return away;
    const terrain = getActiveTerrain();
    const anchor = terrain?.world?.frame?.anchor || terrain?.anchor;
    return Number.isFinite(anchor?.lat) && Number.isFinite(anchor?.lon) ? { lat: anchor.lat, lon: anchor.lon } : null;
}
