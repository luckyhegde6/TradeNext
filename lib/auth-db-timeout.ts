import logger from "@/lib/logger";

/** Max time a post-auth DB write may hold the sign-in request. */
export const AUTH_DB_WRITE_TIMEOUT_MS = 2500;

/**
 * Bound optional post-auth DB writes (session row, audit log) so a slow or
 * unavailable DB cannot hold the request until the serverless gateway timeout.
 * A healthy DB keeps the existing behaviour; on timeout we log and continue.
 */
export async function withAuthDbTimeout<T>(
  phase: string,
  work: Promise<T>,
): Promise<T | undefined> {
  // Avoid an unhandled rejection if work rejects after the timeout has won.
  work.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          logger.warn({ msg: "Auth: DB write timed out, continuing", phase });
          resolve(undefined);
        }, AUTH_DB_WRITE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
