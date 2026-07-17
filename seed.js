const bcrypt = require("bcryptjs");
const dayjs = require("dayjs");
const db = require("./db");

function seed() {
  const userCount = db.prepare("SELECT COUNT(*) as c FROM users").get().c;
  if (userCount === 0) {
    const hash = bcrypt.hashSync("owner123", 10);
    db.prepare("INSERT INTO users (username, password_hash, role, full_name, created_at) VALUES (?, ?, 'owner', ?, datetime('now', 'localtime'))")
      .run("owner", hash, "Demo Owner Account");
    console.log("Seeded owner account -> username: owner / password: owner123 (change this after first login)");
  }

  const serviceCount = db.prepare("SELECT COUNT(*) as c FROM services").get().c;
  if (serviceCount === 0) {
    const placeholderServices = [
      "رسوم شهرية",
      "10 جلسات تنمية قدرات",
      "جلسة علاج نطق وتخاطب",
      "جلسة علاج وظيفي",
      "رسوم تسجيل",
      "أخرى",
    ];
    const insertService = db.prepare("INSERT INTO services (name) VALUES (?)");
    for (const s of placeholderServices) insertService.run(s);
    console.log("Seeded placeholder services list");
  }

  const studentCount = db.prepare("SELECT COUNT(*) as c FROM students").get().c;
  if (studentCount === 0) {
    const insertParent = db.prepare("INSERT INTO parents (name, phone) VALUES (?, ?)");
    const insertStudent = db.prepare(`
      INSERT INTO students (name, parent_id, monthly_fee, due_day, status, first_due_date, created_at)
      VALUES (?, ?, ?, ?, 'active', ?, datetime('now', 'localtime'))
    `);

    const today = dayjs();
    const firstDue = today.startOf("month").format("YYYY-MM-DD");

    const p1 = insertParent.run("Demo Parent One", "00000001").lastInsertRowid;
    insertStudent.run("Demo Student A", p1, 150.0, 5, firstDue);
    insertStudent.run("Demo Student B", p1, 150.0, 5, firstDue); // sibling, same parent

    const p2 = insertParent.run("Demo Parent Two", "00000002").lastInsertRowid;
    insertStudent.run("Demo Student C", p2, 180.5, 10, firstDue);

    const p3 = insertParent.run("Demo Parent Three", "00000003").lastInsertRowid;
    insertStudent.run("Demo Student D", p3, 120.0, 20, firstDue);

    console.log("Seeded demo students (4) under 3 parent records (with one sibling pair)");
  }
}

module.exports = { seed };

if (require.main === module) {
  seed();
  console.log("Seeding complete.");
}
