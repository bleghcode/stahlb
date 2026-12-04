CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, guest TEXT NOT NULL, hotel TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', check_in TEXT NOT NULL DEFAULT '', check_out TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('booked', 'cfm', 'fully', 'cancel')), cfm_no TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', image_key TEXT, posted_at INTEGER, posted_sig TEXT, review TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS idx_bookings_check_in ON bookings (check_in);
CREATE TABLE IF NOT EXISTS booking_history (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_history_booking ON booking_history (booking_id);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT OR IGNORE INTO meta (k, v) VALUES ('rev', 1);
