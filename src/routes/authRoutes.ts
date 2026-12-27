import express from "express";
import { changePassword, login, refreshToken, signUp } from "../controllers/authController.js";
import { requireAuth } from "../middlewares/authMiddleware.js";

const router = express.Router();



router.post("/signup/:adminId", signUp)
router.post("/login", login)
router.post("/change-password", changePassword)
router.post("/refresh", requireAuth, refreshToken)




export default router