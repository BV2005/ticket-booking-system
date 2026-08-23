-- Waitlist entries now request a specific seat count; an "offer" becomes a real
-- seat_holds row (reusing the existing hold TTL/expiry machinery) instead of a
-- separate single-seat offer mechanism.
ALTER TABLE waitlist_entries ADD COLUMN seats_requested INT NOT NULL DEFAULT 1;
ALTER TABLE waitlist_entries ADD CONSTRAINT waitlist_seats_requested_range CHECK (seats_requested BETWEEN 1 AND 10);
ALTER TABLE waitlist_entries DROP COLUMN offered_show_seat_id;
ALTER TABLE waitlist_entries DROP COLUMN offer_expires_at;

ALTER TABLE seat_holds ADD COLUMN waitlist_entry_id UUID REFERENCES waitlist_entries(id);
CREATE INDEX idx_seat_holds_waitlist_entry ON seat_holds (waitlist_entry_id) WHERE waitlist_entry_id IS NOT NULL;
