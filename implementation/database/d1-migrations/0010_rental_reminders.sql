CREATE TABLE rental_reminder_rules (
  id TEXT PRIMARY KEY NOT NULL CHECK (id IN ('rental_pickup','rental_return')),
  lead_time_minutes INTEGER NOT NULL CHECK (lead_time_minutes BETWEEN 0 AND 43200),
  recipient_roles TEXT NOT NULL CHECK (json_valid(recipient_roles)),
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

INSERT INTO rental_reminder_rules (id, lead_time_minutes, recipient_roles) VALUES
  ('rental_pickup',1440,'["owner","counter"]'), ('rental_return',1440,'["owner","counter"]');

CREATE TABLE rental_reminder_preferences (
  notification_id TEXT NOT NULL,
  staff_id TEXT NOT NULL REFERENCES staff(id),
  read_at TEXT,
  snoozed_until TEXT,
  PRIMARY KEY (notification_id, staff_id)
) STRICT;

CREATE VIEW rental_reminder_candidates AS
SELECT rule.id || '~' || r.id || '~' || r.schedule_revision AS id, rule.id AS event_type,
  rule.lead_time_minutes, rule.recipient_roles, rule.is_enabled,
  r.id AS source_id, r.created_at, '/rentals?booking=' || r.id AS source_link,
  CASE rule.id WHEN 'rental_pickup' THEN r.scheduled_pickup_at ELSE r.scheduled_return_at END AS due_at,
  CASE rule.id WHEN 'rental_pickup' THEN 'Pickup · ' ELSE 'Return · ' END
    || r.booking_number || ' · ' || p.piece_code AS summary_text,
  CASE rule.id WHEN 'rental_pickup' THEN r.status <> 'reserved' ELSE r.status <> 'picked_up' END AS resolved
FROM rentals r JOIN rental_pieces p ON p.id = r.piece_id CROSS JOIN rental_reminder_rules rule
WHERE rule.id = 'rental_pickup' OR r.actual_pickup_at IS NOT NULL OR r.status IN ('picked_up','returned','settled');
