import path from "path";

/** Absolute folder on the VPS where uploaded photos are stored. */
export const MEDIA_ROOT = path.resolve(process.env.MEDIA_ROOT || path.join(process.cwd(), "uploads"));

/** URL prefix for photos, e.g. https://media.dutytrack.in/media/files/2026/12/06/x.jpg */
export const MEDIA_ROUTE = "/media/files";

/**
 * Public origin used in photo URLs, which can differ from the main API origin.
 * PUBLIC_BASE_URL supports earlier deployments.
 */
export const MEDIA_BASE_URL = (process.env.MEDIA_BASE_URL || process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");

export const MAX_UPLOAD_BYTES = Number(process.env.MEDIA_MAX_BYTES) || 10 * 1024 * 1024; // 10 MB

// Custom executable first, then the standard ImageMagick 7 and 6 commands.
export const IMAGE_MAGICK_BINS = [...new Set([
    process.env.MEDIA_IMAGE_MAGICK_BIN?.trim(),
    "magick",
    "convert",
].filter((bin): bin is string => Boolean(bin)))];
