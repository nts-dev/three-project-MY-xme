const getApiBaseUrl = () => (
    String(import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:4000/api" : "/api"))
        .trim()
        .replace(/\/+$/, "")
);

// A company's Google Maps listing: found once (the backend's Places search by name near its
// coordinates) and reused: the rating line, the Reviews tab, reopening the company. Requests for the
// same company at the same time share one call.
//   findPlace: { placeId, rating, reviewCount, address, googleMapsUrl, ... } or null (no listing).
//   loadPlaceReviews: Google's reviews of a place (at most 5: the ones Google shows first), from the
//     Maps JavaScript API's Place class, only when the Reviews tab is opened.
// Kept in memory for this visit (Google's terms allow keeping Places content only for a short time).

const PLACE_TTL_MS = 30 * 60 * 1000;
const places = new Map(); // key -> { at, promise }
const reviews = new Map(); // placeId -> { at, promise }

const placeKey = (coordinates, companyName) => `${String(coordinates).replace(/\s+/g, "")}|${String(companyName).trim().toLowerCase()}`;

function cached(map, key, load) {
    const hit = map.get(key);
    if (hit && Date.now() - hit.at < PLACE_TTL_MS) return hit.promise;
    const promise = load().catch((error) => {
        map.delete(key); // a failed lookup is tried again next time
        throw error;
    });
    map.set(key, { at: Date.now(), promise });
    return promise;
}

/** The company's Google listing (null when Google has none). */
export function findPlace(coordinates, companyName) {
    if (!coordinates || !companyName) return Promise.resolve(null);
    return cached(places, placeKey(coordinates, companyName), async () => {
        const url = `${getApiBaseUrl()}/search-places?cordinates=${encodeURIComponent(coordinates)}&companyName=${encodeURIComponent(companyName)}`;
        const response = await fetch(url);
        if (response.status === 404) return null;
        if (!response.ok) throw new Error("Unable to load the Google listing");
        return response.json();
    });
}

/** The listing found already (or null), without a request: for an instant first paint. */
export function peekPlace(coordinates, companyName) {
    const hit = coordinates && companyName ? places.get(placeKey(coordinates, companyName)) : null;
    return hit && Date.now() - hit.at < PLACE_TTL_MS ? hit.promise : null;
}

const toDate = (value) => {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Google's reviews of a place: { rating, count, mapsUrl, reviews: [{ author, authorUrl, photo,
 * rating, text, originalText, translated, when, time, flagUrl }] }.
 */
export function loadPlaceReviews(placeId) {
    if (!placeId) return Promise.resolve(null);
    return cached(reviews, placeId, async () => {
        const { loadGoogleMaps } = await import("../../../project-map/ProjectGoogleWebGLMap");
        const maps = await loadGoogleMaps();
        const { Place } = await maps.importLibrary("places");
        const place = new Place({ id: placeId });
        await place.fetchFields({ fields: ["reviews", "rating", "userRatingCount", "googleMapsURI"] });
        return {
            rating: place.rating ?? null,
            count: place.userRatingCount ?? 0,
            mapsUrl: place.googleMapsURI || null,
            reviews: (place.reviews || []).map((review, index) => {
                const author = review.authorAttribution || {};
                const text = review.text || "";
                const originalText = review.originalText || "";
                return {
                    id: `${index}-${author.displayName || ""}`,
                    author: author.displayName || "A Google user",
                    authorUrl: author.uri || null,
                    photo: author.photoURI || null,
                    rating: Number(review.rating) || 0,
                    text,
                    originalText,
                    // Google translated it (the original is in another language).
                    translated: Boolean(originalText && review.originalTextLanguageCode && review.textLanguageCode
                        && review.originalTextLanguageCode !== review.textLanguageCode),
                    when: review.relativePublishTimeDescription || "",
                    time: toDate(review.publishTime),
                    flagUrl: review.flagContentURI || null,
                };
            }),
        };
    });
}

/** Google Maps pages of a place: all its reviews, and writing one. */
export const placeReviewsUrl = (placeId) => `https://search.google.com/local/reviews?placeid=${encodeURIComponent(placeId)}`;
export const writeReviewUrl = (placeId) => `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;
