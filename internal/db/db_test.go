package db

import (
	"context"
	"path/filepath"
	"testing"
)

func TestOpenAndMigrateIsIdempotent(t *testing.T) {
	d, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	ctx := context.Background()
	n, err := Migrate(ctx, d)
	if err != nil {
		t.Fatal(err)
	}
	if n < 1 {
		t.Fatalf("applied %d migrations, want >= 1", n)
	}
	again, err := Migrate(ctx, d)
	if err != nil || again != 0 {
		t.Fatalf("second migrate applied %d, err %v", again, err)
	}
	var fk int
	if err := d.QueryRow(`PRAGMA foreign_keys`).Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("foreign_keys = %d, err %v; want 1", fk, err)
	}
	var mode string
	if err := d.QueryRow(`PRAGMA journal_mode`).Scan(&mode); err != nil || mode != "wal" {
		t.Fatalf("journal_mode = %q, err %v; want wal", mode, err)
	}
}

func TestTableModeMigrationPreservesRounds(t *testing.T) {
	d, err := Open(filepath.Join(t.TempDir(), "legacy.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	files, err := migrationFS.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if file.Name() >= "0008_" {
			break
		}
		sql, err := migrationFS.ReadFile("migrations/" + file.Name())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := d.Exec(string(sql)); err != nil {
			t.Fatal(err)
		}
	}
	_, err = d.Exec(`CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
 INSERT INTO schema_version VALUES (7,'then');
 INSERT INTO accounts (id,email,created_at) VALUES (1,'p@example.com','then');
 INSERT INTO children (id,account_id,nickname,grade,created_at) VALUES (1,1,'Nova',3,'then');
 INSERT INTO rounds (id,account_id,child_id,kind,focus,grade,child_grade,started_at)
 VALUES ('old-round',1,1,'math','tables:7',3,3,'then')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Migrate(context.Background(), d); err != nil {
		t.Fatal(err)
	}
	var mode string
	if err := d.QueryRow(`SELECT table_mode FROM rounds WHERE id='old-round' AND focus='tables:7'`).Scan(&mode); err != nil || mode != "" {
		t.Fatalf("legacy mode %q, err %v", mode, err)
	}
	if _, err := d.Exec(`UPDATE rounds SET table_mode='beginer'`); err == nil {
		t.Fatal("accepted unknown mode")
	}
}
