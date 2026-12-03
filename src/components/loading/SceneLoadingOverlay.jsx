import { useEffect, useState } from "react";
import { findLandingProject, buildFileImageUrl, fallbackFileImageUrl } from "../landingProjects";
import { isMapReady, isReadyToCompile, terrainShare, useSceneLoadStore } from "./sceneLoadStore";
import { projectHasMapTerrain } from "../../threejs/terrain/terrainData";
import "./SceneLoadingOverlay.css";

// The loading screen of a project being opened: its photo (from the landing page), the stages with
// their progress, and a way to skip. It fades out when the map is ready (sceneLoadStore: data, the
// ground in view, every model but the building interiors); interiors still loading then show as a
// small status pill. If the map never reports ready, it closes 20 s after the scene loader is done.

const FADE_MS = 600;
const GIVE_UP_AFTER_FINISH_MS = 20000;
const GIVE_UP_IF_NOT_STARTED_MS = 15000; // a view whose scene loader never starts (no scene to load)

function Stage({ label, state, detail }) {
    return (
        <li className={`scene-loading__stage is-${state}`}>
            <span className="scene-loading__stage-icon" aria-hidden="true" />
            <span className="scene-loading__stage-label">{label}</span>
            {detail && <span className="scene-loading__stage-detail">{detail}</span>}
        </li>
    );
}

export default function SceneLoadingOverlay({ projectId }) {
    const progress = useSceneLoadStore();
    const [dismissed, setDismissed] = useState(null); // project id the overlay was closed for
    const [fading, setFading] = useState(false);
    const current = progress.projectId === String(projectId);
    const ready = current && (Boolean(progress.mapReadyAt) || isMapReady(progress));

    // A new project: show again (at once: the scene loader starts a moment later).
    useEffect(() => {
        setDismissed(null);
        setFading(false);
    }, [projectId]);
    useEffect(() => {
        if (!projectId || current) return undefined;
        const timer = setTimeout(() => setFading(true), GIVE_UP_IF_NOT_STARTED_MS);
        return () => clearTimeout(timer);
    }, [projectId, current]);

    // Ready: fade, then remove.
    useEffect(() => {
        if (!ready || dismissed === String(projectId)) return undefined;
        setFading(true);
        const timer = setTimeout(() => setDismissed(String(projectId)), FADE_MS);
        return () => clearTimeout(timer);
    }, [ready, projectId, dismissed]);

    // Safety net: the loader is done but the map never counted as ready (no ground reported).
    useEffect(() => {
        if (!current || !progress.finished || ready) return undefined;
        const timer = setTimeout(() => setFading(true), GIVE_UP_AFTER_FINISH_MS);
        return () => clearTimeout(timer);
    }, [current, progress.finished, ready]);
    useEffect(() => {
        if (!fading || dismissed === String(projectId)) return undefined;
        const timer = setTimeout(() => setDismissed(String(projectId)), FADE_MS);
        return () => clearTimeout(timer);
    }, [fading, projectId, dismissed]);

    if (!projectId) return null;
    const closed = dismissed === String(projectId);

    if (closed) {
        // Interiors still coming in after the map opened.
        const interiorsLeft = current && !progress.finished && progress.interiorsTotal > progress.interiorsDone;
        if (!interiorsLeft) return null;
        return (
            <div className="scene-loading-pill" role="status" aria-live="polite">
                <span className="scene-loading-pill__spinner" aria-hidden="true" />
                Loading interiors {progress.interiorsDone} of {progress.interiorsTotal}
            </div>
        );
    }

    // Before the scene loader has started: everything still to come.
    const shown = current ? progress : { dataLoaded: false, modelsDone: 0, modelsTotal: 0, interiorsDone: 0, interiorsTotal: 0, terrain: null, expectsTerrain: projectHasMapTerrain(projectId) };
    const project = findLandingProject(projectId);
    const title = project?.title || `Project ${projectId}`;
    const share = terrainShare(shown);
    const modelsShare = shown.modelsTotal ? shown.modelsDone / shown.modelsTotal : shown.dataLoaded ? 1 : 0;
    const overall = shown.expectsTerrain
        ? 0.1 * Number(shown.dataLoaded) + 0.3 * share + 0.6 * modelsShare
        : 0.15 * Number(shown.dataLoaded) + 0.85 * modelsShare;
    const stateOf = (done, active) => (done ? "done" : active ? "active" : "waiting");

    return (
        <div
            className={`scene-loading${fading ? " is-fading" : ""}`}
            role="dialog"
            aria-modal="false"
            aria-label={`Opening ${title}`}
            style={{ "--fade-ms": `${FADE_MS}ms` }}
        >
            {project?.imageFile && (
                <img
                    className="scene-loading__photo"
                    src={buildFileImageUrl(project.imageFile)}
                    alt=""
                    onError={(event) => {
                        const next = fallbackFileImageUrl(project.imageFile);
                        if (next && event.currentTarget.src !== next) event.currentTarget.src = next;
                    }}
                />
            )}
            <div className="scene-loading__card">
                <p className="scene-loading__eyebrow">Opening</p>
                <h1 className="scene-loading__title">{title}</h1>
                {project?.floorLabel && <p className="scene-loading__place">{project.floorLabel}</p>}

                <div className="scene-loading__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(overall * 100)}>
                    <i style={{ width: `${Math.max(4, overall * 100)}%` }} />
                </div>

                <ol className="scene-loading__stages">
                    <Stage label="Site data" state={stateOf(shown.dataLoaded, true)} />
                    {shown.expectsTerrain && (
                        <Stage
                            label="Terrain and roads"
                            state={stateOf(share >= 0.85, true)}
                            detail={shown.terrain?.wanted ? `${Math.round(share * 100)}%` : null}
                        />
                    )}
                    <Stage
                        label="Buildings and assets"
                        state={stateOf(shown.dataLoaded && shown.modelsDone >= shown.modelsTotal, shown.dataLoaded)}
                        detail={shown.modelsTotal ? `${shown.modelsDone} of ${shown.modelsTotal}` : null}
                    />
                    <Stage
                        label="Preparing graphics"
                        state={stateOf(Boolean(shown.compiled), current && isReadyToCompile(shown))}
                    />
                    {shown.interiorsTotal > 0 && (
                        <Stage
                            label="Building interiors"
                            state={stateOf(shown.interiorsDone >= shown.interiorsTotal, shown.modelsDone >= shown.modelsTotal)}
                            detail={`${shown.interiorsDone} of ${shown.interiorsTotal} · continues in the background`}
                        />
                    )}
                </ol>

                <button type="button" className="scene-loading__skip" onClick={() => setFading(true)}>
                    Skip
                </button>
            </div>
        </div>
    );
}
