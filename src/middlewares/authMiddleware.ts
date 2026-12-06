import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import prisma from "../utils/prisma.js";


export const loginMiddleware = (req: Request, res: Response, next: any) => {

    try {

        // login logic 

        next()
    } catch (error) {

    }

}

/** Rejects requests without a valid `Authorization: Bearer <token>` issued by /auth/login. */
export const requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;

    if (!token) {
        res.status(401).json({ success: false, message: "Login required" }); return;
    }

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET as string);
        (req as any).user = payload;
        next();
    } catch {
        res.status(401).json({ success: false, message: "Session expired. Please log in again." }); return;
    }
};

/**
 * Allows only a main Admin (not sub-admins or officers). All roles share JWT_SECRET,
 * so after verifying the token we confirm the id belongs to an Admin record.
 */
export const requireAdmin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;

    if (!token) {
        res.status(401).json({ success: false, message: "Admin login required" }); return;
    }

    let payload: any;
    try {
        payload = jwt.verify(token, process.env.JWT_SECRET as string);
    } catch {
        res.status(401).json({ success: false, message: "Session expired. Please log in again." }); return;
    }

    try {
        const admin = payload?.id ? await prisma.admin.findUnique({ where: { id: String(payload.id) } }) : null;
        if (!admin) {
            res.status(403).json({ success: false, message: "Only an admin can perform this action" }); return;
        }
        (req as any).admin = { id: admin.id, email: admin.email, name: admin.name };
        next();
    } catch (error) {
        console.error("requireAdmin error:", error);
        res.status(500).json({ success: false, message: "Internal Server Error" });
    }
};
