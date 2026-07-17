const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const DATA_DIR = path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, "maan.db"));
try { db.pragma("journal_mode = WAL"); } catch (e) { /* fallback silently if unsupported */ }
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('owner','admin','staff')),
  full_name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS parents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER NOT NULL REFERENCES parents(id),
  monthly_fee REAL NOT NULL,
  due_day INTEGER NOT NULL CHECK(due_day BETWEEN 1 AND 28),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','healed','ended')),
  first_due_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  billing_type TEXT NOT NULL DEFAULT 'monthly' CHECK(billing_type IN ('monthly','per_session'))
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS dues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id),
  due_date TEXT NOT NULL,
  amount REAL NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0,
  receipt_id INTEGER REFERENCES receipts(id),
  UNIQUE(student_id, due_date)
);

CREATE TABLE IF NOT EXISTS receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_number TEXT UNIQUE NOT NULL,
  student_id INTEGER NOT NULL REFERENCES students(id),
  service_id INTEGER NOT NULL REFERENCES services(id),
  amount REAL NOT NULL,
  payment_method TEXT NOT NULL CHECK(payment_method IN ('cash','benefit','other')),
  payment_method_other_note TEXT,
  amount_in_words TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  voided INTEGER NOT NULL DEFAULT 0,
  void_reason TEXT,
  voided_by INTEGER REFERENCES users(id),
  voided_at TEXT,
  pdf_path TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  service_note TEXT,
  recipient_override TEXT
);

CREATE TABLE IF NOT EXISTS receipt_counter (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_number INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`);

// One-time schema upgrade: the students.status CHECK constraint originally
// only allowed 'active' and 'healed'. A third status, 'ended' (service
// discontinued, shown in the UI as "انهى الخدمة"), was added later. SQLite has no
// ALTER-a-CHECK-constraint command, so on any database created before this
// change, rebuild the students table with the wider constraint and copy the
// existing rows across. This runs on every startup but only does anything
// the first time -- after that the constraint already contains 'ended' and
// this block is a no-op, so it's safe to leave in permanently.
const studentsTableDef = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='students'").get();
if (studentsTableDef && !studentsTableDef.sql.includes("'ended'")) {
  // SQLite refuses to toggle the foreign_keys pragma while a transaction is
  // open (it's silently a no-op in that case, per SQLite's own docs) -- so
  // this has to be turned off *before* starting the transaction below, and
  // back on *after* it commits, not from inside it. Getting this backwards
  // was an actual bug caught while testing against a real database that
  // already had dues/receipts rows referencing students: with foreign_keys
  // still effectively on, DROP TABLE students failed with a real "FOREIGN
  // KEY constraint failed" error and crashed the server before it could
  // even start listening.
  db.pragma("foreign_keys = OFF");
  const migrate = db.transaction(() => {
    db.exec(`
      CREATE TABLE students_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        parent_id INTEGER NOT NULL REFERENCES parents(id),
        monthly_fee REAL NOT NULL,
        due_day INTEGER NOT NULL CHECK(due_day BETWEEN 1 AND 28),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','healed','ended')),
        first_due_date TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
      INSERT INTO students_new SELECT * FROM students;
      DROP TABLE students;
      ALTER TABLE students_new RENAME TO students;
    `);
  });
  migrate();
  db.pragma("foreign_keys = ON");
}

// Second self-healing migration, same reasoning as the one above: databases
// created before the test-billing feature existed won't have the is_test
// column yet. Unlike the students.status CHECK constraint, this is a plain
// column addition, which SQLite supports directly via ALTER TABLE, so no
// table rebuild is needed here.
const receiptsColumns = db.prepare("PRAGMA table_info(receipts)").all();
if (!receiptsColumns.some((col) => col.name === "is_test")) {
  db.exec("ALTER TABLE receipts ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0");
}

// Third self-healing migration: service_note (an optional bracketed note
// printed alongside the service name, e.g. "معسكر صيفي (تخفيض خاص)") and
// recipient_override (lets a receipt's "Received from" line show a
// different name/entity than the student -- e.g. a sponsoring organization)
// are both plain nullable column additions, same as is_test above.
const receiptsColumns2 = db.prepare("PRAGMA table_info(receipts)").all();
if (!receiptsColumns2.some((col) => col.name === "service_note")) {
  db.exec("ALTER TABLE receipts ADD COLUMN service_note TEXT");
}
if (!receiptsColumns2.some((col) => col.name === "recipient_override")) {
  db.exec("ALTER TABLE receipts ADD COLUMN recipient_override TEXT");
}

// Fourth self-healing migration: billing_type distinguishes students who
// pay a fixed recurring monthly fee (the original, and still default,
// model) from students who pay per individual session with no fixed
// monthly obligation. Unlike the earlier students.status migration, this
// is a brand new column with a constant default ('monthly'), which SQLite
// supports directly via ALTER TABLE ADD COLUMN -- no table rebuild needed.
const studentsColumns = db.prepare("PRAGMA table_info(students)").all();
if (!studentsColumns.some((col) => col.name === "billing_type")) {
  db.exec("ALTER TABLE students ADD COLUMN billing_type TEXT NOT NULL DEFAULT 'monthly' CHECK(billing_type IN ('monthly','per_session'))");
}

const counterRow = db.prepare("SELECT * FROM receipt_counter WHERE id = 1").get();
if (!counterRow) {
  db.prepare("INSERT INTO receipt_counter (id, next_number) VALUES (1, 1)").run();
}

// Arabic text has several letter variants that most users treat as
// interchangeable when searching (different Alef/Hamza forms, ta marbuta vs
// ha, alef maksura vs ya, optional diacritics). We normalize both sides of a
// search comparison through this so e.g. searching "احمد" finds "أحمد" too.
function normalizeArabic(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .replace(/[ً-ٰٟۖ-ۭ]/g, "") // diacritics (tashkeel)
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ـ/g, "") // tatweel
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
db.function("normalize_ar", (text) => normalizeArabic(text));
db.normalizeArabic = normalizeArabic;

module.exports = db;
