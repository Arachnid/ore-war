-- The match's overview (src/commentary/poster.ts overviewCut): a JPEG of the whole voxel map as the match opens,
-- made as soon as the match has a header (before its first tick) and again with the poster once it is over. Null
-- until made. Older rows have theirs beside the poster (studio.ts overviewKeyOf).
ALTER TABLE matches ADD COLUMN overview_key TEXT;
