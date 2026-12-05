import { apiData } from "../../../../threejs/player/puzzle/character/Constants.jsx";

const getImageHostUrl = (fileName) => {
    const text = String(fileName || "").trim();
    const cleanFileName = text.includes("/files/")
        ? text.split("/files/").pop()
        : text.replace(/^\.\.\/files\//i, "").replace(/^\/?files\//i, "");

    return `${import.meta.env.VITE_IMAGE_URL}/${String(cleanFileName || "no_image.png").split("/").map(encodeURIComponent).join("/")}`;
};

const FALLBACK_IMAGE = getImageHostUrl("no_image.png");

const isFaultyImageFileName = (fileName) => {
    const normalized = String(fileName || "").trim().toLowerCase();
    return !normalized || normalized === "no_image.png" || normalized === "image1.jpeg" || normalized === "image1.jpg";
};

const getAssetImageUrl = (fileName) => {
    return getImageHostUrl(fileName);
};

const formatText = (value, fallback = "Not available.") => {
    if (value === undefined || value === null || value === "") {
        return fallback;
    }

    if (typeof value === "object") {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }

    return String(value);
};

const normalizeFields = (fields) => {
    if (Array.isArray(fields)) {
        return fields;
    }

    if (fields && typeof fields === "object") {
        return Object.entries(fields).map(([key, value]) => {
            if (value && typeof value === "object") {
                return {
                    name: value.name || key,
                    ...value,
                };
            }

            return {
                name: key,
                value,
            };
        });
    }

    return [];
};

const findFieldValue = (fields, names) => {
    const targetNames = names.map((name) => name.toLowerCase());
    const field = normalizeFields(fields).find((item) => (
        targetNames.includes(String(item?.name || "").trim().toLowerCase())
    ));

    return field?.value;
};

const normalizeFieldName = (name = "") => String(name || "").trim();

const BUSINESS_FIELD_NAMES = new Set([
    "street name", "company name", "building number", "kind of business",
    "telephone no.", "website url", "email", "cordinate",
    "telephone", "telephone no", "phone", "phone number", "contact", "contact number",
    "cordinates", "coordinate", "coordinates",
    "business description", "opening hours", "comments",
]);

export const isBusinessMetadataField = (name) => BUSINESS_FIELD_NAMES.has(
    normalizeFieldName(name).toLowerCase()
);

const isUsefulValue = (value) => (
    value !== undefined &&
    value !== null &&
    String(value).trim() !== "" &&
    String(value).trim() !== "[]undefined"
);

const getFieldId = (field) => field?.field_id ?? field?.fieldId ?? field?.id;
const getParentId = (field) => field?.parent_id ?? field?.parentId ?? 0;
// Hidden on business units only (internal there); on equipment (MY Office's desks, monitors, chairs)
// they are its attributes: whether it is in use, since when, its asset number, its colour.
const BUSINESS_ONLY_HIDDEN_NAMES = new Set(["status", "date", "date in", "assetid", "asset id", "color"]);
// Bookkeeping, never shown: ids of the branch / room, the Unreal export, animation flags.
const ALWAYS_HIDDEN_EXTRA = ["unreal assetid", "unrealprojectid", "continuous animation", "composite assetid", "assetid2", "assetid3"];
const HIDDEN_META_FIELD_NAMES = new Set([
    ...ALWAYS_HIDDEN_EXTRA,
    // Placement / modelling data, not specifications.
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

const isHiddenMetaField = (name, isBusiness = true) => {
    const key = normalizeFieldName(name).toLowerCase();
    return HIDDEN_META_FIELD_NAMES.has(key) && !(!isBusiness && BUSINESS_ONLY_HIDDEN_NAMES.has(key));
};

/** A business unit: it has a Company Name (not empty / "N/A"). */
const fieldsHaveCompany = (fields) => fields.some((field) => /^company name$/i.test(normalizeFieldName(field?.name))
    && isUsefulValue(field?.value) && !["n/a", "na"].includes(String(field.value).trim().toLowerCase()));

const getRawAsset = (asset) => asset?._raw || asset || {};

const getSceneAssetInstanceId = (asset, fallbackId = "") => {
    const raw = getRawAsset(asset);
    return raw.instance_id
        ?? raw.instanceId
        ?? raw.id
        ?? asset?.instance_id
        ?? asset?.instanceId
        ?? asset?.id
        ?? fallbackId;
};

const getSceneCategories = () => (
    Array.isArray(apiData.current?.categories)
        ? apiData.current.categories
        : []
);

const getSceneAssetEntries = (assets) => {
    if (Array.isArray(assets)) {
        return assets.map((asset) => [getSceneAssetInstanceId(asset), asset]);
    }

    if (assets && typeof assets === "object") {
        return Object.entries(assets);
    }

    return [];
};

const findSceneAssetByInstanceId = (instanceId) => {
    if (!instanceId) {
        return null;
    }

    const targetId = String(instanceId);
    for (const category of getSceneCategories()) {
        const rawCategory = category?._raw || category || {};
        const assets = category?.assets || rawCategory.assets;

        for (const [assetKey, asset] of getSceneAssetEntries(assets)) {
            const assetId = getSceneAssetInstanceId(asset, assetKey);
            if (assetId !== undefined && assetId !== null && String(assetId) === targetId) {
                return {
                    asset,
                    category,
                    assetKey,
                };
            }
            // Second company of a shared full-width unit (asset.tenants, own label and fields).
            const tenant = (getRawAsset(asset).tenants || []).find((item) => String(item?.instanceId) === targetId);
            if (tenant) {
                return {
                    asset: { instanceId: tenant.instanceId, fields: tenant.fields },
                    category,
                    assetKey: String(tenant.instanceId),
                };
            }
        }
    }

    return null;
};

const getSceneAssetFields = (sceneAsset) => {
    const raw = getRawAsset(sceneAsset);
    return sceneAsset?.fields || raw.fields || {};
};

const getSceneAssetCategoryIndex = (sceneMatch) => {
    const rawAsset = getRawAsset(sceneMatch?.asset);
    const rawCategory = sceneMatch?.category?._raw || sceneMatch?.category || {};
    return rawAsset.category
        ?? rawAsset.categoryIndex
        ?? rawCategory.category
        ?? rawCategory.id
        ?? rawCategory.categoryIndex;
};

const getSceneAssetId = (sceneMatch) => {
    const rawAsset = getRawAsset(sceneMatch?.asset);
    return rawAsset.assetID
        ?? rawAsset.assetId
        ?? rawAsset.asset_id
        ?? findFieldValue(rawAsset.fields, ["AssetID", "assetID", "Asset Id"]);
};

const getFieldDedupeKey = (field, index) => {
    const id = getFieldId(field);
    if (id !== undefined && id !== null) {
        return `id:${id}`;
    }

    const name = normalizeFieldName(field?.name);
    return name ? `name:${name.toLowerCase()}` : `index:${index}`;
};

const dedupeFields = (fields) => {
    const deduped = new Map();

    fields.forEach((field, index) => {
        if (!field) return;

        const key = getFieldDedupeKey(field, index);
        const existing = deduped.get(key);

        if (!existing || (!isUsefulValue(existing.value) && isUsefulValue(field.value))) {
            deduped.set(key, field);
        }
    });

    return Array.from(deduped.values());
};

const buildSpecGroups = ({ instanceId, assetName, rawFields, apiFields, sceneFields, keepEmptyBusinessFields = false }) => {
    // The asset API (/api/asset/<id>: fields, rawFields) is the source; the scene's record fills gaps.
    const allFields = dedupeFields([
        ...normalizeFields(apiFields),
        ...normalizeFields(rawFields),
        ...normalizeFields(sceneFields),
    ]);
    const isBusiness = fieldsHaveCompany(allFields);
    const fieldsById = new Map();
    allFields.forEach((field) => {
        const id = getFieldId(field);
        if (id !== undefined && id !== null) {
            fieldsById.set(String(id), field);
        }
    });

    const groups = new Map();
    const getGroup = (title) => {
        const key = normalizeFieldName(title) || "Details";
        if (!groups.has(key)) {
            groups.set(key, { title: key, rows: [] });
        }
        return groups.get(key);
    };

    allFields.forEach((field) => {
        const name = normalizeFieldName(field?.name);
        const value = field?.value;
        const keepEmpty = (keepEmptyBusinessFields && isBusinessMetadataField(name)) ||
            /^(telephone(?: no\.?)?|phone(?: number)?|contact(?: number)?|cordinates?|coordinates?)$/i.test(name);
        if (!name || isHiddenMetaField(name, isBusiness) || (!isUsefulValue(value) && !keepEmpty)) {
            return;
        }

        const parent = fieldsById.get(String(getParentId(field)));
        const groupTitle = parent?.type === "label" || parent?.name
            ? parent?.name
            : field?.group || field?.category || "Details";

        if (field?.type === "label") {
            getGroup(name);
            return;
        }

        getGroup(groupTitle === "Specifications" ? "Meta" : groupTitle).rows.push({
            fieldId: getFieldId(field),
            label: name,
            value,
            type: field.type,
        });
    });

    return Array.from(groups.values()).filter((group) => group.rows.length);
};

const getImageUrl = (image) => {
    if (isFaultyImageFileName(image?.name)) {
        return "";
    }

    return getAssetImageUrl(image.name);
};

const getImageItems = (assetData) => {
    const imageList = assetData?.images?.length ? assetData.images : assetData?.categoryImages;
    const validImages = Array.isArray(imageList)
        ? imageList.map(getImageUrl).filter(Boolean)
        : [];

    if (!validImages.length) {
        return [{
            itemImageSrc: FALLBACK_IMAGE,
            thumbnailImageSrc: FALLBACK_IMAGE,
            alt: "No image available",
            title: "No image available",
        }];
    }

    return validImages.map((url, index) => ({
        itemImageSrc: url,
        thumbnailImageSrc: url,
        alt: `Asset image ${index + 1}`,
        title: `Image ${index + 1}`,
    }));
};

const fetchAssetData = async (instanceId) => {
    try {
        const response = await fetch(`${import.meta.env.VITE_API_URL}/asset/${instanceId}`);

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        return await response.json();
    } catch (error) {
        console.warn("Play asset info API load failed:", error);
    }

    return null;
};

export const hasPlaySceneMetadata = (instanceId) => {
    const sceneMatch = findSceneAssetByInstanceId(instanceId);
    const sceneFields = getSceneAssetFields(sceneMatch?.asset);
    // Business units (records with a Company Name field) open only when a company is filled in:
    // an empty unit has just its internal placement note ("XME south partner row 6") to show.
    const fieldList = normalizeFields(sceneFields);
    if (fieldList.some((field) => /^company name$/i.test(normalizeFieldName(field?.name)))) {
        const company = findFieldValue(sceneFields, ["Company Name"]);
        return isUsefulValue(company) && !/^n\/?a$/i.test(String(company).trim());
    }
    const groups = buildSpecGroups({
        instanceId,
        assetName: "",
        rawFields: {},
        apiFields: {},
        sceneFields,
    });

    return groups.some((group) => group.rows?.length);
};

export const loadPlayAssetInfo = async ({ instanceId, fallbackName = "", projectId }) => {
    if (!instanceId) {
        return null;
    }

    const sceneMatch = findSceneAssetByInstanceId(instanceId);
    const sceneAsset = sceneMatch?.asset;
    const sceneFields = getSceneAssetFields(sceneAsset);
    const hasSceneFields = normalizeFields(sceneFields).some((field) => (
        normalizeFieldName(field?.name) && isUsefulValue(field?.value)
    ));
    const assetData = await fetchAssetData(instanceId);
    const rawFields = [
        ...normalizeFields(assetData?.rawFields),
        ...normalizeFields(assetData?.extraFields),
    ];
    const apiFields = assetData?.fields || {};
    const assetInfo = findFieldValue(sceneFields, ["AssetInfo", "Asset Info"]) ||
        findFieldValue(rawFields, ["AssetInfo", "Asset Info"]);
    const assetDescription = findFieldValue(sceneFields, ["Asset Description", "AssetDescription", "Business Description"]) ||
        findFieldValue(rawFields, ["Asset Description", "AssetDescription"]);
    const assetName = findFieldValue(apiFields, ["Company Name", "AssetName", "Asset Name"]) ||
        findFieldValue(rawFields, ["Company Name", "AssetName", "Asset Name"]) ||
        findFieldValue(sceneFields, ["Company Name", "AssetName", "Asset Name"]) ||
        fallbackName ||
        "Not Defined";
    const imageItems = getImageItems(assetData);
    const specGroups = buildSpecGroups({
        keepEmptyBusinessFields: String(projectId) === "153_L1",
        instanceId,
        assetName,
        rawFields,
        apiFields,
        sceneFields,
    });

    if (!specGroups.some((group) => group.rows?.length)) {
        return null;
    }

    return {
        instanceId,
        title: assetName,
        categoryIndex: assetData?.assetObject?.categoryIndex || assetData?.categoryIndex || getSceneAssetCategoryIndex(sceneMatch),
        assetID: assetData?.assetID || assetData?.assetId || assetData?.assetObject?.assetID || getSceneAssetId(sceneMatch),
        imageUrl: imageItems[0]?.itemImageSrc,
        images: imageItems,
        hasSceneFields,
        specGroups,
        infoSections: [
            {
                title: "Asset Info",
                content: formatText(assetInfo),
            },
            {
                title: "Asset Description",
                content: formatText(assetDescription),
            },
        ],
    };
};
