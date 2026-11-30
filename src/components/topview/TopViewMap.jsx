import { useCallback, useEffect, useRef } from "react";
import { FaCompress, FaExpand, FaMap, FaSatellite } from "react-icons/fa";
import useTopView from "./topViewStore";
import "./TopViewMap.css";

// The top view map panel: a header (title, zoom, size / full screen, close) and the map area. The
// map is drawn by TopViewRenderer into the canvas of the map area (the scene from above, or a street
// map); the blue dot (the avatar, or the point the free camera looks at) with its view cone is
// positioned by it too. The layer button switches satellite / roadmap.

export default function TopViewMap() {
    const open = useTopView((s) => s.open);
    const zoom = useTopView((s) => s.zoom);
    const large = useTopView((s) => s.large);
    const full = useTopView((s) => s.full);
    const layer = useTopView((s) => s.layer);
    const setOpen = useTopView((s) => s.setOpen);
    const zoomBy = useTopView((s) => s.zoomBy);
    const toggleLarge = useTopView((s) => s.toggleLarge);
    const toggleFull = useTopView((s) => s.toggleFull);
    const toggleLayer = useTopView((s) => s.toggleLayer);
    const setElements = useTopView((s) => s.setElements);
    const setGoogleMap = useTopView((s) => s.setGoogleMap);
    const googleReady = useTopView((s) => Boolean(s.googleMap));
    const bodyRef = useRef(null);
    const markerRef = useRef(null);
    const canvasRef = useRef(null);
    const googleRef = useRef(null);

    // Roadmap: Google's map (its streets, places and businesses), moved by TopViewRenderer with the
    // blue dot; the Esri street map is drawn instead when Google Maps does not load.
    useEffect(() => {
        if (!open || layer !== "roadmap" || !googleRef.current) return undefined;
        let cancelled = false;
        let map = null;
        import("../project-map/ProjectGoogleWebGLMap")
            .then(({ loadGoogleMaps }) => loadGoogleMaps())
            .then((maps) => {
                if (cancelled || !googleRef.current) return;
                map = new maps.Map(googleRef.current, {
                    mapTypeId: "roadmap",
                    center: { lat: 0, lng: 0 },
                    zoom: 17,
                    disableDefaultUI: true,
                    gestureHandling: "none",
                    keyboardShortcuts: false,
                    clickableIcons: false,
                    isFractionalZoomEnabled: true,
                    backgroundColor: "#f2efe9",
                });
                setGoogleMap(map);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
            setGoogleMap(null);
            map = null;
        };
    }, [open, layer, setGoogleMap]);

    useEffect(() => {
        if (!open) return undefined;
        setElements(bodyRef.current, markerRef.current, canvasRef.current);
        return () => setElements(null, null, null);
    }, [open, setElements]);

    // Mouse wheel over the map zooms it (and does not reach the 3D view under it); two fingers
    // pinch it.
    useEffect(() => {
        const body = bodyRef.current;
        if (!open || !body) return undefined;
        const onWheel = (event) => {
            event.preventDefault();
            event.stopPropagation();
            zoomBy(Math.exp(event.deltaY * 0.0015));
        };
        const pointers = new Map();
        let spread = 0;
        const distance = () => {
            const [a, b] = [...pointers.values()];
            return Math.hypot(a.x - b.x, a.y - b.y);
        };
        const onDown = (event) => {
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointers.size === 2) spread = distance();
        };
        const onMove = (event) => {
            if (!pointers.has(event.pointerId)) return;
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointers.size !== 2 || !spread) return;
            const now = distance();
            if (now > 0) zoomBy(spread / now);
            spread = now;
        };
        const onUp = (event) => {
            pointers.delete(event.pointerId);
            spread = pointers.size === 2 ? distance() : 0;
        };
        body.addEventListener("wheel", onWheel, { passive: false });
        body.addEventListener("pointerdown", onDown);
        body.addEventListener("pointermove", onMove);
        body.addEventListener("pointerup", onUp);
        body.addEventListener("pointercancel", onUp);
        return () => {
            body.removeEventListener("wheel", onWheel);
            body.removeEventListener("pointerdown", onDown);
            body.removeEventListener("pointermove", onMove);
            body.removeEventListener("pointerup", onUp);
            body.removeEventListener("pointercancel", onUp);
        };
    }, [open, zoomBy]);

    // Above the walk tracker when it is shown (both use the bottom-left corner; desktop only, phones
    // have the map at the top).
    const panelRef = useRef(null);
    useEffect(() => {
        if (!open) return undefined;
        const place = () => {
            const panel = panelRef.current;
            if (!panel) return;
            if (useTopView.getState().full) {
                panel.style.bottom = "";
                return;
            }
            const tracker = document.querySelector(".camera-realtime-walk-tracker");
            const rect = tracker?.getBoundingClientRect();
            const shown = rect && rect.width > 0 && rect.left < window.innerWidth / 2 && window.innerWidth > 760;
            panel.style.bottom = shown ? `${Math.round(window.innerHeight - rect.top + 8)}px` : "";
        };
        place();
        const timer = setInterval(place, 500);
        return () => clearInterval(timer);
    }, [open]);

    // Full screen: Escape (or the back gesture's key on some phones) leaves it.
    useEffect(() => {
        if (!full) return undefined;
        const onKey = (event) => {
            if (event.key === "Escape") toggleFull();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [full, toggleFull]);

    const stop = useCallback((event) => event.stopPropagation(), []);

    // Closed: a round button to bring it back (shown on phones while walking, where the toolbar
    // has no map button; TopViewMap.css).
    if (!open) {
        return (
            <button type="button" className="top-view-map__reopen" aria-label="Show map" title="Show map" onClick={() => setOpen(true)}>
                <FaMap aria-hidden="true" />
            </button>
        );
    }
    // Scale bar: a round length about a quarter of the map width (zoom: half the map's height).
    const scale = niceLength(zoom / 2);
    const roadmap = layer === "roadmap";
    return (
        <div
            ref={panelRef}
            className={`top-view-map${large ? " is-large" : ""}${full ? " is-full" : ""}`}
            role="region"
            aria-label="Top view map"
            onPointerDown={stop}
        >
            <div className="top-view-map__head">
                <span>Map</span>
                <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomBy(1 / 1.5)}>+</button>
                <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomBy(1.5)}>−</button>
                {!full && (
                    <button
                        type="button"
                        className="top-view-map__size"
                        aria-label={large ? "Smaller map" : "Larger map"}
                        title={large ? "Smaller map" : "Larger map"}
                        onClick={toggleLarge}
                    >
                        {large ? "⤡" : "⤢"}
                    </button>
                )}
                <button
                    type="button"
                    className="top-view-map__full"
                    aria-label={full ? "Exit full screen" : "Full screen"}
                    title={full ? "Exit full screen" : "Full screen"}
                    onClick={toggleFull}
                >
                    {full ? <FaCompress aria-hidden="true" /> : <FaExpand aria-hidden="true" />}
                </button>
                <button type="button" aria-label="Close map" title="Close map" onClick={() => setOpen(false)}>×</button>
            </div>
            <div className="top-view-map__body" ref={bodyRef}>
                <canvas className="top-view-map__canvas" ref={canvasRef} aria-hidden="true" />
                {roadmap && <div className={`top-view-map__google${googleReady ? " is-ready" : ""}`} ref={googleRef} />}
                <button
                    type="button"
                    className="top-view-map__layer"
                    aria-label={roadmap ? "Satellite view" : "Roadmap view"}
                    title={roadmap ? "Satellite view" : "Roadmap view"}
                    aria-pressed={roadmap}
                    onClick={toggleLayer}
                >
                    {roadmap ? <FaSatellite aria-hidden="true" /> : <FaMap aria-hidden="true" />}
                    <span>{roadmap ? "Satellite" : "Roadmap"}</span>
                </button>
                <div className="top-view-map__north" aria-hidden="true">N</div>
                <div className="top-view-map__marker" ref={markerRef} aria-hidden="true">
                    <div className="top-view-map__cone" />
                    <div className="top-view-map__dot" />
                </div>
                <div className="top-view-map__scale" aria-hidden="true">
                    {/* The map's height is 2 x zoom metres (its width more when it is not square). */}
                    <div style={{ width: `calc(${(scale / (zoom * 2)).toFixed(5)} * 100cqh)` }} />
                    <span>{scale >= 1000 ? `${scale / 1000} km` : `${scale} m`}</span>
                </div>
                {roadmap && !googleReady && <div className="top-view-map__credit">© Esri</div>}
            </div>
        </div>
    );
}

function niceLength(metres) {
    const power = 10 ** Math.floor(Math.log10(metres));
    for (const step of [5, 2, 1]) if (step * power <= metres) return step * power;
    return power;
}
