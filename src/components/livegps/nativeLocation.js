import { Capacitor } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";

// Location in the Android app (Capacitor): Google Play Services' fused location provider
// (@capacitor/geolocation, high accuracy: GPS + Wi-Fi + cell + sensors), with the precise ("fine")
// location permission, instead of the WebView's own geolocation. Its fixes carry the device's bearing
// and speed. Shaped like navigator.geolocation (watchPosition / clearWatch), so live GPS uses either.

export function isNativeApp() {
    try {
        return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Geolocation");
    } catch {
        return false;
    }
}

/**
 * Asks for location (precise). Resolves "precise", "approximate" (the person chose approximate
 * location: kilometres off, not usable for the avatar) or "denied".
 */
export async function requestPreciseLocation() {
    let status = await Geolocation.checkPermissions();
    if (status.location !== "granted") {
        status = await Geolocation.requestPermissions({ permissions: ["location", "coarseLocation"] });
    }
    if (status.location === "granted") return "precise";
    if (status.coarseLocation === "granted") return "approximate";
    return "denied";
}

/** A navigator.geolocation-like source backed by the fused location provider. */
export function nativeLocationSource() {
    const watches = new Map(); // our id -> Promise of the plugin's callback id
    let nextId = 1;
    return {
        watchPosition(onFix, onError, options = {}) {
            const id = nextId++;
            const started = Geolocation.watchPosition(
                {
                    enableHighAccuracy: true,
                    timeout: options.timeout ?? 20000,
                    maximumAge: 0,
                    minimumUpdateInterval: 1000,
                },
                (position, error) => {
                    if (!watches.has(id)) return;
                    if (error || !position) {
                        const message = String(error?.message || error || "");
                        onError?.({ code: /denied|permission/i.test(message) ? 1 : /timeout/i.test(message) ? 3 : 2, message });
                        return;
                    }
                    onFix(position);
                }
            ).catch((error) => {
                onError?.({ code: /denied|permission/i.test(String(error?.message)) ? 1 : 2, message: String(error?.message || error) });
                return null;
            });
            watches.set(id, started);
            return id;
        },
        clearWatch(id) {
            const started = watches.get(id);
            watches.delete(id);
            started?.then((callbackId) => {
                if (callbackId) Geolocation.clearWatch({ id: callbackId }).catch(() => {});
            });
        },
    };
}
