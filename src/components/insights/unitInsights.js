import { Color } from "three";
import { create } from "zustand";
import { sceneAssets } from "../../threejs/player/puzzle/character/Constants";
import { buildIndex } from "../buildingSearchIndex";
import { parseOpeningHours, isOpenAt } from "../weather/openingHours";
import { siteClock } from "../weather/siteClock";

// Insights: the estate's units coloured by a measure (InsightsPanel.jsx), with a legend:
//  - occupancy:  occupied (in use, company known) / in use, no company listed / vacant (Not in Use)
//  - business:   the business type, in the colours the building labels use
//  - open:       open now / closed now / hours unknown (Opening Hours at the site's clock)
// A unit: a building with a Company Name or Building Number (any map: the 153_L2 estate, MY Map's shop
// rows), or one of the estate's unit models. Colours are per instance on instanced models (the spatial
// batches follow the source mesh), or tinted copies of the materials on single-model buildings, mixed
// with white so the buildings keep their shading; "off" restores them.

const UNIT_MODEL = /^(MalaysiaEnvironmentBuildings|XMEGoldRibbonFactory)/i;
const TINT = 0.75; // share of the measure's colour (the rest white)
const WHITE = new Color(1, 1, 1);
const UNKNOWN = "#64748b";

export const MODES = [
    { id: "off", label: "Off" },
    { id: "occupancy", label: "Occupancy" },
    { id: "business", label: "Business type" },
    { id: "open", label: "Open now" },
];

const fieldValue = (fields, name) => {
    const field = Object.values(fields || {}).find((f) => String(f?.name || "").toLowerCase() === name);
    return String(field?.value ?? "").trim();
};

/** The map's units: { id, name, kind, asset, fields } (asset: sceneAssets entry with instance / index). */
export function units() {
    return buildIndex().flatMap((item) => {
        const asset = sceneAssets[item.id];
        const mesh = asset?.instance;
        if (!mesh?.isObject3D) return [];
        const fields = asset.instanceData?.assetObject?.fields || {};
        const isUnit = UNIT_MODEL.test(mesh.name || "") || fieldValue(fields, "company name") || fieldValue(fields, "building number");
        if (!isUnit) return [];
        if (mesh.isInstancedMesh && !Number.isInteger(asset.index)) return [];
        return [{ ...item, asset, fields }];
    });
}

/** A single-model building tinted: its own material copies, coloured (originals kept to restore). */
function tintMesh(root, color) {
    root.traverse((mesh) => {
        if (!mesh.isMesh || mesh.isInstancedMesh) return;
        if (!mesh.userData.__insightOriginal) {
            mesh.userData.__insightOriginal = mesh.material;
            mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone();
            for (const m of [].concat(mesh.material)) m.userData.__insightBase = m.color?.clone() || null;
        }
        for (const m of [].concat(mesh.material)) {
            if (m.color && m.userData.__insightBase) m.color.copy(m.userData.__insightBase).multiply(color);
        }
    });
}

function untintMesh(root) {
    root.traverse((mesh) => {
        if (!mesh.userData?.__insightOriginal) return;
        for (const m of [].concat(mesh.material)) m.dispose?.();
        mesh.material = mesh.userData.__insightOriginal;
        delete mesh.userData.__insightOriginal;
    });
}

/** Category of a unit under `mode`: { key, label, color }. */
function classify(unit, mode, clock) {
    if (mode === "occupancy") {
        const status = fieldValue(unit.fields, "status").toLowerCase();
        if (status === "not in use") return { key: "vacant", label: "Vacant (not in use)", color: "#f87171" };
        if (fieldValue(unit.fields, "company name")) return { key: "occupied", label: "Occupied", color: "#22c55e" };
        return { key: "unlisted", label: "In use, company not listed", color: "#f59e0b" };
    }
    if (mode === "business") {
        const type = fieldValue(unit.fields, "business type") || fieldValue(unit.fields, "kind of business");
        if (!type) return { key: "none", label: "No business type", color: UNKNOWN };
        return { key: unit.kind.label, label: unit.kind.label, color: unit.kind.color || UNKNOWN };
    }
    if (mode === "open") {
        const week = parseOpeningHours(fieldValue(unit.fields, "opening hours"));
        if (!week) return { key: "unknown", label: "Hours unknown", color: UNKNOWN };
        return isOpenAt(week, clock.day, clock.minutes)
            ? { key: "open", label: "Open now", color: "#22c55e" }
            : { key: "closed", label: "Closed now", color: "#ef4444" };
    }
    return null;
}

/** Colours the units for `mode` ("off": back to white); returns the legend [{ key, label, color, count }]. */
export function applyInsights(mode) {
    const list = units();
    const clock = mode === "open" ? siteClock() : null;
    const legend = new Map();
    const touched = new Set();
    const color = new Color();
    for (const unit of list) {
        const { instance: mesh, index } = unit.asset;
        const group = mode === "off" ? null : classify(unit, mode, clock);
        if (group) {
            color.set(group.color).lerp(WHITE, 1 - TINT);
            const entry = legend.get(group.key) || { ...group, count: 0 };
            entry.count++;
            legend.set(group.key, entry);
        } else {
            color.copy(WHITE);
        }
        if (mesh.isInstancedMesh) {
            mesh.setColorAt(index, color);
            touched.add(mesh);
        } else if (group) {
            tintMesh(mesh, color);
        } else {
            untintMesh(mesh);
        }
    }
    for (const mesh of touched) {
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    return [...legend.values()].sort((a, b) => b.count - a.count);
}

export const useInsights = create((set, get) => ({
    open: false, // the panel
    mode: "off",
    legend: [],
    setOpen: (open) => set({ open }),
    setMode(mode) {
        set({ mode, legend: applyInsights(mode) });
    },
    /** Again (new scene, the clock moved on for "open now"). */
    refresh() {
        const { mode } = get();
        if (mode !== "off") set({ legend: applyInsights(mode) });
    },
}));
