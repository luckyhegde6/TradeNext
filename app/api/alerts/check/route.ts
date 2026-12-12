import { NextResponse } from "next/server";
import { checkPriceAlerts, checkCorporateActionAlerts } from "@/lib/services/alertService";
import { db8 } from "@/lib/prisma";
import { getStockQuote } from "@/lib/stock-service";
import { auth } from "@/lib/auth";
import logger from "@/lib/logger";

export const dynamic = 'force-dynamic';

export async function POST() {
    const session = await auth();
    if (!session?.user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    // Admins run the global check; everyone else only their own price alerts.
    const isAdmin = session.user.role === "admin";
    const userId = session.user.id ? parseInt(session.user.id) : NaN;

    try {
        // Check both Alert and UserAlert tables for price alerts
        const [systemAlerts, userAlerts] = isAdmin
            ? await Promise.all([
                db8.orm.public.Alert
                    .where({ triggered: false })
                    .where((a) => a.symbol.isNotNull())
                    .where((a) => a.type.notIn(["dividend_alert", "bonus_alert", "split_alert", "rights_alert", "buyback_alert", "meeting_alert"]))
                    .select("id", "symbol")
                    .all(),
                db8.orm.public.UserAlert
                    .where({ status: "active" })
                    .select("id", "symbol", "alertType", "targetPrice", "userId")
                    .all()
            ])
            : [
                [],
                await db8.orm.public.UserAlert
                    .where({ status: "active" })
                    .where((a) => a.userId.eq(userId))
                    .select("id", "symbol", "alertType", "targetPrice", "userId")
                    .all()
            ];

        // ... rest of existing code ...
        
        // Build symbol map for system alerts
        const symbolMap = new Map<string, string[]>();
        for (const alert of systemAlerts) {
            if (alert.symbol) {
                const existing = symbolMap.get(alert.symbol) || [];
                existing.push(alert.id);
                symbolMap.set(alert.symbol, existing);
            }
        }

        // Check system alerts
        let triggeredCount = 0;
        for (const [symbol, alertIds] of symbolMap) {
            try {
                const quote = await getStockQuote(symbol);
                if (quote && quote.lastPrice) {
                    const previousPrice = quote.lastPrice - (quote.change || 0);
                    await checkPriceAlerts(symbol, quote.lastPrice, previousPrice);
                    triggeredCount += alertIds.length;
                }
            } catch (err) {
                logger.error({ msg: "Failed to check system alerts", symbol, error: err });
            }
        }

        // Check user alerts (price_above/price_below)
        const userAlertSymbols = [...new Set(userAlerts.map(a => a.symbol).filter((s): s is string => !!s))];
        
        for (const symbol of userAlertSymbols) {
            try {
                const quote = await getStockQuote(symbol);
                if (!quote?.lastPrice) continue;

                // Find triggered user alerts for this symbol
                const symbolUserAlerts = userAlerts.filter(a => a.symbol === symbol);
                
                for (const alert of symbolUserAlerts) {
                    const target = Number(alert.targetPrice) || 0;
                    let triggered = false;
                    
                    if (alert.alertType === "price_above" && quote.lastPrice > target) {
                        triggered = true;
                    } else if (alert.alertType === "price_below" && quote.lastPrice < target) {
                        triggered = true;
                    }

                    if (triggered && alert.userId) {
                        // Update alert status
                        await db8.orm.public.UserAlert.where({ id: alert.id }).update({
                            status: "triggered", triggeredAt: new Date(), currentPrice: String(quote.lastPrice)
                        });

                        // Create notification
                        await db8.orm.public.Notification.create({
                            userId: alert.userId,
                            type: "alert_triggered",
                            title: `Alert: ${symbol} price target reached`,
                            message: `${symbol} hit your ${alert.alertType === "price_above" ? "above" : "below"} target of ₹${target}. Current price: ₹${quote.lastPrice}`,
                            link: `/company/${symbol}`,
                        });

                        triggeredCount++;
                    }
                }
            } catch (err) {
                logger.error({ msg: "Failed to check user alerts", symbol, error: err });
            }
        }

        // Corporate-action alerts are a global system scan: admin only.
        const corpActionResult = isAdmin
            ? await checkCorporateActionAlerts()
            : { checked: 0, triggered: 0 };

        return NextResponse.json({ 
            success: true, 
            checked: symbolMap.size + userAlertSymbols.length + corpActionResult.checked,
            triggered: triggeredCount + corpActionResult.triggered,
            corporateActionTriggered: corpActionResult.triggered,
        });
    } catch (err) {
        logger.error({ msg: "Check alerts error", error: err });
        return NextResponse.json({ error: 'Failed to check alerts' }, { status: 500 });
    }
}
