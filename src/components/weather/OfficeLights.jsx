import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mapBuildingLodGeometries } from "../../threejs/lighting/buildingLod";
import { ambientLightLevel, useSkyStore, useWeatherStore } from "./weatherStore";
import { isOpenAt, parseOpeningHours } from "./openingHours";
import { siteClock } from "./siteClock";

// Office lights: the inside of a unit is lit while the company is open (its "Opening Hours" at the
// site's clock, or ?time=) and dark when it is closed (or the hours are not known). Seen through the
// windows at dusk and at night; faint in daylight.
// No light sources and no extra draw calls: fake ceiling lights, done in the materials (one compile
// each, at load).
// - The assets inside an open unit (furniture, machines, people…) are lit by a grid of ceiling lights:
//   warm pools of light, strongest on surfaces facing up. The open units nearest the camera
//   (MAX_LIT_UNITS) are handed to those materials as boxes (world -> unit model space + bounds).
// - The unit model itself: its floors / stairs get the same ceiling light, its inner walls only a faint
//   bounce (they no longer glow evenly), the glass front glows (the lit inside seen from outside).
//   Switched per instance by a 0 / 1 attribute, rewritten only when a company opens or closes
//   (checked every CHECK_SECONDS).

const MODEL = /^MalaysiaEnvironmentBuildings/;
const SCAN_SECONDS = 4;
const CHECK_SECONDS = 30;
const INSET = 1.0; // model units (~metres): walls, recessed fronts and window frames this close to the outside stay unlit
const ROOF_INSET = 0.35;
const LIGHT_COLOR = new THREE.Color("#ffe1b0"); // warm white office lighting
// Indoor light strength by outdoor light level (ambientLightLevel 0 dark .. 1 bright day).
const DAY_STRENGTH = 0.12;
const NIGHT_STRENGTH = 1.0;
const MAX_LIT_UNITS = 8; // open units whose insides light their assets (the nearest to the camera)
const RESORT_DISTANCE = 15; // metres the camera moves before the nearest open units are picked again

const officeUniforms = {
    uOfficeLevel: { value: 0 },
    uOfficeColor: { value: LIGHT_COLOR.clone() },
    uOfficeUnits: { value: 0 },
    uOfficeUnitInverse: { value: Array.from({ length: MAX_LIT_UNITS }, () => new THREE.Matrix4()) },
    uOfficeUnitMin: { value: Array.from({ length: MAX_LIT_UNITS }, () => new THREE.Vector3()) },
    uOfficeUnitMax: { value: Array.from({ length: MAX_LIT_UNITS }, () => new THREE.Vector3()) },
};

// Ceiling lights on a grid (model units, the unit's floor plan): pools of light under each, a fill
// between them; surfaces facing up get the most (lit from above), sides some, undersides little.
// `p` is the point in the unit's model space (z up), `upness` the surface's world normal . up.
const CEILING_LIGHT_GLSL = `
    float officeCeilingLight(vec3 p, float upness) {
        vec2 d = (fract(p.xy / 4.0) - 0.5) * 4.0;
        float pool = 0.6 + 0.4 * exp(-dot(d, d) / 3.0);
        float facing = 0.3 + 0.7 * clamp(upness, 0.0, 1.0);
        return pool * facing;
    }`;

/** Adds the office light to a unit material: warm light inside `box` (model space), per instance. */
function applyOfficeLight(material, box) {
    if (!material || material.userData.officeLight) return;
    material.userData.officeLight = true;
    const glass = /glass/i.test(material.name || "");
    const local = {
        uOfficeMin: { value: new THREE.Vector3(box.min.x + INSET, box.min.y + INSET, box.min.z) },
        uOfficeMax: { value: new THREE.Vector3(box.max.x - INSET, box.max.y - INSET, box.max.z - ROOF_INSET) },
        uOfficeGlass: { value: glass ? 1 : 0 },
    };
    local.uOfficeMin.value.z = box.min.z + 0.02; // ground floor included (the shell's bottom is the ground)
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
        previous?.(shader, renderer);
        Object.assign(shader.uniforms, officeUniforms, local);
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", `#include <common>
                attribute float aOfficeLit;
                varying float vOfficeLit;
                varying vec3 vOfficeLocal;`)
            .replace("#include <begin_vertex>", `#include <begin_vertex>
                vOfficeLit = aOfficeLit;
                vOfficeLocal = position;`);
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", `#include <common>
                varying float vOfficeLit;
                varying vec3 vOfficeLocal;
                uniform float uOfficeLevel;
                uniform vec3 uOfficeColor;
                uniform vec3 uOfficeMin;
                uniform vec3 uOfficeMax;
                uniform float uOfficeGlass;
                ${CEILING_LIGHT_GLSL}`)
            .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
                if (vOfficeLit > 0.5 && uOfficeLevel > 0.0) {
                    if (uOfficeGlass > 0.5) {
                        totalEmissiveRadiance += uOfficeColor * 0.7 * uOfficeLevel;
                    } else {
                        vec3 inside = step(uOfficeMin, vOfficeLocal) * step(vOfficeLocal, uOfficeMax);
                        float upness = (vec4(normal, 0.0) * viewMatrix).y; // world normal . up
                        // Floors / stairs: the ceiling light; walls and ceilings: a faint bounce only.
                        float light = upness > 0.5 ? officeCeilingLight(vOfficeLocal, upness) : 0.12;
                        totalEmissiveRadiance += diffuseColor.rgb * uOfficeColor * uOfficeLevel * light * inside.x * inside.y * inside.z;
                    }
                }`);
    };
    const previousKey = material.customProgramCacheKey?.bind(material);
    material.customProgramCacheKey = () => `${previousKey ? previousKey() : ""}|office`;
    material.needsUpdate = true;
}

/**
 * Adds the fake ceiling lights to an asset's material (anything placed in the scene that is not a unit
 * model): lit where it stands inside one of the open units handed over in uOfficeUnit*. Called by the
 * scene loader as each asset is built (one shader compile); the scan below catches anything else.
 */
export function applyInteriorLight(material) {
    if (!material || material.userData.interiorLight || material.userData.officeLight) return;
    if (!(material.isMeshStandardMaterial || material.isMeshPhongMaterial || material.isMeshLambertMaterial)) return;
    material.userData.interiorLight = true;
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
        previous?.(shader, renderer);
        Object.assign(shader.uniforms, officeUniforms);
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", `#include <common>
                varying vec3 vInteriorWorld;`)
            .replace("#include <project_vertex>", `#include <project_vertex>
                vec4 interiorWorld = vec4(transformed, 1.0);
                #ifdef USE_INSTANCING
                    interiorWorld = instanceMatrix * interiorWorld;
                #endif
                vInteriorWorld = (modelMatrix * interiorWorld).xyz;`);
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", `#include <common>
                varying vec3 vInteriorWorld;
                uniform float uOfficeLevel;
                uniform vec3 uOfficeColor;
                uniform int uOfficeUnits;
                uniform mat4 uOfficeUnitInverse[${MAX_LIT_UNITS}];
                uniform vec3 uOfficeUnitMin[${MAX_LIT_UNITS}];
                uniform vec3 uOfficeUnitMax[${MAX_LIT_UNITS}];
                ${CEILING_LIGHT_GLSL}`)
            .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
                if (uOfficeLevel > 0.0 && uOfficeUnits > 0) {
                    float upness = (vec4(normal, 0.0) * viewMatrix).y; // world normal . up
                    for (int i = 0; i < ${MAX_LIT_UNITS}; i++) {
                        if (i >= uOfficeUnits) break;
                        vec3 p = (uOfficeUnitInverse[i] * vec4(vInteriorWorld, 1.0)).xyz;
                        if (all(greaterThanEqual(p, uOfficeUnitMin[i])) && all(lessThanEqual(p, uOfficeUnitMax[i]))) {
                            totalEmissiveRadiance += diffuseColor.rgb * uOfficeColor * uOfficeLevel * officeCeilingLight(p, upness);
                            break;
                        }
                    }
                }`);
    };
    const previousKey = material.customProgramCacheKey?.bind(material);
    material.customProgramCacheKey = () => `${previousKey ? previousKey() : ""}|interiorLight`;
    material.needsUpdate = true;
}

/** The building shell (outer walls) of the model: bounds of its "Dark grey" faces, in model space. */
function shellBox(geometry, materials) {
    const index = materials.findIndex((material) => /dark\s*grey/i.test(material?.name || ""));
    const group = geometry.groups.find((g) => g.materialIndex === index);
    const position = geometry.attributes.position;
    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    const start = group ? group.start : 0;
    const end = group ? group.start + group.count : (geometry.index ? geometry.index.count : position.count);
    for (let i = start; i < end; i++) {
        const vertex = geometry.index ? geometry.index.getX(i) : i;
        box.expandByPoint(point.fromBufferAttribute(position, vertex));
    }
    return box;
}

/**
 * A geometry for `mesh` with its own per-instance aOfficeLit and every other attribute shared with
 * the original (no copies: the GPU buffers are the same). The spatial batches share one geometry,
 * so each needs its own wrapper for its own instances.
 */
function litGeometry(source, lit) {
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(source.index);
    for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
    for (const group of source.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    geometry.boundingBox = source.boundingBox;
    geometry.boundingSphere = source.boundingSphere;
    geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
    geometry.setAttribute("aOfficeLit", lit);
    geometry.userData.officeWrapper = true;
    return geometry;
}

/** Opening hours of each instance of a unit mesh (parsed once). */
function instanceHours(mesh) {
    return (mesh.userData.instances || []).map((instance) => {
        const fields = instance?.assetObject?.fields || {};
        return parseOpeningHours(fields["Opening Hours"]?.value);
    });
}

export default function OfficeLights() {
    const gl = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const camera = useThree((state) => state.camera);
    const state = useRef({ units: [], scannedAt: -Infinity, checkedAt: -Infinity, clockKey: "", pickedAt: null, picked: false });
    const level = useMemo(() => ({ value: 0 }), []);

    useEffect(() => () => {
        officeUniforms.uOfficeLevel.value = 0;
        officeUniforms.uOfficeUnits.value = 0;
    }, []);

    useFrame(({ clock }) => {
        const s = state.current;
        const time = clock.getElapsedTime();

        // New unit meshes (scene loaded / rebuilt): patch their materials and give each drawn mesh
        // (the spatial batches, or the mesh itself) its lit attribute.
        if (time - s.scannedAt > SCAN_SECONDS) {
            s.scannedAt = time;
            s.units = s.units.filter((unit) => unit.mesh.parent);
            const found = [];
            scene.traverse((object) => {
                if (!object.isInstancedMesh || !MODEL.test(object.name || "") || /:spatial$/.test(object.name)) return;
                if (object.userData.officeLights) return;
                found.push(object);
            });
            for (const mesh of found) {
                const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                const box = shellBox(mesh.geometry, materials);
                if (box.isEmpty()) continue;
                materials.forEach((material) => applyOfficeLight(material, box));
                const batches = mesh.children.filter((child) => child.isInstancedMesh && child.userData.sourceIndices);
                const targets = batches.length
                    ? batches.map((batch) => ({ object: batch, indices: batch.userData.sourceIndices }))
                    : [{ object: mesh, indices: Array.from({ length: mesh.count }, (_, i) => i) }];
                for (const { object, indices } of targets) {
                    const lit = new THREE.InstancedBufferAttribute(new Float32Array(indices.length), 1);
                    lit.setUsage(THREE.DynamicDrawUsage);
                    mapBuildingLodGeometries(object, (geometry) => litGeometry(geometry, lit));
                }
                mesh.userData.officeLights = true;
                s.units.push({ mesh, targets, hours: instanceHours(mesh), open: [], box });
                gl.compileAsync?.(mesh, camera, scene).catch(() => {});
            }
            if (found.length) s.checkedAt = -Infinity;

            // The assets placed in the scene (not the unit models): the fake ceiling lights.
            const sceneObj = scene.getObjectByName("sceneObj");
            const newAssets = [];
            sceneObj?.traverse((object) => {
                if (!object.isMesh || object.isSkinnedMesh || MODEL.test(object.name || "")) return;
                const materials = Array.isArray(object.material) ? object.material : [object.material];
                if (materials.every((material) => !material || material.userData.interiorLight || material.userData.officeLight)) return;
                materials.forEach(applyInteriorLight);
                newAssets.push(object);
            });
            // Compiled ahead, off the main thread where the browser can (no stall when the lights come on).
            if (newAssets.length) gl.compileAsync?.(sceneObj, camera, scene).catch(() => {});
        }

        // Who is open now: every CHECK_SECONDS, or at once when the shown time changes (?time=).
        const { timePreview } = useSkyStore.getState();
        if (time - s.checkedAt > CHECK_SECONDS || timePreview !== s.clockKey) {
            s.checkedAt = time;
            s.clockKey = timePreview;
            const { day, minutes } = siteClock();
            for (const unit of s.units) {
                const open = unit.hours.map((week) => (isOpenAt(week, day, minutes) ? 1 : 0));
                if (open.length === unit.open.length && open.every((value, i) => value === unit.open[i])) continue;
                unit.open = open;
                for (const { object, indices } of unit.targets) {
                    const attribute = object.geometry.attributes.aOfficeLit;
                    if (!attribute) continue;
                    indices.forEach((sourceIndex, localIndex) => { attribute.array[localIndex] = open[sourceIndex] || 0; });
                    attribute.needsUpdate = true;
                }
            }
            s.picked = false; // open units changed: pick the lit boxes again
        }

        // The open units nearest the camera light the assets inside them (MAX_LIT_UNITS boxes).
        if (!s.picked || !s.pickedAt || camera.position.distanceTo(s.pickedAt) > RESORT_DISTANCE) {
            s.picked = true;
            s.pickedAt = (s.pickedAt || new THREE.Vector3()).copy(camera.position);
            const candidates = [];
            const matrix = new THREE.Matrix4();
            for (const unit of s.units) {
                if (!unit.mesh.parent) continue;
                unit.open.forEach((isOpen, index) => {
                    if (!isOpen) return;
                    unit.mesh.getMatrixAt(index, matrix);
                    const world = matrix.clone().premultiply(unit.mesh.matrixWorld);
                    const centre = unit.box.getCenter(new THREE.Vector3()).applyMatrix4(world);
                    candidates.push({ world, box: unit.box, distance: centre.distanceTo(camera.position) });
                });
            }
            candidates.sort((a, b) => a.distance - b.distance);
            const picked = candidates.slice(0, MAX_LIT_UNITS);
            picked.forEach(({ world, box }, i) => {
                officeUniforms.uOfficeUnitInverse.value[i].copy(world).invert();
                // The inside: the shell less its walls; from the floor to under the roof.
                officeUniforms.uOfficeUnitMin.value[i].set(box.min.x + INSET * 0.5, box.min.y + INSET * 0.5, box.min.z - 0.2);
                officeUniforms.uOfficeUnitMax.value[i].set(box.max.x - INSET * 0.5, box.max.y - INSET * 0.5, box.max.z - ROOF_INSET);
            });
            officeUniforms.uOfficeUnits.value = picked.length;
        }

        // Strength from the outdoor light (one shared uniform).
        const sky = useSkyStore.getState();
        const { weather, preview } = useWeatherStore.getState();
        const outdoor = ambientLightLevel(sky, weather, preview);
        const t = Math.min(1, Math.max(0, (outdoor - 0.1) / 0.45)); // dark .. bright
        level.value = NIGHT_STRENGTH + (DAY_STRENGTH - NIGHT_STRENGTH) * (t * t * (3 - 2 * t));
        officeUniforms.uOfficeLevel.value = s.units.length ? level.value : 0;
    });

    return null;
}
