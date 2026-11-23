-- Repeater coordinates (optional): lists that carry latitude/longitude (for example a
-- RepeaterBook export) let Squawk find repeaters near a town or along a route, offline.
ALTER TABLE repeaters ADD COLUMN lat REAL CHECK (lat IS NULL OR (lat >= -90 AND lat <= 90));
ALTER TABLE repeaters ADD COLUMN lon REAL CHECK (lon IS NULL OR (lon >= -180 AND lon <= 180));
CREATE INDEX repeaters_located ON repeaters (lat, lon) WHERE lat IS NOT NULL;
