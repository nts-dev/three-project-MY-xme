import { useEffect, useMemo, useState } from "react";
import { FaStar, FaStarHalfAlt, FaRegStar, FaPen, FaExternalLinkAlt } from "react-icons/fa";
import { loadPlaceReviews, placeReviewsUrl, writeReviewUrl } from "./googlePlace";
import "./PlaceReviews.css";

// The Reviews tab of the company sidebar, laid out like Google Maps' own: the rating summary with
// "Write a review", sort chips, then the review cards (reviewer, stars, when, text with "More",
// "See original" for translated ones) and the link to all the reviews on Google Maps. Google's API
// gives up to 5 reviews (the ones Google shows first); the rest are on Google Maps.

const SORTS = [
    { id: "relevant", label: "Most relevant" },
    { id: "newest", label: "Newest" },
    { id: "highest", label: "Highest" },
    { id: "lowest", label: "Lowest" },
];

function Stars({ value, size = "sm" }) {
    const stars = [];
    for (let i = 1; i <= 5; i++) {
        if (value >= i) stars.push(<FaStar key={i} aria-hidden="true" />);
        else if (value >= i - 0.5) stars.push(<FaStarHalfAlt key={i} aria-hidden="true" />);
        else stars.push(<FaRegStar key={i} aria-hidden="true" />);
    }
    return <span className={`place-reviews__stars place-reviews__stars--${size}`} role="img" aria-label={`${value} out of 5 stars`}>{stars}</span>;
}

function Avatar({ name, photo }) {
    const [failed, setFailed] = useState(false);
    if (photo && !failed) {
        return <img className="place-reviews__avatar" src={photo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
    }
    return <span className="place-reviews__avatar place-reviews__avatar--letter" aria-hidden="true">{(name || "?").trim().charAt(0).toUpperCase()}</span>;
}

function ReviewCard({ review }) {
    const [expanded, setExpanded] = useState(false);
    const [original, setOriginal] = useState(false);
    const text = original && review.originalText ? review.originalText : review.text;
    const long = text.length > 220;
    return (
        <article className="place-reviews__card">
            <header>
                <Avatar name={review.author} photo={review.photo} />
                <div className="place-reviews__who">
                    {review.authorUrl ? (
                        <a href={review.authorUrl} target="_blank" rel="noopener noreferrer">{review.author}</a>
                    ) : (
                        <span>{review.author}</span>
                    )}
                </div>
            </header>
            <div className="place-reviews__meta">
                <Stars value={review.rating} />
                <span>{review.when}</span>
            </div>
            {text && (
                <p className={`place-reviews__text${long && !expanded ? " is-clamped" : ""}`}>{text}</p>
            )}
            <div className="place-reviews__card-actions">
                {long && (
                    <button type="button" onClick={() => setExpanded(!expanded)}>{expanded ? "Less" : "More"}</button>
                )}
                {review.translated && (
                    <button type="button" onClick={() => setOriginal(!original)}>
                        {original ? "Translate (by Google)" : "See original"}
                    </button>
                )}
            </div>
        </article>
    );
}

export default function PlaceReviews({ placeId, rating, reviewCount, companyName, coordinates, searching }) {
    const [state, setState] = useState({ status: "idle", data: null, error: "" });
    const [sort, setSort] = useState("relevant");

    useEffect(() => {
        if (!placeId) {
            setState({ status: "idle", data: null, error: "" });
            return undefined;
        }
        let cancelled = false;
        setState({ status: "loading", data: null, error: "" });
        loadPlaceReviews(placeId)
            .then((data) => { if (!cancelled) setState({ status: "ready", data, error: "" }); })
            .catch((error) => { if (!cancelled) setState({ status: "error", data: null, error: String(error?.message || error) }); });
        return () => { cancelled = true; };
    }, [placeId]);

    const sorted = useMemo(() => {
        const list = [...(state.data?.reviews || [])];
        if (sort === "newest") list.sort((a, b) => (b.time?.getTime() || 0) - (a.time?.getTime() || 0));
        else if (sort === "highest") list.sort((a, b) => b.rating - a.rating);
        else if (sort === "lowest") list.sort((a, b) => a.rating - b.rating);
        return list;
    }, [state.data, sort]);

    if (searching) {
        return <div className="place-reviews" role="status"><ReviewSkeleton /></div>;
    }
    if (!placeId) {
        const query = encodeURIComponent([companyName, coordinates].filter(Boolean).join(" "));
        return (
            <div className="place-reviews place-reviews--empty">
                <p>No Google Maps listing was found for this company.</p>
                {companyName && (
                    <a className="place-reviews__link" href={`https://www.google.com/maps/search/?api=1&query=${query}`} target="_blank" rel="noopener noreferrer">
                        Search Google Maps <FaExternalLinkAlt aria-hidden="true" />
                    </a>
                )}
            </div>
        );
    }

    const shownRating = Number(state.data?.rating ?? rating) || 0;
    const shownCount = Number(state.data?.count ?? reviewCount) || 0;
    return (
        <div className="place-reviews">
            <div className="place-reviews__summary">
                <div className="place-reviews__score">
                    <strong>{shownRating ? shownRating.toFixed(1) : "–"}</strong>
                    <Stars value={shownRating} size="md" />
                    <span>{shownCount.toLocaleString()} review{shownCount === 1 ? "" : "s"}</span>
                </div>
                <a className="place-reviews__write" href={writeReviewUrl(placeId)} target="_blank" rel="noopener noreferrer">
                    <FaPen aria-hidden="true" /> Write a review
                </a>
            </div>

            {state.status === "loading" && <ReviewSkeleton />}
            {state.status === "error" && (
                <p className="place-reviews__note">
                    Google's reviews could not be loaded here.{" "}
                    <a href={placeReviewsUrl(placeId)} target="_blank" rel="noopener noreferrer">Read them on Google Maps</a>.
                </p>
            )}
            {state.status === "ready" && (
                <>
                    {sorted.length > 1 && (
                        <div className="place-reviews__sorts" role="group" aria-label="Sort reviews">
                            {SORTS.map((option) => (
                                <button
                                    key={option.id}
                                    type="button"
                                    className={sort === option.id ? "is-active" : ""}
                                    aria-pressed={sort === option.id}
                                    onClick={() => setSort(option.id)}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    )}
                    {sorted.length ? (
                        sorted.map((review) => <ReviewCard key={review.id} review={review} />)
                    ) : (
                        <p className="place-reviews__note">No written reviews yet.</p>
                    )}
                    <a className="place-reviews__link" href={placeReviewsUrl(placeId)} target="_blank" rel="noopener noreferrer">
                        {shownCount > sorted.length ? `More reviews (${shownCount.toLocaleString()}) on Google Maps` : "Open on Google Maps"}{" "}
                        <FaExternalLinkAlt aria-hidden="true" />
                    </a>
                    <p className="place-reviews__attribution">Reviews from Google</p>
                </>
            )}
        </div>
    );
}

function ReviewSkeleton() {
    return (
        <div className="place-reviews__skeleton" aria-label="Loading reviews">
            {[0, 1].map((i) => (
                <div key={i} className="place-reviews__skeleton-card">
                    <span className="place-reviews__skeleton-avatar" />
                    <span className="place-reviews__skeleton-line" />
                    <span className="place-reviews__skeleton-line place-reviews__skeleton-line--short" />
                </div>
            ))}
        </div>
    );
}
