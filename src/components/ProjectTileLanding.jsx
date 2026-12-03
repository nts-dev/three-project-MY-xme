import { useCallback, useEffect, useRef, useState } from "react";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import BusinessOutlinedIcon from "@mui/icons-material/BusinessOutlined";
import CalendarTodayOutlinedIcon from "@mui/icons-material/CalendarTodayOutlined";
import LocationOnOutlinedIcon from "@mui/icons-material/LocationOnOutlined";
import Inventory2OutlinedIcon from "@mui/icons-material/Inventory2Outlined";
import { WiCloud, WiCloudy, WiDayCloudy, WiDayShowers, WiDaySunny, WiFog, WiNightAltCloudy, WiNightAltShowers, WiNightClear, WiRain, WiSnow, WiSprinkle, WiThunderstorm } from "react-icons/wi";
import useGame from "../hooks/useGame";
import { SITE_LOCATIONS } from "./landingSites";
import { API_BASE_URL, PROJECTS, nextTileImage, tileImageSources } from "./landingProjects";
import "./ProjectTileLanding.css";

// Projects marked `archived` are hidden until the Archive toggle is on (remembered per browser).
const ARCHIVE_KEY = "landing-show-archived";

// Live conditions on each card: the backend's /weather (Open-Meteo, cached there per ~1 km), one
// request per place (sites sharing a place share it), refreshed every 10 minutes; the site's local
// time from the reading's time zone.
const WEATHER_REFRESH_MS = 10 * 60 * 1000;
const WEATHER_ICONS = {
    clear: [WiDaySunny, WiNightClear],
    "partly-cloudy": [WiDayCloudy, WiNightAltCloudy],
    cloudy: [WiCloudy, WiCloudy],
    fog: [WiFog, WiFog],
    drizzle: [WiSprinkle, WiSprinkle],
    rain: [WiRain, WiRain],
    showers: [WiDayShowers, WiNightAltShowers],
    snow: [WiSnow, WiSnow],
    thunderstorm: [WiThunderstorm, WiThunderstorm],
};
const weatherRequests = new Map(); // "lat,lon" -> { at, promise }

function fetchSiteWeather(location) {
    const key = `${location.lat.toFixed(2)},${location.lon.toFixed(2)}`;
    const cached = weatherRequests.get(key);
    if (cached && Date.now() - cached.at < WEATHER_REFRESH_MS) return cached.promise;
    const promise = fetch(`${API_BASE_URL}/weather?cordinates=${key}`)
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null);
    weatherRequests.set(key, { at: Date.now(), promise });
    return promise;
}

/** The site's current weather (null until known / unavailable), kept fresh while the page is open. */
function useSiteWeather(location) {
    const [weather, setWeather] = useState(null);
    useEffect(() => {
        if (!location) return undefined;
        let cancelled = false;
        const load = () => fetchSiteWeather(location).then((data) => { if (!cancelled && data) setWeather(data); });
        load();
        const timer = setInterval(load, WEATHER_REFRESH_MS);
        return () => { cancelled = true; clearInterval(timer); };
    }, [location]);
    return weather;
}

/** "14:05" at the site: from the reading's time zone, else its UTC offset; ticks every 30 s. */
function useSiteTime(weather) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30 * 1000);
        return () => clearInterval(timer);
    }, []);
    if (!weather) return null;
    try {
        if (weather.timezone) {
            return new Intl.DateTimeFormat("en-GB", { timeZone: weather.timezone, hour: "2-digit", minute: "2-digit" }).format(now);
        }
    } catch {
        // unknown zone name: use the offset below
    }
    const match = /([+-])(\d{2}):(\d{2})$/.exec(String(weather.observedAt || ""));
    if (!match) return null;
    const offsetMin = (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
    const site = new Date(now + offsetMin * 60000);
    return `${String(site.getUTCHours()).padStart(2, "0")}:${String(site.getUTCMinutes()).padStart(2, "0")}`;
}

function SiteConditions({ projectId }) {
    const location = SITE_LOCATIONS[projectId];
    const weather = useSiteWeather(location);
    const time = useSiteTime(weather);
    if (!location || !weather || !Number.isFinite(weather.temperature)) return null;
    const [DayIcon, NightIcon] = WEATHER_ICONS[weather.kind] || [WiCloud, WiCloud];
    const Icon = weather.isDay === false ? NightIcon : DayIcon;
    return (
        <div
            className="project-tile-conditions"
            title={`Now at the site: ${Math.round(weather.temperature)}°C, ${weather.condition}${time ? `, local time ${time}` : ""}`}
        >
            <Icon className="project-tile-conditions__icon" aria-hidden="true" />
            <strong>{Math.round(weather.temperature)}°</strong>
            <span className="project-tile-conditions__text">{weather.condition}</span>
            {time && <span className="project-tile-conditions__time">{time}</span>}
        </div>
    );
}

/** "11/17/2026" (month/day/year) -> "17 Nov 2026"; anything else unchanged. */
function formatDate(value) {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(value || ""));
    if (!match) return value;
    const date = new Date(Number(match[3]), Number(match[1]) - 1, Number(match[2]));
    return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function ProjectTile({ project, onOpen, eager = false }) {
    const openProject = () => onOpen(project.id);

    const handleKeyDown = (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        openProject();
    };

    return (
        <article
            className="project-tile-card"
            tabIndex={0}
            onClick={openProject}
            onKeyDown={handleKeyDown}
        >
            <div className="project-tile-media">
                <img
                    className="project-tile-image"
                    src={tileImageSources(project)[0]}
                    width={800}
                    height={600}
                    decoding="async"
                    alt={`${project.title} location preview`}
                    // The first row is on screen at once: loaded right away, first; the rest when scrolled to.
                    loading={eager ? "eager" : "lazy"}
                    fetchpriority={eager ? "high" : "auto"}
                    onError={(event) => nextTileImage(event, project)}
                />
                <span className="project-tile-type">{project.type}</span>
                {project.archived && <span className="project-tile-archived">Archived</span>}
                <SiteConditions projectId={project.id} />
            </div>

            <div className="project-tile-content">
                <p className="project-tile-org">
                    {project.org || "NTS Computers SDN BHD"}
                </p>
                <h2 title={project.title}>{project.title}</h2>

                <div className="project-tile-location">
                    <LocationOnOutlinedIcon fontSize="inherit" />
                    <span>{project.floorLabel}</span>
                </div>

                <div className="project-tile-footer">
                    <div className="project-tile-meta">
                        <span title="Last updated">
                            <CalendarTodayOutlinedIcon fontSize="inherit" />
                            {formatDate(project.date)}
                        </span>
                        <span>
                            <BusinessOutlinedIcon fontSize="inherit" />
                            {project.buildingCount}
                        </span>
                    </div>

                    <button
                        type="button"
                        className="project-tile-open-button"
                        aria-label={`Open ${project.title}`}
                        onClick={(event) => {
                            event.stopPropagation();
                            openProject();
                        }}
                    >
                        Open
                        <ArrowForwardIcon fontSize="inherit" />
                    </button>
                </div>
            </div>
        </article>
    );
}

/**
 * The project tiles in one horizontally scrolling row (swipe, trackpad, Shift+wheel or the arrow
 * buttons), so any number of sites fits. Cards snap into place; the buttons scroll about one view
 * and are disabled at either end. Arrow keys work while the row has focus.
 */
function ProjectCarousel({ children, count }) {
    const trackRef = useRef(null);
    const [edges, setEdges] = useState({ start: true, end: true, first: 1, last: count, progress: 1 });

    const updateEdges = useCallback(() => {
        const track = trackRef.current;
        if (!track) return;
        const max = track.scrollWidth - track.clientWidth;
        const card = track.firstElementChild;
        const gap = parseFloat(getComputedStyle(track).columnGap || "0") || 0;
        const step = card ? card.getBoundingClientRect().width + gap : track.clientWidth;
        const perView = Math.max(1, Math.floor((track.clientWidth + gap + 1) / step));
        const first = Math.min(count, Math.round(track.scrollLeft / step) + 1);
        const last = Math.min(count, first + perView - 1);
        setEdges({
            start: track.scrollLeft <= 2,
            end: track.scrollLeft >= max - 2,
            first,
            last,
            // Share of the row in view, and how far along it is (for the progress bar).
            view: max > 0 ? track.clientWidth / track.scrollWidth : 1,
            progress: max > 0 ? track.scrollLeft / max : 0,
        });
    }, [count]);

    useEffect(() => {
        const track = trackRef.current;
        if (!track) return undefined;
        updateEdges();
        track.addEventListener("scroll", updateEdges, { passive: true });
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateEdges) : null;
        observer?.observe(track);
        window.addEventListener("resize", updateEdges);
        return () => {
            track.removeEventListener("scroll", updateEdges);
            observer?.disconnect();
            window.removeEventListener("resize", updateEdges);
        };
    }, [updateEdges, count]);

    const scrollByPage = (direction) => {
        const track = trackRef.current;
        if (!track) return;
        // As many whole cards as fit in the view (at least one), so cards stay aligned to the snap points.
        const card = track.firstElementChild;
        const gap = parseFloat(getComputedStyle(track).columnGap || "0") || 0;
        const step = card ? card.getBoundingClientRect().width + gap : track.clientWidth;
        const cards = Math.max(1, Math.floor((track.clientWidth + gap + 1) / step));
        track.scrollBy({ left: direction * cards * step, behavior: "smooth" });
    };

    const onKeyDown = (event) => {
        if (event.key === "ArrowRight") { event.preventDefault(); scrollByPage(1); }
        if (event.key === "ArrowLeft") { event.preventDefault(); scrollByPage(-1); }
    };

    const scrollable = !(edges.start && edges.end);

    return (
        <>
        <div className={`project-tile-carousel${scrollable ? " is-scrollable" : ""}${edges.start ? " at-start" : ""}${edges.end ? " at-end" : ""}`}>
            <button
                type="button"
                className="project-tile-scroll project-tile-scroll--prev"
                aria-label="Previous sites"
                onClick={() => scrollByPage(-1)}
                disabled={edges.start}
            >
                <ChevronLeftIcon fontSize="inherit" />
            </button>
            <div
                ref={trackRef}
                className="project-tile-grid"
                role="region"
                aria-label="Sites"
                tabIndex={0}
                onKeyDown={onKeyDown}
            >
                {children}
            </div>
            <button
                type="button"
                className="project-tile-scroll project-tile-scroll--next"
                aria-label="More sites"
                onClick={() => scrollByPage(1)}
                disabled={edges.end}
            >
                <ChevronRightIcon fontSize="inherit" />
            </button>
        </div>
        {scrollable && (
            <div className="project-tile-pager" aria-live="polite">
                <span>{edges.first === edges.last ? edges.first : `${edges.first}–${edges.last}`} of {count}</span>
                <div className="project-tile-progress" aria-hidden="true">
                    <i style={{ width: `${Math.max(8, (edges.view ?? 1) * 100)}%`, left: `${(edges.progress ?? 0) * (100 - Math.max(8, (edges.view ?? 1) * 100))}%` }} />
                </div>
            </div>
        )}
        </>
    );
}

export default function ProjectTileLanding() {
    const setProjectID = useGame((state) => state.setProjectID);
    const setDirectPlayMode = useGame((state) => state.setDirectPlayMode);
    const setButtonMode = useGame((state) => state.setButtonMode);
    const setCharacter = useGame((state) => state.setCharacter);
    const setFirstPerson = useGame((state) => state.setFirstPerson);
    const setPauseGame = useGame((state) => state.setPauseGame);
    const setGrid = useGame((state) => state.setGrid);
    const setEditorSelectionEnabled = useGame((state) => state.setEditorSelectionEnabled);
    const setSelectedEditorInstance = useGame((state) => state.setSelectedEditorInstance);
    const setPackageControl = useGame((state) => state.setPackageControl);
    const setIsPackage = useGame((state) => state.setIsPackage);

    const [showArchived, setShowArchived] = useState(() => {
        try {
            return localStorage.getItem(ARCHIVE_KEY) === "1";
        } catch {
            return false;
        }
    });
    const toggleArchived = () => setShowArchived((on) => {
        try {
            localStorage.setItem(ARCHIVE_KEY, on ? "0" : "1");
        } catch {
            // private window: not remembered
        }
        return !on;
    });
    const archivedCount = PROJECTS.filter((project) => project.archived).length;
    const projects = showArchived ? PROJECTS : PROJECTS.filter((project) => !project.archived);

    const openProject = (projectId) => {
        setPackageControl(false);
        setIsPackage(false);
        setDirectPlayMode(true);
        setButtonMode("Play mode");
        setCharacter(false);
        setFirstPerson(false);
        setPauseGame(false);
        setGrid(false);
        setEditorSelectionEnabled(false);
        setSelectedEditorInstance(null);
        setProjectID(projectId);

        window.dispatchEvent(new CustomEvent("editor-detach-transform-controls"));
        window.dispatchEvent(new Event("resize"));
    };

    return (
        <section className="project-tile-landing">
            <header className="project-tile-nav">
                <div className="project-tile-brand">
                    <span className="project-tile-logo" aria-hidden="true">N</span>
                    <div>
                        <strong>NTS Computers SDN BHD</strong>
                        <span>Digital Twin Platform</span>
                    </div>
                </div>
                <div className="project-tile-status">
                    <span aria-hidden="true" />
                    All systems operational
                </div>
            </header>

            <main className="project-tile-main">
                <div className="project-tile-title">
                    <div>
                        <p>Locations</p>
                        <h1>Select a property</h1>
                        <span>Open a site to explore its digital twin, assets and live data.</span>
                    </div>
                    <div className="project-tile-actions">
                        {archivedCount > 0 && (
                            <button
                                type="button"
                                className="project-tile-archive-toggle"
                                aria-pressed={showArchived}
                                title={showArchived ? "Hide archived projects" : "Show archived projects"}
                                onClick={toggleArchived}
                            >
                                <Inventory2OutlinedIcon fontSize="inherit" />
                                Archive
                                <span className="project-tile-archive-count">{archivedCount}</span>
                            </button>
                        )}
                        <div className="project-tile-count">
                            <strong>{projects.length}</strong>
                            <span>{projects.length === 1 ? "site" : "sites"} available</span>
                        </div>
                    </div>
                </div>

                <ProjectCarousel count={projects.length}>
                    {projects.map((project, index) => (
                        <ProjectTile
                            key={project.id}
                            eager={index < 4}
                            project={project}
                            onOpen={openProject}
                        />
                    ))}
                </ProjectCarousel>
            </main>
        </section>
    );
}
