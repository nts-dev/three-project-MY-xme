// Shared download queue for map images: limited concurrency, nearest (lowest priority value)
// first, abortable. Resolves to an ImageBitmap.

export function createImageQueue({ concurrency = 12 } = {}) {
    const queue = [];
    let active = 0;

    const pump = () => {
        while (active < concurrency && queue.length) {
            let best = 0;
            for (let i = 1; i < queue.length; i++) if (queue[i].priority() < queue[best].priority()) best = i;
            const job = queue.splice(best, 1)[0];
            if (job.signal?.aborted) {
                job.reject(new DOMException("Aborted", "AbortError"));
                continue;
            }
            active++;
            fetch(job.url, { signal: job.signal, mode: "cors" })
                .then((response) => {
                    if (!response.ok) throw new Error(`${job.url}: HTTP ${response.status}`);
                    return response.blob();
                })
                // crop: only part of the image (a coarser map tile enlarged for a finer one).
                .then((blob) => (job.crop
                    ? createImageBitmap(blob, job.crop.x, job.crop.y, job.crop.size, job.crop.size, job.bitmapOptions)
                    : createImageBitmap(blob, job.bitmapOptions)))
                .then(job.resolve, job.reject)
                .finally(() => {
                    active--;
                    pump();
                });
        }
    };

    // New jobs start in a task of their own, not inside the caller (the terrain update queues many
    // at once, and each fetch() call costs about a millisecond in Firefox).
    let pumpScheduled = false;
    const schedulePump = () => {
        if (pumpScheduled) return;
        pumpScheduled = true;
        setTimeout(() => {
            pumpScheduled = false;
            pump();
        }, 0);
    };

    return {
        /**
         * priority: () => number, read when the job is picked (so it can change while queued).
         * crop: { x, y, size } in pixels: the bitmap is only that square of the image.
         */
        load(url, { signal, priority = () => 0, bitmapOptions, crop } = {}) {
            return new Promise((resolve, reject) => {
                queue.push({ url, signal, priority, bitmapOptions, crop, resolve, reject });
                schedulePump();
            });
        },
        /** Drops queued (not yet started) jobs whose signal was aborted. */
        prune() {
            for (let i = queue.length - 1; i >= 0; i--) {
                if (queue[i].signal?.aborted) queue.splice(i, 1)[0].reject(new DOMException("Aborted", "AbortError"));
            }
        },
    };
}

const closeAll = (results) => results.forEach((result) => result.status === "fulfilled" && result.value?.close());

/**
 * Loads a map tile source { url, crop?, overlays? } (imageryProviders tileSource) as one 256 px
 * ImageBitmap: the base image with its overlays (partly transparent drone photos) drawn over it.
 */
export async function loadTileSource(queue, { url, crop, overlays }, options) {
    if (!overlays?.length) return queue.load(url, { ...options, crop });
    const results = await Promise.allSettled([
        queue.load(url, { ...options, crop }),
        ...overlays.map((overlay) => queue.load(overlay.url, { ...options, crop: overlay.crop })),
    ]);
    const aborted = results.find((result) => result.status === "rejected" && result.reason?.name === "AbortError");
    if (aborted || options?.signal?.aborted) {
        closeAll(results);
        throw new DOMException("Aborted", "AbortError");
    }
    if (results.every((result) => result.status === "rejected")) throw results[0].reason;
    const canvas = typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(256, 256)
        : Object.assign(document.createElement("canvas"), { width: 256, height: 256 });
    const context = canvas.getContext("2d");
    for (const result of results) {
        if (result.status === "fulfilled") context.drawImage(result.value, 0, 0, 256, 256);
    }
    closeAll(results);
    return createImageBitmap(canvas);
}

let scratchCanvas = null;

/** Draws a bitmap and returns its RGBA pixels. */
export function readPixels(bitmap) {
    const { width, height } = bitmap;
    if (!scratchCanvas || scratchCanvas.width !== width || scratchCanvas.height !== height) {
        scratchCanvas = typeof OffscreenCanvas !== "undefined"
            ? new OffscreenCanvas(width, height)
            : Object.assign(document.createElement("canvas"), { width, height });
    }
    const context = scratchCanvas.getContext("2d", { willReadFrequently: true });
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, width, height).data;
}
