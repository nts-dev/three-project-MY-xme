import { create } from "zustand";

// Camera flights for the free (orbit) camera: a request made anywhere (e.g. the route search framing
// its path), flown by CameraFlightDirector.jsx inside the scene: smoothly, and cancelled as soon as the user
// touches / drags / scrolls the view.

export const useCameraFlight = create(() => ({
    request: null, // { id, kind: "points", points: [{x, z}], delayMs } | { id, kind: "pose", position, target }
}));

let nextId = 1;

/**
 * Frames a path (scene points { x, z }) from above at an angle, looking along it from its start, so
 * the whole path is in view. delayMs: wait first (e.g. for a view switch to settle).
 */
export function frameRoute(points, delayMs = 0) {
    if (!points?.length) return;
    useCameraFlight.setState({ request: { id: nextId++, kind: "points", points, at: performance.now() + delayMs } });
}

export function cancelCameraFlight() {
    useCameraFlight.setState({ request: null });
}
