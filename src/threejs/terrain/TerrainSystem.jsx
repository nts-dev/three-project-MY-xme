import { useSceneLoadStore } from "../../components/loading/sceneLoadStore";
import { useEffect, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import useGame from "../../hooks/useGame";
import { clearActiveTerrain, loadTerrain, resolveTerrainUrl, setActiveTerrain } from "./terrainData";
import { applyTerrainTileTexture, buildTerrainGroup, disposeTerrainGroup } from "./terrainMesh";
import { createTerrainImagery } from "./terrainImagery";
import { WorldTerrain } from "./world/worldTerrain";
import { loadRegions, regionElevationAt } from "./world/regionOverlay";
import { bridgeImageryMasks, buildBridges, joinTwinBridges, regionToScene, smoothBridgeLines, smoothDeckProfiles } from "./world/bridgeMeshes";
import { roadSurfaceLines } from "./world/roadSurfaces";
import { buildStreetSigns } from "./world/streetSigns";
import { buildGroundRoads } from "./world/groundRoads";
import { GOOGLE_MAP_TILES_ENABLED, resolveImageryProvider } from "./world/imageryProviders";
import { ELEVATION_ATTRIBUTION } from "./world/elevationSource";
import { createLocalElevation, fitBridgesToGround, GOOGLE_ELEVATION_ATTRIBUTION, loadGoogleElevation } from "./world/googleElevation";
import { createWorldFrame, unitToGeo } from "./world/webMercator";

const cameraPosition = new THREE.Vector3();
const CHARACTER_SPLIT_FACTOR = 1.2; // terrain detail in character mode (the default is 1.6)
const TERRAIN_UPDATE_SECONDS = 0.15;
const ROTATING_TERRAIN_UPDATE_SECONDS = 0.4;
const ROTATING_RECOVERY_SECONDS = 0.1;

// The same scene: equal keys, or a project number and its level-0 scene (125 and 125_L0).
const sameSceneKey = (left, right) => {
    const a = String(left ?? "").trim().toUpperCase();
    const b = String(right ?? "").trim().toUpperCase();
    return a === b || a === `${b}_L0` || b === `${a}_L0`;
};

/**
 * Map credits for the imagery and elevation providers: not shown (the owner's decision; the
 * providers' terms ask for a visible credit, so restore the overlay before a public release).
 */
function showAttribution() {
    return () => {};
}

/**
 * Renders the terrain of the current scene from its scene JSON `terrain`:
 *  - { mode: "world", anchor: { lat, lon }, regions: [manifest, ...], imagery: { provider, maxZoom }, ... }
 *    endless terrain streamed around the camera (WorldTerrain), with built regions as corrections;
 *  - { manifest, imagery } a fixed area built by the backend's scripts/terrain/build-terrain.mjs.
 * Scenes without `terrain` render nothing.
 */
export default function TerrainSystem({ sceneKey }) {
    const projectSceneData = useGame((state) => state.projectSceneData);
    const projectSceneKey = useGame((state) => state.projectSceneKey);
    const terrainConfig = sameSceneKey(projectSceneKey, sceneKey) ? projectSceneData?.terrain : null;
    const configKey = terrainConfig ? JSON.stringify(terrainConfig) : "";
    if (!configKey) return null;
    return terrainConfig.mode === "world"
        ? <WorldTerrainLayer configKey={configKey} mapView={sameSceneKey(sceneKey, "153_L2") || sameSceneKey(sceneKey, "33_L0") || sameSceneKey(sceneKey, "126")} />
        : <RegionTerrainLayer configKey={configKey} />;
}

// ?roads=on: tarmac aprons and roads painted into the photo too (the 3D streets and grass verges show
// anyway with Google elevation).
const showRoads = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("roads") === "on";

/** Endless terrain: tiles load and unload as the camera moves. */
function WorldTerrainLayer({ configKey, mapView }) {
    const gl = useThree((state) => state.gl);
    const getThree = useThree((state) => state.get);
    const [terrain, setTerrain] = useState(null);
    const lastUpdateRef = useRef(0);
    const orbitRef = useRef({ orientation: new THREE.Quaternion(), lastRotation: -Infinity });

    useEffect(() => {
        const config = JSON.parse(configKey);
        const controller = new AbortController();
        let world = null;
        let bridges = null;
        let groundRoads = null;
        let streetSigns = null;
        let removeAttribution = () => {};
        let attributions = [];

        Promise.all([
            loadRegions(config.regions || [], { signal: controller.signal }),
            resolveImageryProvider(config.imagery, { signal: controller.signal }),
        ])
            .then(async ([loadedRegions, provider]) => {
                // Hand-traced bridge centrelines smoothed first: deck, piers and photo erasing use them.
                let regions = smoothBridgeLines(loadedRegions);
                // Default: the first region's reference height, so its ground stays at y = 0.
                const anchorElevation = config.anchorElevation ?? regions[0]?.referenceElevation ?? 0;
                let localElevation = null;
                if (config.elevation?.provider === "aws") {
                    localElevation = createLocalElevation(config.elevation, anchorElevation);
                } else if (config.elevation?.provider === "google") {
                    try {
                        const frame = createWorldFrame(config.anchor);
                        // The base ground at a scene point as the terrain tiles read it (the region at the
                        // photo's position), to even out the seam at the edge of the Google area.
                        const baseAt = (x, z) => {
                            const { u, v } = frame.sceneToUnit(x, z);
                            const { lat, lon } = unitToGeo(u, v);
                            return regionElevationAt(regions, lat, lon);
                        };
                        localElevation = await loadGoogleElevation(config.elevation, frame, anchorElevation, { signal: controller.signal, baseAt });
                        // Match bridge approaches to the terrain, including scene grades on fallback elevation.
                        if (localElevation) regions = fitBridgesToGround(regions, localElevation, frame, anchorElevation, regionToScene);
                    } catch (error) {
                        if (error.name === "AbortError") throw error;
                        console.warn("[terrain] Google elevation unavailable; using the built-in elevation", error);
                    }
                }
                // Twin bridges (one per carriageway) as one structure: same heights, no gap.
                regions = joinTwinBridges(regions);
                // No kinks or dips left in the deck heights by the fitting and the joining above.
                regions = smoothDeckProfiles(regions);
                return [regions, provider, anchorElevation, localElevation];
            })
            .then(([regions, provider, anchorElevation, localElevation]) => {
                if (controller.signal.aborted) return;
                world = new WorldTerrain({
                    anchor: config.anchor,
                    anchorElevation,
                    regions,
                    localElevation,
                    imagery: provider ? { url: provider.url, tileSource: provider.tileSource, sharpZoomAt: provider.sharpZoomAt, maxZoom: provider.maxZoom } : null,
                    // Raised bridge decks are erased from the ground photo (the deck is built in 3D).
                    imageryMasks: bridgeImageryMasks(regions, config.bridgeImagery),
                    roadSurfaces: showRoads ? roadSurfaceLines(regions) : [],
                    maxAnisotropy: gl.capabilities.getMaxAnisotropy(),
                    ...(config.options || {}),
                    // Close-up photo upgrade: Google's deeper zoom, or our own deeper tiles (zoom 21
                    // along the cleaned streets), also under a low camera for the latter.
                    characterImagery: mapView && (provider?.name === "google" || provider?.name === "local"),
                    closeupImagery: provider?.name === "local",
                    // Far from the map (Live GPS elsewhere): Google's satellite photo when the key allows
                    // it (newer than Esri's in many places); else the map's own provider stays.
                    // (Off while Google Map Tiles are disabled: GOOGLE_MAP_TILES_ENABLED.)
                    resolveAwayImagery: provider?.name === "google" || !GOOGLE_MAP_TILES_ENABLED ? null : () => resolveImageryProvider({ provider: "google" }).then((p) => (p?.name === "google" ? p : null)),
                    onAwayImagery: (away) => {
                        removeAttribution();
                        removeAttribution = showAttribution(gl.domElement, [...attributions, away.attribution].filter(Boolean).join(" · "));
                    },
                });
                // `world` / `getBridges` give the physics ground (TerrainGroundCollider) the loaded
                // tiles and the raised bridge decks to build colliders from.
                setActiveTerrain({
                    heightAt: (x, z) => world.heightAt(x, z),
                    contains: (x, z) => world.heightAt(x, z) !== null,
                    world,
                    getBridges: () => bridges?.group ?? null,
                });
                if (regions.some((region) => region.bridges?.length)) {
                    bridges = buildBridges({
                        regions,
                        frame: world.frame,
                        anchorElevation: world.anchorElevation,
                        maxAnisotropy: gl.capabilities.getMaxAnisotropy(),
                        // the ground under the deck ends (metres above sea level; base: the bridge's own
                        // ground there), so the ends lie on it
                        groundAt: localElevation ? (x, z, base) => localElevation.heightAt(x, z, base) : null,
                    });
                    world.group.add(bridges.group);
                    // Compile the bridge materials now, in the background (parallel shader compile
                    // where the browser supports it): compiled on first sight, they froze the frame
                    // a bridge first came into view for ~70 ms (Firefox).
                    const { scene, camera } = getThree();
                    gl.compileAsync?.(bridges.group, camera, scene).catch(() => {});
                    // The decks wear the satellite photo of themselves (as downloaded, decks not erased),
                    // so they look like the highway they run into.
                    const plain = provider?.plainTileSource ?? (provider?.url ? (z, x, y) => ({ url: provider.url.replace("{z}", z).replace("{x}", x).replace("{y}", y) }) : null);
                    if (plain) {
                        const built = bridges;
                        built.applyPhoto({ tileSource: plain, maxZoom: Math.min(19, provider.maxZoom ?? 19), signal: controller.signal })
                            .then(() => gl.compileAsync?.(built.group, camera, scene))
                            .catch((error) => { if (error?.name !== "AbortError") console.warn("[terrain] bridge deck photo", error); });
                    }
                }
                // Streets as sharp 3D surfaces on the ground. With Google elevation they are always on
                // (asphalt, markings and the grass verges) and follow that ground; ?roads=on adds the tarmac
                // aprons and paints the roads into the photo.
                const googleGround = localElevation?.google ? localElevation : null;
                // Road centrelines are scene metres with Google elevation, region metres otherwise
                // (read by the street route planner, player/gpsRoutes.ts).
                world.roadsInSceneCoords = Boolean(googleGround);
                // A map's options.streetMeshes: false leaves the 3D street surfaces out (the photo's roads only).
                const streetMeshes = config.options?.streetMeshes !== false;
                if ((showRoads || googleGround) && streetMeshes && regions.some((region) => region.roads?.length)) {
                    const base = regions[0];
                    groundRoads = buildGroundRoads({
                        regions,
                        frame: world.frame,
                        anchorElevation: world.anchorElevation,
                        maxAnisotropy: gl.capabilities.getMaxAnisotropy(),
                        streetsOnly: !showRoads,
                        // Scenes with Google elevation have their roads fitted in scene metres.
                        sceneCoords: Boolean(googleGround),
                        groundAt: googleGround
                            ? (x, z) => googleGround.heightAt(x, z, base.terrain.heightAt(x, z) + base.referenceElevation) - world.anchorElevation
                            : null,
                    });
                    world.group.add(groundRoads.group);
                }
                // Street name signs at junctions (local name, English below when known).
                if (regions.some((region) => region.signs?.length || region.streets?.length)) {
                    const base = regions[0];
                    const googleGround = localElevation?.google ? localElevation : null;
                    const regionGround = (x, z) => base.terrain.heightAt(x, z) + base.referenceElevation;
                    streetSigns = buildStreetSigns({
                        regions,
                        frame: world.frame,
                        anchorElevation: world.anchorElevation,
                        maxAnisotropy: gl.capabilities.getMaxAnisotropy(),
                        groundAt: (x, z) => (googleGround ? googleGround.heightAt(x, z, regionGround(x, z)) : regionGround(x, z)) - world.anchorElevation,
                    });
                    world.group.add(streetSigns.group);
                }
                attributions = [
                    provider?.attribution,
                    localElevation?.google ? GOOGLE_ELEVATION_ATTRIBUTION : null,
                    ELEVATION_ATTRIBUTION,
                    regions.length ? "© OpenStreetMap contributors" : null,
                ];
                removeAttribution = showAttribution(gl.domElement, attributions.filter(Boolean).join(" · "));
                window.__worldTerrain = world; // for debugging in the console: __worldTerrain.stats
                setTerrain(world);
            })
            .catch((error) => {
                if (error.name !== "AbortError") console.error("[terrain] world terrain failed to start", error);
            });

        return () => {
            controller.abort();
            removeAttribution();
            bridges?.dispose();
            groundRoads?.dispose();
            streetSigns?.dispose();
            if (world) {
                world.dispose();
                clearActiveTerrain();
                if (window.__worldTerrain === world) delete window.__worldTerrain;
            }
            setTerrain(null);
        };
    }, [configKey, gl, getThree, mapView]);

    useFrame(({ camera, clock }, delta) => {
        if (!terrain) return;
        // Ground tiles in view, for the loading screen (sceneLoadStore), until the map is ready.
        if (!useSceneLoadStore.getState().mapReadyAt && terrain.stats) {
            useSceneLoadStore.getState().setTerrainProgress(terrain.stats.loaded ?? 0, terrain.stats.wanted ?? 0);
        }
        // Downloaded tiles become meshes over the next frames (mesh, then photo upload), held back
        // a frame after a slow one (worldTerrain.finishTiles).
        terrain.finishTiles(gl, 1, delta * 1000);
        const time = clock.elapsedTime;
        const { character, firstPerson, characterRef } = useGame.getState();
        const walking = character || firstPerson;
        let interval = TERRAIN_UPDATE_SECONDS;
        if (mapView && !walking) {
            const orbit = orbitRef.current;
            if (Math.abs(orbit.orientation.dot(camera.quaternion)) < 0.999995) orbit.lastRotation = time;
            orbit.orientation.copy(camera.quaternion);
            // Select tiles less often during a fast turn so imagery and colliders aren't built
            // for camera angles the orbit has already passed.
            if (time - orbit.lastRotation < ROTATING_RECOVERY_SECONDS) interval = ROTATING_TERRAIN_UPDATE_SECONDS;
        }
        if (time - lastUpdateRef.current < interval) return;
        lastUpdateRef.current = time;
        const focus = mapView && walking && characterRef?.isValid?.() ? characterRef.translation() : null;
        // Walking at street level the distant ground is seen at a grazing angle: full detail closer
        // in (about half the finest tiles: fewer draw calls and photo uploads while running).
        if (terrain.options && terrain.baseSplitFactor === undefined) terrain.baseSplitFactor = terrain.options.splitFactor;
        if (terrain.options && terrain.baseSplitFactor !== undefined) {
            terrain.options.splitFactor = walking ? Math.min(terrain.baseSplitFactor, CHARACTER_SPLIT_FACTOR) : terrain.baseSplitFactor;
        }
        terrain.update(camera, focus);
    });

    return terrain ? <primitive object={terrain.group} /> : null;
}

/** A fixed terrain area from one manifest, with optional camera-dependent imagery. */
function RegionTerrainLayer({ configKey }) {
    const gl = useThree((state) => state.gl);
    const [group, setGroup] = useState(null);
    const imageryRef = useRef(null);
    const lastCameraRef = useRef({ position: new THREE.Vector3(Infinity, 0, 0), time: 0 });

    // Imagery zoom follows the camera; re-check when it moved noticeably, at most 4 times a second.
    useFrame(({ camera, clock }) => {
        const imagery = imageryRef.current;
        if (!imagery) return;
        const last = lastCameraRef.current;
        const time = clock.getElapsedTime();
        if (time - last.time < 0.25) return;
        camera.getWorldPosition(cameraPosition);
        if (cameraPosition.distanceToSquared(last.position) < 25) return;
        last.position.copy(cameraPosition);
        last.time = time;
        imagery.update(cameraPosition);
    });

    useEffect(() => {
        const config = JSON.parse(configKey);
        const controller = new AbortController();
        let terrain = null;
        let built = null;
        let removeAttribution = () => {};

        loadTerrain(resolveTerrainUrl(config.manifest), { signal: controller.signal })
            .then((loaded) => {
                if (controller.signal.aborted) return;
                terrain = loaded;
                built = buildTerrainGroup(loaded);
                setActiveTerrain(loaded);
                setGroup(built);

                if (!config.imagery) return;
                const imagery = createTerrainImagery(
                    loaded,
                    { ...config.imagery, signal: controller.signal, maxAnisotropy: gl.capabilities.getMaxAnisotropy() },
                    (tile, texture) => {
                        if (controller.signal.aborted) texture.dispose();
                        else applyTerrainTileTexture(built, tile, texture);
                    }
                );
                removeAttribution = showAttribution(gl.domElement, imagery.attribution);
                imageryRef.current = imagery;
            })
            .catch((error) => {
                if (error.name !== "AbortError") console.error("[terrain] failed to load", config.manifest, error);
            });

        return () => {
            controller.abort();
            imageryRef.current?.dispose();
            imageryRef.current = null;
            removeAttribution();
            if (built) disposeTerrainGroup(built);
            clearActiveTerrain(terrain);
            setGroup(null);
        };
    }, [configKey, gl]);

    return group ? <primitive object={group} /> : null;
}
