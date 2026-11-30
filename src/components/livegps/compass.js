// The phone's compass: which way the person holding it faces (degrees clockwise from north), from the
// device orientation sensors, for the blue dot's view cone on the top view map while live GPS is on
// (standing still and turning round turns the cone; GPS headings only come while moving).
//   iOS: webkitCompassHeading (needs permission, asked from the tap that starts live GPS).
//   Android / others: the absolute orientation (alpha / beta / gamma, relative to north).
// Smoothed (the raw readings jitter by a few degrees) and corrected for a phone held sideways.

const SMOOTHING = 0.25; // share of each new reading
const MAX_AGE_MS = 3000; // older than this: no compass (sensor stopped, page in the background)

let listening = false;
let sin = 0;
let cos = 0;
let heading = null;
let at = 0;

const DEG = Math.PI / 180;

/** The heading the back of the phone points to, from the absolute orientation angles (W3C formula). */
function headingFromAngles(alpha, beta, gamma) {
    const x = beta * DEG;
    const y = gamma * DEG;
    const z = alpha * DEG;
    const vx = -Math.cos(z) * Math.sin(y) - Math.sin(z) * Math.sin(x) * Math.cos(y);
    const vy = -Math.sin(z) * Math.sin(y) + Math.cos(z) * Math.sin(x) * Math.cos(y);
    let h = Math.atan(vx / vy);
    if (vy < 0) h += Math.PI;
    else if (vx < 0) h += 2 * Math.PI;
    return h / DEG;
}

function screenAngle() {
    const angle = window.screen?.orientation?.angle ?? window.orientation ?? 0;
    return Number(angle) || 0;
}

function onOrientation(event) {
    let reading = null;
    if (Number.isFinite(event.webkitCompassHeading) && event.webkitCompassHeading >= 0) {
        reading = event.webkitCompassHeading + screenAngle(); // iOS: relative to the screen's top
    } else if ((event.absolute || event.type === "deviceorientationabsolute") && Number.isFinite(event.alpha)) {
        const tilted = Number.isFinite(event.beta) && Number.isFinite(event.gamma);
        reading = tilted ? headingFromAngles(event.alpha, event.beta, event.gamma) : 360 - event.alpha;
        reading += screenAngle();
    }
    if (reading === null || !Number.isFinite(reading)) return;
    const s = Math.sin(reading * DEG);
    const c = Math.cos(reading * DEG);
    const fresh = heading === null || performance.now() - at > MAX_AGE_MS;
    sin = fresh ? s : sin + (s - sin) * SMOOTHING;
    cos = fresh ? c : cos + (c - cos) * SMOOTHING;
    heading = ((Math.atan2(sin, cos) / DEG) + 360) % 360;
    at = performance.now();
    recent.push({ t: at, h: heading });
    while (recent.length && at - recent[0].t > TURN_WINDOW_MS) recent.shift();
    if (turnedWithin() > TURN_DEGREES) turningUntil = at + TURN_HOLD_MS;
    listener?.(heading);
}

// Turning on the spot: the heading changing by more than TURN_DEGREES within TURN_WINDOW_MS (the feet
// shuffle while turning round: those are not walking steps), and for TURN_HOLD_MS after.
const TURN_WINDOW_MS = 1500;
const TURN_DEGREES = 30;
const TURN_HOLD_MS = 700;
let recent = []; // { t, h } the recent headings
let turningUntil = 0;

/** The largest heading change (degrees) within the recent window. */
function turnedWithin() {
    if (recent.length < 2) return 0;
    const first = recent[0].h;
    let largest = 0;
    for (const { h } of recent) largest = Math.max(largest, Math.abs(((h - first + 540) % 360) - 180));
    return largest;
}

/** The person is turning round (on the spot): their steps then are not walking. */
export function compassTurning() {
    return performance.now() < turningUntil;
}

let listener = null;

/** Called with each (smoothed) heading; one listener (live GPS sends turns to the other players). */
export function setCompassListener(callback) {
    listener = callback || null;
}

/**
 * Starts listening. Call it from a tap (iOS asks for the permission then); without a compass, or
 * with the permission refused, compassHeading() just stays null.
 */
export function startCompass() {
    if (listening || typeof window === "undefined" || !("DeviceOrientationEvent" in window)) return;
    listening = true;
    const listen = () => {
        if (!listening) return;
        window.addEventListener("deviceorientationabsolute", onOrientation);
        window.addEventListener("deviceorientation", onOrientation);
    };
    const ask = window.DeviceOrientationEvent.requestPermission;
    if (typeof ask === "function") {
        ask.call(window.DeviceOrientationEvent).then((state) => {
            if (state === "granted") listen();
        }).catch(() => {});
    } else {
        listen();
    }
}

export function stopCompass() {
    listening = false;
    heading = null;
    recent = [];
    turningUntil = 0;
    window.removeEventListener("deviceorientationabsolute", onOrientation);
    window.removeEventListener("deviceorientation", onOrientation);
}

/** Degrees clockwise from north the phone faces, or null (no compass / no recent reading). */
export function compassHeading() {
    return heading !== null && performance.now() - at < MAX_AGE_MS ? heading : null;
}
