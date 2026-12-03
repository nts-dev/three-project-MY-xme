import { useEffect } from "react";
import { HiXMark } from "react-icons/hi2";
import { MODES, useInsights } from "./unitInsights";
import { useSceneLoadStore } from "../loading/sceneLoadStore";
import "./InsightsPanel.css";

// The Insights bar (bottom centre): colour the estate's units by occupancy, business type or open now,
// with a legend and counts (unitInsights.js). "Open now" follows the site's clock (every minute); a
// reloaded scene is coloured again.

export default function InsightsPanel() {
    const open = useInsights((s) => s.open);
    const mode = useInsights((s) => s.mode);
    const legend = useInsights((s) => s.legend);
    const { setMode, setOpen, refresh } = useInsights.getState();

    // Scene (re)loaded: colour it again.
    useEffect(() => useSceneLoadStore.subscribe((state, previous) => {
        if (state.finished && !previous.finished) refresh();
    }), [refresh]);
    useEffect(() => {
        if (mode !== "open") return undefined;
        const timer = setInterval(refresh, 60 * 1000);
        return () => clearInterval(timer);
    }, [mode, refresh]);

    if (!open) return null;
    const total = legend.reduce((sum, entry) => sum + entry.count, 0);

    return (
        <section className="insights-panel" aria-label="Insights: colour the units">
            <div className="insights-panel__modes" role="radiogroup" aria-label="Colour units by">
                {MODES.map(({ id, label }) => (
                    <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={mode === id}
                        className={`insights-panel__mode${mode === id ? " is-active" : ""}`}
                        onClick={() => setMode(id)}
                    >
                        {label}
                    </button>
                ))}
                <button
                    type="button"
                    className="insights-panel__close"
                    aria-label="Close insights"
                    onClick={() => { setMode("off"); setOpen(false); }}
                >
                    <HiXMark aria-hidden="true" />
                </button>
            </div>
            {mode !== "off" && (
                legend.length ? (
                    <ul className="insights-panel__legend">
                        {legend.map((entry) => (
                            <li key={entry.key}>
                                <span className="insights-panel__swatch" style={{ background: entry.color }} aria-hidden="true" />
                                <span>{entry.label}</span>
                                <strong>{entry.count}</strong>
                            </li>
                        ))}
                        <li className="insights-panel__total">{total} units</li>
                    </ul>
                ) : (
                    <p className="insights-panel__empty">No units on this map yet.</p>
                )
            )}
        </section>
    );
}
