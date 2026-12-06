import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";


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
