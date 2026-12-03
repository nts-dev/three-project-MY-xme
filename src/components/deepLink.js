// Shareable links into a project: ?projectId=153_L2 plus
//   &view=x,y,z,tx,ty,tz  camera position and the point it looks at (scene metres), or
//   &unit=<name>          a building (company name, building number…, as the building search finds it).
// Applied once the opened map is ready (DeepLinkView.jsx); the entry flight steps aside for them.

const read = () => new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");

/** The linked camera pose { position: [x, y, z], target: [x, y, z] }, or null. */
export function linkedView() {
    const numbers = String(read().get("view") || "").split(",").map(Number);
    if (numbers.length !== 6 || !numbers.every(Number.isFinite)) return null;
    return { position: numbers.slice(0, 3), target: numbers.slice(3) };
}

/** The linked building's search text, or "". */
export function linkedUnit() {
    return String(read().get("unit") || "").trim();
}

export const hasDeepLink = () => Boolean(linkedView() || linkedUnit());

/** A link that opens this project at this camera view. */
export function viewLink(projectId, position, target) {
    const round = (value) => Math.round(value * 10) / 10;
    const view = [...position, ...target].map(round).join(",");
    // Built by hand so the commas stay readable (URLSearchParams would write %2C).
    return `${window.location.origin}${window.location.pathname}?projectId=${encodeURIComponent(String(projectId))}&view=${view}`;
}
