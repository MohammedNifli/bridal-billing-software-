-- Initial D1 catalogue schema. IDs are supplied by the application.
CREATE TABLE files (
    id TEXT PRIMARY KEY NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    access_policy TEXT NOT NULL CHECK (access_policy IN ('staff', 'owner_only', 'assigned_tailor')),
    source_module TEXT NOT NULL,
    source_id TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_by TEXT
) STRICT;

CREATE TABLE products (
    id TEXT PRIMARY KEY NOT NULL,
    style_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    photo_file_id TEXT REFERENCES files(id),
    can_sell INTEGER NOT NULL DEFAULT 0 CHECK (can_sell IN (0, 1)),
    can_rent INTEGER NOT NULL DEFAULT 0 CHECK (can_rent IN (0, 1)),
    can_customize INTEGER NOT NULL DEFAULT 0 CHECK (can_customize IN (0, 1)),
    default_sale_paise INTEGER CHECK (default_sale_paise >= 0),
    default_rental_paise INTEGER CHECK (default_rental_paise >= 0),
    default_custom_paise INTEGER CHECK (default_custom_paise >= 0),
    default_deposit_paise INTEGER CHECK (default_deposit_paise >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_by TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
) STRICT;
