import * as THREE from "three";

// Animated (skinned) models far from the scene origin: three.js sends each bone's world matrix to
// the GPU (float32, ~7 significant digits) and cancels the model's position out only there, so
// thousands of km from the origin (Live GPS putting the avatar in another country than the map) the
// avatar tears into spikes (~0.5 m steps at 7000 km). Here each bone's matrix is made relative to
// the model on the CPU (double precision), so only small numbers reach the GPU: exact anywhere.
// (Ordinary meshes are already exact far out: three.js builds their model-view matrix on the CPU.)

const BIND_KEY = "stableSkinningBind"; // the mesh's original bind matrix (kept by clones too)
const stable = new WeakSet<THREE.Skeleton>();

/** Makes the skinned meshes under `root` precise far from the origin (clones included). */
export function stabilizeSkinning(root: THREE.Object3D | null | undefined) {
    if (!root) return;
    const bySkeleton = new Map<THREE.Skeleton, THREE.SkinnedMesh[]>();
    root.traverse((object: any) => {
        if (!object.isSkinnedMesh || !object.skeleton || stable.has(object.skeleton)) return;
        const list = bySkeleton.get(object.skeleton) || [];
        list.push(object);
        bySkeleton.set(object.skeleton, list);
    });
    const bindOf = (mesh: THREE.SkinnedMesh) => {
        const kept = mesh.userData[BIND_KEY];
        return Array.isArray(kept) ? new THREE.Matrix4().fromArray(kept) : mesh.bindMatrix.clone();
    };
    for (const [skeleton, meshes] of bySkeleton) {
        // A skeleton shared by meshes bound differently cannot use one relative set of matrices.
        const bind = bindOf(meshes[0]);
        if (!meshes.every((mesh) => bindOf(mesh).equals(bind))) continue;
        const mesh = meshes[0];
        const toMesh = new THREE.Matrix4();
        const offset = new THREE.Matrix4();
        const identity = new THREE.Matrix4();
        skeleton.update = function update() {
            toMesh.copy(mesh.matrixWorld).invert();
            const { bones, boneInverses, boneMatrices } = this;
            for (let i = 0; i < bones.length; i++) {
                // The bone's move since binding, in the mesh's own space (bind matrix folded in).
                offset.multiplyMatrices(bones[i] ? bones[i].matrixWorld : identity, boneInverses[i]).premultiply(toMesh).multiply(bind);
                offset.toArray(boneMatrices, i * 16);
            }
            if (this.boneTexture) this.boneTexture.needsUpdate = true;
        };
        stable.add(skeleton);
        for (const skinned of meshes) {
            skinned.userData[BIND_KEY] = bind.toArray();
            // The relative matrices already hold the binding: the shader's bind matrices are identity.
            skinned.bindMode = THREE.DetachedBindMode;
            skinned.bindMatrix.identity();
            skinned.bindMatrixInverse.identity();
            // Its bounds would be computed the old way (from the bind matrix): never culled instead.
            skinned.frustumCulled = false;
        }
    }
}
