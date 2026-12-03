import { useEffect } from "react";
import * as THREE from "three";
import useGame from "../hooks/useGame";
import { useSceneLoadStore } from "./loading/sceneLoadStore";
import { linkedUnit, linkedView } from "./deepLink";
import { buildIndex, findBuildingMatches } from "./buildingSearchIndex";

// Applies a shared link (deepLink.js) when the opened map is ready: the camera glides to the linked
// view, or to the front of the linked building (as the building search does). Once per opening.

const GLIDE_MS = 1600;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export default function DeepLinkView({ projectId }) {
    useEffect(() => {
        const view = linkedView();
        const unit = linkedUnit();
        if (!projectId || (!view && !unit)) return undefined;
        let applied = false;
        let frame = 0;

        const apply = () => {
            if (applied) return;
            applied = true;
            if (view) {
                const controls = useGame.getState().orbitControlsRef?.current;
                const camera = controls?.object;
                if (!controls || !camera) return;
                const fromPosition = camera.position.clone();
                const fromTarget = controls.target.clone();
                const toPosition = new THREE.Vector3(...view.position);
                const toTarget = new THREE.Vector3(...view.target);
                const started = performance.now();
                const step = (now) => {
                    const t = ease(Math.min(1, (now - started) / GLIDE_MS));
                    camera.position.lerpVectors(fromPosition, toPosition, t);
                    controls.target.lerpVectors(fromTarget, toTarget, t);
                    controls.update();
                    if (t < 1) frame = requestAnimationFrame(step);
                };
                frame = requestAnimationFrame(step);
                return;
            }
            const match = findBuildingMatches(unit, buildIndex())[0];
            if (!match) {
                console.warn(`[deep link] no building matches "${unit}"`);
                return;
            }
            useGame.getState().setSearchItem({ id: match.id, noZoom: false, view: "building-front", requestId: Date.now() });
        };

        const isReady = (state) => state.projectId === String(projectId) && state.mapReadyAt;
        if (isReady(useSceneLoadStore.getState())) apply();
        const unsubscribe = useSceneLoadStore.subscribe((state) => { if (isReady(state)) apply(); });
        return () => {
            unsubscribe();
            cancelAnimationFrame(frame);
        };
    }, [projectId]);

    return null;
}
