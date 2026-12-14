-- Why a match is void (a side's harness failed: src/server/ratings.ts voidReason), or NULL when it stands.
ALTER TABLE matches ADD COLUMN void_reason TEXT;
