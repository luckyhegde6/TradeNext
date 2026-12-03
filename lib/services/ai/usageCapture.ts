/**
 * Bounded in-process bridge between an OpenRouter response and the AI audit
 * entry written by `trackAiCall`. Keyed by the request's `session_id` so
 * concurrent agents cannot mix usage. Consumed once by `trackAiCall`.
 */
export interface AiUsageInfo {
  generationId?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  cost?: number;
  serverToolUse?: Record<string, number>;
}

const MAX_SESSIONS = 256;

declare global {
  var _aiUsageBySession: Map<string, AiUsageInfo> | undefined;
}

function store(): Map<string, AiUsageInfo> {
  if (!global._aiUsageBySession) global._aiUsageBySession = new Map();
  return global._aiUsageBySession;
}

export function noteAiUsage(sessionId: string | undefined, usage: AiUsageInfo): void {
  if (!sessionId) return;
  const map = store();
  map.set(sessionId, usage);
  while (map.size > MAX_SESSIONS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function takeAiUsage(sessionId: string | undefined): AiUsageInfo | undefined {
  if (!sessionId) return undefined;
  const map = store();
  const usage = map.get(sessionId);
  if (usage) map.delete(sessionId);
  return usage;
}

export function resetAiUsageForTests(): void {
  global._aiUsageBySession = new Map();
}
