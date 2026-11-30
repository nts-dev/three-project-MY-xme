// Step detection from the phone's accelerometer (like the "pedestrian dead reckoning" of map apps):
// whether the person holding the phone is walking, and at what pace, right away, without waiting for
// the GPS (whose speed is often missing indoors: Google's fused location then reports 0). Live GPS
// uses it to tell walking from standing still, and to move the avatar between the fixes.
//
// A step: the acceleration's magnitude (gravity included) rising more than STEP_THRESHOLD above its
// running average, at most one every MIN_STEP_MS. Walking: STEPS_TO_WALK steps within WALK_WINDOW_MS.

import { compassTurning } from "./compass";

const STEP_THRESHOLD = 1.3; // m/s^2 above the running average
const MIN_STEP_MS = 280; // faster than ~3.5 steps a second: the same step (or a shake)
const MAX_STEP_MS = 2000; // a step this long after the previous one starts a new walk
const WALK_WINDOW_MS = 2500;
const STEPS_TO_WALK = 3;
const STEP_LENGTH_M = 0.7;

let listening = false;
let average = 9.81;
let armed = true; // below the threshold since the last step
let steps = []; // times (performance.now) of the recent steps
let lastReading = -Infinity; // the sensor's last reading

function onMotion(event) {
    const a = event.accelerationIncludingGravity;
    if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z)) return;
    const magnitude = Math.hypot(a.x, a.y, a.z);
    lastReading = performance.now();
    average += (magnitude - average) * 0.05;
    const above = magnitude - average;
    const now = performance.now();
    if (armed && above > STEP_THRESHOLD) {
        const last = steps[steps.length - 1];
        if (last === undefined || now - last >= MIN_STEP_MS) {
            if (last !== undefined && now - last > MAX_STEP_MS) steps = [];
            steps.push(now);
            if (steps.length > 20) steps.shift();
        }
        armed = false;
    } else if (above < STEP_THRESHOLD * 0.4) {
        armed = true;
    }
}

/** Starts listening (from a tap: iOS asks for the motion permission then). */
export function startPedometer() {
    if (listening || typeof window === "undefined" || !("DeviceMotionEvent" in window)) return;
    listening = true;
    const listen = () => {
        if (listening) window.addEventListener("devicemotion", onMotion);
    };
    const ask = window.DeviceMotionEvent.requestPermission;
    if (typeof ask === "function") {
        ask.call(window.DeviceMotionEvent).then((state) => {
            if (state === "granted") listen();
        }).catch(() => {});
    } else {
        listen();
    }
}

export function stopPedometer() {
    listening = false;
    steps = [];
    lastReading = -Infinity;
    window.removeEventListener("devicemotion", onMotion);
}

/**
 * The walking pace from the steps: { walking, speed (m/s), cadence (steps/s) }, or null when the
 * phone has no motion sensor / no readings yet (then nothing is known either way).
 */
export function pedometerState() {
    const now = performance.now();
    if (!listening || now - lastReading > 2000) return null;
    // Turning round on the spot (the compass swings): the feet shuffle, the person stays put.
    if (compassTurning()) return { walking: false, speed: 0, cadence: 0, turning: true };
    const recent = steps.filter((t) => now - t < WALK_WINDOW_MS);
    if (recent.length < STEPS_TO_WALK) return { walking: false, speed: 0, cadence: 0 };
    const span = (recent[recent.length - 1] - recent[0]) / 1000;
    const cadence = span > 0 ? (recent.length - 1) / span : 0;
    // Stopped: no step for longer than the pace's own interval (plus a margin).
    const sinceLast = (now - recent[recent.length - 1]) / 1000;
    if (cadence <= 0 || sinceLast > Math.max(0.9, 2 / cadence)) return { walking: false, speed: 0, cadence: 0 };
    return { walking: true, speed: Math.min(2.2, cadence * STEP_LENGTH_M), cadence };
}
