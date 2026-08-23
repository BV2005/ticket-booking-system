-- Prevent the same venue (name + address) from being created more than once.
CREATE UNIQUE INDEX uniq_venue_name_address ON venues (lower(name), lower(coalesce(address, '')));
