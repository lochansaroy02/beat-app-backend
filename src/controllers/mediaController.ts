import crypto from "crypto";
import { Request, Response } from "express";
import fs from "fs";
import multer from "multer";
import path from "path";
import { ALLOWED_MIME_TYPES, MAX_UPLOAD_BYTES, MEDIA_ROOT, MEDIA_ROUTE, PUBLIC_BASE_URL } from "../configs/media.js";

fs.mkdirSync(MEDIA_ROOT, { recursive: true });

// Files are stored as <MEDIA_ROOT>/YYYY/MM/DD/<random-uuid>.<ext>
const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        const now = new Date();
        const dir = path.join(
            MEDIA_ROOT,
            String(now.getFullYear()),
            String(now.getMonth() + 1).padStart(2, "0"),
            String(now.getDate()).padStart(2, "0")
        );
        fs.mkdir(dir, { recursive: true }, (err) => cb(err, dir));
    },
    filename: (_req, file, cb) => {
        cb(null, `${crypto.randomUUID()}${ALLOWED_MIME_TYPES[file.mimetype]}`);
    },
});

export const uploadSingle = multer({
    storage,
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => {
        if (ALLOWED_MIME_TYPES[file.mimetype]) cb(null, true);
        else cb(new Error("Only JPEG, PNG or WebP images are allowed"));
    },
}).single("file");

// The client-supplied mimetype can't be trusted, so check the file's actual first bytes.
const hasImageSignature = (filePath: string): boolean => {
    const fd = fs.openSync(filePath, "r");
    try {
        const buf = Buffer.alloc(12);
        fs.readSync(fd, buf, 0, 12, 0);
        const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
        const isPng = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        const isWebp = buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
        return isJpeg || isPng || isWebp;
    } finally {
        fs.closeSync(fd);
    }
};

// Without PUBLIC_BASE_URL, build the URL from the request. nginx often doesn't forward
// X-Forwarded-Proto, which made every URL "http://". Real domains always get https.
const derivedBaseUrl = (req: Request): string => {
    const host = req.get("x-forwarded-host") || req.get("host") || "";
    const isLocal = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(host);
    return `${isLocal ? req.protocol : "https"}://${host}`;
};

export const uploadMedia = (req: Request, res: Response): void => {
    uploadSingle(req, res, (err: any) => {
        if (err) {
            const tooLarge = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
            res.status(tooLarge ? 413 : 400).json({
                success: false,
                message: tooLarge ? `File too large (max ${Math.round(MAX_UPLOAD_BYTES / 1048576)} MB)` : err.message,
            }); return;
        }

        const file = req.file;
        if (!file) {
            res.status(400).json({ success: false, message: "No file uploaded (field name must be 'file')" }); return;
        }

        try {
            if (!hasImageSignature(file.path)) {
                fs.unlink(file.path, () => {});
                res.status(400).json({ success: false, message: "File is not a valid image" }); return;
            }

            const relative = path.relative(MEDIA_ROOT, file.path).split(path.sep).join("/");
            const base = PUBLIC_BASE_URL || derivedBaseUrl(req);

            res.status(201).json({
                success: true,
                url: `${base}${MEDIA_ROUTE}/${relative}`,
                path: relative,
                size: file.size,
            }); return;
        } catch (e: any) {
            console.error("Media upload error:", e);
            fs.unlink(file.path, () => {});
            res.status(500).json({ success: false, message: "Failed to store file" }); return;
        }
    });
};
