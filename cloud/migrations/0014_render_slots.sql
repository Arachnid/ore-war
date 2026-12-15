-- The render queue's slots (renders.ts): one row a renderer Container that may run at once. A slot is held by the
-- match whose video it is making until `until` (ms since 1970), when a lost lease may be taken.
CREATE TABLE render_slots (slot INTEGER PRIMARY KEY, match TEXT, until INTEGER NOT NULL DEFAULT 0);
INSERT INTO render_slots (slot) VALUES (0), (1);
