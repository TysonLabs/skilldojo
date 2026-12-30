ALTER TABLE rounds ADD COLUMN table_mode TEXT NOT NULL DEFAULT '' CHECK (table_mode IN ('', 'full', 'beginner'));
