// Where each landing-page site is, for its live weather and local time: the map anchors of the
// projects (seriKembangan.json, tradestarKenya.json, the backend's terrain/153_L2/terrain.json),
// rounded to 0.01° (~1 km): enough for the weather, and no more precise than it needs to be.
// MY Office (32_L0, an indoor office) has none: no weather or site time on its card.
export const SITE_LOCATIONS = {
    "126": { lat: -1.04, lon: 37.08 },
    "33_L0": { lat: 3.03, lon: 101.73 },
    "153_L1": { lat: 2.83, lon: 101.8 },
    "153_L2": { lat: 2.83, lon: 101.8 },
};
