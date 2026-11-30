import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import useGame from "../../hooks/useGame";
import { applyModelPlacement, modelPlacement } from "./modelPlacement";

// Fits the project's model (the "sceneObj" root) to the real building on the map: modelPlacement.js.
// Not in Edit Mode: assets are edited and saved in the model's own coordinates.
const CHECK_MS = 1000;

/** The project's model placement as shown now (none in Edit Mode). */
export function useModelPlacement(projectId) {
    const editing = useGame((state) => state.buttonMode === "Edit Mode");
    return editing ? null : modelPlacement(projectId);
}

export default function ProjectModelPlacement({ projectId }) {
    const scene = useThree((state) => state.scene);
    const placement = useModelPlacement(projectId);

    useEffect(() => {
        if (!placement) return undefined;
        let placed = null;
        const check = () => {
            const root = scene.getObjectByName("sceneObj");
            if (!root) return;
            // Placed once; again if the root is recreated or its transform reset.
            if (root === placed && root.userData.modelPlacement === placement && root.scale.x === placement.scale[0]) return;
            applyModelPlacement(root, placement);
            root.userData.modelPlacement = placement;
            placed = root;
        };
        check();
        const timer = setInterval(check, CHECK_MS);
        return () => {
            clearInterval(timer);
            if (placed) {
                applyModelPlacement(placed, null);
                delete placed.userData.modelPlacement;
            }
        };
    }, [scene, placement]);

    return null;
}
