-- A line about each model for its page on the site (who makes it, what kind of model). Short and factual; the admin
-- can change it (PATCH /api/admin/players/:repo). Null shows nothing.
ALTER TABLE players ADD COLUMN description TEXT;

UPDATE players SET description = 'Frontier model from ' || vendor || '.' WHERE tier = 'frontier';
UPDATE players SET description = 'Mid-tier model from ' || vendor || '.' WHERE tier = 'mid';
UPDATE players SET description = 'Low-cost model from ' || vendor || '.' WHERE tier = 'cheap';
