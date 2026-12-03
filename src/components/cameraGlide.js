import * as THREE from "three";
import useGame from "../hooks/useGame";

// The free camera gliding to a view ({ position: [x, y, z], target: [x, y, z] }, scene metres), with
// the orbit controls. Returns a function that stops the glide. Time advances at most 1/30 s per frame,
// so a slow frame slows the glide instead of making it jump.

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export function glideCameraTo(view, durationMs = 1600) {
    const controls = useGame.getState().orbitControlsRef?.current;
    const camera = controls?.object;
    if (!controls || !camera) return () => {};
    const fromPosition = camera.position.clone();
    const fromTarget = controls.target.clone();
    const toPosition = new THREE.Vector3(...view.position);
    const toTarget = new THREE.Vector3(...view.target);
    let frame = 0;
    let elapsed = 0;
    let last = performance.now();
    const step = (now) => {
        elapsed += Math.min(now - last, 1000 / 30);
        last = now;
        const t = ease(Math.min(1, elapsed / durationMs));
        camera.position.lerpVectors(fromPosition, toPosition, t);
        controls.target.lerpVectors(fromTarget, toTarget, t);
        controls.update();
        if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
}
