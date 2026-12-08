import 'dotenv/config';
import { hash } from 'bcryptjs';

const DATABASE_URL = process.env.DATABASE_REMOTE || process.env.ACCELERATE_URL;

if (!DATABASE_URL) {
  console.error("DATABASE_REMOTE or ACCELERATE_URL must be set");
  process.exit(1);
}

console.log("Connecting to remote DB:", DATABASE_URL.substring(0, 50) + "...");

process.env.DATABASE_URL = DATABASE_URL;
// Dynamic import so the remote URL above is set before lib/prisma resolves it.
const { db8 } = await import("../lib/prisma");
const { closeDb } = await import("./close-db");

async function main() {
  // Count users
  const userCount = (await db8.orm.public.User.aggregate((a) => ({ n: a.count() }))).n;
  console.log(`\nTotal users in DB: ${userCount}`);

  // List all users
  const users = await db8.orm.public.User
    .select("id", "email", "name", "role", "isVerified", "isBlocked", "password")
    .all();

  for (const u of users) {
    const hasPassword = !!u.password;
    console.log(`  User: ${u.email} | role=${u.role} | verified=${u.isVerified} | blocked=${u.isBlocked} | hasPassword=${hasPassword}`);
  }

  // Check specific demo user
  const demoUser = await db8.orm.public.User.first({ email: 'demo@tradenext6.app' });
  if (!demoUser) {
    console.log("\n❌ demo@tradenext6.app NOT FOUND in DB");
  } else {
    console.log(`\n✅ demo@tradenext6.app found (id=${demoUser.id}, role=${demoUser.role})`);
    // Verify password
    const { compare } = await import('bcryptjs');
    if (demoUser.password) {
      const valid = await compare('demo123', demoUser.password);
      console.log(`   Password 'demo123' valid: ${valid}`);
    } else {
      console.log(`   No password hash stored`);
    }
  }

  const adminUser = await db8.orm.public.User.first({ email: 'admin@tradenext6.app' });
  if (!adminUser) {
    console.log("❌ admin@tradenext6.app NOT FOUND in DB");
  } else {
    console.log(`✅ admin@tradenext6.app found (id=${adminUser.id}, role=${adminUser.role})`);
    if (adminUser.password) {
      const { compare } = await import('bcryptjs');
      const valid = await compare('admin123', adminUser.password);
      console.log(`   Password 'admin123' valid: ${valid}`);
    }
  }

  // Check v3.3.0 tables exist
  console.log("\n--- Checking v3.3.0 tables ---");
  try {
    const count = (await db8.orm.public.DailyRecommendationRun.aggregate((a) => ({ n: a.count() }))).n;
    console.log(`✅ daily_recommendation_runs exists (count=${count})`);
  } catch (e: any) {
    console.log(`❌ daily_recommendation_runs MISSING: ${e.message?.substring(0, 100)}`);
  }

  try {
    const count = (await db8.orm.public.RecommendationTracker.aggregate((a) => ({ n: a.count() }))).n;
    console.log(`✅ recommendation_trackers exists (count=${count})`);
  } catch (e: any) {
    console.log(`❌ recommendation_trackers MISSING: ${e.message?.substring(0, 100)}`);
  }

  try {
    const count = (await db8.orm.public.UnifiedEvent.aggregate((a) => ({ n: a.count() }))).n;
    console.log(`✅ unified_events exists (count=${count})`);
  } catch (e: any) {
    console.log(`❌ unified_events MISSING: ${e.message?.substring(0, 100)}`);
  }

  // Check if AIInsight table exists (was dropped by migration)
  try {
    const insight = await (db8.orm.public as any).AIInsight?.aggregate((a: any) => ({ n: a.count() }));
    console.log(`✅ AIInsight exists (count=${insight?.n ?? 0})`);
  } catch (e: any) {
    console.log(`❌ AIInsight table issue: ${e.message?.substring(0, 100)}`);
  }

  // Check analytics
  console.log("\n--- Checking analytics data ---");
  try {
    const stockCount = (await db8.orm.public.StockSnapshot.aggregate((a) => ({ n: a.count() }))).n;
    console.log(`  StockSnapshot count: ${stockCount}`);
  } catch (e: any) {
    console.log(`  ❌ StockSnapshot table: ${e.message?.substring(0, 100)}`);
  }

  try {
    const txCount = (await db8.orm.public.Transaction.aggregate((a) => ({ n: a.count() }))).n;
    console.log(`  Transaction count: ${txCount}`);
  } catch (e: any) {
    console.log(`  ❌ Transaction table: ${e.message?.substring(0, 100)}`);
  }

  try {
    const corpCount = (await db8.orm.public.CorporateAction.aggregate((a) => ({ n: a.count() }))).n;
    console.log(`  Corporate Action count: ${corpCount}`);
  } catch (e: any) {
    console.log(`  ❌ CorporateAction table: ${e.message?.substring(0, 100)}`);
  }

  await closeDb();
}

main().catch(async (e) => {
  console.error("FATAL:", e);
  await closeDb();
  process.exit(1);
});
