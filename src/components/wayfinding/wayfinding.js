import { create } from "zustand";
import useGame from "../../hooks/useGame";
import { sceneAssets } from "../../threejs/player/puzzle/character/Constants";
import { buildIndex } from "../buildingSearchIndex";
import useGpsRouteTest, { isPlace } from "../livegps/gpsRouteTest";

// Wayfinding: "directions to <building>" from where you are (the avatar in character / first-person
// view, else the point the camera looks at), from the nearest named building. The route is planned and
// walked by the GPS route walk (gpsRouteTest.js: Google walking directions or the map's streets, the
// blue line, the avatar held on it); this keeps its test panel closed and shows DirectionsCard instead.

/** Where "you" are: the avatar when walking, else the camera's look-at point. { x, z } or null. */
export function currentPlace() {
    const game = useGame.getState();
    if (game.character || game.firstPerson) {
        try {
            const p = game.characterRef?.translation?.();
            if (p) return { x: p.x, z: p.z };
        } catch {
            // body being replaced: fall back to the camera
        }
    }
    const target = game.orbitControlsRef?.current?.target;
    return target ? { x: target.x, z: target.z } : null;
}

/** The named building nearest to (x, z), other than `excludeId`: { id, name } or null. */
export function nearestPlace(point, excludeId) {
    if (!point) return null;
    let best = null;
    let bestDistance = Infinity;
    for (const item of buildIndex()) {
        if (item.id === excludeId || !isPlace(item)) continue;
        const position = sceneAssets[item.id]?.position;
        if (!position) continue;
        const distance = Math.hypot(position.x - point.x, position.z - point.z);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = { id: item.id, name: item.name };
        }
    }
    return best;
}

export const useDirections = create((set, get) => ({
    target: null, // { id, name }
    from: null, // { id, name }
    error: "",

    /** Plans the route from the nearest building to `target` ({ id, name }) and shows it. */
    async directionsTo(target) {
        const from = nearestPlace(currentPlace(), target.id);
        if (!from) {
            set({ target, from: null, error: "Your position on the map is not known yet." });
            return;
        }
        set({ target, from, error: "" });
        const walk = useGpsRouteTest.getState();
        walk.stop(true);
        walk.setPlan({ from: from.name, fromId: from.id, to: target.name, toId: target.id });
        const route = await walk.plan();
        useGpsRouteTest.setState({ open: false }); // the directions card, not the test panel
        if (get().target?.id !== target.id) return; // another destination was chosen meanwhile
        if (!route) set({ error: useGpsRouteTest.getState().error || "No route to this building." });
    },

    /** The avatar walks the planned route (character view). */
    walk() {
        const walk = useGpsRouteTest.getState();
        const route = walk.route;
        if (!route || !walk.start(route.test, "sim", route)) return;
        useGpsRouteTest.setState({ open: false });
        const game = useGame.getState();
        game.setButtonMode?.("Play mode");
        game.setFirstPerson?.(false);
        game.setCharacter?.(true);
    },

    stop() {
        useGpsRouteTest.getState().stop(true);
    },

    close() {
        useGpsRouteTest.getState().close();
        set({ target: null, from: null, error: "" });
    },
}));
