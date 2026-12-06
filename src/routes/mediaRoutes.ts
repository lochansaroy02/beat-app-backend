import express from "express";
import { uploadMedia } from "../controllers/mediaController.js";
import { requireAuth } from "../middlewares/authMiddleware.js";

const router = express.Router();

// POST /media/upload  (multipart/form-data, field "file", header Authorization: Bearer <token>)
router.post("/upload", requireAuth, uploadMedia);

export default router;
