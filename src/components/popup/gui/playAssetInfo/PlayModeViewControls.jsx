import React, { useCallback, useEffect, useRef } from "react";
import { FaEllipsisH, FaVideo, FaRobot, FaMap, FaSmog } from "react-icons/fa";
import useGame from "../../../../hooks/useGame";
import { publicAssetUrl } from "../../../../puzzleUi/publicAssetUrl";
import VrViewButton from "./VrViewButton";
import RobotTrialControls from "./RobotTrialControls";
import "./PlayMobileSplit.css";
import useTopView from "../../../topview/topViewStore";
import { useWeatherStore } from "../../../weather/weatherStore";
import { MdGpsFixed } from "react-icons/md";
import useLiveGps from "../../../livegps/liveGpsStore";
import { sceneHasTerrain } from "../../../../threejs/terrain/terrainData";
import { FaRoute } from "react-icons/fa";
import useGpsRouteTest from "../../../livegps/gpsRouteTest";
import GpsRouteTestPanel from "../../../livegps/GpsRouteTestPanel";
import { routeTestFor } from "../../../../threejs/player/gpsRoutes";
import { FaLink, FaLayerGroup, FaRegPlayCircle } from "react-icons/fa";
import { units, useInsights } from "../../../insights/unitInsights";
import { useTour } from "../../../tour/TourPlayer";
import { hasTour } from "../../../tour/tours";
import { useSceneLoadStore } from "../../../loading/sceneLoadStore";

/** Re-evaluated whenever the scene's loading moves on (units / buildings appear as it loads). */
function useAfterLoad(compute) {
    const key = useSceneLoadStore((s) => `${s.projectId}:${s.modelsDone}:${s.interiorsDone}:${s.finished}`);
    return React.useMemo(() => compute(), [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
import { viewLink } from "../../../deepLink";

// Phones (see PlayMobileSplit.css): while the map is navigated freely, the map takes the top 2/3
// of the screen and the bottom 1/3 shows the details popup, or these buttons when it is closed.
const MOBILE_SPLIT_CLASS = "play-mobile-split";
const MOBILE_WALK_CLASS = "play-mobile-walk";

const characterIconUrl = publicAssetUrl("character.svg");
const freeCameraIconUrl = publicAssetUrl("freecamera.svg");

const VIEW_CONTROLS = [
    {
        id: "firstPerson",
        label: "First person view",
        short: "First person",
        Icon: FaVideo,
    },
    {
        id: "character",
        label: "Character view",
        short: "Character",
        src: characterIconUrl,
    },
    {
        id: "orbit",
        label: "Free navigation view",
        short: "Free view",
        src: freeCameraIconUrl,
    },
];

/** Top view map on / off (the map with the blue dot, components/topview/TopViewMap.jsx). */
function TopViewButton() {
    const open = useTopView((s) => s.open);
    const toggle = useTopView((s) => s.toggle);
    const label = open ? "Hide top view map" : "Show top view map";
    return (
        <button
            type="button"
            className={`play-view-controls__button${open ? " is-active" : ""}`}
            aria-label={label}
            aria-pressed={open}
            data-tooltip={label}
            data-short="Map"
            onClick={toggle}
        >
            <FaMap className="play-view-controls__svg-icon" aria-hidden="true" />
        </button>
    );
}

/** Fog / haze on / off: off keeps the map visible when zoomed far out (RainEffect.jsx). */
function FogButton() {
    const hidden = useWeatherStore((s) => s.fogHidden);
    const toggle = useWeatherStore((s) => s.toggleFog);
    const label = hidden ? "Show fog" : "Hide fog";
    return (
        <button
            type="button"
            className={`play-view-controls__button${hidden ? " is-active" : ""}`}
            aria-label={label}
            aria-pressed={hidden}
            data-tooltip={label}
            data-short={hidden ? "Fog off" : "Fog"}
            onClick={toggle}
        >
            <FaSmog className="play-view-controls__svg-icon" aria-hidden="true" />
        </button>
    );
}

/**
 * Live GPS on / off: this device streams its real position, and the others see this player's
 * avatar walk the real route on the map (liveGpsStore.js, gpsTrack.ts). Only on map (terrain) scenes.
 */
const FAR_FROM_MAP_M = 3000; // farther than this from the map's centre: you are not on this map

function LiveGpsButton({ enterCharacterView }) {
    const onMap = useGame((s) => sceneHasTerrain(s, s.projectID));
    const status = useLiveGps((s) => s.status);
    const accuracy = useLiveGps((s) => s.accuracy);
    const error = useLiveGps((s) => s.error);
    const distanceFromMap = useLiveGps((s) => s.distanceFromMap);
    const toggle = useLiveGps((s) => s.toggle);
    const stop = useLiveGps((s) => s.stop);
    useEffect(() => () => stop(), [stop]); // leaving play mode / the map ends the stream
    if (!onMap) return null;
    const on = status === "live" || status === "waiting";
    const far = status === "live" && distanceFromMap > FAR_FROM_MAP_M;
    const label = status === "live"
        ? far
            ? `You are ${(distanceFromMap / 1000).toFixed(1)} km from this map: your avatar is there, outside it (tap to stop)`
            : `Your avatar is at your GPS position (±${accuracy} m). Tap to stop`
        : status === "waiting"
            ? "Live GPS: waiting for a fix… (tap to stop)"
            : error || "Live GPS: show your avatar at your real position";
    const onClick = () => {
        // Starting: your own avatar (character view), placed at the device's position by the first fix.
        if (!on && !useLiveGps.getState().simulated) enterCharacterView();
        toggle();
    };
    return (
        <button
            type="button"
            className={`play-view-controls__button play-view-controls__button--live-gps is-${status}${on ? " is-active" : ""}`}
            aria-label={label}
            aria-pressed={on}
            data-tooltip={label}
            data-short={far ? `GPS ${(distanceFromMap / 1000).toFixed(0)} km away` : status === "live" ? `GPS ±${accuracy} m` : status === "waiting" ? "GPS…" : "Live GPS"}
            onClick={onClick}
        >
            <MdGpsFixed className="play-view-controls__svg-icon" aria-hidden="true" />
        </button>
    );
}

/**
 * GPS route walk: the own avatar walks a route between two buildings (picked in the panel; preset per
 * project, e.g. 153_L2 NTS Computers -> Girbau Southeast Asia) in character view, driven by live GPS
 * fixes and held on the route's blue line (gpsRouteTest.js): simulated fixes, or on a phone its
 * precise GPS.
 */
function GpsRouteTestButton({ enterCharacterView }) {
    const projectID = useGame((s) => s.projectID);
    const onMap = useGame((s) => sceneHasTerrain(s, s.projectID));
    const active = useGpsRouteTest((s) => s.active);
    const open = useGpsRouteTest((s) => s.open);
    const preset = routeTestFor(projectID);
    useEffect(() => () => useGpsRouteTest.getState().close(), []);
    if (!onMap) return null;
    const label = active ? "Stop the GPS route walk" : open ? "Close GPS route walks" : "GPS route walk: pick two buildings and walk between them";
    const run = async (walkMode) => {
        const state = useGpsRouteTest.getState();
        const current = state.route;
        // The route shown (Show route) when it is still From -> To; otherwise planned now.
        const route = current && state.fromId && current.test.fromId === state.fromId && current.test.toId === state.toId ? current : await state.plan();
        if (route && useGpsRouteTest.getState().start(route.test, walkMode, route)) enterCharacterView();
    };
    const onClick = () => {
        const state = useGpsRouteTest.getState();
        if (state.active) state.stop();
        else if (state.open) state.close();
        else {
            state.preset(preset);
            state.show();
        }
    };
    return (
        <>
            <button
                type="button"
                className={`play-view-controls__button play-view-controls__button--gps-route${active || open ? " is-active" : ""}`}
                aria-label={label}
                aria-pressed={active || open}
                data-tooltip={label}
                data-short={active ? "Stop route" : "Route walk"}
                onClick={onClick}
            >
                <FaRoute className="play-view-controls__svg-icon" aria-hidden="true" />
            </button>
            <GpsRouteTestPanel onStart={run} />
        </>
    );
}

/** Insights: colour the estate's units by occupancy, business type or open now (InsightsPanel). */
function InsightsButton() {
    const onMap = useGame((s) => sceneHasTerrain(s, s.projectID));
    const open = useInsights((s) => s.open);
    const hasUnits = useAfterLoad(() => units().length > 1);
    if (!onMap || !hasUnits) return null;
    const label = open ? "Hide insights" : "Insights: colour the units by occupancy, business or open now";
    return (
        <button
            type="button"
            className={`play-view-controls__button${open ? " is-active" : ""}`}
            aria-label={label}
            aria-pressed={open}
            data-tooltip={label}
            data-short="Insights"
            onClick={() => {
                const state = useInsights.getState();
                if (open) { state.setMode("off"); state.setOpen(false); }
                else { state.setOpen(true); state.setMode("occupancy"); }
            }}
        >
            <FaLayerGroup className="play-view-controls__svg-icon" aria-hidden="true" />
        </button>
    );
}

/** Guided tour of the project (tours.js), where it has one. */
function TourButton() {
    const projectID = useGame((s) => s.projectID);
    const active = useTour((s) => s.active);
    const available = useAfterLoad(() => hasTour(projectID));
    if (!available) return null;
    const label = active ? "End the guided tour" : "Guided tour";
    return (
        <button
            type="button"
            className={`play-view-controls__button${active ? " is-active" : ""}`}
            aria-label={label}
            aria-pressed={active}
            data-tooltip={label}
            data-short="Tour"
            onClick={() => (active ? useTour.getState().stop() : useTour.getState().start(projectID))}
        >
            <FaRegPlayCircle className="play-view-controls__svg-icon" aria-hidden="true" />
        </button>
    );
}

/** Copies a link that opens this project at the current camera view (deepLink.js). */
function ShareViewButton() {
    const projectID = useGame((s) => s.projectID);
    const [copied, setCopied] = React.useState(false);
    useEffect(() => {
        if (!copied) return undefined;
        const timer = setTimeout(() => setCopied(false), 2000);
        return () => clearTimeout(timer);
    }, [copied]);
    if (!projectID) return null;
    const onClick = async () => {
        const controls = useGame.getState().orbitControlsRef?.current;
        const camera = controls?.object;
        if (!camera) return;
        const link = viewLink(projectID, camera.position.toArray(), controls.target.toArray());
        try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
        } catch {
            window.prompt("Copy this link to the current view:", link); // no clipboard access (http, old browser)
        }
    };
    const label = copied ? "Link copied" : "Copy a link to this view";
    return (
        <button
            type="button"
            className={`play-view-controls__button${copied ? " is-active" : ""}`}
            aria-label={label}
            data-tooltip={label}
            data-short={copied ? "Copied" : "Share view"}
            onClick={onClick}
        >
            <FaLink className="play-view-controls__svg-icon" aria-hidden="true" />
        </button>
    );
}

export default function PlayModeViewControls() {
    // Phones: the menu sheet is as tall as its buttons; the map gets the rest of the screen
    // (--play-menu-h on <body>, read by PlayMobileSplit.css).
    const toolbarRef = useRef(null);
    useEffect(() => {
        const element = toolbarRef.current;
        if (!element || typeof ResizeObserver !== "function") return undefined;
        const update = () => {
            const height = element.getBoundingClientRect().height;
            if (window.innerWidth <= 760 && height > 0) document.body.style.setProperty("--play-menu-h", `${Math.ceil(height)}px`);
            else document.body.style.removeProperty("--play-menu-h");
        };
        const observer = new ResizeObserver(update);
        observer.observe(element);
        window.addEventListener("resize", update);
        update();
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", update);
            document.body.style.removeProperty("--play-menu-h");
        };
    }, []);

    const firstPerson = useGame((state) => state.firstPerson);
    const character = useGame((state) => state.character);
    const setFirstPerson = useGame((state) => state.setFirstPerson);
    const setCharacter = useGame((state) => state.setCharacter);
    const setButtonMode = useGame((state) => state.setButtonMode);
    const rtlsRouteDots = useGame((state) => state.rtlsRouteDots);
    const setRtlsRouteDots = useGame((state) => state.setRtlsRouteDots);
    const robotRouteDots = useGame((state) => state.robotRouteDots);
    const setRobotRouteDots = useGame((state) => state.setRobotRouteDots);
    const setRobotFirstPerson = useGame((state) => state.setRobotFirstPerson);
    const setRobotRealtimeFollow = useGame((state) => state.setRobotRealtimeFollow);
    const setCameraPathReplay = useGame((state) => state.setCameraPathReplay);
    const setCameraRealtimeFollow = useGame((state) => state.setCameraRealtimeFollow);

    const activeView = firstPerson ? "firstPerson" : character ? "character" : "orbit";

    // Character / first-person views keep the full screen (their joystick sits at the bottom) and
    // get their own compact layout.
    useEffect(() => {
        const className = activeView === "orbit" ? MOBILE_SPLIT_CLASS : MOBILE_WALK_CLASS;
        document.body.classList.add(className);
        return () => document.body.classList.remove(className);
    }, [activeView]);

    const setViewMode = useCallback(
        (mode) => {
            setCameraPathReplay(false);
            setCameraRealtimeFollow(false);
            setRobotFirstPerson(false);
            setRobotRealtimeFollow(false);

            if (mode === "firstPerson") {
                setButtonMode("Play mode");
                setFirstPerson(true);
                setCharacter(false);
                return;
            }

            if (mode === "character") {
                setButtonMode("Play mode");
                setFirstPerson(false);
                setCharacter(true);
                return;
            }

            setButtonMode("Play mode");
            setFirstPerson(false);
            setCharacter(false);
        },
        [setButtonMode, setCameraPathReplay, setCameraRealtimeFollow, setCharacter, setFirstPerson, setRobotFirstPerson, setRobotRealtimeFollow]
    );

    return (
        <div ref={toolbarRef} className="play-view-controls" role="toolbar" aria-label="Play mode view controls">
            <div className="play-view-controls__radio" role="radiogroup" aria-label="Camera mode">
                {VIEW_CONTROLS.map(({ id, label, short, Icon: ViewIcon, src }) => {
                    return (
                        <button
                            key={id}
                            type="button"
                            className={`play-view-controls__button${activeView === id ? " is-active" : ""}`}
                            aria-label={label}
                            aria-checked={activeView === id}
                            data-tooltip={label}
                            data-short={short}
                            role="radio"
                            onClick={() => setViewMode(id)}
                        >
                            {src ? (
                                <img className={`play-view-controls__asset-icon play-view-controls__asset-icon--${id}`} src={src} alt="" aria-hidden="true" />
                            ) : (
                                React.createElement(ViewIcon, { className: `play-view-controls__svg-icon play-view-controls__svg-icon--${id}`, "aria-hidden": "true" })
                            )}
                        </button>
                    );
                })}
                <VrViewButton />
            </div>

            <TopViewButton />
            <FogButton />
            <LiveGpsButton enterCharacterView={() => setViewMode("character")} />
            <GpsRouteTestButton enterCharacterView={() => setViewMode("character")} />
            <InsightsButton />
            <TourButton />
            <ShareViewButton />

            <button
                type="button"
                className={`play-view-controls__button${rtlsRouteDots ? " is-active" : ""}`}
                aria-label={rtlsRouteDots ? "Hide RTLS route dots" : "Show RTLS route dots"}
                aria-pressed={rtlsRouteDots}
                data-tooltip={rtlsRouteDots ? "Hide RTLS route dots" : "Show RTLS route dots"}
                data-short="RTLS dots"
                onClick={() => setRtlsRouteDots(!rtlsRouteDots)}
            >
                <FaEllipsisH className="play-view-controls__svg-icon" aria-hidden="true" />
            </button>

            <button
                type="button"
                className={`play-view-controls__button${robotRouteDots ? " is-active" : ""}`}
                aria-label={robotRouteDots ? "Hide robot path" : "Show robot path"}
                aria-pressed={robotRouteDots}
                data-tooltip={robotRouteDots ? "Hide robot path" : "Show robot path"}
                data-short="Robot path"
                onClick={() => setRobotRouteDots(!robotRouteDots)}
            >
                <FaRobot className="play-view-controls__svg-icon" aria-hidden="true" />
            </button>

            <RobotTrialControls />
        </div>
    );
}
