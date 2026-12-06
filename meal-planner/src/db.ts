import { DatabaseSync } from "node:sqlite";

// Thin wrapper: node:sqlite is still experimental on Node 22, so all DB access
// goes through this module and can be swapped (e.g. for better-sqlite3) later.

export const SCHEMA_V1 = `
CREATE TABLE dish (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(title)) > 0),
  url TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
) STRICT;

CREATE TABLE plan (
  id INTEGER PRIMARY KEY,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (end_date >= start_date)
) STRICT;

CREATE TABLE plan_entry (
  id INTEGER PRIMARY KEY,
  plan_id INTEGER NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  dish_id INTEGER NOT NULL REFERENCES dish(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  UNIQUE (plan_id, dish_id)
) STRICT;

CREATE INDEX plan_entry_plan ON plan_entry(plan_id, position);
`;

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  migrate(db);
  return db;
}

// One entry per schema version; PRAGMA user_version says how many are applied. Only ever append.
const MIGRATIONS = [
  SCHEMA_V1,
  // v2: preview image of a dish (file name in the image store, see images.ts)
  "ALTER TABLE dish ADD COLUMN image TEXT",
  // v3: free-form tags per dish (no tag table: the list of tags is simply the distinct values in use)
  `CREATE TABLE dish_tag (
    dish_id INTEGER NOT NULL REFERENCES dish(id) ON DELETE CASCADE,
    tag TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(tag)) > 0),
    PRIMARY KEY (dish_id, tag)
  ) STRICT;
  CREATE INDEX dish_tag_tag ON dish_tag(tag);`,
  // v4: note that only applies to one dish in one plan (unlike dish.note, which is the same everywhere)
  "ALTER TABLE plan_entry ADD COLUMN note TEXT",
  // v5: optional name of a plan (null = the plan is shown as its date range)
  "ALTER TABLE plan ADD COLUMN title TEXT",
  // v6: recipe of a dish. Ingredients are structured; `raw` is the original line and is always kept.
  `ALTER TABLE dish ADD COLUMN servings INTEGER;
  ALTER TABLE dish ADD COLUMN instructions TEXT;
  CREATE TABLE dish_ingredient (
    id INTEGER PRIMARY KEY,
    dish_id INTEGER NOT NULL REFERENCES dish(id) ON DELETE CASCADE,
    pos INTEGER NOT NULL,
    section TEXT,
    amount REAL,
    amount_max REAL,
    unit TEXT,
    name TEXT NOT NULL,
    note TEXT,
    raw TEXT NOT NULL
  ) STRICT;
  CREATE INDEX dish_ingredient_dish ON dish_ingredient(dish_id, pos);`,
  // v7: the recipe text exactly as found at the link (kept apart from the structured recipe)
  `ALTER TABLE dish ADD COLUMN source_text TEXT;
  ALTER TABLE dish ADD COLUMN source_truncated INTEGER NOT NULL DEFAULT 0;`,
  // v8: what is ticked off in cook mode, shared between phones. Belongs to the plan entry (this dish in this plan),
  // so the next week starts clean. One row per tick; idx is the position of the ingredient (dish_ingredient.pos)
  // or the number of the step. PUT recipe deletes the ticks of the dish (the indexes would point at other lines).
  `CREATE TABLE cook_check (
    entry_id INTEGER NOT NULL REFERENCES plan_entry(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('ingredient', 'step')),
    idx INTEGER NOT NULL CHECK (idx >= 0),
    PRIMARY KEY (entry_id, kind, idx)
  ) STRICT;`,
  // v9: small settings of the household, e.g. the to-do list the shopping list was last sent to
  "CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;",
  // v10: how an ingredient is prepared ("gewürfelt"), kept apart from the note (variety, relevant for shopping: "rot")
  "ALTER TABLE dish_ingredient ADD COLUMN prep TEXT;",
  // v11: the plural of the name ("Zwiebeln" for "Zwiebel"), shown with amounts above one; null = no plural ("Mehl")
  "ALTER TABLE dish_ingredient ADD COLUMN plural TEXT;",
  // v12: the ingredient catalog: what the household knows about an ingredient name (key = nameKey of the name).
  // A row exists for names added by hand and names with a setting; names only used in recipes have none.
  // pantry = always at home, so the shopping list leaves it unticked.
  "CREATE TABLE ingredient (key TEXT PRIMARY KEY, name TEXT NOT NULL, pantry INTEGER NOT NULL DEFAULT 0) STRICT;",
  // v13: one free category per ingredient ("Gewürz"); the list of categories is the set of values in use. A category can
  // be pantry as a whole (key = nameKey of the category): its ingredients are then always at home too.
  `ALTER TABLE ingredient ADD COLUMN category TEXT;
  CREATE TABLE ingredient_category (key TEXT PRIMARY KEY, pantry INTEGER NOT NULL DEFAULT 0) STRICT;`,
  // v14: rough preparation time in minutes: active work and the total including waiting (marinating, resting, baking)
  `ALTER TABLE dish ADD COLUMN work_minutes INTEGER;
  ALTER TABLE dish ADD COLUMN total_minutes INTEGER;`,
];

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}

export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
