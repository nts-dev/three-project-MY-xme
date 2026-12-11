// In-page half of bake-edited-tiles.mjs (injected into the running app). Defines window.__bake:
//   setup(options)   loads the source index, the bridge masks and the 3D streets
//   plan()           tiles to bake per zoom
//   preview(z)       the streets' area at zoom z, before and after, as base64 JPEGs (checking)
//   tile(z, x, y)    one edited tile as base64 JPEG (or null)
//   forget(z)        frees cached source tiles of a zoom
// Everything is in the photo's own coordinates (frame.unitToScene / sceneToUnit): the 3D streets
// lie on the photo there.
(() => {
    const state = {};

    const toBase64 = async (canvas, type = "image/jpeg", quality = 0.92) => {
        const blob = await canvas.convertToBlob({ type, quality });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let text = "";
        for (let k = 0; k < bytes.length; k += 0x8000) text += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
        return btoa(text);
    };

    async function setup({ source, minZoom, maxZoom, apron, roadZoom, sharpRect, sharpZoom, streetZoom, corrections, correctionMinZoom, markings }) {
        const { composeTileImagery } = await import("/src/threejs/terrain/world/tileImagery.js");
        const { resolveTerrainUrl } = await import("/src/threejs/terrain/terrainData.js");
        const threeUrl = performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\.vite\/deps\/three\.js/.test(n));
        const THREE = await import(threeUrl);
        const world = window.__worldTerrain;
        const base = resolveTerrainUrl(source).replace(/\/+$/, "");
        const index = await (await fetch(`${base}/index.json`, { cache: "no-cache" })).json();
        Object.assign(state, { world, composeTileImagery, base, index, minZoom, maxZoom, apron, roadZoom, sharpRect, sharpZoom, streetZoom: streetZoom || 0, correctionMinZoom });
        // Photo corrections (imagery-corrections.json): grids of where the photo content for a scene
        // point really is, photo(x + dx, z + dz), with their scene bounds.
        // Street markings (imagery-markings.json): the tarmac cleaned along each street (old blurry
        // markings and blotches smoothed out) and crisp markings painted on its centre line.
        state.streets = (markings?.streets || []).map((st) => {
            const len = Math.hypot(st.b[0] - st.a[0], st.b[1] - st.a[1]);
            const u = [(st.b[0] - st.a[0]) / len, (st.b[1] - st.a[1]) / len];
            const n = [-u[1], u[0]];
            const ends = [st.a, st.b].map(([x, z]) => [x + n[0] * (st.offset || 0), z + n[1] * (st.offset || 0)]);
            const r = st.half + 2;
            return { ...st, u, n, len, from: st.from ?? 0, to: st.to ?? len,
                minX: Math.min(ends[0][0], ends[1][0]) - r, maxX: Math.max(ends[0][0], ends[1][0]) + r,
                minZ: Math.min(ends[0][1], ends[1][1]) - r, maxZ: Math.max(ends[0][1], ends[1][1]) + r };
        });
        state.corrections = (corrections?.fields || []).map((f) => ({ ...f, minX: f.x0, minZ: f.z0, maxX: f.x0 + (f.w - 1) * f.cell, maxZ: f.z0 + (f.h - 1) * f.cell }));
        state.frame = world.frame;
        state.mpu = world.frame.metersPerUnit;
        state.masks = world.imageryMasks || [];
        state.bitmaps = new Map();

        // The 3D streets, re-rendered top-down with flat (unlit) materials: exactly what the street
        // meshes show, as paint for the photo. Grass verges first, then asphalt, then the markings.
        const roads = world.group.getObjectByName("world_ground_roads");
        state.roads = null;
        if (roads) {
            world.group.updateMatrixWorld(true);
            const inverse = new THREE.Matrix4().copy(world.group.matrixWorld).invert();
            const scene = new THREE.Scene();
            const box = new THREE.Box3();
            roads.traverse((mesh) => {
                if (!mesh.isMesh) return;
                const map = mesh.material.map;
                let green = false;
                if (map?.image) {
                    const c = new OffscreenCanvas(1, 1).getContext("2d");
                    c.drawImage(map.image, 0, 0, 1, 1);
                    const [r, g] = c.getImageData(0, 0, 1, 1).data;
                    green = g > r + 15;
                }
                const marking = mesh.renderOrder >= 2;
                const copy = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({ map, transparent: marking, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
                copy.matrixAutoUpdate = false;
                copy.matrix.multiplyMatrices(inverse, mesh.matrixWorld);
                copy.renderOrder = green ? 0 : marking ? 2 : 1;
                scene.add(copy);
                mesh.geometry.computeBoundingBox();
                box.union(mesh.geometry.boundingBox.clone().applyMatrix4(copy.matrix));
            });
            const canvas = new OffscreenCanvas(256, 256);
            const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
            renderer.setClearColor(0x000000, 0);
            const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 20000);
            camera.up.set(0, 0, -1); // screen up = north (-z), right = east (+x)
            state.roads = { scene, renderer, camera, canvas, bounds: { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z } };
        }
        return { masks: state.masks.length, roads: state.roads?.bounds ?? null };
    }

    // Renders the streets top-down over scene rectangle [x0, x0 + width] x [z0, z0 + height] into
    // w x h pixels (the renderer's own canvas: draw it somewhere before the next render).
    function renderStreets(x0, z0, width, height, w, h) {
        const { scene, renderer, camera, canvas } = state.roads;
        if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false);
        camera.left = -width / 2;
        camera.right = width / 2;
        camera.top = height / 2;
        camera.bottom = -height / 2;
        camera.position.set(x0 + width / 2, 10000, z0 + height / 2);
        camera.lookAt(x0 + width / 2, 0, z0 + height / 2);
        camera.updateProjectionMatrix();
        renderer.clear();
        renderer.render(scene, camera);
        return canvas;
    }

    const has = (z, x, y) => {
        const r = state.index.zooms?.[z];
        if (!r || x < r.minX || x > r.maxX || y < r.minY || y > r.maxY) return false;
        const list = state.index.tiles?.[z];
        return !list || list.includes(`${x}/${y}`);
    };
    const url = (z, x, y) => `${state.base}/${(state.index.format || "{z}/{x}/{y}.jpg").replace("{z}", z).replace("{x}", x).replace("{y}", y)}`;
    const bitmapAt = (z, x, y) => {
        const key = `${z}/${x}/${y}`;
        if (!state.bitmaps.has(key)) {
            state.bitmaps.set(key, has(z, x, y)
                ? fetch(url(z, x, y)).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? createImageBitmap(b) : null)).catch(() => null)
                : Promise.resolve(null));
        }
        return state.bitmaps.get(key);
    };
    const forget = (z) => {
        for (const [key, promise] of state.bitmaps) if (key.startsWith(`${z}/`)) { promise.then((b) => b?.close()); state.bitmaps.delete(key); }
    };

    // Draws the source photo of a tile block (tiles x0..x1, y0..y1 at zoom z) into a canvas.
    async function mosaic(z, x0, x1, y0, y1) {
        const canvas = new OffscreenCanvas((x1 - x0 + 1) * 256, (y1 - y0 + 1) * 256);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.fillStyle = "#6b7b52";
        context.fillRect(0, 0, canvas.width, canvas.height);
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const bitmap = await bitmapAt(z, x, y);
                if (bitmap) context.drawImage(bitmap, (x - x0) * 256, (y - y0) * 256, 256, 256);
            }
        }
        return { canvas, context };
    }

    // Scene rectangle of tile z/x/y, and the tiles over a scene rectangle.
    const tileRect = (z, x, y) => {
        const n = 2 ** z;
        const { x: x0, z: z0 } = state.frame.unitToScene(x / n, y / n);
        return { x0, z0, size: state.mpu / n };
    };
    const tilesOver = (z, rect) => {
        const n = 2 ** z;
        const a = state.frame.sceneToUnit(rect.minX, rect.minZ);
        const b = state.frame.sceneToUnit(rect.maxX, rect.maxZ);
        return { x0: Math.floor(a.u * n), x1: Math.floor(b.u * n), y0: Math.floor(a.v * n), y1: Math.floor(b.v * n) };
    };

    function plan() {
        const tiles = {};
        for (let z = state.minZoom; z <= Math.max(state.maxZoom, state.sharpRect ? state.sharpZoom : 0, state.streetZoom); z++) {
            const n = 2 ** z;
            const set = new Set();
            for (const m of state.masks) {
                for (let x = Math.floor(m.minU * n); x <= Math.floor(m.maxU * n); x++) {
                    for (let y = Math.floor(m.minV * n); y <= Math.floor(m.maxV * n); y++) if (has(z, x, y)) set.add(`${x}/${y}`);
                }
            }
            for (const f of state.corrections) {
                if (z < state.correctionMinZoom || z > 19) continue;
                const t = tilesOver(z, f);
                for (let x = t.x0; x <= t.x1; x++) for (let y = t.y0; y <= t.y1; y++) if (has(z, x, y)) set.add(`${x}/${y}`);
            }
            // Deeper than sharpZoom: only along the cleaned streets (their tarmac, with grain).
            if (z > state.sharpZoom && z <= state.streetZoom) {
                for (const st of state.streets) {
                    const t = tilesOver(z, st);
                    for (let x = t.x0; x <= t.x1; x++) {
                        for (let y = t.y0; y <= t.y1; y++) {
                            if (onStreet(tileBounds(z, x, y), st) && has(19, x >> (z - 19), y >> (z - 19)) && !touchesMask(z, x, y)) set.add(`${x}/${y}`);
                        }
                    }
                }
                tiles[z] = [...set];
                continue;
            }
            if (state.sharpRect && z >= 19) {
                const t = tilesOver(z, state.sharpRect);
                for (let x = t.x0; x <= t.x1; x++) {
                    for (let y = t.y0; y <= t.y1; y++) {
                        if (z === 19 ? has(z, x, y) : has(19, x >> (z - 19), y >> (z - 19)) && !touchesMask(z, x, y)) set.add(`${x}/${y}`);
                    }
                }
            }
            if (state.roads && z >= state.roadZoom) {
                const t = tilesOver(z, state.roads.bounds);
                for (let x = t.x0; x <= t.x1; x++) for (let y = t.y0; y <= t.y1; y++) if (has(z, x, y)) set.add(`${x}/${y}`);
            }
            tiles[z] = [...set];
        }
        return { tiles, attribution: state.index.attribution || "", format: "{z}/{x}/{y}.jpg" };
    }

    // The correction (metres) at a scene point: the sum of the fields covering it (bilinear).
    function correctionAt(sx, sz, out) {
        out[0] = 0;
        out[1] = 0;
        for (const f of state.corrections) {
            const gx = (sx - f.x0) / f.cell;
            const gz = (sz - f.z0) / f.cell;
            if (gx < 0 || gz < 0 || gx > f.w - 1 || gz > f.h - 1) continue;
            const i = Math.min(f.w - 2, Math.floor(gx));
            const j = Math.min(f.h - 2, Math.floor(gz));
            const tx = gx - i;
            const tz = gz - j;
            const k = j * f.w + i;
            const lerp = (a) => (a[k] * (1 - tx) + a[k + 1] * tx) * (1 - tz) + (a[k + f.w] * (1 - tx) + a[k + f.w + 1] * tx) * tz;
            out[0] += lerp(f.dx);
            out[1] += lerp(f.dz);
        }
    }
    const corrected = (rect) => state.corrections.some((f) => rect.maxX >= f.minX && rect.minX <= f.maxX && rect.maxZ >= f.minZ && rect.minZ <= f.maxZ);

    // The photo of tiles x0..x1 / y0..y1 at zoom z with the corrections applied, as a canvas: each
    // pixel takes the photo at its corrected position (bilinear). The block must reach far enough
    // around the part that is used (the corrections move content up to ~25 m).
    async function correctedBlock(z, x0, x1, y0, y1) {
        const { canvas, context } = await mosaic(z, x0, x1, y0, y1);
        const rect = tileRect(z, x0, y0);
        const mpp = rect.size / 256;
        const w = canvas.width;
        const h = canvas.height;
        const src = context.getImageData(0, 0, w, h);
        const dst = context.createImageData(w, h);
        const s = src.data;
        const d = dst.data;
        const o = [0, 0];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const p = (y * w + x) * 4;
                correctionAt(rect.x0 + (x + 0.5) * mpp, rect.z0 + (y + 0.5) * mpp, o);
                d[p + 3] = 255;
                if (!o[0] && !o[1]) {
                    d[p] = s[p]; d[p + 1] = s[p + 1]; d[p + 2] = s[p + 2];
                    continue;
                }
                const fx = Math.max(0, Math.min(w - 1.001, x + o[0] / mpp));
                const fy = Math.max(0, Math.min(h - 1.001, y + o[1] / mpp));
                const ix = Math.floor(fx);
                const iy = Math.floor(fy);
                const tx = fx - ix;
                const ty = fy - iy;
                const a = (iy * w + ix) * 4;
                const b = a + 4;
                const c = a + w * 4;
                const e = c + 4;
                for (let ch = 0; ch < 3; ch++) d[p + ch] = (s[a + ch] * (1 - tx) + s[b + ch] * tx) * (1 - ty) + (s[c + ch] * (1 - tx) + s[e + ch] * tx) * ty;
            }
        }
        if (z >= 18) cleanStreets(dst.data, w, h, rect.x0, rect.z0, mpp);
        context.putImageData(dst, 0, 0);
        return canvas;
    }

    const overlaps = (r, b) => r.maxX >= b.minX && r.minX <= b.maxX && r.maxZ >= b.minZ && r.minZ <= b.maxZ;

    // Street piece st crosses scene rectangle b (its corridor, not only its bounding box).
    function onStreet(b, st) {
        if (!overlaps(b, st)) return false;
        const cx = (b.minX + b.maxX) / 2 - st.a[0], cz = (b.minZ + b.maxZ) / 2 - st.a[1];
        const r = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) / 2;
        const s = cx * st.u[0] + cz * st.u[1];
        const lat = cx * st.n[0] + cz * st.n[1] - (st.offset || 0);
        return s > st.from - r && s < st.to + r && Math.abs(lat) < st.half + r;
    }

    // Asphalt grain on the cleaned tarmac of a tile deeper than zoom 20 (in place): Esri has no
    // detail there, so the stones of the aggregate are synthesised. Hashed on the global pixel grid
    // of the zoom, so it is seamless across tiles and the same in every bake.
    function grainStreets(d, size, z, x, y) {
        const rect = tileRect(z, x, y);
        const mpp = rect.size / size;
        const box = { minX: rect.x0, maxX: rect.x0 + rect.size, minZ: rect.z0, maxZ: rect.z0 + rect.size };
        const pieces = state.streets.filter((st) => overlaps(box, st));
        if (!pieces.length) return false;
        const hash = (i, j, k) => {
            let h = (i * 374761393 + j * 668265263 + k * 2246822519) | 0;
            h = Math.imul(h ^ (h >>> 13), 1274126177);
            return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
        };
        const gx0 = x * size, gy0 = y * size;
        let touched = false;
        for (let py = 0; py < size; py++) {
            for (let px = 0; px < size; px++) {
                const X = rect.x0 + (px + 0.5) * mpp, Z = rect.z0 + (py + 0.5) * mpp;
                let weight = 0;
                for (const st of pieces) {
                    const dx = X - st.a[0], dz = Z - st.a[1];
                    const s = dx * st.u[0] + dz * st.u[1];
                    const lat = Math.abs(dx * st.n[0] + dz * st.n[1] - (st.offset || 0));
                    const inner = st.half - 0.4;
                    if (s < st.from - 3 || s > st.to + 3 || lat > inner) continue;
                    weight = Math.max(weight, Math.min(1, (inner - lat) / 0.5));
                }
                if (!weight) continue;
                touched = true;
                const gi = gx0 + px, gj = gy0 + py;
                // fine grain (every pixel), coarser mottling (2 x 2 px), and scattered light and dark stones
                const fine = hash(gi, gj, 1) - 0.5;
                const coarse = hash(gi >> 1, gj >> 1, 2) - 0.5;
                const stone = hash(gi, gj, 3);
                let v = 16 * fine + 9 * coarse;
                if (stone > 0.965) v += 26 + 18 * hash(gi, gj, 4);
                else if (stone < 0.03) v -= 20;
                const p = (py * size + px) * 4;
                for (let c = 0; c < 3; c++) d[p + c] = d[p + c] + v * weight * (c === 2 ? 0.95 : 1);
            }
        }
        return touched;
    }

    // The tarmac of each street smoothed along the street (in place): every pixel inside the kerbs
    // takes the median-brightness photo pixel of those within ±4 m along the street, which removes
    // the blurry dashes, spots and blotches and keeps the across-street shading.
    function cleanStreets(d, w, h, x0, z0, mpp) {
        const area = { minX: x0, maxX: x0 + w * mpp, minZ: z0, maxZ: z0 + h * mpp };
        for (const st of state.streets) {
            if (!overlaps(area, st)) continue;
            const src = d.slice();
            const reach = Math.round(4 / mpp);
            const ux = st.u[0], uz = st.u[1];
            const lum = new Float32Array(2 * reach + 1);
            const idx = new Int32Array(2 * reach + 1);
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const X = x0 + (x + 0.5) * mpp - st.a[0];
                    const Z = z0 + (y + 0.5) * mpp - st.a[1];
                    const s = X * ux + Z * uz;
                    const lat = X * st.n[0] + Z * st.n[1] - (st.offset || 0);
                    // cleanHalf: only a strip along the centre (old blurry dashes under the new ones); the
                    // rest of the photo's markings stay as they are
                    const inner = st.cleanHalf ?? st.half - 0.5;
                    if (s < st.from - 3 || s > st.to + 3 || Math.abs(lat) > inner) continue;
                    const ramp = (v, a, b) => Math.max(0, Math.min(1, (v - a) / (b - a)));
                    const weight = ramp(inner - Math.abs(lat), 0, Math.min(0.6, inner / 2)) * ramp(s, st.from - 3, st.from) * ramp(st.to + 3 - s, 0, 3);
                    if (!weight) continue;
                    let q = 0;
                    for (let t = -reach; t <= reach; t++) {
                        const sx = Math.round(x + ux * t), sy = Math.round(y + uz * t);
                        if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
                        const k = (sy * w + sx) * 4;
                        lum[q] = 0.3 * src[k] + 0.59 * src[k + 1] + 0.11 * src[k + 2];
                        idx[q++] = k;
                    }
                    if (q < 5) continue;
                    // median by brightness (selection on a small array)
                    const order = Array.from({ length: q }, (_, i) => i).sort((a, b) => lum[a] - lum[b]);
                    const k = idx[order[q >> 1]];
                    const p = (y * w + x) * 4;
                    for (let c = 0; c < 3; c++) d[p + c] = d[p + c] * (1 - weight) + src[k + c] * weight;
                }
            }
        }
    }

    // Crisp street markings painted on a canvas showing tile z/x/y at 256 px.
    function paintMarkings(context, z, x, y) {
        if (z < 18 || !state.streets.length) return false;
        const rect = tileRect(z, x, y);
        const k = 256 / rect.size;
        const box = { minX: rect.x0, maxX: rect.x0 + rect.size, minZ: rect.z0, maxZ: rect.z0 + rect.size };
        let painted = false;
        for (const st of state.streets) {
            if (!overlaps(box, st)) continue;
            for (const mark of st.marks || []) {
                const off = (st.offset || 0) + (mark.offset || 0);
                const period = mark.dash + mark.gap;
                context.save();
                context.strokeStyle = mark.color || "#f1f1ec";
                context.globalAlpha = mark.opacity ?? 0.92;
                context.lineWidth = Math.max(0.6, mark.width * k);
                context.lineCap = "butt";
                context.beginPath();
                for (let s = st.from + (mark.phase || 0); s + mark.dash <= st.to; s += period) {
                    const p = (t) => [(st.a[0] + st.u[0] * t + st.n[0] * off - rect.x0) * k, (st.a[1] + st.u[1] * t + st.n[1] * off - rect.z0) * k];
                    const [ax, az] = p(s), [bx, bz] = p(s + (mark.gap ? mark.dash : period));
                    if (Math.max(ax, bx) < -4 || Math.min(ax, bx) > 260 || Math.max(az, bz) < -4 || Math.min(az, bz) > 260) continue;
                    context.moveTo(ax, az);
                    context.lineTo(bx, bz);
                    painted = true;
                }
                context.stroke();
                context.restore();
            }
        }
        return painted;
    }

    // A raised bridge deck crosses tile z/x/y.
    const touchesMask = (z, x, y) => {
        const n = 2 ** z;
        return state.masks.some((m) => m.maxU >= x / n && m.minU <= (x + 1) / n && m.maxV >= y / n && m.minV <= (y + 1) / n);
    };
    // Scene bounds of tile z/x/y (with `ring` tiles around it).
    const tileBounds = (z, x, y, ring = 0) => {
        const r = tileRect(z, x, y);
        return { minX: r.x0 - ring * r.size, maxX: r.x0 + (ring + 1) * r.size, minZ: r.z0 - ring * r.size, maxZ: r.z0 + (ring + 1) * r.size };
    };
    const inSharpRect = (z, x, y) => {
        if (!state.sharpRect) return false;
        const r = tileRect(z, x, y);
        const a = state.sharpRect;
        return r.x0 <= a.maxX && r.x0 + r.size >= a.minX && r.z0 <= a.maxZ && r.z0 + r.size >= a.minZ;
    };

    // Unsharp mask: the image plus `amount` times its difference from a blurred copy (3 x 3 Gaussian):
    // crisper edges and markings. No new detail: Esri has nothing past zoom 19 here.
    function unsharp(context, size, amount) {
        const image = context.getImageData(0, 0, size, size);
        const d = image.data;
        const src = new Uint8ClampedArray(d);
        const at = (x, y, c) => src[(Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x))) * 4 + c];
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                for (let c = 0; c < 3; c++) {
                    const blur = (4 * at(x, y, c) + 2 * (at(x - 1, y, c) + at(x + 1, y, c) + at(x, y - 1, c) + at(x, y + 1, c))
                        + at(x - 1, y - 1, c) + at(x + 1, y - 1, c) + at(x - 1, y + 1, c) + at(x + 1, y + 1, c)) / 16;
                    const v = at(x, y, c);
                    d[(y * size + x) * 4 + c] = v + amount * (v - blur);
                }
            }
        }
        context.putImageData(image, 0, 0);
    }

    // A tile deeper than our photos (zoom 20 from 19): its quarter of the zoom-19 tile, enlarged
    // smoothly (with a ring of the neighbouring tiles, so the edges match), then sharpened.
    async function enlargedTile(z, x, y) {
        const d = z - 19;
        const scale = 2 ** d;
        const px = x >> d;
        const py = y >> d;
        const parent = tileRect(19, px, py);
        const span = { minX: parent.x0 - parent.size, maxX: parent.x0 + 2 * parent.size, minZ: parent.z0 - parent.size, maxZ: parent.z0 + 2 * parent.size };
        let block;
        if (corrected(span)) {
            const key = `${px}/${py}`;
            if (state.blockCache?.key !== key) state.blockCache = { key, block: await correctedBlock(19, px - 1, px + 1, py - 1, py + 1) };
            block = state.blockCache.block;
        } else {
            block = new OffscreenCanvas(3 * 256, 3 * 256);
            const bc = block.getContext("2d");
            for (let j = -1; j <= 1; j++) {
                for (let i = -1; i <= 1; i++) {
                    const bitmap = (await bitmapAt(19, px + i, py + j)) || (await bitmapAt(19, px, py));
                    if (bitmap) bc.drawImage(bitmap, (i + 1) * 256, (j + 1) * 256, 256, 256);
                }
            }
        }
        const part = 256 / scale;
        const pad = 4; // px of the source around the part (sharpening and smoothing at the edges)
        const sx = 256 + (x - px * scale) * part - pad;
        const sy = 256 + (y - py * scale) * part - pad;
        const big = 256 + 2 * pad * scale;
        const work = new OffscreenCanvas(big, big);
        const wc = work.getContext("2d", { willReadFrequently: true });
        wc.imageSmoothingEnabled = true;
        wc.imageSmoothingQuality = "high";
        wc.drawImage(block, sx, sy, part + 2 * pad, part + 2 * pad, 0, 0, big, big);
        unsharp(wc, big, state.sharpAmount ?? 0.8);
        const canvas = new OffscreenCanvas(256, 256);
        const cc = canvas.getContext("2d", { willReadFrequently: true });
        cc.drawImage(work, pad * scale, pad * scale, 256, 256, 0, 0, 256, 256);
        if (z > state.sharpZoom) {
            const image = cc.getImageData(0, 0, 256, 256);
            if (grainStreets(image.data, 256, z, x, y)) cc.putImageData(image, 0, 0);
        }
        paintMarkings(cc, z, x, y);
        return canvas;
    }

    // The streets painted onto a canvas that shows tile z/x/y at `size` px (rendered at twice the
    // size for smooth edges). False when no street crosses the tile or the zoom is too coarse.
    function paintStreets(context, z, x, y, size) {
        if (!state.roads || z < state.roadZoom) return false;
        const rect = tileRect(z, x, y);
        const b = state.roads.bounds;
        if (rect.x0 > b.maxX || rect.x0 + rect.size < b.minX || rect.z0 > b.maxZ || rect.z0 + rect.size < b.minZ) return false;
        context.drawImage(renderStreets(rect.x0, rect.z0, rect.size, rect.size, 2 * size, 2 * size), 0, 0, size, size);
        return true;
    }

    async function tile(z, x, y) {
        if (z > 19) {
            const canvas = await enlargedTile(z, x, y);
            return { data: await toBase64(canvas), streets: false, sharpened: true, corrected: corrected(tileBounds(z, x, y)) };
        }
        if (!(await bitmapAt(z, x, y))) return null; // no downloaded tile to edit
        const A = state.apron;
        const images = [];
        const isCorrected = z >= state.correctionMinZoom && corrected(tileBounds(z, x, y, A));
        // The corrections need photo from around the block (content moves up to ~25 m).
        const R = isCorrected ? Math.max(A, Math.ceil(30 / tileRect(z, x, y).size)) : A;
        const block = isCorrected ? await correctedBlock(z, x - R, x + R, y - R, y + R) : null;
        for (let j = -A; j <= A; j++) {
            for (let i = -A; i <= A; i++) {
                // composeTileImagery closes the bitmaps it is given: hand it copies.
                if (block) {
                    images.push({ i, j, ring: i !== 0 || j !== 0, bitmap: await createImageBitmap(block, (i + R) * 256, (j + R) * 256, 256, 256) });
                    continue;
                }
                const bitmap = await bitmapAt(z, x + i, y + j);
                images.push({ i, j, ring: i !== 0 || j !== 0, bitmap: bitmap ? await createImageBitmap(bitmap) : null });
            }
        }
        // Raised bridge decks erased, then the 3D streets painted on.
        const canvas = state.composeTileImagery(
            { tile: { x, y, z }, size: 256, apron: A, images, imageryMasks: state.masks, roadSurfaces: [], metersPerUnit: state.mpu },
            (width, height) => new OffscreenCanvas(width, height)
        );
        const streets = paintStreets(canvas.getContext("2d"), z, x, y, 256);
        // Zoom 19 over the sharpened area: a light sharpening too (no step to the zoom-20 tiles).
        const sharpened = z === 19 && inSharpRect(z, x, y);
        if (sharpened) unsharp(canvas.getContext("2d"), 256, 0.35);
        if (isCorrected) paintMarkings(canvas.getContext("2d"), z, x, y);
        return { data: await toBase64(canvas), streets, sharpened, corrected: isCorrected };
    }

    // The streets' area at zoom z (source photo, and with the streets painted on), for checking.
    async function preview(z) {
        if (!state.roads) return null;
        const t = tilesOver(z, state.roads.bounds);
        const w = (t.x1 - t.x0 + 1) * 256;
        const h = (t.y1 - t.y0 + 1) * 256;
        const before = new OffscreenCanvas(w, h);
        const after = new OffscreenCanvas(w, h);
        const bc = before.getContext("2d");
        const ac = after.getContext("2d");
        for (let y = t.y0; y <= t.y1; y++) {
            for (let x = t.x0; x <= t.x1; x++) {
                const bitmap = await bitmapAt(z, x, y);
                if (!bitmap) continue;
                bc.drawImage(bitmap, (x - t.x0) * 256, (y - t.y0) * 256, 256, 256);
                const piece = new OffscreenCanvas(256, 256);
                const pc = piece.getContext("2d");
                pc.drawImage(bitmap, 0, 0, 256, 256);
                paintStreets(pc, z, x, y, 256);
                ac.drawImage(piece, (x - t.x0) * 256, (y - t.y0) * 256);
            }
        }
        return { before: await toBase64(before), after: await toBase64(after), tiles: t };
    }

    window.__bake = { setup, plan, preview, tile, forget };
})();
