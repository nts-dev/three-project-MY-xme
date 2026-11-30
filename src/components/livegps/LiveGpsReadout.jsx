import { useEffect, useState } from "react";
import useLiveGps from "./liveGpsStore";
import { compassHeading } from "./compass";
import { pedometerState } from "./pedometer";
import "./LiveGpsReadout.css";

// While live GPS is on: the device's latest fix at the bottom of the screen (coordinates, accuracy,
// speed, how old it is, where it comes from) and what the phone's sensors say (compass heading,
// walking / standing), to check the position while walking round.

const REFRESH_MS = 500;

export default function LiveGpsReadout() {
    const status = useLiveGps((s) => s.status);
    const fix = useLiveGps((s) => s.lastFix);
    const fixes = useLiveGps((s) => s.fixes);
    const sourceName = useLiveGps((s) => s.sourceName);
    const simulated = useLiveGps((s) => s.simulated);
    const [, tick] = useState(0);

    // The age, compass and steps change between fixes.
    useEffect(() => {
        if (status === "off") return undefined;
        const timer = setInterval(() => tick((n) => n + 1), REFRESH_MS);
        return () => clearInterval(timer);
    }, [status]);

    if (status === "off") return null;
    const compass = simulated ? null : compassHeading();
    const steps = simulated ? null : pedometerState();
    const age = fix ? Math.max(0, Math.round((Date.now() - fix.at) / 1000)) : null;
    const speed = fix?.speed;
    return (
        <div className="live-gps-readout" role="status" aria-live="off">
            {fix ? (
                <>
                    <span className="live-gps-readout__coords">
                        {fix.latitude.toFixed(6)}, {fix.longitude.toFixed(6)}
                    </span>
                    <span>±{fix.accuracy < 10 ? fix.accuracy.toFixed(1) : Math.round(fix.accuracy)} m</span>
                    <span>{Number.isFinite(speed) ? `${speed.toFixed(1)} m/s` : "– m/s"}</span>
                    <span className={age > 5 ? "is-old" : ""}>{age}s ago</span>
                </>
            ) : (
                <span>{status === "error" ? "Location unavailable" : "Waiting for a GPS fix…"}</span>
            )}
            <span>{compass === null ? "no compass" : `${Math.round(compass)}°`}</span>
            <span>{steps ? (steps.walking ? `walking ${steps.speed.toFixed(1)} m/s` : steps.turning ? "turning" : "standing") : "no step sensor"}</span>
            <span className="live-gps-readout__source">{sourceName}{fixes ? ` · ${fixes}` : ""}</span>
        </div>
    );
}
