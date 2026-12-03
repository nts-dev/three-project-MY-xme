import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { isReadyToCompile, useSceneLoadStore } from "./sceneLoadStore";

// The last loading step: every shader of the opened scene compiled behind the loading screen, so
// nothing freezes the first time a model comes into view (Firefox compiles one shader at a time on
// the page's thread). Things hidden by distance / decor culling are shown for the compile only.
// Runs once per opening; the overlay fades when it is done (sceneLoadStore.compiled).

export default function ScenePrecompile({ projectId }) {
    const gl = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const camera = useThree((state) => state.camera);

    useEffect(() => {
        if (!projectId) return undefined;
        let running = false;
        let cancelled = false;
        const run = async () => {
            running = true;
            const hidden = [];
            scene.traverse((object) => {
                // Culled models (not the editor's helpers): back on for the compile.
                if (!object.visible && (object.isMesh || object.isGroup) && (object.isInstancedMesh || object.userData?.distanceCulled !== undefined || object.parent?.name?.startsWith?.("category:"))) {
                    hidden.push(object);
                    object.visible = true;
                }
            });
            const started = performance.now();
            try {
                await (gl.compileAsync ? gl.compileAsync(scene, camera) : Promise.resolve(gl.compile(scene, camera)));
            } catch (error) {
                console.warn("[ScenePrecompile] compile failed", error);
            } finally {
                for (const object of hidden) object.visible = false;
            }
            if (cancelled) return;
            console.info(`[ScenePrecompile] ${gl.info.programs?.length ?? "?"} shader programs ready in ${Math.round(performance.now() - started)} ms`);
            useSceneLoadStore.getState().setCompiled(projectId);
        };
        const check = (state) => {
            if (running || state.projectId !== String(projectId) || state.compiled || !isReadyToCompile(state)) return;
            // A frame first, so the loading screen shows its "Preparing graphics" step.
            requestAnimationFrame(() => { if (!cancelled) run(); });
            running = true;
        };
        check(useSceneLoadStore.getState());
        const unsubscribe = useSceneLoadStore.subscribe(check);
        return () => { cancelled = true; unsubscribe(); };
    }, [projectId, gl, scene, camera]);

    return null;
}
