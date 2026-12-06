import { Request, Response } from "express";
import prisma from "../utils/prisma.js";

// All day/hour buckets are computed in Indian Standard Time (UTC+05:30, no DST).
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const RANGES = { today: 1, "7d": 7, "30d": 30, "90d": 90 } as const;
type RangeKey = keyof typeof RANGES;

const toIST = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS);
/** UTC instant of 00:00 IST on the IST day containing `d`. */
const istDayStart = (d: Date) => {
    const shifted = toIST(d);
    shifted.setUTCHours(0, 0, 0, 0);
    return new Date(shifted.getTime() - IST_OFFSET_MS);
};
const istDayKey = (d: Date) => toIST(d).toISOString().slice(0, 10); // YYYY-MM-DD
const istHour = (d: Date) => toIST(d).getUTCHours();

const MAX_STATION_BARS = 8;

/**
 * GET /admin/dashboard?range=today|7d|30d|90d&station=<name>   (requireAdmin)
 * Scan = a QR row with scannedBy set, belonging to one of this admin's officers.
 */
export const getDashboard = async (req: Request, res: Response): Promise<void> => {
    try {
        const admin = (req as any).admin as { id: string };
        const rangeParam = String(req.query.range || "7d");
        const range: RangeKey = rangeParam in RANGES ? (rangeParam as RangeKey) : "7d";
        const stationParam = typeof req.query.station === "string" ? req.query.station.trim() : "";
        const station = stationParam || null;

        const days = RANGES[range];
        const now = new Date();
        const start = new Date(istDayStart(now).getTime() - (days - 1) * DAY_MS);
        // Previous period = the same span shifted back by `days`, so a partial "today"
        // is compared with the same hours of yesterday, not all of yesterday.
        const prevStart = new Date(start.getTime() - days * DAY_MS);
        const prevEnd = new Date(now.getTime() - days * DAY_MS);

        const allUsers = await prisma.user.findMany({
            where: { adminId: admin.id },
            select: { id: true, name: true, pnoNo: true, policeStation: true },
        });
        const officers = station ? allUsers.filter((u) => u.policeStation === station) : allUsers;
        const userById = new Map(allUsers.map((u) => [u.id, u]));

        const scanWhere = {
            scannedBy: { not: null },
            userId: { in: allUsers.map((u) => u.id) },
            ...(station ? { policeStation: station } : {}),
        };

        const [scans, prevCount, dutyPointGroups, qrStations] = await Promise.all([
            prisma.qR.findMany({
                where: { ...scanWhere, createdAt: { gte: start } },
                select: {
                    id: true,
                    createdAt: true,
                    userId: true,
                    policeStation: true,
                    dutyPoint: true,
                    lattitude: true,
                    longitude: true,
                    photoId: true,
                    photo: { select: { url: true } },
                },
                orderBy: { createdAt: "desc" },
            }),
            prisma.qR.count({ where: { ...scanWhere, createdAt: { gte: prevStart, lt: prevEnd } } }),
            prisma.qR.groupBy({
                by: ["lattitude", "longitude"],
                where: station ? { policeStation: station } : {},
            }),
            prisma.qR.groupBy({ by: ["policeStation"] }),
        ]);

        // --- Headline figures ---
        const totalScans = scans.length;
        const withPhoto = scans.filter((s) => s.photoId).length;
        const activeOfficerIds = new Set(scans.map((s) => s.userId).filter(Boolean) as string[]);
        const pointsCovered = new Set(scans.map((s) => `${s.lattitude}|${s.longitude}`)).size;

        // --- Trend: hourly for today, daily otherwise ---
        let trend: { key: string; label: string; count: number }[];
        if (range === "today") {
            const currentHour = istHour(now);
            const counts = new Array(currentHour + 1).fill(0);
            scans.forEach((s) => { counts[istHour(s.createdAt)]++; });
            trend = counts.map((count, h) => ({ key: String(h), label: `${String(h).padStart(2, "0")}:00`, count }));
        } else {
            const counts = new Map<string, number>();
            for (let i = 0; i < days; i++) counts.set(istDayKey(new Date(start.getTime() + i * DAY_MS)), 0);
            scans.forEach((s) => {
                const k = istDayKey(s.createdAt);
                if (counts.has(k)) counts.set(k, (counts.get(k) || 0) + 1);
            });
            trend = [...counts.entries()].map(([key, count]) => ({ key, label: key, count }));
        }

        // --- By police station (top N, rest folded into "Other") ---
        const stationCounts = new Map<string, number>();
        scans.forEach((s) => {
            const k = s.policeStation || "Unknown";
            stationCounts.set(k, (stationCounts.get(k) || 0) + 1);
        });
        const sortedStations = [...stationCounts.entries()].sort((a, b) => b[1] - a[1]);
        const byStation = sortedStations.slice(0, MAX_STATION_BARS).map(([name, count]) => ({ name, count }));
        const otherCount = sortedStations.slice(MAX_STATION_BARS).reduce((sum, [, c]) => sum + c, 0);
        if (otherCount > 0) byStation.push({ name: "Other", count: otherCount });

        // --- Officer leaderboard ---
        const perOfficer = new Map<string, { count: number; last: Date }>();
        scans.forEach((s) => {
            if (!s.userId) return;
            const cur = perOfficer.get(s.userId);
            if (!cur) perOfficer.set(s.userId, { count: 1, last: s.createdAt });
            else { cur.count++; if (s.createdAt > cur.last) cur.last = s.createdAt; }
        });
        const topOfficers = [...perOfficer.entries()]
            .map(([id, v]) => ({ id, ...pick(userById.get(id)), scans: v.count, lastScan: v.last }))
            .sort((a, b) => b.scans - a.scans)
            .slice(0, 10);

        // --- Officers with no scans in range (with their last-ever scan) ---
        const inactive = officers.filter((o) => !activeOfficerIds.has(o.id));
        const lastEver = inactive.length
            ? await prisma.qR.groupBy({
                by: ["userId"],
                where: { userId: { in: inactive.map((o) => o.id) }, scannedBy: { not: null } },
                _max: { createdAt: true },
            })
            : [];
        const lastEverById = new Map(lastEver.map((g) => [g.userId, g._max.createdAt]));
        const inactiveOfficers = inactive
            .map((o) => ({ ...pick(o), id: o.id, lastScan: lastEverById.get(o.id) ?? null }))
            .sort((a, b) => (a.lastScan ? a.lastScan.getTime() : 0) - (b.lastScan ? b.lastScan.getTime() : 0));

        // --- Recent activity ---
        const recent = scans.slice(0, 8).map((s) => ({
            id: s.id,
            at: s.createdAt,
            dutyPoint: s.dutyPoint,
            policeStation: s.policeStation,
            photoUrl: s.photo?.url ?? null,
            officer: s.userId ? pick(userById.get(s.userId)) : null,
        }));

        const stations = [...new Set([
            ...qrStations.map((g) => g.policeStation),
            ...allUsers.map((u) => u.policeStation),
        ].filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b));

        res.status(200).json({
            success: true,
            range,
            station,
            from: start,
            to: now,
            totals: {
                scans: totalScans,
                previousScans: prevCount,
                officers: officers.length,
                activeOfficers: officers.filter((o) => activeOfficerIds.has(o.id)).length,
                dutyPoints: dutyPointGroups.length,
                dutyPointsCovered: pointsCovered,
                withPhoto,
            },
            trend,
            byStation,
            topOfficers,
            inactiveOfficers,
            recent,
            stations,
        });
    } catch (error) {
        console.error("Dashboard error:", error);
        res.status(500).json({ success: false, message: "Failed to load dashboard" });
    }
};

function pick(u?: { name: string | null; pnoNo: string; policeStation: string | null }) {
    return { name: u?.name ?? null, pnoNo: u?.pnoNo ?? "—", policeStation: u?.policeStation ?? null };
}
