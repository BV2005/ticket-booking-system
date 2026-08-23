-- Prevent the same venue from having two events scheduled at the same date and time.
ALTER TABLE events ADD CONSTRAINT uniq_venue_show_slot UNIQUE (venue_id, show_date, show_time);
