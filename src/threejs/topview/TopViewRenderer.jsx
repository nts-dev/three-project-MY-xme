import { useEffect } from "react";
import * as THREE from "three";
import { addAfterEffect, useThree } from "@react-three/fiber";
import useGame from "../../hooks/useGame";
import useTopView from "../../components/topview/topViewStore";
import useLiveGps from "../../components/livegps/liveGpsStore";
import { compassHeading } from "../../components/livegps/compass";
import { getActiveTerrain } from "../terrain/terrainData";
import { drawRoadmap, setRoadmapTileListener } from "./roadmapTiles";
import { ownGpsTruePosition } from "../player/gpsTrack";

// Top view map (components/topview/TopViewMap.jsx): north up, centred on the avatar (character mode)
// or on the point the free camera orbits, in the panel's own canvas (opaque, so it also works
// filling the screen over the rest of the interface).
//   satellite: the scene from straight above, rendered into a texture a few times a second
//     (MAP_INTERVAL_MS, or when the centre or zoom moves on), drawn into the WebGL canvas in the
//     panel's place and copied from there into the panel's canvas in the same frame;
//   roadmap: street map tiles (roadmapTiles.js) at the same centre and scale.
// The blue dot and view cone are moved every frame, so they glide between refreshes. The cone shows
// where the camera looks; with live GPS on a phone, where the phone faces (its compass), so turning
// round on the spot turns it.

const MAP_INTERVAL_MS = 220;
const MAX_TEXTURE = 1536;
const MAX_CANVAS = 2048;
const HEIGHT_ABOVE = 180; // metres above the centre for the map camera: under the sky clouds (260 m and up)
const LABEL_REFRESH_MS = 3000;

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const fragmentShader = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
void main() {
    gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

export default function TopViewRenderer() {
    const gl = useThree((s) => s.gl);
    const scene = useThree((s) => s.scene);
    const camera = useThree((s) => s.camera);
    const controls = useThree((s) => s.controls);

    useEffect(() => {
        const mapCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, HEIGHT_ABOVE + 400);
        mapCamera.up.set(0, 0, -1); // north (-z) up
        const target = new THREE.WebGLRenderTarget(2, 2, { samples: 4, depthBuffer: true });
        const blitScene = new THREE.Scene();
        const blitCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        const material = new THREE.ShaderMaterial({
            uniforms: { map: { value: target.texture } },
            vertexShader,
            fragmentShader,
            depthTest: false,
            depthWrite: false,
        });
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
        quad.frustumCulled = false;
        blitScene.add(quad);

        const centre = new THREE.Vector3();
        const direction = new THREE.Vector3();
        const viewport = new THREE.Vector4();
        const scissor = new THREE.Vector4();
        let rendered = null; // { x, z, zoom, layer, width, height, at }
        let labels = [];
        let labelsAt = -Infinity;
        let tilesChanged = false;
        setRoadmapTileListener(() => { tilesChanged = true; });

        const findCentre = () => {
            const { character, firstPerson, characterRef } = useGame.getState();
            if ((character || firstPerson) && characterRef) {
                try {
                    const p = characterRef.translation();
                    return centre.set(p.x, p.y, p.z);
                } catch {
                    // body removed this frame
                }
            }
            const orbit = controls || window.__editorThree?.controls;
            if (orbit?.target) return centre.copy(orbit.target);
            return centre.copy(camera.position);
        };

        // The panel's canvas at the map area's size (device pixels, capped).
        const sizeCanvas = (canvas, rect) => {
            const ratio = Math.min(gl.getPixelRatio(), MAX_CANVAS / Math.max(rect.width, rect.height));
            const w = Math.max(2, Math.round(rect.width * ratio));
            const h = Math.max(2, Math.round(rect.height * ratio));
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
            }
            return canvas.getContext("2d");
        };

        const renderSatellite = (zoom, rect, canvasRect, canvas, now) => {
            const ratio = Math.min(gl.getPixelRatio(), MAX_TEXTURE / Math.max(rect.width, rect.height));
            const w = Math.max(2, Math.round(rect.width * ratio));
            const h = Math.max(2, Math.round(rect.height * ratio));
            if (target.width !== w || target.height !== h) target.setSize(w, h);
            const aspect = rect.width / rect.height;
            mapCamera.left = -zoom * aspect;
            mapCamera.right = zoom * aspect;
            mapCamera.top = zoom;
            mapCamera.bottom = -zoom;
            mapCamera.position.set(centre.x, centre.y + HEIGHT_ABOVE, centre.z);
            mapCamera.lookAt(centre.x, centre.y, centre.z);
            mapCamera.updateProjectionMatrix();
            mapCamera.updateMatrixWorld();

            // Without the floating building labels and the haze (a map, not a view through air).
            if (now - labelsAt > LABEL_REFRESH_MS) {
                labels = [];
                scene.traverse((object) => {
                    if (object.userData?.isBuildingLabel) labels.push(object);
                });
                labelsAt = now;
            }
            const hidden = labels.filter((object) => object.visible);
            hidden.forEach((object) => { object.visible = false; });
            const fog = scene.fog;
            scene.fog = null;
            const previousTarget = gl.getRenderTarget();
            const autoClear = gl.autoClear;
            gl.autoClear = true;
            gl.setRenderTarget(target);
            gl.clear();
            gl.render(scene, mapCamera);
            gl.setRenderTarget(previousTarget);
            gl.autoClear = autoClear;
            scene.fog = fog;
            hidden.forEach((object) => { object.visible = true; });

            // Into the WebGL canvas, then from there into the panel's canvas (the drawing buffer is
            // still readable in this frame). In the map area's place when the WebGL canvas covers it
            // (hidden under the panel); otherwise (full screen, larger than the WebGL canvas, which
            // the panel then covers) at the canvas's corner, scaled down to fit.
            const inside = rect.left >= canvasRect.left && rect.top >= canvasRect.top
                && rect.right <= canvasRect.right && rect.bottom <= canvasRect.bottom;
            const fit = inside ? 1 : Math.min(1, canvasRect.width / rect.width, canvasRect.height / rect.height);
            const width = rect.width * fit;
            const height = rect.height * fit;
            const left = inside ? rect.left - canvasRect.left : 0;
            const top = inside ? rect.top - canvasRect.top : 0;
            gl.getViewport(viewport);
            gl.getScissor(scissor);
            const scissorTest = gl.getScissorTest();
            gl.autoClear = false;
            const y = canvasRect.height - top - height; // WebGL: from the bottom
            gl.setViewport(left, y, width, height);
            gl.setScissor(left, y, width, height);
            gl.setScissorTest(true);
            gl.render(blitScene, blitCamera);
            gl.setScissorTest(scissorTest);
            gl.setScissor(scissor);
            gl.setViewport(viewport);
            gl.autoClear = autoClear;

            const context = sizeCanvas(canvas, rect);
            const scale = gl.domElement.width / canvasRect.width;
            context.drawImage(
                gl.domElement,
                left * scale,
                top * scale,
                width * scale,
                height * scale,
                0,
                0,
                canvas.width,
                canvas.height
            );
        };

        const renderRoadmap = (zoom, rect, canvas, googleMap) => {
            const frame = getActiveTerrain()?.world?.frame || window.__worldTerrain?.frame || null;
            if (googleMap && frame) {
                // Google's map: centred on the same point, at the same scale (zoom: half the map's
                // height in metres; Google's zoom: 156543 m a pixel at level 0 on the equator).
                // Live GPS: the true position (where the fixes are, on Google's road), not the 3D
                // avatar held on the 3D street.
                const own = useGame.getState().character ? ownGpsTruePosition() : null;
                const { lat, lon } = frame.sceneToGeo(own ? own.x : centre.x, own ? own.z : centre.z);
                const metresPerPixel = zoom / (rect.height / 2);
                const level = Math.log2((156543.03392 * Math.cos((lat * Math.PI) / 180)) / metresPerPixel);
                googleMap.moveCamera({ center: { lat, lng: lon }, zoom: Math.min(22, Math.max(1, level)) });
                tilesChanged = false;
                return;
            }
            const context = sizeCanvas(canvas, rect);
            drawRoadmap(context, canvas.width, canvas.height, frame, centre.x, centre.z, zoom);
            tilesChanged = false;
        };

        const unsubscribe = addAfterEffect(() => {
            const { open, bodyEl, markerEl, canvasEl, zoom, layer, googleMap } = useTopView.getState();
            if (!open || !bodyEl || !canvasEl || gl.xr?.isPresenting) return;
            const canvasRect = gl.domElement.getBoundingClientRect();
            const rect = bodyEl.getBoundingClientRect();
            if (rect.width < 4 || rect.height < 4) return;
            const now = performance.now();
            findCentre();
            const resized = !rendered || rendered.width !== rect.width || rendered.height !== rect.height;
            const changed = resized || rendered.zoom !== zoom || rendered.layer !== layer || rendered.googleMap !== googleMap;
            const moved = rendered ? Math.hypot(centre.x - rendered.x, centre.z - rendered.z) : Infinity;
            if (layer === "roadmap") {
                // Cheap (a few tiles): drawn again whenever the centre moves, so the dot stays centred.
                if (changed || moved > 0.02 || tilesChanged) {
                    renderRoadmap(zoom, rect, canvasEl, googleMap);
                    rendered = { x: centre.x, z: centre.z, zoom, layer, googleMap, width: rect.width, height: rect.height, at: now };
                }
            } else if (changed || now - rendered.at > MAP_INTERVAL_MS || moved > zoom * 0.15) {
                renderSatellite(zoom, rect, canvasRect, canvasEl, now);
                rendered = { x: centre.x, z: centre.z, zoom, layer, width: rect.width, height: rect.height, at: now };
            }

            // Blue dot (where the avatar / view centre is now) and view cone (where the camera looks,
            // or where the phone faces with live GPS).
            if (markerEl && rendered) {
                const aspect = rect.width / rect.height;
                const px = ((centre.x - rendered.x) / (rendered.zoom * aspect)) * (rect.width / 2);
                const py = ((centre.z - rendered.z) / rendered.zoom) * (rect.height / 2);
                const live = useLiveGps.getState();
                let heading = live.status !== "off" && !live.simulated ? compassHeading() : null;
                if (heading === null) {
                    camera.getWorldDirection(direction);
                    heading = (Math.atan2(direction.x, -direction.z) * 180) / Math.PI;
                }
                markerEl.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
                markerEl.style.setProperty("--top-view-heading", `${heading.toFixed(1)}deg`);
            }
        });

        return () => {
            unsubscribe();
            setRoadmapTileListener(null);
            target.dispose();
            material.dispose();
            quad.geometry.dispose();
        };
    }, [gl, scene, camera, controls]);

    return null;
}
