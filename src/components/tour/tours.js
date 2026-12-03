import { buildIndex } from "../buildingSearchIndex";
import { sceneAssets } from "../../threejs/player/puzzle/character/Constants";
import { findLandingProject } from "../landingProjects";

// Guided tours (TourPlayer.jsx): per project, the stops in order. A stop is
//   { view: { position, target }, title, text }   a camera view with a caption ("start": the view the
//                                                    camera had when the tour began), or
//   { unit: "<search text>", text? }                 a building, flown to as the search does; its caption
//                                                    is made from its own data (name, business,
//                                                    number, street, opening hours), `text` added.
// Projects without a hand-made tour get one made from their buildings (buildTour): the overview, the
// best-described buildings (description, hours, business type), the overview again.

const OVERVIEW_153 = { position: [0, 250, 300], target: [0, 0, 0] };
const MAX_AUTO_STOPS = 5;

export const TOURS = {
    "153_L2": [
        {
            view: OVERVIEW_153,
            title: "XME Industrial Park, Nilai",
            text: "A digital twin of the estate: every unit, its company and its assets, on the real terrain with live weather.",
        },
        { unit: "NTS Computers", text: "The building's interior and its assets are modelled too." },
        { unit: "Girbau Southeast Asia" },
        { unit: "Terra Drone Technology" },
        { unit: "TVET School of Welding" },
        {
            view: { position: [-60, 160, 230], target: [-120, 0, -20] },
            title: "Explore further",
            text: "Search any building, get directions and walk there, or colour the units by occupancy with Insights.",
        },
    ],
};

const key = (projectId) => String(projectId ?? "").trim().toUpperCase();
const fieldValue = (fields, name) => {
    const field = Object.values(fields || {}).find((f) => String(f?.name || "").toLowerCase() === name);
    return String(field?.value ?? "").trim();
};

/** The project's buildings with a company, best described first. */
function companies() {
    return buildIndex().flatMap((item) => {
        const fields = sceneAssets[item.id]?.instanceData?.assetObject?.fields || {};
        const company = fieldValue(fields, "company name");
        if (!company) return [];
        const score = (fieldValue(fields, "business description") ? 3 : 0)
            + (fieldValue(fields, "opening hours") ? 1 : 0)
            + (fieldValue(fields, "business type") ? 1 : 0);
        return [{ name: item.name, score }];
    }).sort((a, b) => b.score - a.score);
}

/** A tour made from the project's buildings, or null when it has fewer than two with a company. */
function autoTour(projectId) {
    const list = companies();
    if (list.length < 2) return null;
    const project = findLandingProject(projectId);
    const title = project?.title || `Project ${projectId}`;
    return [
        {
            view: "start",
            title,
            text: [project?.floorLabel, `${list.length} businesses on this map.`].filter(Boolean).join(" · "),
        },
        ...list.slice(0, MAX_AUTO_STOPS).map((entry) => ({ unit: entry.name })),
        {
            view: "start",
            title: "Explore further",
            text: "Search any building, get directions and walk there, or colour the buildings by occupancy with Insights.",
        },
    ];
}

/** The tour of a project (hand-made, else made from its buildings), or null. */
export function buildTour(projectId) {
    return TOURS[key(projectId)] || autoTour(projectId);
}

export const hasTour = (projectId) => Boolean(TOURS[key(projectId)]) || companies().length >= 2;
