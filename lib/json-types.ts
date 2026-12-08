// Shared JSON types during the Prisma 7 → 8 migration (Plan 44).
//
// Prisma 8's `JsonValue` includes `null`, while the Prisma 7 client (still the
// app-wide writer until Phase 3 completes) requires `Prisma.JsonNull` for a
// TOP-LEVEL null. Input positions therefore use this alias; nested nulls are
// valid JSON in both versions.
import type { JsonValue } from "@prisma/orm-framework/contract/types";

export type { JsonValue };

/** JSON accepted as a top-level Prisma input value (no bare `null`). */
export type InputJsonValue = Exclude<JsonValue, null>;
