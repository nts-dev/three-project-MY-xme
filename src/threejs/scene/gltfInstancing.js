import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// The scene instancer (r3fInstancePattern.jsx) was written for FBX buildings: it draws ONE mesh per model
// (fbx.children[0]), expects that mesh in centimetres (it scales by 0.01) and Z-up under a -90 degree X
// rotation (it turns instances about the mesh's own Z axis and sizes Width / Height on its Y / Z).
// A glTF / GLB is in metres, Y-up, and usually made of many meshes, so only its first part showed, at a
// hundredth of its size. This turns such a model into that FBX form: all its meshes merged into one
// (each part keeps its material, as a geometry group), converted to centimetres and Z-up, under the same
// -90 degree X rotation, so it renders and places exactly like the FBX models.

// (x, y, z) metres, Y-up -> (x, -z, y) centimetres: a proper rotation, so normals stay correct.
const TO_FBX_FORM = new THREE.Matrix4().set(
    100, 0, 0, 0,
    0, 0, -100, 0,
    0, 100, 0, 0,
    0, 0, 0, 1,
);

/** Returns a Group holding one merged mesh in the FBX form, or `root` unchanged when it cannot or need not be. */
export function gltfForInstancing(root, name = "") {
    if (!root || root.animations?.length) return root;
    root.updateMatrixWorld(true);
    const meshes = [];
    let skinned = false;
    root.traverse((child) => {
        if (child.isSkinnedMesh) skinned = true;
        else if (child.isMesh && child.geometry?.attributes?.position) meshes.push(child);
    });
    if (skinned || !meshes.length) return root;

    const parts = [];
    const materials = [];
    for (const mesh of meshes) {
        const source = mesh.geometry;
        const meshMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        // one part per material group (or the whole mesh)
        const groups = Array.isArray(mesh.material) && source.groups.length
            ? source.groups
            : [{ start: 0, count: source.index ? source.index.count : source.attributes.position.count, materialIndex: 0 }];
        for (const group of groups) {
            let geometry = source.index ? source.toNonIndexed() : source.clone();
            if (source.index || groups.length > 1) {
                // keep only this group's triangles (non-indexed: vertex ranges)
                const start = group.start;
                const end = Math.min(geometry.attributes.position.count, group.start + group.count);
                const sliced = new THREE.BufferGeometry();
                for (const key of ["position", "normal", "uv"]) {
                    const attribute = geometry.attributes[key];
                    if (attribute) sliced.setAttribute(key, new THREE.BufferAttribute(attribute.array.slice(start * attribute.itemSize, end * attribute.itemSize), attribute.itemSize));
                }
                geometry.dispose();
                geometry = sliced;
            }
            for (const key of Object.keys(geometry.attributes)) {
                if (!["position", "normal", "uv"].includes(key)) geometry.deleteAttribute(key);
            }
            if (!geometry.attributes.normal) geometry.computeVertexNormals();
            if (!geometry.attributes.uv) geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2));
            geometry.morphAttributes = {};
            geometry.applyMatrix4(mesh.matrixWorld);
            geometry.applyMatrix4(TO_FBX_FORM);
            parts.push(geometry);
            materials.push(meshMaterials[group.materialIndex ?? 0] || meshMaterials[0]);
        }
    }
    const merged = mergeGeometries(parts, true);
    for (const part of parts) part.dispose();
    if (!merged) return root;
    merged.computeBoundingBox();
    merged.computeBoundingSphere();

    const mesh = new THREE.Mesh(merged, materials.length === 1 ? materials[0] : materials);
    mesh.name = String(name || root.name || "model").replace(/\s+/g, "");
    mesh.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const group = new THREE.Group();
    group.name = root.name;
    group.animations = [];
    group.add(mesh);
    root.traverse((child) => {
        if (child.isMesh) child.geometry?.dispose();
    });
    return group;
}
