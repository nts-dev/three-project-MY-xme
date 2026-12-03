import { HiXMark } from "react-icons/hi2";
import { FaRoute, FaWalking, FaStop } from "react-icons/fa";
import useGpsRouteTest from "../livegps/gpsRouteTest";
import { useDirections } from "./wayfinding";
import "./DirectionsCard.css";

// Directions to a building (wayfinding.js): destination, start, distance and walking time; walk it
// (the avatar follows the blue line) or close. While walking: progress, then "Arrived".

const WALK_SPEED = 1.4; // m/s, as the route walk
const formatDistance = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);
const formatMinutes = (m) => `${Math.max(1, Math.round(m / WALK_SPEED / 60))} min walk`;

export default function DirectionsCard() {
    const target = useDirections((s) => s.target);
    const from = useDirections((s) => s.from);
    const error = useDirections((s) => s.error);
    const route = useGpsRouteTest((s) => s.route);
    const planning = useGpsRouteTest((s) => s.planning);
    const active = useGpsRouteTest((s) => s.active);
    const progress = useGpsRouteTest((s) => s.progress);
    const arrivedAt = useGpsRouteTest((s) => s.arrivedAt);
    if (!target) return null;

    const { walk, stop, close } = useDirections.getState();
    const distance = route ? route.distance || route.length : 0;
    const share = route && active ? Math.min(1, progress / Math.max(1, route.length)) : 0;

    return (
        <section className="directions-card" aria-label={`Directions to ${target.name}`}>
            <header className="directions-card__head">
                <FaRoute className="directions-card__icon" aria-hidden="true" />
                <div className="directions-card__places">
                    <span className="directions-card__to">{target.name}</span>
                    {from && <span className="directions-card__from">from {from.name}</span>}
                </div>
                <button type="button" className="directions-card__close" aria-label="Close directions" onClick={close}>
                    <HiXMark aria-hidden="true" />
                </button>
            </header>

            {planning && <p className="directions-card__status" role="status">Finding the way…</p>}
            {!planning && error && <p className="directions-card__status is-error" role="alert">{error}</p>}

            {!planning && route && (
                <>
                    <p className="directions-card__summary">
                        <strong>{formatDistance(distance)}</strong>
                        <span>{formatMinutes(distance)}</span>
                    </p>
                    {active && (
                        <div className="directions-card__progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
                            <i style={{ width: `${share * 100}%` }} />
                        </div>
                    )}
                    {arrivedAt ? (
                        <p className="directions-card__status is-done" role="status">You have arrived</p>
                    ) : active ? (
                        <button type="button" className="directions-card__action is-secondary" onClick={stop}>
                            <FaStop aria-hidden="true" /> Stop
                        </button>
                    ) : (
                        <button type="button" className="directions-card__action" onClick={walk}>
                            <FaWalking aria-hidden="true" /> Walk there
                        </button>
                    )}
                </>
            )}
        </section>
    );
}
