-- Previously a customer could never rejoin a waitlist for the same (event, category) once
-- they'd had any entry there, even a long-cancelled/expired/converted one. Now that joining is
-- allowed anytime (not just when sold out), that's too restrictive — only one *active* entry
-- (waiting or offered) should be exclusive; past entries shouldn't block rejoining.
DO $$
DECLARE
  old_constraint text;
BEGIN
  SELECT con.conname INTO old_constraint
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'waitlist_entries'
    AND con.contype = 'u'
    AND con.conkey = (
      SELECT array_agg(attnum ORDER BY attnum)
      FROM pg_attribute
      WHERE attrelid = rel.oid AND attname IN ('event_id', 'category_id', 'customer_id')
    );
  IF old_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE waitlist_entries DROP CONSTRAINT %I', old_constraint);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_waitlist_entry
  ON waitlist_entries (event_id, category_id, customer_id)
  WHERE status IN ('waiting', 'offered');
