import path from "path";

/** Absolute folder on the VPS where uploaded photos are stored. */
export const MEDIA_ROOT = path.resolve(process.env.MEDIA_ROOT || path.join(process.cwd(), "uploads"));

/** URL prefix for photos, e.g. https://media.dutytrack.in/media/files/2026/12/06/x.jpg */
export const MEDIA_ROUTE = "/media/files";

/**
 * Public base URL of this server, used to build absolute photo URLs that the website and
 * app can load. If unset, it is derived from the incoming request (needs correct proxy headers).
 */
export const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");

export const MAX_UPLOAD_BYTES = Number(process.env.MEDIA_MAX_BYTES) || 10 * 1024 * 1024; // 10 MB

// Ubuntu/Debian package installs "convert" on ImageMagick 6. Use "magick" for version 7.
export const IMAGE_MAGICK_BIN = process.env.MEDIA_IMAGE_MAGICK_BIN || "convert";
