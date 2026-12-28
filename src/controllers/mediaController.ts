import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Request, Response } from "express";
import multer from "multer";
import { IMAGE_MAGICK_BIN, MAX_UPLOAD_BYTES, MEDIA_ROOT, MEDIA_ROUTE, PUBLIC_BASE_URL } from "../configs/media.js";

mkdirSync(MEDIA_ROOT, { recursive: true });

const uploadSingle = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 2 },
}).single("file");

const MAX_ACTIVE_UPLOADS = 3;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let activeUploads = 0;

const imageFormat = (data: Buffer): string | undefined => {
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpeg";
    if (data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return "png";
    if (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") return "webp";
};

class InvalidImageError extends Error {}

const compressPhoto = (data: Buffer, format: string): Promise<Buffer> =>
    new Promise((resolve, reject) => {
        // Use a fixed decoder and frame, with no filenames or options from the request.
        // Disable disk-backed pixel caches so decoding cannot fill the VPS disk.
        const args = [
            "-limit", "thread", "1",
            "-limit", "memory", "192MiB",
            "-limit", "map", "0",
            "-limit", "disk", "0",
            "-limit", "width", "12000",
            "-limit", "height", "12000",
            "-regard-warnings",
            `${format}:-[0]`,
            "-auto-orient",
            "-resize", "1280x1280>",
            "-colorspace", "sRGB",
            "-background", "white", "-alpha", "remove", "-alpha", "off",
            "-strip",
            "-quality", "75",
            "jpeg:-",
        ];
        const child = execFile(
            IMAGE_MAGICK_BIN,
            args,
            { encoding: "buffer", maxBuffer: MAX_OUTPUT_BYTES, timeout: 20_000, killSignal: "SIGKILL" },
            (error, output) => {
                if (error) {
                    reject(error.code === 1 ? new InvalidImageError() : error);
                } else if (imageFormat(output) !== "jpeg") {
                    reject(new Error("ImageMagick did not return a JPEG"));
                } else {
                    resolve(output);
                }
            },
        );
        // A failed decoder can close stdin before the upload buffer is fully written.
        // execFile reports the decoder's failure separately.
        child.stdin?.on("error", () => {});
        child.stdin?.end(data);
    });

const storePhoto = async (photo: Buffer): Promise<string> => {
    const dateFolder = new Date().toISOString().slice(0, 10).replace(/-/g, "/");
    const dir = path.join(MEDIA_ROOT, dateFolder);
    const id = randomUUID();
    const temporary = path.join(dir, `.${id}.tmp`);
    const filename = `${id}.jpg`;

    await mkdir(dir, { recursive: true });
    try {
        await writeFile(temporary, photo, { flag: "wx", mode: 0o640 });
        await rename(temporary, path.join(dir, filename));
    } catch (error) {
        await rm(temporary, { force: true }).catch((cleanupError) => {
            console.error("Could not remove a temporary photo:", cleanupError);
        });
        throw error;
    }

    return `${dateFolder}/${filename}`;
};

// Production uses PUBLIC_BASE_URL. Derive the URL for local or existing deployments.
const derivedBaseUrl = (req: Request): string => {
    const host = req.get("x-forwarded-host") || req.get("host") || "";
    const isLocal = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(host);
    return `${isLocal ? req.protocol : "https"}://${host}`;
};

export const uploadMedia = (req: Request, res: Response): void => {
    if (activeUploads >= MAX_ACTIVE_UPLOADS) {
        res.setHeader("Retry-After", "2");
        res.status(503).json({ success: false, message: "Media server is busy. Please try again." });
        return;
    }

    activeUploads++;
    uploadSingle(req, res, async (error?: unknown) => {
        try {
            if (error) {
                const tooLarge = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
                res.status(tooLarge ? 413 : 400).json({
                    success: false,
                    message: tooLarge ? `File too large (max ${MAX_UPLOAD_BYTES} bytes)` : "Invalid photo upload",
                });
                return;
            }

            const file = req.file;
            if (!file) {
                res.status(400).json({ success: false, message: "No file uploaded (field name must be 'file')" });
                return;
            }

            const format = imageFormat(file.buffer);
            if (!format) {
                res.status(415).json({ success: false, message: "Only JPEG, PNG or WebP images are allowed" });
                return;
            }

            const photo = await compressPhoto(file.buffer, format);
            if (res.destroyed) return;
            const relative = await storePhoto(photo);
            const base = PUBLIC_BASE_URL || derivedBaseUrl(req);

            res.status(201).json({
                success: true,
                url: `${base}${MEDIA_ROUTE}/${relative}`,
                path: relative,
                size: photo.length,
            });
        } catch (error) {
            if (error instanceof InvalidImageError) {
                res.status(422).json({ success: false, message: "Could not decode the photo or it exceeds image processing limits" });
                return;
            }
            console.error("Media upload error:", error);
            res.status(500).json({ success: false, message: "Failed to process or store the photo" });
        } finally {
            activeUploads--;
        }
    });
};
