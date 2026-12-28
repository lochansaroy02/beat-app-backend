import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Request, Response } from "express";
import multer from "multer";
import { IMAGE_MAGICK_BINS, MAX_UPLOAD_BYTES, MEDIA_BASE_URL, MEDIA_ROOT, MEDIA_ROUTE } from "../configs/media.js";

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

class ImageMagickError extends Error {
    constructor(
        readonly command: string,
        readonly code: number | string | null | undefined,
        readonly signal: NodeJS.Signals | null | undefined,
        readonly details: string,
    ) {
        super("ImageMagick could not convert the photo");
    }
}

class EncoderUnavailableError extends Error {
    constructor(readonly attempts: ImageMagickError[]) {
        super("No ImageMagick executable could be started");
    }
}

const runImageMagick = (command: string, data: Buffer, format: string): Promise<Buffer> =>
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
            command,
            args,
            { encoding: "buffer", maxBuffer: MAX_OUTPUT_BYTES, timeout: 20_000, killSignal: "SIGKILL" },
            (error, output, stderr) => {
                if (error) {
                    const details = stderr.toString("utf8", 0, 2000).replace(/[\x00-\x1f\x7f]/g, " ").trim();
                    reject(new ImageMagickError(command, error.code, error.signal, details));
                } else if (imageFormat(output) !== "jpeg") {
                    reject(new ImageMagickError(command, "INVALID_OUTPUT", null, "Expected a JPEG on stdout"));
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

const unavailableExecutable = (error: unknown): error is ImageMagickError =>
    error instanceof ImageMagickError && ["ENOENT", "EACCES", "EPERM"].some((code) => code === error.code);

const compressPhoto = async (data: Buffer, format: string): Promise<Buffer> => {
    const attempts: ImageMagickError[] = [];
    for (const command of IMAGE_MAGICK_BINS) {
        try {
            const photo = await runImageMagick(command, data, format);
            if (attempts.length) {
                console.warn("Media encoder fallback", { command, skipped: attempts.map(({ command, code }) => ({ command, code })) });
            }
            return photo;
        } catch (error) {
            if (!unavailableExecutable(error)) throw error;
            attempts.push(error);
        }
    }
    throw new EncoderUnavailableError(attempts);
};

const sendMediaFailure = (res: Response, status: number, code: string, message: string, error: unknown): void => {
    const requestId = randomUUID();
    console.error("Media upload failed", { code, requestId, error });
    if (!res.destroyed) {
        res.status(status).json({ success: false, code, requestId, message: `${message} (Ref: ${requestId})` });
    }
};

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

// Derive a URL for local deployments that leave MEDIA_BASE_URL unset.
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
        let stage: "upload" | "compression" | "storage" = "upload";
        try {
            if (res.destroyed) return;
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

            stage = "compression";
            const photo = await compressPhoto(file.buffer, format);
            if (res.destroyed) return;
            stage = "storage";
            const relative = await storePhoto(photo);
            const base = MEDIA_BASE_URL || derivedBaseUrl(req);

            res.status(201).json({
                success: true,
                url: `${base}${MEDIA_ROUTE}/${relative}`,
                path: relative,
                size: photo.length,
            });
        } catch (error) {
            if (stage === "storage") {
                sendMediaFailure(res, 500, "MEDIA_STORAGE_ERROR", "The media server could not save the photo.", error);
            } else if (error instanceof EncoderUnavailableError || (
                error instanceof ImageMagickError && /security policy|no (decode|encode) delegate|unrecognized option/i.test(error.details)
            )) {
                sendMediaFailure(res, 503, "MEDIA_ENCODER_UNAVAILABLE", "Photo compression is unavailable on the media server.", error);
            } else if (error instanceof ImageMagickError && error.code === 1) {
                sendMediaFailure(res, 422, "MEDIA_INVALID_IMAGE", "The media server could not read this photo. Retake it and try again.", error);
            } else {
                sendMediaFailure(res, 500, "MEDIA_PROCESSING_ERROR", "The media server could not process the photo.", error);
            }
        } finally {
            activeUploads--;
        }
    });
};
