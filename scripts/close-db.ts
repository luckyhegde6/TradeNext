// lib/prisma hands its own pg.Pool to the Prisma 8 runtime, and db.close()
// does not touch a caller-supplied pool (prisma-8 runtime.md § Ownership).
// One-off scripts must end both or Node stays alive on the pool's sockets.
import { db8, getPrisma8Pool } from "../lib/prisma";

let closing: Promise<void> | null = null;

/** Idempotent teardown for one-off scripts: close the runtime, then its pool. */
export function closeDb(): Promise<void> {
  closing ??= (async () => {
    await db8.close();
    await getPrisma8Pool()?.end();
  })();
  return closing;
}
