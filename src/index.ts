import "dotenv/config";
import cors, { CorsOptions } from "cors";
import express, { Request, Response } from "express";
import ImageKit from "imagekit";
import { MEDIA_ROOT, MEDIA_ROUTE } from "./configs/media.js";
// Routes
import adminRoutes from "./routes/adminRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import imagekitRoutes from "./routes/imagekitRoutes.js";
import mediaRoutes from "./routes/mediaRoutes.js";
import photosRoutes from "./routes/photosRoutes.js";
import qrRoutes from "./routes/qrRoutes.js";
import subAdminRoutes from "./routes/subAdminRoutes.js";
import userRoutes from "./routes/userRoutes.js";

const app = express();
// Behind nginx on the VPS: trust X-Forwarded-* so req.protocol / host are correct.
app.set("trust proxy", 1);
app.use(express.json());

// ✅ Allowed Origins
const allowedOrigins = [
    "https://dutytrack.policetech.in",
    "http://localhost:3000",
    "http://dutytrack.in",
    "https://dutytrack.in",
    "https://www.dutytrack.in",
    "http://localhost:8081"
];

// ✅ CORS Options
const corsOptions: CorsOptions = {
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
            callback(null, true);
        } else {
            console.error(`❌ CORS blocked: ${origin}`);
            callback(new Error("Not allowed by CORS"), false);
        }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
    allowedHeaders: ["Content-Type", "Authorization"],
};

// ✅ Apply CORS globally (fixes path-to-regexp error)
app.use(cors(corsOptions));
app.options("*", cors(corsOptions)); // Allow preflight for all routes

// --- Routes ---
app.use("/admin", adminRoutes);
app.use("/auth", authRoutes);
app.use("/qr", qrRoutes);
app.use("/photo", photosRoutes);
app.use("/subAdmin", subAdminRoutes);
app.use("/user", userRoutes);
app.use("/imagekit", imagekitRoutes);

// --- Media server (photos stored on this VPS) ---
app.use(
    MEDIA_ROUTE,
    express.static(MEDIA_ROOT, {
        index: false,          // no directory listings
        dotfiles: "deny",
        fallthrough: false,    // missing file -> 404 instead of hitting other routes
        maxAge: "30d",         // file names are random UUIDs and never change
        immutable: true,
        setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
    })
);
app.use("/media", mediaRoutes);


// imagekit 


const imagekit = new ImageKit({
    publicKey: process.env.IMAGEKIT_PUBLIC_KEY!,
    privateKey: process.env.IMAGEKIT_PRIVATE_KEY!,
    urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT!,
});

app.get("/imagekit-auth", (req, res) => {
    const authParams = imagekit.getAuthenticationParameters();
    res.json(authParams);
});


// Health check
app.get("/", (req: Request, res: Response) => {
    res.json({ message: "hello from Vercel Serverless Function!" });
});

// The VPS runs the listener via PM2. Vercel uses the exported Express app.
if (process.env.NODE_ENV !== "production" || !process.env.VERCEL) {
    const port = process.env.PORT || 8080;
    const host = process.env.LISTEN_HOST || "0.0.0.0";
    app.listen(Number(port), host, () => {
        console.log(`Server running on ${port}`);
        console.log(`Media stored in ${MEDIA_ROOT}`);
    });
}

export default app;
