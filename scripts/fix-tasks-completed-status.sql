PRAGMA foreign_keys=OFF;
BEGIN;
DROP TABLE IF EXISTS tasks_new;
CREATE TABLE tasks_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_name TEXT NOT NULL,
  client_id INTEGER,
  client_phone TEXT,
  client_email TEXT,
  source_language TEXT NOT NULL,
  target_language TEXT NOT NULL,
  deadline TEXT NOT NULL,
  brought_by TEXT,
  notes TEXT,
  total_price REAL DEFAULT 0,
  advance_amount REAL DEFAULT 0,
  advance_confirmed INTEGER DEFAULT 0,
  status TEXT DEFAULT 'received'
    CHECK(status IN ('received','advance_paid','assigned','in_progress','in_review','validating','validated','completed','returned','cancelled')),
  assigned_to INTEGER,
  validated_by INTEGER,
  created_by INTEGER,
  storage_path TEXT,
  cancel_reason TEXT,
  completion_recipient_type TEXT CHECK(completion_recipient_type IN ('client','delivery_company')),
  completion_recipient_name TEXT,
  completion_delivery_company_id INTEGER,
  completed_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY(client_id) REFERENCES clients(id),
  FOREIGN KEY(assigned_to) REFERENCES users(id),
  FOREIGN KEY(validated_by) REFERENCES users(id),
  FOREIGN KEY(created_by) REFERENCES users(id),
  FOREIGN KEY(completion_delivery_company_id) REFERENCES delivery_companies(id)
);

INSERT INTO tasks_new (
  id,
  client_name,
  client_id,
  client_phone,
  client_email,
  source_language,
  target_language,
  deadline,
  brought_by,
  notes,
  total_price,
  advance_amount,
  advance_confirmed,
  status,
  assigned_to,
  validated_by,
  created_by,
  storage_path,
  cancel_reason,
  completion_recipient_type,
  completion_recipient_name,
  completion_delivery_company_id,
  completed_at,
  created_at,
  updated_at
)
SELECT
  id,
  client_name,
  client_id,
  client_phone,
  client_email,
  source_language,
  target_language,
  deadline,
  brought_by,
  notes,
  total_price,
  advance_amount,
  advance_confirmed,
  status,
  assigned_to,
  validated_by,
  created_by,
  storage_path,
  cancel_reason,
  completion_recipient_type,
  completion_recipient_name,
  completion_delivery_company_id,
  completed_at,
  created_at,
  updated_at
FROM tasks;

DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;
COMMIT;
PRAGMA foreign_keys=ON;
