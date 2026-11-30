// A project's building model fitted, in plan, to the real building on the terrain map: rotated about
// the vertical and scaled east-west / north-south (heights, and so the floor levels, unchanged).
//   yawDeg: rotation (three.js, about +y: negative turns it clockwise seen from above)
//   scale:  [along the model's x, along its z]
//   pivot:  a model point (x, z) ...  to: ... and the scene point it lands on.
// 126 (TradeStar Kenya): on the photo the property runs ~34 m from the street (west, by the parked
// cars) to the east roof edge, the roof ~15.2 m deep, turned ~5 degrees clockwise; the model's top
// storeys are 34.7 x 18.7 m, square to the axes. Its north-west corner sits on the street edge.
const MODEL_PLACEMENTS = {
    126: { yawDeg: -5, scale: [0.98, 0.815], pivot: [-5.3, 0], to: [-4, -0.4] },
};

export function modelPlacement(projectId) {
    return MODEL_PLACEMENTS[String(projectId ?? "").trim().replace(/_L\d+$/i, "")] || null;
}

const rotate = (yawDeg, x, z) => {
    const a = (yawDeg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [x * c + z * s, -x * s + z * c]; // as Object3D.rotation.y
};

/** A model point (x, z) in the scene. */
export function placeModelPoint(placement, x, z) {
    if (!placement) return [x, z];
    const { yawDeg, scale, pivot, to } = placement;
    const [rx, rz] = rotate(yawDeg, (x - pivot[0]) * scale[0], (z - pivot[1]) * scale[1]);
    return [to[0] + rx, to[1] + rz];
}

/** A model direction (x, z) in the scene (unit length). */
export function placeModelDirection(placement, x, z) {
    if (!placement) return [x, z];
    const [rx, rz] = rotate(placement.yawDeg, x * placement.scale[0], z * placement.scale[1]);
    const length = Math.hypot(rx, rz) || 1;
    return [rx / length, rz / length];
}

/** Sets the model root's transform (position / rotation / scale) for the placement, or back to none. */
export function applyModelPlacement(object, placement) {
    if (!placement) {
        object.position.set(0, 0, 0);
        object.rotation.set(0, 0, 0);
        object.scale.set(1, 1, 1);
    } else {
        const [x, z] = placeModelPoint(placement, 0, 0);
        object.position.set(x, 0, z);
        object.rotation.set(0, (placement.yawDeg * Math.PI) / 180, 0);
        object.scale.set(placement.scale[0], 1, placement.scale[1]);
    }
    object.updateMatrixWorld(true);
}
