import { useEffect, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import useGame from "../../hooks/useGame";
import { getTerrainHeightAt } from "../terrain/terrainData";
import { cancelCameraFlight, useCameraFlight } from "./cameraFlightRequests";

// Flies the free (orbit) camera for a request of cameraFlightRequests.js: framing a path (the route search's
// blue line) from above at an angle, looking along it. Eased over FLIGHT_S; the user touching,
// dragging or scrolling the view cancels it (the view is theirs again). Not in the character /
// first-person views (they place the camera themselves).

const FLIGHT_S = 1.6;
const PITCH = THREE.MathUtils.degToRad(52); // looking down this much
const MARGIN = 1.35; // room round the path
const MIN_DISTANCE = 30;

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** The camera pose framing the points (scene x / z) for this camera. */
function framePoints(points, camera) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of points) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
    }
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const ground = getTerrainHeightAt(cx, cz) ?? 0;
    const target = new THREE.Vector3(cx, ground, cz);

    // Looking along the path (start to end): it runs up the screen.
    const first = points[0];
    const last = points[points.length - 1];
    let dx = last.x - first.x;
    let dz = last.z - first.z;
    const length = Math.hypot(dx, dz);
    if (length < 1) {
        dx = 0;
        dz = -1;
    } else {
        dx /= length;
        dz /= length;
    }
    // Extent along the view direction and across it.
    let along = 0;
    let across = 0;
    for (const p of points) {
        const rx = p.x - cx;
        const rz = p.z - cz;
        along = Math.max(along, Math.abs(rx * dx + rz * dz));
        across = Math.max(across, Math.abs(rx * -dz + rz * dx));
    }
    const vfov = THREE.MathUtils.degToRad(camera.fov || 50);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (camera.aspect || 1));
    const fitAcross = (across * MARGIN) / Math.tan(hfov / 2);
    const fitAlong = (along * MARGIN * Math.sin(PITCH)) / Math.tan(vfov / 2) + along * Math.cos(PITCH) * 0.5;
    const distance = Math.max(MIN_DISTANCE, fitAcross, fitAlong);
    const position = new THREE.Vector3(
        cx - dx * Math.cos(PITCH) * distance,
        ground + Math.sin(PITCH) * distance,
        cz - dz * Math.cos(PITCH) * distance
    );
    return { position, target };
}

export default function CameraFlightDirector() {
    const camera = useThree((s) => s.camera);
    const controls = useThree((s) => s.controls);
    const gl = useThree((s) => s.gl);
    const flight = useRef(null); // { id, fromPos, fromTarget, toPos, toTarget, start }

    // The user taking the view back.
    useEffect(() => {
        const element = gl.domElement;
        const stop = () => {
            if (flight.current || useCameraFlight.getState().request) {
                flight.current = null;
                cancelCameraFlight();
            }
        };
        element.addEventListener("pointerdown", stop);
        element.addEventListener("wheel", stop, { passive: true });
        return () => {
            element.removeEventListener("pointerdown", stop);
            element.removeEventListener("wheel", stop);
        };
    }, [gl]);

    useFrame(() => {
        const orbit = controls || window.__editorThree?.controls;
        const { character, firstPerson } = useGame.getState();
        const request = useCameraFlight.getState().request;
        if (character || firstPerson) {
            // The avatar's views hold the camera: a pending flight is dropped (not flown later).
            flight.current = null;
            if (request) cancelCameraFlight();
            return;
        }
        if (!orbit?.target) return;
        const now = performance.now();
        if (request && (!flight.current || flight.current.id !== request.id)) {
            if (now < (request.at || 0)) return;
            const pose = request.kind === "points" ? framePoints(request.points, camera) : { position: request.position, target: request.target };
            flight.current = {
                id: request.id,
                fromPos: camera.position.clone(),
                fromTarget: orbit.target.clone(),
                toPos: pose.position,
                toTarget: pose.target,
                start: now,
            };
        }
        const f = flight.current;
        if (!f) return;
        const t = Math.min(1, (now - f.start) / (FLIGHT_S * 1000));
        const e = ease(t);
        camera.position.lerpVectors(f.fromPos, f.toPos, e);
        orbit.target.lerpVectors(f.fromTarget, f.toTarget, e);
        camera.lookAt(orbit.target);
        orbit.update?.();
        if (t >= 1) {
            flight.current = null;
            cancelCameraFlight();
        }
    });

    return null;
}
