import { create } from "zustand";

// Progress of the project being opened, for the loading screen (SceneLoadingOverlay) and the
// camera's entry flight (HomeViewButton). Written by the scene loader (InstanceExperience: data,
// then the models category by category, building interiors last) and the map (TerrainSystem: the
// ground tiles in view).
//
// The map counts as ready (overlay fades, entry flight starts) once the data, the ground in view and
// every category except building interiors are in; interiors carry on behind a small status pill.

const TERRAIN_READY_SHARE = 0.85; // of the ground tiles in view loaded

const initial = {
    projectId: null,
    startedAt: 0,
    dataLoaded: false,
    modelsTotal: 0, // categories to load, building interiors excluded
    modelsDone: 0,
    interiorsTotal: 0,
    interiorsDone: 0,
    expectsTerrain: false,
    terrain: null, // { loaded, wanted } once the map has started
    finished: false, // the scene loader is done (interiors included)
    mapReadyAt: 0, // when the map first counted as ready (0: not yet)
    flightUntil: 0, // the camera's entry flight runs until then (performance.now() ms)
    compiled: false, // the scene's shaders are compiled (ScenePrecompile), the last step before ready
};

export const useSceneLoadStore = create((set, get) => ({
    ...initial,

    /** A project starts loading (any earlier progress is dropped). */
    beginSceneLoad: (projectId, { expectsTerrain = false } = {}) => set({
        ...initial,
        projectId: String(projectId),
        startedAt: performance.now(),
        expectsTerrain,
    }),

    setDataLoaded: (projectId, { modelsTotal, interiorsTotal }) => {
        if (get().projectId !== String(projectId)) return;
        set({ dataLoaded: true, modelsTotal, interiorsTotal });
        checkReady();
    },

    /** One category handled (loaded, skipped or failed). */
    categoryDone: (projectId, interior) => {
        const state = get();
        if (state.projectId !== String(projectId) || state.finished) return;
        if (interior) set({ interiorsDone: Math.min(state.interiorsTotal, state.interiorsDone + 1) });
        else set({ modelsDone: Math.min(state.modelsTotal, state.modelsDone + 1) });
        checkReady();
    },

    setTerrainProgress: (loaded, wanted) => {
        const current = get().terrain;
        if (current && current.loaded === loaded && current.wanted === wanted) return;
        set({ terrain: { loaded, wanted } });
        checkReady();
    },

    setCompiled: (projectId) => {
        if (get().projectId !== String(projectId)) return;
        set({ compiled: true });
        checkReady();
    },

    /** The entry flight (HomeViewButton) runs for this long: heavy loading waits for it. */
    setEntryFlight: (durationMs) => set({ flightUntil: performance.now() + durationMs }),

    finishSceneLoad: (projectId) => {
        if (get().projectId !== String(projectId)) return;
        set((state) => ({ finished: true, modelsDone: state.modelsTotal, interiorsDone: state.interiorsTotal }));
        checkReady();
    },
}));

/** Resolves once the camera's entry flight is over (at once when there is none). */
export async function waitForEntryFlight() {
    for (;;) {
        const left = useSceneLoadStore.getState().flightUntil - performance.now();
        if (left <= 0) return;
        await new Promise((resolve) => setTimeout(resolve, left + 50));
    }
}

/** Share (0..1) of the ground tiles in view that are loaded; 1 without a map. */
export function terrainShare(state) {
    if (!state.expectsTerrain) return 1;
    const terrain = state.terrain;
    if (!terrain || !terrain.wanted) return 0;
    return Math.min(1, terrain.loaded / terrain.wanted);
}

/** Everything is in for the first view: the shaders can be compiled (ScenePrecompile). */
export function isReadyToCompile(state) {
    return state.dataLoaded
        && state.modelsDone >= state.modelsTotal
        && terrainShare(state) >= TERRAIN_READY_SHARE;
}

export function isMapReady(state) {
    return isReadyToCompile(state) && state.compiled;
}

function checkReady() {
    const state = useSceneLoadStore.getState();
    if (!state.mapReadyAt && state.projectId && isMapReady(state)) {
        useSceneLoadStore.setState({ mapReadyAt: performance.now() });
    }
}
