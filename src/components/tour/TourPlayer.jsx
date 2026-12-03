import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { HiXMark, HiChevronLeft, HiChevronRight, HiPause, HiPlay } from "react-icons/hi2";
import useGame from "../../hooks/useGame";
import { buildIndex, findBuildingMatches } from "../buildingSearchIndex";
import { sceneAssets } from "../../threejs/player/puzzle/character/Constants";
import { glideCameraTo } from "../cameraGlide";
import { buildTour } from "./tours";
import "./TourPlayer.css";

// Guided tour (tours.js): the camera goes from stop to stop (a view, or a building flown to as the
// search does) with a caption card; plays on by itself (STOP_MS a stop) until paused. Leaving
// character / first-person view for the free camera while it runs; any camera move by hand pauses it.

const STOP_MS = 8000;

export const useTour = create((set) => ({
    active: false,
    index: 0,
    playing: true,
    stops: null,
    /** Starts the project's tour; "start" views become the camera's view now. */
    start: (projectId) => {
        const tour = buildTour(projectId);
        if (!tour) return;
        const controls = useGame.getState().orbitControlsRef?.current;
        const now = controls?.object
            ? { position: controls.object.position.toArray(), target: controls.target.toArray() }
            : null;
        const stops = tour
            .map((stop) => (stop.view === "start" ? (now ? { ...stop, view: now } : null) : stop))
            .filter(Boolean);
        set({ active: true, index: 0, playing: true, stops });
    },
    stop: () => set({ active: false }),
    go: (index) => set({ index }),
    setPlaying: (playing) => set({ playing }),
}));

const fieldValue = (fields, name) => {
    const field = Object.values(fields || {}).find((f) => String(f?.name || "").toLowerCase() === name);
    return String(field?.value ?? "").trim();
};

/** Caption for a building stop, from its own data. */
function unitCaption(stop) {
    const match = findBuildingMatches(stop.unit, buildIndex())[0];
    if (!match) return { title: stop.unit, lines: [], text: stop.text || "", id: null };
    const fields = sceneAssets[match.id]?.instanceData?.assetObject?.fields || {};
    const number = fieldValue(fields, "building number");
    const street = fieldValue(fields, "street name");
    const hours = fieldValue(fields, "opening hours");
    // Business Description only: the plain Description field often holds internal notes ("XME north row 3").
    const description = fieldValue(fields, "business description");
    const lines = [
        [match.kind?.label, number && `No. ${number}`, street].filter(Boolean).join(" · "),
        hours && `Hours: ${hours.split(/;|\n/)[0]}${/;|\n/.test(hours) ? " …" : ""}`,
    ].filter(Boolean);
    const text = [description && description.length < 220 ? description : "", stop.text || ""].filter(Boolean).join(" ");
    return { title: match.name, lines, text, id: match.id };
}

export default function TourPlayer() {
    const projectId = useGame((s) => s.projectID);
    const active = useTour((s) => s.active);
    const index = useTour((s) => s.index);
    const playing = useTour((s) => s.playing);
    const stops = useTour((s) => s.stops);
    const stop = active && stops ? stops[index] : null;
    const caption = useMemo(() => (stop ? (stop.unit ? unitCaption(stop) : { title: stop.title, lines: [], text: stop.text, id: null }) : null), [stop]);

    // Go to the stop.
    useEffect(() => {
        if (!stop) return undefined;
        const game = useGame.getState();
        if (game.character || game.firstPerson) {
            game.setFirstPerson?.(false);
            game.setCharacter?.(false);
            game.setButtonMode?.("Play mode");
        }
        if (stop.view) return glideCameraTo(stop.view, 2200);
        if (caption?.id) game.setSearchItem({ id: caption.id, noZoom: false, view: "building-front", requestId: Date.now() });
        return undefined;
    }, [stop, caption]);

    // Play on; a camera moved by hand pauses the tour.
    useEffect(() => {
        if (!active || !playing || !stops) return undefined;
        const timer = setTimeout(() => {
            if (index + 1 < stops.length) useTour.getState().go(index + 1);
            else useTour.getState().setPlaying(false);
        }, STOP_MS);
        return () => clearTimeout(timer);
    }, [active, playing, index, stops]);
    useEffect(() => {
        if (!active) return undefined;
        const controls = useGame.getState().orbitControlsRef?.current;
        const pause = () => useTour.getState().setPlaying(false);
        controls?.addEventListener?.("start", pause);
        return () => controls?.removeEventListener?.("start", pause);
    }, [active]);
    // Another project: the tour ends.
    useEffect(() => () => useTour.getState().stop(), [projectId]);

    if (!stop || !caption) return null;
    const { go, setPlaying, stop: end } = useTour.getState();
    const last = index === stops.length - 1;

    return (
        <section className="tour-card" aria-label="Guided tour" aria-live="polite">
            <header className="tour-card__head">
                <span className="tour-card__step">Tour · {index + 1} of {stops.length}</span>
                <button type="button" className="tour-card__icon-button" aria-label="End the tour" onClick={end}>
                    <HiXMark aria-hidden="true" />
                </button>
            </header>
            <h2 className="tour-card__title">{caption.title}</h2>
            {caption.lines.map((line) => <p key={line} className="tour-card__meta">{line}</p>)}
            {caption.text && <p className="tour-card__text">{caption.text}</p>}
            <div className="tour-card__dots" aria-hidden="true">
                {stops.map((_, i) => <i key={i} className={i === index ? "is-current" : i < index ? "is-seen" : ""} />)}
            </div>
            <footer className="tour-card__controls">
                <button type="button" className="tour-card__icon-button" aria-label="Previous stop" disabled={index === 0} onClick={() => go(index - 1)}>
                    <HiChevronLeft aria-hidden="true" />
                </button>
                <button type="button" className="tour-card__icon-button" aria-label={playing ? "Pause the tour" : "Play the tour"} onClick={() => setPlaying(!playing)}>
                    {playing ? <HiPause aria-hidden="true" /> : <HiPlay aria-hidden="true" />}
                </button>
                {last ? (
                    <button type="button" className="tour-card__next" onClick={end}>Finish</button>
                ) : (
                    <button type="button" className="tour-card__next" onClick={() => go(index + 1)}>
                        Next <HiChevronRight aria-hidden="true" />
                    </button>
                )}
            </footer>
            {playing && !last && <span key={index} className="tour-card__timer" style={{ animationDuration: `${STOP_MS}ms` }} aria-hidden="true" />}
        </section>
    );
}
