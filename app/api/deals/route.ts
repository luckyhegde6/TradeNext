import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";

export async function GET(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const dealType = searchParams.get("dealType") || "bulk_deal";
        const date = searchParams.get("date"); // exact day match (backward compat)
        const fromDate = searchParams.get("fromDate"); // gte
        const toDate = searchParams.get("toDate"); // lte

        // Exact single day match (for admin history)
        let range: { gte: Date; lt?: Date; lte?: Date } | null = null;
        if (date && !fromDate) {
            const selectedDate = new Date(date);
            const nextDate = new Date(selectedDate);
            nextDate.setDate(nextDate.getDate() + 1);
            range = { gte: selectedDate, lt: nextDate };
        }
        // Range query (gte, optionally lte)
        else if (fromDate) {
            range = toDate
                ? { gte: new Date(fromDate), lte: new Date(toDate) }
                : { gte: new Date(fromDate) };
        }

        let data: unknown[] = [];
        let totalCount = 0;

        if (dealType === "block_deal") {
            let query = prisma.orm.public.BlockDeal;
            if (range) {
                const { gte, lt, lte } = range;
                query = query.where((d) => d.date.gte(gte));
                if (lt) query = query.where((d) => d.date.lt(lt));
                if (lte) query = query.where((d) => d.date.lte(lte));
            }
            data = await query.orderBy((d) => d.date.desc()).limit(1000).all();
            totalCount = (await query.aggregate((a) => ({ n: a.count() }))).n;
        } else if (dealType === "bulk_deal") {
            let query = prisma.orm.public.BulkDeal;
            if (range) {
                const { gte, lt, lte } = range;
                query = query.where((d) => d.date.gte(gte));
                if (lt) query = query.where((d) => d.date.lt(lt));
                if (lte) query = query.where((d) => d.date.lte(lte));
            }
            data = await query.orderBy((d) => d.date.desc()).limit(1000).all();
            totalCount = (await query.aggregate((a) => ({ n: a.count() }))).n;
        } else if (dealType === "short_selling") {
            let query = prisma.orm.public.ShortSelling;
            if (range) {
                const { gte, lt, lte } = range;
                query = query.where((d) => d.date.gte(gte));
                if (lt) query = query.where((d) => d.date.lt(lt));
                if (lte) query = query.where((d) => d.date.lte(lte));
            }
            data = await query.orderBy((d) => d.date.desc()).limit(1000).all();
            totalCount = (await query.aggregate((a) => ({ n: a.count() }))).n;
        }

        // Get available dates
        let dates: string[] = [];
        if (dealType === "block_deal") {
            const result = await prisma.orm.public.BlockDeal
                .select("date")
                .orderBy((d) => d.date.desc())
                .distinctOn("date")
                .limit(100)
                .all();
            dates = result.map(r => r.date.toISOString().split("T")[0]);
        } else if (dealType === "bulk_deal") {
            const result = await prisma.orm.public.BulkDeal
                .select("date")
                .orderBy((d) => d.date.desc())
                .distinctOn("date")
                .limit(100)
                .all();
            dates = result.map(r => r.date.toISOString().split("T")[0]);
        } else if (dealType === "short_selling") {
            const result = await prisma.orm.public.ShortSelling
                .select("date")
                .orderBy((d) => d.date.desc())
                .distinctOn("date")
                .limit(100)
                .all();
            dates = result.map(r => r.date.toISOString().split("T")[0]);
        }

        return NextResponse.json({ 
            data, 
            totalCount, 
            availableDates: dates 
        });
    } catch (err) {
        console.error("Get deals error:", err);
        return NextResponse.json({ error: "Failed to fetch deals" }, { status: 500 });
    }
}
