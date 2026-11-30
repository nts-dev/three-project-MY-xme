import { create } from "zustand";

// Top view map (a small north-up map from straight above, like the map next to Google Street View):
// whether it is open, its zoom (half the shown width, metres) and size, and the DOM elements the
// renderer draws into (threejs/topview/TopViewRenderer.jsx) and moves the blue dot in.

export const TOP_VIEW_MIN_ZOOM = 15;
export const TOP_VIEW_MAX_ZOOM = 900;
const STORAGE_KEY = "topViewMap";

const saved = (() => {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {};
    } catch {
        return {};
    }
})();

export const TOP_VIEW_LAYERS = ["satellite", "roadmap"];

const remember = (state) => {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ open: state.open, zoom: state.zoom, large: state.large, layer: state.layer }));
    } catch {
        // private window / blocked storage: the map just does not remember its settings
    }
};

const clampZoom = (zoom) => Math.min(TOP_VIEW_MAX_ZOOM, Math.max(TOP_VIEW_MIN_ZOOM, zoom));

const useTopView = create((set, get) => ({
    open: Boolean(saved.open),
    zoom: clampZoom(Number(saved.zoom) || 70),
    large: Boolean(saved.large),
    full: false, // filling the screen (phones); not remembered
    // satellite: the scene from above (the 3D map with its satellite photo and the buildings);
    // roadmap: a street map (Esri World Street Map tiles) under the same blue dot.
    layer: TOP_VIEW_LAYERS.includes(saved.layer) ? saved.layer : "satellite",
    bodyEl: null, // the map area
    canvasEl: null, // the 2D canvas in the map area the renderer draws the map into
    markerEl: null, // the blue dot with its view cone
    setOpen: (open) => {
        set(open ? { open } : { open, full: false });
        remember(get());
    },
    toggle: () => get().setOpen(!get().open),
    setZoom: (zoom) => {
        set({ zoom: clampZoom(zoom) });
        remember(get());
    },
    zoomBy: (factor) => get().setZoom(get().zoom * factor),
    toggleLarge: () => {
        set({ large: !get().large });
        remember(get());
    },
    toggleFull: () => set({ full: !get().full }),
    toggleLayer: () => {
        set({ layer: get().layer === "roadmap" ? "satellite" : "roadmap" });
        remember(get());
    },
    setElements: (bodyEl, markerEl, canvasEl = null) => set({ bodyEl, markerEl, canvasEl }),
    googleMap: null, // the Google map shown for the roadmap layer (google.maps.Map), when it loaded
    setGoogleMap: (googleMap) => set({ googleMap }),
}));

export default useTopView;
