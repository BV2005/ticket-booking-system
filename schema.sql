-- ============================================================
-- Ticket Booking System - Initial Schema
-- ============================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ---------- USERS ----------
CREATE TYPE user_role AS ENUM ('customer', 'organiser', 'admin');

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) UNIQUE NOT NULL,
  password_hash VARCHAR(200) NOT NULL,
  role user_role NOT NULL DEFAULT 'customer',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- VENUES ----------
CREATE TABLE venues (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name VARCHAR(160) NOT NULL,
  address TEXT,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seat categories per venue (Premium, Standard, etc.)
CREATE TABLE seat_categories (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL,        -- 'Premium', 'Standard'
  UNIQUE (venue_id, name)
);

-- Physical seat layout for a venue (row/column/label), tagged with a category
CREATE TABLE venue_seats (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES seat_categories(id),
  row_label VARCHAR(5) NOT NULL,     -- 'A', 'B'
  seat_number INT NOT NULL,          -- 1, 2, 3
  UNIQUE (venue_id, row_label, seat_number)
);

-- ---------- EVENTS / SHOWS ----------
CREATE TYPE event_type AS ENUM ('movie', 'concert');

CREATE TABLE events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  organiser_id UUID NOT NULL REFERENCES users(id),
  venue_id UUID NOT NULL REFERENCES venues(id),
  title VARCHAR(200) NOT NULL,
  type event_type NOT NULL,
  description TEXT,
  show_date DATE NOT NULL,
  show_time TIME NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Per-category pricing for a specific event/show
CREATE TABLE event_category_pricing (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES seat_categories(id),
  price NUMERIC(10, 2) NOT NULL,
  UNIQUE (event_id, category_id)
);

-- ---------- SHOW SEATS (per-event seat status, the "live" seat map) ----------
CREATE TYPE seat_status AS ENUM ('available', 'held', 'booked');

CREATE TABLE show_seats (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  venue_seat_id UUID NOT NULL REFERENCES venue_seats(id),
  category_id UUID NOT NULL REFERENCES seat_categories(id),
  status seat_status NOT NULL DEFAULT 'available',
  -- version column for optimistic concurrency control (belt-and-braces alongside row locks)
  version INT NOT NULL DEFAULT 0,
  UNIQUE (event_id, venue_seat_id)
);

CREATE INDEX idx_show_seats_event_status ON show_seats (event_id, status);

-- ---------- SEAT HOLDS ----------
-- Source-of-truth record in Postgres; Redis holds a mirrored TTL key `hold:{show_seat_id}`
-- for fast expiry. A background reconciliation job releases any show_seat whose
-- corresponding Redis key has expired but whose Postgres row is still 'held'.
CREATE TABLE seat_holds (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  show_seat_id UUID NOT NULL REFERENCES show_seats(id),
  customer_id UUID NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL,
  released BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Only one *active* hold per seat at a time (partial unique index)
CREATE UNIQUE INDEX uniq_active_hold_per_seat
  ON seat_holds (show_seat_id)
  WHERE released = false;

-- ---------- BOOKINGS ----------
CREATE TYPE booking_status AS ENUM ('confirmed', 'cancelled');

CREATE TABLE bookings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  booking_reference VARCHAR(20) UNIQUE NOT NULL,
  customer_id UUID NOT NULL REFERENCES users(id),
  event_id UUID NOT NULL REFERENCES events(id),
  status booking_status NOT NULL DEFAULT 'confirmed',
  total_amount NUMERIC(10, 2) NOT NULL,
  qr_code_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ
);

CREATE TABLE booking_seats (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  show_seat_id UUID NOT NULL REFERENCES show_seats(id),
  price NUMERIC(10, 2) NOT NULL,
  UNIQUE (show_seat_id) -- a show_seat can only ever belong to one active booking; enforced further at app level on cancellation
);

-- ---------- WAITLIST ----------
CREATE TYPE waitlist_status AS ENUM ('waiting', 'offered', 'expired', 'converted', 'cancelled');

CREATE TABLE waitlist_entries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_id UUID NOT NULL REFERENCES events(id),
  category_id UUID NOT NULL REFERENCES seat_categories(id),
  customer_id UUID NOT NULL REFERENCES users(id),
  status waitlist_status NOT NULL DEFAULT 'waiting',
  queue_position BIGSERIAL,          -- monotonic tiebreaker -> FIFO ordering
  offered_show_seat_id UUID REFERENCES show_seats(id),
  offer_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_id, category_id, customer_id)
);

CREATE INDEX idx_waitlist_lookup
  ON waitlist_entries (event_id, category_id, status, queue_position);

-- ---------- TRIGGER: auto-update show_seats.version on status change ----------
CREATE OR REPLACE FUNCTION bump_seat_version() RETURNS TRIGGER AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_bump_seat_version
  BEFORE UPDATE OF status ON show_seats
  FOR EACH ROW EXECUTE FUNCTION bump_seat_version();
