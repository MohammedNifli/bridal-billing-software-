CREATE TABLE rental_return_inspections (
  id TEXT PRIMARY KEY NOT NULL REFERENCES action_requests(id),
  rental_id TEXT NOT NULL UNIQUE REFERENCES rentals(id),
  condition_summary TEXT NOT NULL CHECK (length(trim(condition_summary)) BETWEEN 1 AND 300),
  damage_notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE rental_return_photos (
  inspection_id TEXT NOT NULL REFERENCES rental_return_inspections(id),
  file_id TEXT NOT NULL REFERENCES files(id),
  PRIMARY KEY (inspection_id, file_id)
) STRICT;

CREATE TABLE piece_care_records (
  id TEXT PRIMARY KEY NOT NULL,
  piece_id TEXT NOT NULL REFERENCES rental_pieces(id),
  rental_id TEXT REFERENCES rentals(id),
  care_type TEXT NOT NULL CHECK (care_type IN ('cleaning', 'repair')),
  state TEXT NOT NULL DEFAULT 'in_progress' CHECK (state IN ('in_progress','completed')),
  expected_ready_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  completed_at TEXT,
  completed_by TEXT REFERENCES staff(id),
  created_by TEXT NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE UNIQUE INDEX one_active_care_record ON piece_care_records(piece_id) WHERE state = 'in_progress';

CREATE TRIGGER rental_return_requires_handover
BEFORE INSERT ON rental_return_inspections
BEGIN
  SELECT RAISE(ABORT, 'RENTAL_NOT_OUT')
  WHERE NOT EXISTS (SELECT 1 FROM rentals WHERE id = NEW.rental_id AND status = 'picked_up');
END;
