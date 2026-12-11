import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    FaArrowLeft,
    FaBuilding,
    FaCamera,
    FaChevronLeft,
    FaChevronRight,
    FaDownload,
    FaEdit,
    FaGlobe,
    FaHeart,
    FaMapMarkerAlt,
    FaPhoneAlt,
    FaRegClock,
    FaRegImage,
    FaRegStar,
    FaShareAlt,
    FaStar,
    FaStarHalfAlt,
    FaTimes,
} from "react-icons/fa";
import { Q } from "@nozbe/watermelondb";
import database from "../../../../database";
import useGame from "../../../../hooks/useGame";
import { sceneAssets } from "../../../../threejs/player/puzzle/character/Constants.jsx";
import { publicAssetCssUrl } from "../../../../puzzleUi/publicAssetUrl";
import SaveFromTemplate from "../../form/SaveFromTemplate.jsx";
import { isBusinessMetadataField } from "./assetInfoData";
import { getBusinessKind } from "./businessKind";
import SidebarImageUpload from "./SidebarImageUpload.jsx";
import PlaceReviews from "./PlaceReviews.jsx";
import { findPlace, loadPlaceReviews } from "./googlePlace";
import { getAssetImageUrl, getGalleryCacheKey, imageObject, loadAssetGalleryImages, loadMoreGalleryPhotos, mediaCache, morePhotoCount, photoCredit, setGalleryCache } from "./galleryImages";

const leftAnchorUrl = publicAssetCssUrl("left.svg");
const rightAnchorUrl = publicAssetCssUrl("right.svg");

const TAB_ITEMS = [
    { value: "spec", label: "Meta", icon: FaEdit },
    { value: "media", label: "Media", icon: FaCamera },
];

const specGroupsCache = new Map();
const infoCache = new Map();
const filesCache = new Map();
const logsCache = new Map();

const deferWork = (callback) => {
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        const frameId = window.requestAnimationFrame(callback);
        return () => window.cancelAnimationFrame(frameId);
    }

    const timerId = setTimeout(callback, 0);
    return () => clearTimeout(timerId);
};

const normalizeDateValue = (value) => {
    if (!value) return "";
    const text = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const slashMatch = text.match(/^(\d{2})\s*\/\s*(\d{2})\s*\/\s*(\d{4})$/);
    if (slashMatch) return `${slashMatch[3]}-${slashMatch[1]}-${slashMatch[2]}`;
    const dashMatch = text.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (dashMatch) return `${dashMatch[3]}-${dashMatch[2]}-${dashMatch[1]}`;
    return text;
};

const fieldValue = (field) => field?.value ?? "";
const HIDDEN_META_ROW_NAMES = new Set([
    // Placement / modelling data, not specifications.
    "unreal assetid",
    "unrealprojectid",
    "continuous animation",
    "composite assetid",
    "assetid2",
    "assetid3",
    "flipx",
    "flipy",
    "flipz",
    "flip x",
    "flip y",
    "flip z",
    "picture id",
    "3ds max",
    "id",
    "assetid",
    "asset id",
    "assetname",
    "asset name",
    "date",
    "date in",
    "angle",
    "x-pos",
    "y-pos",
    "z-pos",
    "x pos",
    "y pos",
    "z pos",
    "position",
    "rotation",
    "scale",
    "scale factor",
    "color",
    "status",
    "v-align",
    "vertical align",
    "room",
    "branch",
]);

// Shown on equipment, hidden on business units (internal there), as in assetInfoData.js.
const BUSINESS_ONLY_HIDDEN_ROWS = new Set(["status", "date", "date in", "assetid", "asset id", "color"]);
const rowsHaveCompany = (rows) => rows.some((row) => /^company name$/i.test(String(row?.name || "").trim())
    && String(row?.value ?? "").trim() && !["n/a", "na"].includes(String(row.value).trim().toLowerCase()));
const shouldShowMetaRow = (field, isBusiness = true) => {
    const key = String(field?.name || "").trim().toLowerCase();
    if (!HIDDEN_META_ROW_NAMES.has(key)) return true;
    return !isBusiness && BUSINESS_ONLY_HIDDEN_ROWS.has(key);
};

const buildGroupsFromTemplate = async (selectedAssetId, categoryIndex, fallbackTitle) => {
    if (!selectedAssetId || !categoryIndex) return [];

    const fieldsCollection = database.collections.get("fields");
    const templatesCollection = database.collections.get("templates");
    const optionsCollection = database.collections.get("options");
    const [fields, templates] = await Promise.all([
        fieldsCollection.query(Q.where("instance_id", selectedAssetId), Q.sortBy("field_id", Q.asc)).fetch(),
        templatesCollection.query(Q.where("category_id", String(categoryIndex))).fetch(),
    ]);

    const fieldsById = new Map(fields.map((item) => [item._raw.field_id, item._raw]));
    const hydratedTemplates = templates
        .map((item) => {
            const template = { ...item._raw };
            const field = fieldsById.get(template.field_id);
            const value = field?.value ?? template.value ?? "";

            return {
                ...template,
                value: typeof value === "string" ? value.replace("[]undefined", "Not connected") : value,
                instance_id: field?.instance_id,
                read_only: field?.read_only ?? template.read_only,
                visible: field?.visible ?? template.visible,
                index_id: field?.index_id,
            };
        });
    const visibleTemplates = hydratedTemplates.filter((item) => item.viewer === "1");

    const fieldMap = new Map();
    const rawFieldMap = new Map();
    const descriptions = [];

    hydratedTemplates.forEach((item) => {
        rawFieldMap.set(item.field_id, {
            fieldId: item.field_id,
            parentId: item.parent_id,
            name: item.name,
            value: item.value || "",
            type: item.type || "input",
            readOnly: item.read_only,
            visible: item.visible,
            indexId: item.index_id,
            isDescription: item.description,
            children: [],
            options: [],
        });
    });

    visibleTemplates.forEach((item) => {
        if (item.description === "1" && item.value) descriptions.push(item.value);
        fieldMap.set(item.field_id, {
            fieldId: item.field_id,
            parentId: item.parent_id,
            name: item.name,
            value: item.value || "",
            type: item.type || "input",
            readOnly: item.read_only,
            visible: item.visible,
            indexId: item.index_id,
            isDescription: item.description,
            children: [],
            options: [],
        });
    });

    const comboFields = [];
    for (const field of fieldMap.values()) {
        if (field.name === "Description") field.value = descriptions.join(" ");
        if (field.type === "combo") {
            comboFields.push(field);
        }
    }

    await Promise.all(comboFields.map(async (field) => {
        const options = await optionsCollection.query(Q.where("field_id", parseInt(field.fieldId, 10))).fetch();
        field.options = options.map((option) => ({
            id: option._raw.field_id,
            name: option._raw.name,
        }));
        field.value = field.value || field.options[0]?.name || "";
    }));

    const groupsByName = new Map();
    const assetName = visibleTemplates.find((item) => item.name === "AssetName");
    const fallbackGroupName = "Specifications";
    const ensureGroup = (sourceField = null) => {
        const groupName = sourceField?.name || fallbackGroupName;
        if (!groupsByName.has(groupName)) {
            groupsByName.set(groupName, {
                fieldId: sourceField?.fieldId || sourceField?.field_id || groupName,
                name: groupName,
                children: [],
            });
        }
        return groupsByName.get(groupName);
    };
    const addFieldToGroup = (group, field) => {
        if (!group || !field) return;
        if (group.children.some((item) => String(item.fieldId) === String(field.fieldId))) return;
        group.children.push(field);
    };
    const findParentLabel = (field) => {
        let parent = fieldMap.get(field.parentId) || rawFieldMap.get(field.parentId);
        const visited = new Set();

        while (parent && !visited.has(parent.fieldId)) {
            visited.add(parent.fieldId);
            if (parent.type === "label") {
                return parent;
            }
            parent = fieldMap.get(parent.parentId) || rawFieldMap.get(parent.parentId);
        }

        return null;
    };

    const fallbackGroup = ensureGroup({
        fieldId: "specifications",
        name: fallbackGroupName,
    });
    addFieldToGroup(fallbackGroup, { fieldId: "selected-id", name: "ID", value: selectedAssetId, type: "input", readOnly: "1" });
    addFieldToGroup(fallbackGroup, { fieldId: assetName?.field_id || "asset-name", name: assetName?.name || "AssetName", value: assetName?.value || fallbackTitle || "Not Defined", type: "input" });

    for (const field of fieldMap.values()) {
        if (field.type === "label" && field.parentId === 0) {
            ensureGroup(field);
        }
    }

    for (const field of fieldMap.values()) {
        if (field.type === "label") continue;

        const parentLabel = field.parentId ? findParentLabel(field) : null;
        if (parentLabel && field.value !== "") {
            addFieldToGroup(ensureGroup(parentLabel), field);
            continue;
        }

        if (field.value !== "") {
            addFieldToGroup(fallbackGroup, field);
        }
    }

    if (fallbackGroup.children.length <= 2 && groupsByName.size > 1) {
        groupsByName.delete(fallbackGroupName);
    }

    return Array.from(groupsByName.values()).filter((group) => group.children?.length);
};

const normalizeApiSpecGroups = (specGroups = []) => (
    Array.isArray(specGroups)
        ? specGroups.map((group, groupIndex) => ({
            fieldId: group.fieldId || group.title || `api-group-${groupIndex}`,
            name: group.name || group.title || "Details",
            children: (group.children || group.rows || []).map((field, fieldIndex) => ({
                fieldId: field.fieldId || field.label || `api-field-${groupIndex}-${fieldIndex}`,
                name: field.name || field.label || "Field",
                value: field.value,
                type: field.type || "input",
            })),
        })).filter((group) => group.children.length)
        : []
);

const PlaySpecTab = ({ assetInfo }) => {
    const [groups, setGroups] = useState([]);
    const [status, setStatus] = useState("loading");
    const selectedAssetId = assetInfo?.instanceId;
    const categoryIndex = assetInfo?.categoryIndex || sceneAssets?.[selectedAssetId]?.categoryIndex;
    const apiGroups = useMemo(() => normalizeApiSpecGroups(assetInfo?.specGroups), [assetInfo?.specGroups]);

    useEffect(() => {
        let cancelled = false;
        let cancelDeferred = null;

        const load = async () => {
            if (assetInfo?.hasSceneFields) {
                setGroups(apiGroups);
                setStatus(apiGroups.length ? "ready" : "idle");
                return;
            }

            if (!selectedAssetId || !categoryIndex) {
                setGroups(apiGroups);
                setStatus(apiGroups.length ? "ready" : "idle");
                return;
            }

            const cacheKey = `${selectedAssetId}:${categoryIndex}`;
            const cached = specGroupsCache.get(cacheKey);
            if (cached) {
                setGroups(cached.length ? cached : apiGroups);
                setStatus(cached.length || apiGroups.length ? "ready" : "idle");
                return;
            }

            try {
                setStatus("loading");
                const nextGroups = await buildGroupsFromTemplate(selectedAssetId, categoryIndex, assetInfo?.title);
                if (!cancelled) {
                    specGroupsCache.set(cacheKey, nextGroups);
                    setGroups(nextGroups.length ? nextGroups : apiGroups);
                    setStatus("ready");
                }
            } catch (error) {
                if (!cancelled) {
                    console.error("Failed to load play asset fields:", error);
                    setGroups(apiGroups);
                    setStatus(apiGroups.length ? "ready" : "error");
                }
            }
        };

        cancelDeferred = deferWork(load);
        return () => {
            cancelled = true;
            cancelDeferred?.();
        };
    }, [apiGroups, assetInfo?.hasSceneFields, assetInfo?.title, categoryIndex, selectedAssetId]);

    if (status === "loading") return <div className="play-asset-info__empty">Loading fields...</div>;
    if (status === "error") return <div className="play-asset-info__empty">Unable to load fields</div>;
    if (!groups.length) return <div className="play-asset-info__empty">No fields available</div>;

    const allRows = groups.flatMap((group) => group.children || []);
    const business = rowsHaveCompany(allRows);
    const rows = allRows.filter((row) => shouldShowMetaRow(row, business));
    if (!rows.length) return <div className="play-asset-info__empty">No fields available</div>;

    return (
        <div className="play-asset-info__groups play-asset-info__groups--flat">
            <div className="play-asset-info__rows">
                {rows.map((field, index) => (
                    <div className="play-asset-info__row" key={`${field.fieldId || field.name}-${index}`}>
                        <span>{field.name}</span>
                        <strong>{field.name === "Date In" ? normalizeDateValue(fieldValue(field)) : fieldValue(field) || "Not Defined"}</strong>
                    </div>
                ))}
            </div>
        </div>
    );
};

const PlayInfoTab = ({ selectedAssetId }) => {
    const [status, setStatus] = useState("loading");
    const [htmlContent, setHtmlContent] = useState("");

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            if (!selectedAssetId) {
                setHtmlContent("");
                setStatus("idle");
                return;
            }

            const cached = infoCache.get(String(selectedAssetId));
            if (cached !== undefined) {
                setHtmlContent(cached);
                setStatus("ready");
                return;
            }

            try {
                setStatus("loading");
                const response = await fetch(`${import.meta.env.VITE_API_URL}/notes/${selectedAssetId}`);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if (!cancelled) {
                    const nextHtml = data?.notes || "";
                    infoCache.set(String(selectedAssetId), nextHtml);
                    setHtmlContent(nextHtml);
                    setStatus("ready");
                }
            } catch (error) {
                if (!cancelled) {
                    console.error("Failed to load play asset info:", error);
                    setStatus("error");
                }
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [selectedAssetId]);

    if (status === "loading") return <div className="play-asset-info__empty">Loading info...</div>;
    if (status === "error") return <div className="play-asset-info__empty">Unable to load info</div>;
    if (!htmlContent || htmlContent === "undefined" || !String(htmlContent).trim()) {
        return <div className="play-asset-info__empty">No info data</div>;
    }

    return <div className="play-asset-info__html" dangerouslySetInnerHTML={{ __html: htmlContent }} />;
};

const PlayMediaTab = ({ assetInfo }) => {
    const [images, setImages] = useState([]);
    const [activeIndex, setActiveIndex] = useState(0);
    const [loading, setLoading] = useState(true);
    const selectedAssetId = assetInfo?.instanceId;

    useEffect(() => {
        let cancelled = false;
        const fetchImages = async () => {
            try {
                setLoading(true);
                const sceneAsset = sceneAssets?.[selectedAssetId];
                const assetID = assetInfo?.assetID || sceneAsset?.assetID || sceneAsset?.assetId || selectedAssetId;
                const cacheKey = `${selectedAssetId}:${assetID}`;
                const cached = mediaCache.get(cacheKey);
                if (cached) {
                    setImages(cached);
                    setActiveIndex(0);
                    setLoading(false);
                    return;
                }
                const response = await fetch(`${import.meta.env.VITE_API_URL}/getImages`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ assetID, id: selectedAssetId }),
                });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const allImages = await response.json();
                const imageList = allImages?.images?.length ? allImages.images : allImages?.category_images;
                if (!cancelled) {
                    const nextImages = imageObject(imageList);
                    mediaCache.set(cacheKey, nextImages);
                    setImages(nextImages);
                    setActiveIndex(0);
                }
            } catch (error) {
                if (!cancelled) {
                    console.error("Failed to fetch play asset images:", error);
                    setImages(imageObject([]));
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        };
        fetchImages();
        return () => {
            cancelled = true;
        };
    }, [assetInfo?.assetID, selectedAssetId]);

    if (loading) return <div className="play-asset-info__empty">Loading media...</div>;

    const activeImage = images[activeIndex] || images[0];
    const goToPrevious = () => setActiveIndex((index) => (index <= 0 ? images.length - 1 : index - 1));
    const goToNext = () => setActiveIndex((index) => (index >= images.length - 1 ? 0 : index + 1));

    return (
        <div className="play-asset-info__media">
            <div className="play-asset-info__media-stage">
                <div className="play-asset-info__media-preview">
                    <img className="play-asset-info__media-main" src={activeImage?.itemImageSrc} alt={activeImage?.alt || ""} />
                </div>
                <div className="play-asset-info__media-actions" aria-label="Media actions">
                    <button type="button" aria-label="Download image" onClick={() => activeImage?.itemImageSrc && window.open(activeImage.itemImageSrc, "_blank")}>
                        <FaDownload aria-hidden="true" />
                    </button>
                    <button type="button" aria-label="Favorite image">
                        <FaHeart aria-hidden="true" />
                    </button>
                    <span aria-hidden="true" />
                    <button type="button" aria-label="Previous image" onClick={goToPrevious} disabled={images.length < 2}>
                        <FaChevronLeft aria-hidden="true" />
                    </button>
                    <button type="button" aria-label="Next image" onClick={goToNext} disabled={images.length < 2}>
                        <FaChevronRight aria-hidden="true" />
                    </button>
                </div>
            </div>
            <div className="play-asset-info__thumbs">
                {images.map((image, index) => (
                    <button
                        type="button"
                        key={`${image.itemImageSrc}-${index}`}
                        className={activeIndex === index ? "is-active" : ""}
                        onClick={() => setActiveIndex(index)}
                    >
                        <img src={image.thumbnailImageSrc} alt={image.alt || ""} />
                    </button>
                ))}
            </div>
        </div>
    );
};

const PlayFilesTab = ({ selectedAssetId }) => {
    const [files, setFiles] = useState([]);
    const [status, setStatus] = useState("loading");

    useEffect(() => {
        let cancelled = false;
        const loadFiles = async () => {
            const cacheKey = String(selectedAssetId);
            const cached = filesCache.get(cacheKey);
            if (cached) {
                setFiles(cached);
                setStatus("ready");
                return;
            }

            try {
                setStatus("loading");
                const response = await fetch(`${import.meta.env.VITE_API_URL}/getDocumentFiles/${selectedAssetId}`);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if (!cancelled) {
                    const nextFiles = (Array.isArray(data) ? data : []).map((fileData) => ({
                        url: `${import.meta.env.VITE_FILE_URL}/${fileData.name}`,
                        name: fileData.name,
                        type: fileData.type?.split("/")?.[1] || fileData.type || "",
                        date: fileData.date,
                    }));
                    filesCache.set(cacheKey, nextFiles);
                    setFiles(nextFiles);
                    setStatus("ready");
                }
            } catch (error) {
                if (!cancelled) {
                    console.error("Failed to load play asset files:", error);
                    setFiles([]);
                    setStatus("error");
                }
            }
        };
        loadFiles();
        return () => {
            cancelled = true;
        };
    }, [selectedAssetId]);

    if (status === "loading") return <div className="play-asset-info__empty">Loading files...</div>;
    if (status === "error") return <div className="play-asset-info__empty">Unable to load files</div>;

    return (
        <table className="play-asset-info__table">
            <thead><tr><th>Name</th><th>Type</th><th>Date</th></tr></thead>
            <tbody>
                {files.length ? files.map((file) => (
                    <tr key={file.name} onDoubleClick={() => window.open(file.url, "_blank")}>
                        <td>{file.name}</td>
                        <td>{file.type}</td>
                        <td>{file.date}</td>
                    </tr>
                )) : <tr><td colSpan="3">No files available</td></tr>}
            </tbody>
        </table>
    );
};

const PlayLogsTab = ({ selectedAssetId }) => {
    const [logs, setLogs] = useState([]);
    const [status, setStatus] = useState("loading");

    useEffect(() => {
        let cancelled = false;
        const loadLogs = async () => {
            const cacheKey = String(selectedAssetId);
            const cached = logsCache.get(cacheKey);
            if (cached) {
                setLogs(cached);
                setStatus("ready");
                return;
            }

            try {
                setStatus("loading");
                const response = await fetch(`${import.meta.env.VITE_API_URL}/getPlanning/${selectedAssetId}`);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if (!cancelled) {
                    const nextLogs = Array.isArray(data) ? data : [];
                    logsCache.set(cacheKey, nextLogs);
                    setLogs(nextLogs);
                    setStatus("ready");
                }
            } catch (error) {
                if (!cancelled) {
                    console.error("Failed to load play asset logs:", error);
                    setLogs([]);
                    setStatus("error");
                }
            }
        };
        loadLogs();
        return () => {
            cancelled = true;
        };
    }, [selectedAssetId]);

    if (status === "loading") return <div className="play-asset-info__empty">Loading logs...</div>;
    if (status === "error") return <div className="play-asset-info__empty">Unable to load logs</div>;

    return (
        <div className="play-asset-info__logs">
            {logs.length ? logs.map((log) => (
                <div className="play-asset-info__log" key={log.id || log.event_id}>
                    <strong>{log.event_name || log.name || "Log"}</strong>
                    <span>{log.start_date || log.date || ""}</span>
                    <p>{log.details || log.info || ""}</p>
                </div>
            )) : <div className="play-asset-info__empty">No logs available</div>}
        </div>
    );
};

const valueText = (value) => {
    if (value === null || value === undefined) return "";
    if (Array.isArray(value)) return value.filter(Boolean).join(", ");
    if (typeof value === "object") return Object.values(value).filter(Boolean).join(", ");
    return String(value).trim();
};

const findMetaValue = (rows, names) => {
    const targets = names.map((name) => String(name).trim().toLowerCase());
    const exactMatch = rows.find((row) => targets.includes(String(row?.name || "").trim().toLowerCase()));
    if (exactMatch) return valueText(exactMatch.value);

    const looseMatch = rows.find((row) => {
        const rowName = String(row?.name || "").trim().toLowerCase();
        return targets.some((target) => rowName.includes(target));
    });

    return looseMatch ? valueText(looseMatch.value) : "";
};

const getRatingStars = (rating) => {
    const numericRating = Math.max(0, Math.min(5, Number.parseFloat(rating) || 0));
    const fullStars = Math.floor(numericRating);
    const hasHalfStar = numericRating % 1 >= 0.25 && numericRating % 1 < 0.75;
    const roundedFullStars = numericRating % 1 >= 0.75 ? Math.min(fullStars + 1, 5) : fullStars;
    const emptyStars = Math.max(0, 5 - roundedFullStars - (hasHalfStar ? 1 : 0));

    return [
        ...Array.from({ length: roundedFullStars }, (_, index) => ({ type: "full", key: `full-${index}` })),
        ...(hasHalfStar ? [{ type: "half", key: "half" }] : []),
        ...Array.from({ length: emptyStars }, (_, index) => ({ type: "empty", key: `empty-${index}` })),
    ];
};

const linkWithProtocol = (url) => {
    const text = valueText(url);
    if (!text) return "";
    return /^https?:\/\//i.test(text) ? text : `https://${text}`;
};

const formatLocationAddress = (address) => valueText(address)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");

const getPlaceAddressDetails = (place) => {
    const components = place?.address_components || place?.addressComponents;
    if (Array.isArray(components)) {
        const detailTypes = new Set(["neighborhood", "sublocality", "sublocality_level_1", "locality", "postal_town", "administrative_area_level_1", "postal_code", "country"]);
        const details = components
            .filter((component) => component.types?.some((type) => detailTypes.has(type)))
            .map((component) => component.long_name || component.longName || component.short_name)
            .filter(Boolean);
        if (details.length) return [...new Set(details)].join(", ");
    }

    const parts = formatLocationAddress(place?.formatted_address || place?.address || place?.vicinity).split(", ").filter(Boolean);
    // Discard the matched place's building and street, retaining its locality details.
    const streetIndex = parts.findIndex((part) => /\b(jalan|jln|lorong|persiaran|lebuh|street|road|avenue|drive|lane)\b/i.test(part));
    if (streetIndex >= 0) return parts.slice(streetIndex + 1).join(", ");
    return parts.slice(/^\s*(?:no\.?\s*)?\d+[\w/-]*\s*$/i.test(parts[0] || "") ? 2 : 1).join(", ");
};

const getEditFieldIcon = (name) => {
    const text = String(name || "").trim().toLowerCase();
    if (/street|address|building|unit|city|state|town|cordinate|coordinate/.test(text)) return FaMapMarkerAlt;
    if (/opening|hours|schedule|check/.test(text)) return FaRegClock;
    if (/website|url|web/.test(text)) return FaGlobe;
    if (/telephone|phone|contact/.test(text)) return FaPhoneAlt;
    if (/business type|company type|category|type/.test(text)) return FaBuilding;
    return FaEdit;
};

const isLongEditField = (name, value) => {
    const text = String(name || "").trim().toLowerCase();
    return /description|comments|opening|hours|schedule/.test(text) || String(value || "").length > 70;
};

const buildMetaModel = (assetInfo, title, showEmptyBusinessFields = false, projectId) => {
    const groups = normalizeApiSpecGroups(assetInfo?.specGroups);
    const allRows = groups.flatMap((group) => group.children || []);
    const rows = allRows.filter((row) => shouldShowMetaRow(row, rowsHaveCompany(allRows)));
    const companyValue = findMetaValue(rows, ["Company Name", "AssetName"]);
    const companyName = companyValue && !/^n\/?a$/i.test(companyValue) ? companyValue : title;
    // A business (a unit with a company): reviews, business type and the Google place. Equipment
    // (an office chair, a monitor) shows its photos and specifications only.
    const companyField = String(findMetaValue(rows, ["Company Name"]) || "").trim();
    const isBusiness = Boolean(companyField) && !["n/a", "na"].includes(companyField.toLowerCase());
    const businessDescription = findMetaValue(rows, ["Business Description", "Description"]);
    const comments = findMetaValue(rows, ["Comments"]);
    const description = businessDescription || comments;
    const businessType = findMetaValue(rows, ["Kind of Business", "Business Type", "Company Type", "Category", "Type"]);
    const streetName = findMetaValue(rows, ["Street Name", "Street", "Address"]);
    const streetNumber = findMetaValue(rows, ["Street Number", "Street No.", "Street No", "No.", "No"]);
    const buildingNumber = findMetaValue(rows, ["Building Number", "Building No", "Unit"]);
    const city = findMetaValue(rows, ["City", "Town", "State"]);
    const streetAddress = formatLocationAddress([buildingNumber || streetNumber, streetName].filter(Boolean).join(", "));
    const address = formatLocationAddress([streetAddress, city].filter(Boolean).join(", "));
    const openingHours = findMetaValue(rows, ["Opening Hours", "Hours"]);
    const website = findMetaValue(rows, ["Website Url", "Website URL", "Website"]);
    const telephone = findMetaValue(rows, ["Telephone No.", "Telephone", "Phone", "Contact"]);
    const coordinates = findMetaValue(rows, ["Cordinate", "Cordinates", "Coordinates"]);
    const rating = findMetaValue(rows, ["Rating", "Google Rating"]);
    const reviews = findMetaValue(rows, ["Reviews", "Review Count"]);
    const businessKind = getBusinessKind(businessType, companyName, description);
    const consumedNames = new Set([
        "company name",
        "assetname",
        "business description",
        "description",
        "comments",
        "business type",
        "kind of business",
        "company type",
        "category",
        "type",
        "street name",
        "street",
        "address",
        "street number",
        "street no.",
        "street no",
        "no.",
        "no",
        "building number",
        "building no",
        "unit",
        "city",
        "town",
        "state",
        "opening hours",
        "hours",
        "website url",
        "website",
        "telephone",
        "telephone no.",
        "phone",
        "contact",
        "cordinate",
        "cordinates",
        "coordinates",
        "rating",
        "google rating",
        "reviews",
        "review count",
    ]);
    const extraRows = rows
        .filter((row) => !consumedNames.has(String(row?.name || "").trim().toLowerCase()))
        .map((row) => ({ label: row.name, value: valueText(row.value) || (showEmptyBusinessFields && isBusinessMetadataField(row.name) ? "N/A" : "") }))
        .filter((row) => row.value);

    return {
        isBusiness,
        // Every filled-in field, for the specification table of equipment and people (SpecTable).
        specRows: rows.map((row) => ({ label: String(row.name || "").trim(), value: valueText(row.value) })).filter((row) => row.label && row.value),
        address,
        streetAddress,
        businessKind,
        businessType,
        businessDescription,
        city,
        comments,
        companyName,
        coordinates,
        description,
        extraRows,
        openingHours,
        rating,
        reviews,
        rows,
        telephone,
        website,
    };
};

const applyDraftRowsToAssetInfo = (assetInfo, draftRows) => {
    const overrideByFieldId = new Map(
        draftRows
            .filter((row) => row?.fieldId !== undefined && row?.fieldId !== null)
            .map((row) => [String(row.fieldId), row.value])
    );
    const overrideByName = new Map(
        draftRows
            .filter((row) => row?.name)
            .map((row) => [String(row.name).trim().toLowerCase(), row.value])
    );

    return {
        ...assetInfo,
        specGroups: (assetInfo?.specGroups || []).map((group) => ({
            ...group,
            children: (group.children || group.rows || []).map((field) => {
                const nextValue = overrideByFieldId.has(String(field.fieldId || field.id))
                    ? overrideByFieldId.get(String(field.fieldId || field.id))
                    : overrideByName.get(String(field.name || field.label || "").trim().toLowerCase());

                return nextValue === undefined
                    ? field
                    : { ...field, value: nextValue };
            }),
            rows: (group.rows || group.children || []).map((field) => {
                const nextValue = overrideByFieldId.has(String(field.fieldId || field.id))
                    ? overrideByFieldId.get(String(field.fieldId || field.id))
                    : overrideByName.get(String(field.name || field.label || "").trim().toLowerCase());

                return nextValue === undefined
                    ? field
                    : { ...field, value: nextValue };
            }),
        })),
    };
};

// ---- Equipment and people (no company): a compact header and a grouped specification table. ----

const SPEC_GROUPS = [
    ["Contact", /e-?mail|gmail|mobile|phone|telefoon|^tel|skype|cisco/i],
    ["Work", /profession|employment|working|department|job|role|user ?id|contact ?id|username|pc user|pc name/i],
    ["Personal", /birth|gender/i],
    ["Location", /location|floor|room|rack|wall outlet|connected to|positions/i],
    ["Product", /model|brand|supplier|sku|product|colou?r|size|width|height|depth|length|resolution|shelves|camera|zoom|infrared|connection|distance|front|back|sides|left|right/i],
    ["Dates", /date/i],
];
// Shown in the header instead (name, status, asset number), or not useful in the table.
const SPEC_HEADER_FIELDS = /^(status|asset ?id|first name|second name|last name|name|profession)$/i;

const specValue = (rows, pattern) => rows.find((row) => pattern.test(row.label))?.value || "";

/** "Asian man Typing" / "Ahmad Amsyar Arif bin Abdul Manaf": the person's name, else the asset's own. */
const equipmentTitle = (rows, fallback) => {
    const person = ["first name", "second name", "last name"]
        .map((name) => specValue(rows, new RegExp(`^${name}$`, "i")))
        .filter(Boolean)
        .join(" ");
    if (person) return person;
    const assetName = specValue(rows, /^asset ?name$/i);
    return assetName || String(fallback || "").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
};

function SpecValue({ label, value }) {
    if (/e-?mail|gmail/i.test(label) && /@/.test(value)) return <a href={`mailto:${value}`}>{value}</a>;
    if (/mobile|phone|telefoon|^tel/i.test(label) && /\d{4,}/.test(value)) return <a href={`tel:${value.replace(/[^\d+]/g, "")}`}>{value}</a>;
    return value;
}

function SpecTable({ rows }) {
    const shown = rows.filter((row) => !SPEC_HEADER_FIELDS.test(row.label));
    if (!shown.length) return <div className="pai-spec__empty">No further details recorded.</div>;
    const groups = new Map();
    for (const row of shown) {
        const title = SPEC_GROUPS.find(([, pattern]) => pattern.test(row.label))?.[0] || "Details";
        if (!groups.has(title)) groups.set(title, []);
        groups.get(title).push(row);
    }
    const order = [...SPEC_GROUPS.map(([title]) => title), "Details"];
    return (
        <div className="pai-spec">
            {order.filter((title) => groups.has(title)).map((title) => (
                <section key={title} className="pai-spec__group" aria-label={title}>
                    <h3 className="pai-spec__caption">{title}</h3>
                    <dl className="pai-spec__table">
                        {groups.get(title).map((row, index) => (
                            <div className="pai-spec__row" key={`${row.label}-${index}`}>
                                <dt>{row.label}</dt>
                                <dd><SpecValue label={row.label} value={row.value} /></dd>
                            </div>
                        ))}
                    </dl>
                </section>
            ))}
        </div>
    );
}

const PlaySidebarGallery = ({ assetInfo }) => {
    const imageRequestRef = useRef(0);
    const [images, setImages] = useState([]);
    const [activeIndex, setActiveIndex] = useState(0);
    const [loading, setLoading] = useState(true);
    const selectedAssetId = assetInfo?.instanceId;
    const sceneAsset = sceneAssets?.[selectedAssetId];
    const assetID = assetInfo?.assetID || sceneAsset?.assetID || sceneAsset?.assetId || selectedAssetId;
    const cacheKey = getGalleryCacheKey(selectedAssetId, assetID);
    const apiImages = useMemo(() => (
        Array.isArray(assetInfo?.images)
            ? assetInfo.images.filter((image) => {
                const url = String(image?.itemImageSrc || image?.thumbnailImageSrc || "");
                return url && !/\/no_image\.png(?:$|\?)/i.test(url);
            })
            : []
    ), [assetInfo?.images]);

    const fetchImages = useCallback(async ({ force = false } = {}) => {
        const requestId = ++imageRequestRef.current;
        try {
            if (!mediaCache.has(cacheKey) || force) setLoading(true);
            const nextImages = await loadAssetGalleryImages({ instanceId: selectedAssetId, assetID, apiImages, force });
            if (requestId !== imageRequestRef.current) return;
            setImages(nextImages);
            setActiveIndex(0);
        } catch (error) {
            if (requestId !== imageRequestRef.current) return;
            console.error("Failed to fetch play asset images:", error);
            setImages(imageObject([]));
        } finally {
            if (requestId === imageRequestRef.current) setLoading(false);
        }
    }, [apiImages, assetID, cacheKey, selectedAssetId]);

    // After /api/asset has answered (its photos, its asset number): asked earlier, /getImages got the
    // instance id, found nothing, and that empty result was kept.
    useEffect(() => {
        if (assetInfo?.isLoadingDetails) return;
        fetchImages();
    }, [fetchImages, assetInfo?.isLoadingDetails]);

    useEffect(() => {
        const handleAddPhotosRequest = (event) => {
            if (event?.detail?.selectedAssetId && event.detail.selectedAssetId !== selectedAssetId) return;
            const fileName = event?.detail?.uploadedImage?.name;
            if (fileName) {
                // An older image-list request must not replace this new upload.
                imageRequestRef.current += 1;
                const imageUrl = getAssetImageUrl(fileName);
                const freshUrl = `${imageUrl}?v=${Date.now()}`;
                const uploadedImage = {
                    itemImageSrc: freshUrl,
                    thumbnailImageSrc: freshUrl,
                    alt: "Uploaded image",
                };
                const previousImages = mediaCache.get(cacheKey) || apiImages;
                const nextImages = [uploadedImage, ...previousImages.filter((image) => {
                    const url = String(image.itemImageSrc || "").split("?")[0];
                    return url !== imageUrl && !/\/no_image\.png$/i.test(url);
                })];
                setGalleryCache(cacheKey, selectedAssetId, nextImages);
                setImages(nextImages);
                setActiveIndex(0);
                setLoading(false);
                return;
            }
            fetchImages({ force: true });
        };

        window.addEventListener("play-asset-info-add-photos", handleAddPhotosRequest);
        return () => window.removeEventListener("play-asset-info-add-photos", handleAddPhotosRequest);
    }, [apiImages, cacheKey, fetchImages, selectedAssetId]);

    // Google photos are billed one by one: only the first is fetched with the popup, the rest when
    // someone browses (an arrow, or a dot of a photo not fetched yet).
    const morePhotos = loading ? 0 : morePhotoCount(cacheKey);
    const photoCount = images.length + morePhotos;
    const showPhoto = async (index) => {
        let list = images;
        if (morePhotos && index >= images.length) {
            const requestId = imageRequestRef.current;
            try {
                list = await loadMoreGalleryPhotos(cacheKey);
            } catch (error) {
                console.warn("More Google photos failed:", error);
            }
            if (requestId !== imageRequestRef.current) return;
            setImages(list);
        }
        setActiveIndex(((index % list.length) + list.length) % list.length);
    };

    const activeImage = images[activeIndex] || images[0];
    const hasMultipleImages = photoCount > 1;
    // The image host's no_image.png placeholder is shown as a clean empty state instead.
    const hasPhoto = Boolean(activeImage?.itemImageSrc) && !/\/no_image\.png(?:$|\?)/i.test(String(activeImage.itemImageSrc));
    const goToPrevious = () => showPhoto(activeIndex <= 0 ? photoCount - 1 : activeIndex - 1);
    const goToNext = () => showPhoto(activeIndex >= photoCount - 1 ? 0 : activeIndex + 1);

    return (
        <div className="play-asset-info__hero-gallery">
            <div className="play-asset-info__hero-image">
                {loading ? (
                    <div className="play-asset-info__skeleton play-asset-info__skeleton--photo" role="status" aria-label="Loading photos" />
                ) : hasPhoto ? (
                    <>
                        {/* The whole photo (not cropped), on a soft blurred copy of itself. */}
                        <span className="pai-photo-backdrop" style={{ backgroundImage: `url("${activeImage.itemImageSrc}")` }} aria-hidden="true" />
                        <img src={activeImage.itemImageSrc} alt={activeImage.alt || ""} referrerPolicy="no-referrer" />
                        {photoCredit(activeImage) && <span className="play-asset-info__photo-credit">{photoCredit(activeImage)}</span>}
                    </>
                ) : (
                    <div className="play-asset-info__photo-empty">
                        <FaRegImage aria-hidden="true" />
                        <span>No photos yet</span>
                    </div>
                )}
                {hasMultipleImages && (
                    <>
                        <button type="button" className="play-asset-info__gallery-nav play-asset-info__gallery-nav--left" aria-label="Previous photo" onClick={goToPrevious}>
                            <FaChevronLeft aria-hidden="true" />
                        </button>
                        <button type="button" className="play-asset-info__gallery-nav play-asset-info__gallery-nav--right" aria-label="Next photo" onClick={goToNext}>
                            <FaChevronRight aria-hidden="true" />
                        </button>
                    </>
                )}
            </div>

            {hasMultipleImages && <div className="play-asset-info__gallery-footer">
                <div className="play-asset-info__gallery-thumbs" aria-label="Business photos">
                    {images.map((image, index) => (
                        <button
                            type="button"
                            key={`${image.thumbnailImageSrc}-${index}`}
                            className={activeIndex === index ? "is-active" : ""}
                            onClick={() => setActiveIndex(index)}
                            aria-label={`Show photo ${index + 1}`}
                        >
                            <img src={image.thumbnailImageSrc} alt="" />
                        </button>
                    ))}
                    {Array.from({ length: morePhotos }, (_, k) => (
                        <button
                            type="button"
                            key={`more-${k}`}
                            onClick={() => showPhoto(images.length + k)}
                            aria-label={`Show photo ${images.length + k + 1}`}
                        />
                    ))}
                </div>
                <span className="play-asset-info__gallery-count">
                    {Math.min(activeIndex + 1, Math.max(photoCount, 1))} / {Math.max(photoCount, 1)}
                </span>
            </div>}
        </div>
    );
};

export default function PlayAssetInfoFrame({ assetInfo, onClose, onSystemBuilderOpen }) {
    const projectId = useGame((state) => state.projectID);
    const setLazy = useGame((state) => state.setLazy);
    const setLazyMsg = useGame((state) => state.setLazyMsg);
    const setSelectedAssetId = useGame((state) => state.setSelectedAssetId);
    const vAlignValue = useGame((state) => state.vAlignValue);
    const setAssetSelected = useGame((state) => state.setAssetSelected);
    const setGlobalIsEditing = useGame((state) => state.setIsEditing);
    const selectedAssetId = assetInfo?.instanceId;
    const title = useMemo(() => assetInfo?.title || `Asset ${selectedAssetId}`, [assetInfo?.title, selectedAssetId]);
    const showSystemBuilder = String(projectId ?? "").includes("137");
    const [savedDraftRows, setSavedDraftRows] = useState(null);
    const effectiveAssetInfo = useMemo(() => (
        savedDraftRows ? applyDraftRowsToAssetInfo(assetInfo, savedDraftRows) : assetInfo
    ), [assetInfo, savedDraftRows]);
    const retainEmptyBusinessFields = String(projectId) === "153_L1";
    const meta = useMemo(() => buildMetaModel(effectiveAssetInfo, title, retainEmptyBusinessFields, projectId), [effectiveAssetInfo, title, retainEmptyBusinessFields, projectId]);
    const showEmptyBusinessFields = String(projectId) === "153_L1" && meta.rows.some((row) => isBusinessMetadataField(row.name));
    const [isEditing, setIsEditing] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [draftRows, setDraftRows] = useState([]);
    const [placeRatings, setPlaceRatings] = useState(null);
    const [isLoadingRatings, setIsLoadingRatings] = useState(false);
    const isLoadingDetails = Boolean(assetInfo?.isLoadingDetails);
    const [tab, setTab] = useState("overview"); // "overview" | "reviews"
    useEffect(() => { setTab("overview"); }, [selectedAssetId]);
    // Pointing at the Reviews tab already loads them (Google's Places library and the reviews).
    const prefetchReviews = () => { if (placeRatings?.placeId) loadPlaceReviews(placeRatings.placeId).catch(() => {}); };
    const BusinessIcon = meta.businessKind.Icon;

    useEffect(() => {
        const controller = new AbortController();
        setPlaceRatings(null);
        setIsLoadingRatings(false);
        if (!meta.isBusiness || !meta.coordinates || !meta.companyName || assetInfo?.isLoadingDetails) return undefined;

        setIsLoadingRatings(true);
        // Found once per company and reused (reopening it, the Reviews tab): googlePlace.js.
        findPlace(meta.coordinates, meta.companyName)
            .then((place) => {
                if (controller.signal.aborted) return;
                setPlaceRatings(place ? {
                    placeId: place.placeId || null,
                    rating: place?.rating ?? place?.googleRating,
                    reviews: place?.reviewCount ?? place?.user_ratings_total ?? place?.reviews,
                    addressDetails: getPlaceAddressDetails(place),
                } : { placeId: null, rating: null, reviews: null, addressDetails: null });
            })
            .catch((error) => {
                if (error.name !== "AbortError") console.warn("Place ratings lookup failed:", error);
            })
            .finally(() => {
                if (!controller.signal.aborted) setIsLoadingRatings(false);
            });

        return () => controller.abort();
    }, [selectedAssetId, meta.coordinates, meta.companyName, assetInfo?.isLoadingDetails]);

    useEffect(() => {
        
        setDraftRows(meta.rows.map((row) => ({
            fieldId: row.fieldId,
            name: row.name,
            value: valueText(row.value),
        })));
        setIsEditing(false);
    }, [meta.rows, selectedAssetId]);

    useEffect(() => {
        setSavedDraftRows(null);
    }, [assetInfo, selectedAssetId]);

    const handleEditRequest = () => {
        setIsEditing(true);
        if (typeof window === "undefined") return;
        window.dispatchEvent(new CustomEvent("play-asset-info-edit-request", {
            detail: {
                assetInfo,
                instanceId: selectedAssetId,
                meta,
            },
        }));
    };

    const handleDraftChange = (index, value) => {
        setDraftRows((rows) => rows.map((row, rowIndex) => (
            rowIndex === index ? { ...row, value } : row
        )));
    };

    const handleSaveRequest = async () => {
        if (!selectedAssetId || isSaving) return;

        const sceneAsset = sceneAssets?.[selectedAssetId] || {};
        const assetName =
            sceneAsset.name ||
            sceneAsset.cleanKey ||
            sceneAsset.fbxName ||
            sceneAsset.fileName ||
            assetInfo?.title;
        const templateProps = {
            ...sceneAsset,
            categoryIndex: assetInfo?.categoryIndex || sceneAsset.categoryIndex,
            projectId,
            textures: sceneAsset.textures,
            color: sceneAsset.color,
        };

        setIsSaving(true);
        try {
            const result = await SaveFromTemplate(
                templateProps,
                assetName,
                selectedAssetId,
                setLazy,
                setSelectedAssetId,
                vAlignValue,
                setLazyMsg,
                setAssetSelected,
                setGlobalIsEditing,
                draftRows,
                { fieldsOnly: true }
            );

            if (!result) {
                return;
            }

            specGroupsCache.delete(`${selectedAssetId}:${assetInfo?.categoryIndex || sceneAsset.categoryIndex}`);
            setSavedDraftRows(draftRows);
            setIsEditing(false);
        } catch (error) {
            console.error("Failed to save play asset info:", error);
        } finally {
            setIsSaving(false);
        }

        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("play-asset-info-save-request", {
                detail: {
                    assetInfo,
                    fields: draftRows,
                    instanceId: selectedAssetId,
                },
            }));
        }
    };

    const handleAddPhotosRequest = (uploadedImage) => {
        if (typeof window === "undefined") return;
        window.dispatchEvent(new CustomEvent("play-asset-info-add-photos", {
            detail: { selectedAssetId, uploadedImage },
        }));
    };

    // Model names arrive as "MalaysiaEnvironmentBuildingsSingleShortLeft": split them into words.
    const displayTitle = meta.companyName || String(title).replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
    const displayAddress = placeRatings?.addressDetails
        ? formatLocationAddress([meta.streetAddress, placeRatings.addressDetails].filter(Boolean).join(", "))
        : meta.address;
    const displayRating = valueText(placeRatings?.rating) || meta.rating || "N/A";
    const displayReviews = valueText(placeRatings?.reviews) || meta.reviews || "N/A";
    const hasRating = displayRating !== "N/A";

    if (!assetInfo) return null;

    return (
        <aside
            className={`play-asset-info play-asset-info--sidebar${isEditing ? " is-editing" : ""}`}
            style={{
                "--play-asset-info-left-anchor-url": leftAnchorUrl,
                "--play-asset-info-right-anchor-url": rightAnchorUrl,
            }}
            aria-live="polite"
        >
            <span className="play-asset-info__anchor play-asset-info__anchor--tl" aria-hidden="true" />
            <span className="play-asset-info__anchor play-asset-info__anchor--tr" aria-hidden="true" />
            <span className="play-asset-info__anchor play-asset-info__anchor--bl" aria-hidden="true" />
            <span className="play-asset-info__anchor play-asset-info__anchor--br" aria-hidden="true" />
            <button type="button" className="play-asset-info__close" aria-label="Close asset info" onClick={onClose}>
                ×
            </button>

            <div className="play-asset-info__hero">
                <PlaySidebarGallery assetInfo={assetInfo} />
                <button type="button" className="play-asset-info__sidebar-back" aria-label="Close asset info" onClick={onClose}>
                    <FaArrowLeft aria-hidden="true" />
                </button>
            </div>

            <div className="play-asset-info__body">
                <div className="play-asset-info__title-block">
                    {isLoadingDetails ? (
                        <div role="status" aria-label="Loading details">
                            <span className="play-asset-info__skeleton play-asset-info__skeleton--title" />
                            <span className="play-asset-info__skeleton play-asset-info__skeleton--line" />
                        </div>
                    ) : meta.isBusiness ? (
                        <h2>{displayTitle}</h2>
                    ) : (
                        <>
                            <h2 className="pai-title">{equipmentTitle(meta.specRows, title)}</h2>
                            <div className="pai-meta-line">
                                {specValue(meta.specRows, /^status$/i) && (
                                    <span className={`pai-status${/not/i.test(specValue(meta.specRows, /^status$/i)) ? " is-off" : ""}`}>
                                        {specValue(meta.specRows, /^status$/i)}
                                    </span>
                                )}
                                {specValue(meta.specRows, /^profession$/i) && <span>{specValue(meta.specRows, /^profession$/i)}</span>}
                                {specValue(meta.specRows, /^asset ?id$/i) && <span>Asset {specValue(meta.specRows, /^asset ?id$/i)}</span>}
                            </div>
                        </>
                    )}
                    {meta.isBusiness && meta.city && <span className="play-asset-info__subtitle">{meta.city.split(",")[0]}</span>}
                    {meta.isBusiness && <div className="play-asset-info__rating-line">
                        {isLoadingDetails || isLoadingRatings ? (
                            <span className="play-asset-info__skeleton play-asset-info__skeleton--rating" role="status" aria-label="Loading rating" />
                        ) : !hasRating ? (
                            <span className="play-asset-info__rating-empty">No reviews yet</span>
                        ) : (
                            <>
                                <span className="play-asset-info__google-mark">G</span>
                                <strong>{displayRating}</strong>
                                <span
                                    className="play-asset-info__rating-stars"
                                    aria-label={`${displayRating} out of 5 stars`}
                                >
                                    {getRatingStars(displayRating).map((star) => (
                                        star.type === "half"
                                            ? <FaStarHalfAlt key={star.key} aria-hidden="true" />
                                            : star.type === "empty"
                                                ? <FaRegStar key={star.key} aria-hidden="true" />
                                                : <FaStar key={star.key} aria-hidden="true" />
                                    ))}
                                </span>
                                <span>({displayReviews} reviews)</span>
                            </>
                        )}
                    </div>}
                    {meta.isBusiness && <div className={`play-asset-info__business-badge play-asset-info__business-badge--${meta.businessKind.className}`}>
                        <BusinessIcon aria-hidden="true" />
                        <span>{meta.businessKind.label}</span>
                    </div>}
                </div>

                <div className="play-asset-info__body-actions">
                    <SidebarImageUpload key={selectedAssetId} instanceId={selectedAssetId} onUploaded={handleAddPhotosRequest} />
                    <button type="button" className="play-asset-info__edit-button" onClick={handleEditRequest} disabled={isLoadingDetails}>
                        <FaEdit aria-hidden="true" />
                        <span>{isEditing ? "Editing" : "Edit"}</span>
                    </button>
                    {showSystemBuilder && (
                        <button
                            type="button"
                            className="play-asset-info__systembuilder"
                            onClick={onSystemBuilderOpen}
                        >
                            Systembuilder
                        </button>
                    )}
                </div>

                {meta.isBusiness && <div className="play-asset-info__place-tabs" role="tablist" aria-label="Company information">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "overview"}
                        className={tab === "overview" ? "is-active" : ""}
                        onClick={() => setTab("overview")}
                    >
                        <span className="play-asset-info__tab-label">Overview</span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "reviews"}
                        className={tab === "reviews" ? "is-active" : ""}
                        onClick={() => setTab("reviews")}
                        onPointerEnter={prefetchReviews}
                        onFocus={prefetchReviews}
                    >
                        <span className="play-asset-info__tab-label">
                            Reviews
                            {hasRating && displayReviews !== "N/A" && <span className="play-asset-info__tab-count">{displayReviews}</span>}
                        </span>
                    </button>
                </div>}

                {tab === "reviews" && meta.isBusiness && (
                    <PlaceReviews
                        placeId={placeRatings?.placeId || null}
                        rating={placeRatings?.rating}
                        reviewCount={placeRatings?.reviews}
                        companyName={meta.companyName || displayTitle}
                        coordinates={meta.coordinates}
                        searching={isLoadingDetails || isLoadingRatings}
                    />
                )}

                {(tab === "overview" || !meta.isBusiness) && (<>
                <section className="play-asset-info__meta-section" aria-label={meta.isBusiness ? "Business metadata" : "Specifications"}>
                    {(meta.isBusiness || isEditing) && <h3>{meta.isBusiness ? "Details" : "Specifications"}</h3>}
                    {isEditing ? (
                        <div className="play-asset-info__edit-form">
                            {draftRows.map((row, index) => {
                                const FieldIcon = getEditFieldIcon(row.name);
                                const useTextarea = isLongEditField(row.name, row.value);

                                return (
                                    <label className="play-asset-info__edit-row" key={`${row.fieldId || row.name}-${index}`}>
                                        <FieldIcon className="play-asset-info__edit-icon" aria-hidden="true" />
                                        <span>{row.name}</span>
                                        {useTextarea ? (
                                            <textarea
                                                rows={/opening|hours|schedule/i.test(row.name) ? 4 : 3}
                                                placeholder={`${row.name}...`}
                                                value={row.value}
                                                onChange={(event) => handleDraftChange(index, event.target.value)}
                                            />
                                        ) : (
                                            <input
                                                type="text"
                                                placeholder={`${row.name}...`}
                                                value={row.value}
                                                onChange={(event) => handleDraftChange(index, event.target.value)}
                                            />
                                        )}
                                    </label>
                                );
                            })}
                            <div className="play-asset-info__edit-actions">
                                <button type="button" onClick={handleSaveRequest} disabled={isSaving}>
                                    {isSaving ? "Saving..." : "Save"}
                                </button>
                                <button type="button" onClick={() => setIsEditing(false)} disabled={isSaving}>Cancel</button>
                            </div>
                        </div>
                    ) : isLoadingDetails ? (
                        <div className="play-asset-info__skeleton-list" role="status" aria-label="Loading details">
                            {[0, 1, 2, 3].map((row) => (
                                <span key={row} className="play-asset-info__skeleton play-asset-info__skeleton--row" />
                            ))}
                        </div>
                    ) : !meta.isBusiness ? (
                        <SpecTable rows={meta.specRows} />
                    ) : (
                        <div className="play-asset-info__meta-list">
                        {(displayAddress || showEmptyBusinessFields) && (
                            <div className="play-asset-info__meta-item">
                                <FaMapMarkerAlt aria-hidden="true" />
                                <div>
                                    <strong>{displayAddress || "N/A"}</strong>
                                </div>
                            </div>
                        )}
                        {(meta.openingHours || showEmptyBusinessFields) && (
                            <div className="play-asset-info__meta-item">
                                <FaRegClock aria-hidden="true" />
                                <div>
                                    <strong>{meta.openingHours || "N/A"}</strong>
                                </div>
                            </div>
                        )}
                        {(meta.website || showEmptyBusinessFields) && (
                            <a className="play-asset-info__meta-item" href={meta.website ? linkWithProtocol(meta.website) : undefined} target="_blank" rel="noreferrer">
                                <FaGlobe aria-hidden="true" />
                                <div>
                                    <strong>{meta.website || "N/A"}</strong>
                                </div>
                            </a>
                        )}
                        {(meta.telephone || showEmptyBusinessFields) && (
                            <a className="play-asset-info__meta-item" href={meta.telephone ? `tel:${meta.telephone.replace(/[^\d+]/g, "")}` : undefined}>
                                <FaPhoneAlt aria-hidden="true" />
                                <div>
                                    <strong>{meta.telephone || "N/A"}</strong>
                                </div>
                            </a>
                        )}
                        <button type="button" className="play-asset-info__meta-item play-asset-info__meta-action">
                            <FaShareAlt aria-hidden="true" />
                            <div>
                                <strong>Send to your phone</strong>
                            </div>
                        </button>
                        {meta.extraRows.map((row, index) => (
                            <div className="play-asset-info__meta-item play-asset-info__meta-item--plain" key={`${row.label}-${index}`}>
                                <BusinessIcon aria-hidden="true" />
                                <div>
                                    <span>{row.label}</span>
                                    <strong>{row.value}</strong>
                                </div>
                            </div>
                        ))}
                        {!showEmptyBusinessFields && !displayAddress && !meta.openingHours && !meta.website && !meta.telephone && !meta.extraRows.length && (
                            <div className="play-asset-info__empty">No business details added yet. Use Edit to add them.</div>
                        )}
                        </div>
                    )}
                </section>
                {!isLoadingDetails && (meta.businessDescription || showEmptyBusinessFields) && (
                    <section className="play-asset-info__text-section" aria-label="About">
                        <h3>About</h3>
                        <p>{meta.businessDescription || "N/A"}</p>
                    </section>
                )}
                {!isLoadingDetails && (meta.comments || showEmptyBusinessFields) && (
                    <section className="play-asset-info__text-section play-asset-info__text-section--notes" aria-label="Notes">
                        <h3>Notes</h3>
                        <p>{meta.comments || "N/A"}</p>
                    </section>
                )}
                </>)}
            </div>
        </aside>
    );
}
