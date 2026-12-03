// The sites on the landing page (also used by the loading screen: title and photo of the project
// being opened). `archived` ones are hidden until the landing page's Archive toggle is on.
export const API_BASE_URL = String(import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
export const FILE_BASE_URL = String(import.meta.env.VITE_FILE_URL || "").replace(/\/$/, "");

export const PROJECTS = [
    {
        id: "33_L0",
        number: "01",
        title: "MY Map",
        imageFile: "33.png",
        thumbFile: "33.webp",
        type: "Terrain Map",
        date: "02/06/2026",
        buildingCount: "2 buildings",
        floorLabel: "NTS Computers / Seri Kembangan",
    },
    {
        id: "153_L1",
        number: "02",
        title: "New Office Extended",
        imageFile: "153.jpeg",
        thumbFile: "153.webp",
        type: "Site Map",
        date: "04/16/2026",
        buildingCount: "3 buildings",
        floorLabel: "First Floor / Floors 0-13",
        archived: true,
    },
    {
        id: "153_L2",
        number: "03",
        title: "XME Map",
        imageFile: "153.jpeg",
        thumbFile: "153.webp",
        type: "Terrain Map",
        date: "11/17/2026",
        buildingCount: "XME estate",
        floorLabel: "Satellite terrain / Nilai",
    },
    {
        id: "126",
        number: "04",
        title: "Tradestar Kenya LDT Street View",
        org: "NTS COMPUTERS KENYA",
        imageFile: "126.png",
        thumbFile: "126.webp",
        type: "Office",
        date: "08/22/2026",
        buildingCount: "1 building",
        floorLabel: "Economic Building, 1st Floor, Rm 25",
    },
    {
        id: "32_L0",
        number: "05",
        title: "MY Office",
        imageFile: "MY Office.png",
        thumbFile: "my-office.webp",
        type: "Office",
        date: "12/03/2026",
        buildingCount: "1 building",
        floorLabel: "NTS Computers / Seri Kembangan",
    },
];

export function buildFileImageUrl(fileName) {
    const encodedFileName = encodeURIComponent(fileName);

    if (API_BASE_URL) {
        return `${API_BASE_URL}/files/${encodedFileName}`;
    }

    if (FILE_BASE_URL) {
        return `${FILE_BASE_URL}/${encodedFileName}`;
    }

    return `/files/${encodedFileName}`;
}

/** The same image on the file server, when the API has no copy of it (null: no other place to try). */
export function fallbackFileImageUrl(fileName) {
    return API_BASE_URL && FILE_BASE_URL ? `${FILE_BASE_URL}/${encodeURIComponent(fileName)}` : null;
}

/**
 * Where a project's photo is tried, in order: its small copy shipped with the app (public/landing,
 * 800 x 600 WebP, ~50 KB instead of 0.2-2.6 MB), then the original on the backend, then on the file
 * server. (A project without a small copy starts at the original.)
 */
export function tileImageSources(project) {
    if (!project?.imageFile) return [];
    const base = String(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
    return [
        project.thumbFile ? `${base}landing/${encodeURIComponent(project.thumbFile)}` : null,
        buildFileImageUrl(project.imageFile),
        fallbackFileImageUrl(project.imageFile),
    ].filter(Boolean);
}

/** onError for a project photo: the next place in tileImageSources. */
export function nextTileImage(event, project) {
    const sources = tileImageSources(project);
    const img = event.currentTarget;
    const tried = Number(img.dataset.source || 0) + 1;
    if (tried >= sources.length) return;
    img.dataset.source = String(tried);
    img.src = sources[tried];
}

/** The landing-page entry for a project id ("153_L2"; "126" also matches "126_L0"), or null. */
export function findLandingProject(projectId) {
    const id = String(projectId ?? "").trim().toUpperCase();
    return PROJECTS.find((project) => project.id.toUpperCase() === id || `${project.id.toUpperCase()}_L0` === id) || null;
}
