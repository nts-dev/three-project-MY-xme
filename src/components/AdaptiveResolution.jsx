import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";

// Dynamic resolution: the map scenes are limited by pixel fill on the GPU (153_L2: 0.75x resolution
// gives ~+30% FPS), so the render scale steps down while frames are slow and back up once they are
// fast again. Uses the median frame time of each window, so single hitches (a model loading) do not
// trigger it, and waits after a change before raising it, so it does not flip back and forth.
// (drei's <AdaptiveDpr> only reacts to performance.regress(), which nothing here calls.)
const WINDOW_MS = 1500;
const STEP = 0.125;
const MIN_SCALE = 0.75;
const SLOW_FPS = 45; // below: one step down
const FAST_FPS = 57; // above (and after UP_DELAY_MS since the last change): one step up
const UP_DELAY_MS = 10000;
const DOWN_DELAY_MS = 3000;

export default function AdaptiveResolution({ enabled = true }) {
    const gl = useThree((s) => s.gl);
    const setDpr = useThree((s) => s.setDpr);
    const initialDpr = useThree((s) => s.viewport.initialDpr);
    const maxDpr = useRef(initialDpr || gl.getPixelRatio());
    const state = useRef({ scale: 1, frames: [], since: performance.now(), last: performance.now(), changedAt: 0 });

    useEffect(() => {
        if (enabled) return undefined;
        // Switched off: back to full resolution.
        if (state.current.scale !== 1) setDpr(maxDpr.current);
        state.current.scale = 1;
        return undefined;
    }, [enabled, setDpr]);

    useFrame(() => {
        const s = state.current;
        const now = performance.now();
        const dt = now - s.last;
        s.last = now;
        if (!enabled || gl.xr?.isPresenting) { s.frames.length = 0; s.since = now; return; }
        s.frames.push(dt);
        if (now - s.since < WINDOW_MS) return;
        const sorted = s.frames.sort((a, b) => a - b);
        const fps = 1000 / sorted[Math.floor(sorted.length / 2)];
        s.frames = [];
        s.since = now;
        let next = s.scale;
        if (fps < SLOW_FPS && s.scale > MIN_SCALE && now - s.changedAt > DOWN_DELAY_MS) next = Math.max(MIN_SCALE, s.scale - STEP);
        else if (fps > FAST_FPS && s.scale < 1 && now - s.changedAt > UP_DELAY_MS) next = Math.min(1, s.scale + STEP);
        if (next === s.scale) return;
        s.scale = next;
        s.changedAt = now;
        setDpr(maxDpr.current * next);
    });

    return null;
}
