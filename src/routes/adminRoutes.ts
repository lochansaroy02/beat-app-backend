import express from "express";
import { createAdmin, createUsers, deleteUser, getUsers, login, setUserPassword } from "../controllers/adminController.js";
import { requireAdmin } from "../middlewares/authMiddleware.js";
import { getDashboard } from "../controllers/dashboardController.js";
import { updatePoliceStaion, updateUser } from "../controllers/userController.js";

const router = express.Router();



router.post("/create", createAdmin)
router.post("/create-users/:adminId", createUsers)
router.post("/login", login)
router.get("/get-users/:adminId", getUsers)
router.put("/update-user/:id", updateUser)
router.put("/update-policeStation/:id", updatePoliceStaion)
router.delete("/delete-user/:id", requireAdmin, deleteUser)
router.get("/dashboard", requireAdmin, getDashboard)
router.put("/users/:id/password", requireAdmin, setUserPassword)




export default router