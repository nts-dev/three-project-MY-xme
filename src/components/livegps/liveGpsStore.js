import { create } from "zustand";
import { connectSocket, emitSocketEvent } from "../../socket";
import useGame from "../../hooks/useGame";
import { getActiveTerrain } from "../../threejs/terrain/terrainData";
import { compassHeading, setCompassListener, startCompass, stopCompass } from "./compass";
import { isNativeApp, nativeLocationSource, requestPreciseLocation } from "./nativeLocation";
import { pedometerState, startPedometer, stopPedometer } from "./pedometer";

// Live GPS: this device streams its real position (the browser's geolocation, high accuracy) to the
// other players of the map, whose view shows this player's avatar walking the real route
// (threejs/player/gpsTrack.ts). Each fix goes out as a "playerMove" with latitude / longitude /
// accuracy; while streaming, the character controller's own moves carry the latest fix too
// (liveGpsFields), so both describe the same player and the server keeps the GPS position.
// The screen is kept on while streaming (a phone with its screen off stops the location updates).

const FIX_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };
export const AWAY_FROM_MAP_M = 3000; // the device farther than this from the map's centre: elsewhere

let watchId = null;
let startCounter = 0;
let wakeLock = null;
let source = null; // where the fixes come from: the device (navigator.geolocation) or a simulation
const history = []; // the fixes received while streaming (for the route test overlay and log)
const MAX_HISTORY = 5000;
let latestFix = null; // { latitude, longitude, altitude, accuracy, heading, speed, at }
let starting = 0; // a start waiting for the location permission (the app): its number
let compassSentAt = 0;
let compassSent = null;
let walkRoute = null; // the GPS route walk's route (encoded polyline), sent along so viewers follow it too
let localClientId = "custom_person"; // what the character controller sends (the server keys the player by it)

/** The player id the character controller uses (Ecctrl calls this before each move it sends). */
export function setLiveGpsClientId(id) {
    if (id) localClientId = id;
}

/** The route being walked (GPS route walk) as an encoded polyline, or null: sent with the fixes. */
export function setLiveGpsRoute(encoded) {
    walkRoute = encoded || null;
}

/** Fields of the latest fix to add to a "playerMove" while streaming (empty when not streaming). */
export function liveGpsFields() {
    if (watchId === null || !latestFix) return null;
    return {
        latitude: latestFix.latitude,
        longitude: latestFix.longitude,
        altitude: latestFix.altitude,
        accuracy: latestFix.accuracy,
        gpsHeading: latestFix.heading,
        gpsSpeed: latestFix.speed,
        gpsCompass: compassFieldValue(),
        gpsWalking: walkingFieldValue(),
        gpsAt: latestFix.at,
        ...(walkRoute ? { gpsRoute: walkRoute } : {}),
    };
}

/** The fixes received since streaming started ({ latitude, longitude, accuracy, at, receivedAt }). */
export function liveGpsHistory() {
    return history;
}

export const LIVE_GPS_KEYS = ["latitude", "longitude", "altitude", "accuracy", "gpsHeading", "gpsSpeed", "gpsCompass", "gpsWalking", "gpsAt", "gpsRoute"];

/** Walking (the phone counts steps), not walking, or null (no motion sensor, or a simulated walk). */
function walkingFieldValue() {
    if (source && source !== navigator.geolocation && !nativeSource) return null;
    const steps = pedometerState();
    return steps ? steps.walking : null;
}

/** The compass heading to send (whole degrees), or null (no compass, or a simulated walk). */
function compassFieldValue() {
    if (source && source !== navigator.geolocation && !nativeSource) return null;
    const heading = compassHeading();
    return heading === null ? null : Math.round(heading);
}

let nativeSource = false; // the fixes come from the app's fused location provider

// Turning on the spot: the other players see it too (an update when the compass has turned 8
// degrees or more, at most every 400 ms; the fixes themselves only come once a second).
function onCompassTurn(heading) {
    if (watchId === null || !latestFix) return;
    const now = Date.now();
    const turned = compassSent === null ? 360 : Math.abs(((heading - compassSent + 540) % 360) - 180);
    if (turned < 8 || now - compassSentAt < 400) return;
    compassSent = heading;
    compassSentAt = now;
    sendFix();
}

async function keepScreenOn() {
    try {
        if (document.visibilityState === "visible" && navigator.wakeLock && !wakeLock) {
            wakeLock = await navigator.wakeLock.request("screen");
            wakeLock.addEventListener?.("release", () => { wakeLock = null; });
        }
    } catch {
        wakeLock = null; // not allowed (battery saver, no user gesture): GPS still streams while the screen is on
    }
}

function onVisibility() {
    if (watchId !== null) keepScreenOn();
}

function sendFix() {
    if (!latestFix) return;
    const game = useGame.getState();
    const frame = getActiveTerrain()?.world?.frame;
    // A scene position too (from the map's geo frame), for views without the map.
    const position = frame ? { ...frame.geoToScene(latestFix.latitude, latestFix.longitude), y: 0 } : { x: 0, y: 0, z: 0 };
    emitSocketEvent("playerMove", {
        mType: "player",
        clientId: localClientId,
        projectID: game.projectID,
        userName: game.userData?.fullname,
        personColor: game.personColor,
        currentAnimation: "Idle",
        position,
        dateTime: new Date(latestFix.at).toISOString(),
        ...liveGpsFields(),
    });
}

const useLiveGps = create((set, get) => ({
    status: "off", // off | waiting | live | error
    error: "",
    accuracy: null,
    fixes: 0,
    simulated: false, // the fixes come from a simulation (GPS route test), not the device
    distanceFromMap: null, // metres from the map's centre to the latest fix
    lastFix: null, // { latitude, longitude, accuracy, speed, heading, at } (the coordinates readout)
    sourceName: "", // where the fixes come from: "Google fused", "Browser", "Simulated"
    awayLocation: null, // { lat, lon } (~1 km) while the device is far from the map: the sky, clock, weather follow it

    // The device's location (default), or another source with the same watchPosition / clearWatch
    // calls (the simulated walk of the GPS route test): everything after it is the same.
    start: (options = {}) => {
        if (watchId !== null) return;
        const simulated = Boolean(options.source);
        if (!simulated && !("geolocation" in navigator)) {
            set({ status: "error", error: "This device has no location service." });
            return;
        }
        if (!simulated && !window.isSecureContext) {
            set({ status: "error", error: "Location needs a secure (https) page." });
            return;
        }
        // The compass too (the avatar and the blue dot turn with the phone): asked now, while
        // handling the tap (iOS only allows it then).
        if (!simulated) {
            startCompass();
            startPedometer();
            setCompassListener(onCompassTurn);
        }
        if (!simulated && isNativeApp()) {
            // The app: Google's fused location, with the precise location permission.
            if (starting) return;
            const attempt = ++startCounter;
            starting = attempt;
            set({ status: "waiting", error: "", accuracy: null, fixes: 0, simulated: false });
            requestPreciseLocation().then((access) => {
                if (starting !== attempt) return; // stopped meanwhile
                starting = 0;
                if (access === "precise") {
                    nativeSource = true;
                    get().begin(nativeLocationSource(), false);
                } else {
                    get().stop(access === "approximate"
                        ? "Precise location is off: allow \"Precise\" location for XME (Settings › Apps › XME › Permissions › Location)."
                        : "Location permission was denied.");
                }
            }).catch((error) => {
                if (starting !== attempt) return;
                starting = 0;
                get().stop(`Location is unavailable (${error?.message || error}).`);
            });
            return;
        }
        nativeSource = false;
        get().begin(options.source || navigator.geolocation, simulated);
    },

    // Watching the fixes of a source (the device, the app's fused location, a simulation).
    begin: (fixSource, simulated) => {
        connectSocket();
        source = fixSource;
        history.length = 0;
        set({ status: "waiting", error: "", accuracy: null, fixes: 0, simulated, lastFix: null, sourceName: simulated ? "Simulated" : nativeSource ? "Google fused" : "Browser" });
        watchId = source.watchPosition(
            (position) => {
                const c = position.coords;
                latestFix = {
                    latitude: c.latitude,
                    longitude: c.longitude,
                    altitude: Number.isFinite(c.altitude) ? c.altitude : 0,
                    accuracy: c.accuracy,
                    heading: Number.isFinite(c.heading) ? c.heading : null,
                    speed: Number.isFinite(c.speed) ? c.speed : null,
                    at: position.timestamp || Date.now(),
                };
                history.push({ ...latestFix, receivedAt: Date.now() });
                if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
                sendFix();
                const frame = getActiveTerrain()?.world?.frame;
                const at = frame ? frame.geoToScene(c.latitude, c.longitude) : null;
                const distanceFromMap = at ? Math.round(Math.hypot(at.x, at.z)) : null;
                const awayNow = distanceFromMap > AWAY_FROM_MAP_M
                    ? { lat: Math.round(c.latitude * 100) / 100, lon: Math.round(c.longitude * 100) / 100 }
                    : null;
                const awayBefore = get().awayLocation;
                const same = awayNow && awayBefore && awayNow.lat === awayBefore.lat && awayNow.lon === awayBefore.lon;
                set({
                    lastFix: latestFix,
                    status: "live",
                    accuracy: Math.round(c.accuracy),
                    fixes: get().fixes + 1,
                    error: "",
                    distanceFromMap,
                    awayLocation: same ? awayBefore : awayNow,
                });
            },
            (error) => {
                const message = error.code === 1
                    ? "Location permission was denied."
                    : error.code === 3 ? "Waiting for a GPS fix…" : "Location is unavailable.";
                // A timeout only means no fix yet: keep watching.
                set({ status: error.code === 3 ? "waiting" : "error", error: message });
                if (error.code === 1) get().stop(message);
            },
            FIX_OPTIONS
        );
        keepScreenOn();
        document.addEventListener("visibilitychange", onVisibility);
    },

    stop: (error = "") => {
        starting = 0;
        nativeSource = false;
        compassSent = null;
        setCompassListener(null);
        stopPedometer();
        if (watchId !== null) source?.clearWatch(watchId);
        watchId = null;
        source = null;
        latestFix = null;
        stopCompass();
        document.removeEventListener("visibilitychange", onVisibility);
        wakeLock?.release?.().catch(() => {});
        wakeLock = null;
        set({ status: error ? "error" : "off", error, accuracy: null, simulated: false, distanceFromMap: null, awayLocation: null, lastFix: null });
    },

    toggle: () => (watchId === null && !starting ? get().start() : get().stop()),
}));

export default useLiveGps;
