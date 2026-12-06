import bcrypt from 'bcrypt';
import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import prisma from '../utils/prisma.js';




export const createAdmin = async (req: Request, res: Response) => {
    try {
        const { name, email, password } = req.body
        const isExixting = await prisma.admin.findFirst({
            where: {
                email
            }
        })
        if (isExixting) {
            return res.status(501).json({
                success: false,
                error: "Distict is already created "
            });
        }


        const hashedPassword = await bcrypt.hash(password, 10)

        const districtData = await prisma.admin.create({
            data: {
                name, email, password: hashedPassword
            }
        })
        return res.status(201).json({
            success: true,
            message: "admin data",
            data: districtData
        });

    } catch (error: any) {
        res.status(500).json({
            success: false,
            message: "Internal Server Error",
            error: error.message
        });
    }



}


export const login = async (req: Request, res: Response) => {
    const { email, password } = req.body
    try {

        if (!email || !password) {
            return res.status(400).json({ message: 'Email and password are required.' });
        }

        const user = await prisma.admin.findFirst({
            where: {
                email
            }
        });
        if (!user) {
            return res.status(401).json({ message: 'Invalid credentials.' });
        }

        const isMatched = await bcrypt.compare(password, user.password)
        if (!isMatched) {
            return res.status(401).json({ message: 'Invalid Password' });

        }
        const tokenPayload = {
            id: user.id,
            name: user.name,
            email: user.email

        };





        const token = jwt.sign(
            tokenPayload,
            process.env.JWT_SECRET as string,
            { expiresIn: "7d" }
        );
        return res.status(201).json({
            success: true,
            tokenPayload,
            message: "Login successful",
            token,

        });
    } catch (error) {
        res.status(500).json({ message: 'Internal Server Error', error: error })
    }

}
export const getUsers = async (req: Request, res: Response) => {
    const { adminId } = req.params;

    console.log("Searching for users with adminId:", adminId);

    try {
        // Test: Count all users regardless of adminId to verify DB connection
        const totalCount = await prisma.user.count();

        const users = await prisma.user.findMany({
            where: {
                adminId: adminId, // Ensure this matches your schema field name
            },
        });


        return res.status(200).json({
            success: true,
            totalInDb: totalCount,
            countFound: users.length,
            data: users
        });

    } catch (error) {
        console.error("Prisma Error:", error);
        res.status(500).json({ message: 'Internal Server Error', error });
    }
}




/**
 * DELETE /admin/delete-user/:id   (requireAdmin)
 * Deletes an officer's account but KEEPS their scan history: scans are unlinked from the
 * user and stamped with the officer's PNO and name so records stay identifiable.
 */
export const deleteUser = async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    const admin = (req as any).admin as { id: string } | undefined;

    try {
        if (!id) {
            res.status(400).json({ success: false, message: "No user selected" }); return;
        }

        const user = await prisma.user.findUnique({ where: { id } });
        if (!user) {
            res.status(404).json({ success: false, message: "User not found" }); return;
        }
        if (!admin || user.adminId !== admin.id) {
            res.status(403).json({ success: false, message: "You can only delete users you manage" }); return;
        }

        const stamp = `${user.pnoNo}${user.name ? ` (${user.name})` : ""} [deleted]`;

        const keptScans = await prisma.$transaction(async (tx) => {
            const unlinked = await tx.qR.updateMany({
                where: { userId: id },
                data: { userId: null, scannedBy: stamp },
            });
            await tx.user.delete({ where: { id } });
            return unlinked.count;
        });

        console.log(`Admin ${admin.id} deleted user ${user.pnoNo} (${id}); kept ${keptScans} scans`);

        res.status(200).json({
            success: true,
            message: `User ${user.pnoNo} deleted successfully`,
            keptScans,
        });
    } catch (error) {
        console.error("Delete user error:", error);
        res.status(500).json({ success: false, message: "Internal Server Error" });
    }
};

const MIN_PASSWORD_LENGTH = 6;

/**
 * PUT /admin/users/:id/password   (requireAdmin)
 * Body: { newPassword }. Lets the main admin set a new password for one of their officers.
 */
export const setUserPassword = async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    const { newPassword } = req.body ?? {};
    const admin = (req as any).admin as { id: string } | undefined;

    try {
        if (typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH) {
            res.status(400).json({ success: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }); return;
        }
        if (newPassword.length > 128) {
            res.status(400).json({ success: false, message: "Password is too long" }); return;
        }

        const user = await prisma.user.findUnique({ where: { id }, select: { id: true, pnoNo: true, adminId: true } });
        if (!user) {
            res.status(404).json({ success: false, message: "User not found" }); return;
        }
        if (!admin || user.adminId !== admin.id) {
            res.status(403).json({ success: false, message: "You can only change passwords of users you manage" }); return;
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await prisma.user.update({ where: { id }, data: { password: hashed } });

        console.log(`Admin ${admin.id} changed password of user ${user.pnoNo}`);
        res.status(200).json({ success: true, message: `Password updated for PNO ${user.pnoNo}` });
    } catch (error) {
        console.error("Set user password error:", error);
        res.status(500).json({ success: false, message: "Internal Server Error" });
    }
};

export const createUsers = async (req: Request, res: Response) => {
    const { adminId } = req.params;
    let usersData = req.body;
    // Frontend sends [user] or [user1, user2...]
    // If it's a single object, wrap it in an array so the rest of the code works
    if (usersData && typeof usersData === 'object' && !Array.isArray(usersData)) {
        usersData = [usersData];
    }

    try {
        // 1. Validation
        if (!adminId) {
            return res.status(400).json({ message: 'Admin ID is required' });
        }

        if (!Array.isArray(usersData) || usersData.length === 0) {
            return res.status(400).json({ message: 'Invalid data format. Expected an array of users.' });
        }

        const createdUsers = [];
        const errors = [];

        // 2. Process each user in the array
        for (const user of usersData) {
            const { name, pnoNo, password, co, policeStation } = user;

            try {
                // Basic check for required fields per user
                if (!name || !pnoNo || !password) {
                    errors.push({ pnoNo: pnoNo || "Unknown", message: "Missing required fields" });
                    continue;
                }

                // Check for duplicate PNo No
                const existing = await prisma.user.findUnique({ where: { pnoNo } });
                if (existing) {
                    errors.push({ pnoNo, message: "User already exists" });
                    continue;
                }

                // Hash password
                const hashedPassword = await bcrypt.hash(password, 10);

                // Create user
                const newUser = await prisma.user.create({
                    data: {
                        name,
                        pnoNo,
                        password: hashedPassword,
                        co,
                        policeStation,
                        adminId: adminId
                        // If you have a relation to the admin who created them:
                        // creator: { connect: { id: adminId } } 
                    }
                });

                createdUsers.push(newUser);
            } catch (err: any) {
                errors.push({ pnoNo: user.pnoNo, message: err.message });
            }
        }

        // 3. Construct the Response based on results

        // Scenario A: Everything failed
        if (createdUsers.length === 0) {
            return res.status(400).json({
                message: "No users were created",
                errors: errors
            });
        }

        // Scenario B: Partial Success (Important for your frontend's 207 check)
        if (errors.length > 0) {
            return res.status(207).json({
                message: "Bulk creation partially successful",
                data: createdUsers,
                errors: errors
            });
        }

        // Scenario C: Total Success
        return res.status(201).json({
            message: usersData.length > 1 ? "All users created successfully" : "User created successfully",
            data: createdUsers
        });

    } catch (error: any) {
        console.error("Controller Error:", error);
        return res.status(500).json({ message: 'Internal Server Error', error: error.message });
    }
};
