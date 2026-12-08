import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auth } from '@/lib/auth';
import symbolsData from "@/lib/constants/symbols.json";
import { invalidatePortfolioCache } from '@/lib/services/portfolioService';
import { createAuditLog } from '@/lib/audit';

export async function POST(req: Request) {
    try {
        const session = await auth();
        if (!session?.user?.id) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const body = await req.json();
        const { portfolioId, ticker, side, quantity, price, tradeDate, fees, notes } = body;

        // Validate ticker against constants
        const isValid = (symbolsData as { symbol: string }[]).some(s => s.symbol === ticker?.toUpperCase());
        if (!isValid) {
            return NextResponse.json({ error: `Invalid symbol: ${ticker}. Please select a valid NSE symbol.` }, { status: 400 });
        }

        // Verify ownership
        const portfolio = await prisma.orm.public.Portfolio
            .select('userId')
            .first({ id: portfolioId });

        if (!portfolio || (portfolio.userId !== Number(session.user.id) && session.user.role !== 'admin')) {
            return NextResponse.json({ error: "Portfolio not found or access denied" }, { status: 403 });
        }

        const transaction = await prisma.orm.public.Transaction.create({
            portfolioId,
            ticker: ticker.toUpperCase(),
            side,
            quantity: String(quantity),
            price: String(price),
            tradeDate: new Date(tradeDate),
            fees: fees === null || fees === undefined ? fees : String(fees),
            notes
        });

        // Invalidate cache on change
        invalidatePortfolioCache(portfolio.userId);

        await createAuditLog({
            userId: portfolio.userId,
            action: 'TRANSACTION_CREATE',
            resource: 'Transaction',
            resourceId: transaction.id,
            metadata: { ticker, side, quantity, price }
        });

        return NextResponse.json(transaction);
    } catch (err: any) {
        console.error('Transaction Create Error:', err);
        return NextResponse.json({ error: err.message }, { status: 500 });
    }
}
