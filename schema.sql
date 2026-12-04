-- Hotel List Board: Cloudflare D1 schema (v0.6.0)
-- Run once on a new database. Images live in R2 under proofs/<image_key>; D1 only keeps the key.

CREATE TABLE IF NOT EXISTS bookings (
    id          TEXT PRIMARY KEY,                 -- uuid made by the browser
    guest       TEXT NOT NULL,
    hotel       TEXT NOT NULL,
    city        TEXT NOT NULL DEFAULT '',
    check_in    TEXT NOT NULL DEFAULT '',         -- YYYY-MM-DD or ''
    check_out   TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL CHECK (status IN ('booked', 'cfm', 'fully', 'cancel')),
    cfm_no      TEXT NOT NULL DEFAULT '',
    agent       TEXT NOT NULL DEFAULT '',         -- who ordered the booking
    note        TEXT NOT NULL DEFAULT '',
    image_key   TEXT,                             -- R2 object id, NULL = no proof image
    posted_at   INTEGER,                          -- ms epoch of the last WhatsApp post
    posted_sig  TEXT,                             -- fingerprint of the data that was posted
    review      TEXT NOT NULL DEFAULT '',         -- import warnings; cleared when someone saves the booking
    created_by  TEXT NOT NULL DEFAULT '',         -- email from Cloudflare Access
    updated_by  TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1        -- optimistic locking: a save from an old version is rejected (409)
);
CREATE INDEX IF NOT EXISTS idx_bookings_check_in ON bookings (check_in);

CREATE TABLE IF NOT EXISTS booking_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id  TEXT NOT NULL,
    at          INTEGER NOT NULL,
    status      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_booking ON booking_history (booking_id);

-- One counter that goes up on every change. Browsers poll this single row (1 row read)
-- and only reload the list when it moved.
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT OR IGNORE INTO meta (k, v) VALUES ('rev', 1);
