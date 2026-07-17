const express = require("express");
const dayjs = require("dayjs");
const db = require("../db");
const { requireLogin, requireOwner } = require("../lib/auth");
const router = express.Router();

router.use(requireLogin);

// Owner-only: list/create/edit students & parents
router.get("/", (req, res) => {
  const rows = db.prepare(`
    SELECT s.*, p.name as parent_name, p.phone as parent_phone
    FROM students s JOIN parents p ON p.id = s.parent_id
    ORDER BY s.status ASC, s.name ASC
  `).all();
  res.json({ students: rows });
});

router.get("/parents", requireOwner, (req, res) => {
  res.json({ parents: db.prepare("SELECT * FROM parents ORDER BY name").all() });
});

router.post("/parents", requireOwner, (req, res) => {
  const { name, phone } = req.body;
  if (!name) return res.status(400).json({ error: "اسم ولي الأمر مطلوب" });
  const info = db.prepare("INSERT INTO parents (name, phone) VALUES (?, ?)").run(name, phone || null);
  res.json({ parent: db.prepare("SELECT * FROM parents WHERE id = ?").get(info.lastInsertRowid) });
});

// Shared validation for student fields that also have a matching SQLite CHECK
// constraint (monthly_fee, due_day, status). We validate here first so a bad
// value gets a clean, friendly Arabic 400 error -- without this, the request
// falls through to the database, the CHECK constraint throws a raw
// SqliteError, and (since nothing catches it) Express's default handler
// dumps a full stack trace -- including real server file paths -- straight
// into the HTTP response.
function validStudentFields({ monthly_fee, due_day, status, billing_type }) {
  if (monthly_fee !== undefined && monthly_fee !== null && monthly_fee !== "") {
    const fee = Number(monthly_fee);
    if (!Number.isFinite(fee) || fee <= 0) return "الرسوم الشهرية يجب أن تكون رقماً أكبر من صفر";
  }
  if (due_day !== undefined && due_day !== null && due_day !== "") {
    const day = Number(due_day);
    if (!Number.isInteger(day) || day < 1 || day > 28) return "يوم الاستحقاق يجب أن يكون رقماً صحيحاً بين 1 و 28";
  }
  if (status !== undefined && status !== null && status !== "" && !["active", "healed", "ended"].includes(status)) {
    return "حالة الطالب غير صالحة";
  }
  if (billing_type !== undefined && billing_type !== null && billing_type !== "" && !["monthly", "per_session"].includes(billing_type)) {
    return "طريقة الفوترة غير صالحة";
  }
  return null;
}

router.post("/", requireOwner, (req, res) => {
  const { name, parent_id, monthly_fee, due_day, first_due_date, billing_type } = req.body;

  // Only an actually-empty billing_type defaults to "monthly" -- an explicit
  // but invalid value (a typo, a stale client, etc.) must NOT be silently
  // swallowed into "monthly", it has to fall through to validStudentFields
  // below and come back as a clear error instead.
  const billingTypeProvided = billing_type !== undefined && billing_type !== null && billing_type !== "";
  const billingType = billingTypeProvided ? billing_type : "monthly";

  // A per-session student has no fixed recurring monthly due date, so
  // due_day/first_due_date aren't meaningful for them (see lib/dues.js,
  // which skips these students entirely when generating monthly dues) --
  // they're still required by the same NOT NULL columns a monthly student
  // uses, so they get harmless placeholder values (day 1, today) instead of
  // being asked of the person adding the student.
  const effectiveDueDay = billingType === "per_session" ? 1 : due_day;
  const effectiveFirstDue = billingType === "per_session" ? dayjs().format("YYYY-MM-DD") : first_due_date;

  if (!name || !parent_id || !monthly_fee || (billingType !== "per_session" && (!due_day || !first_due_date))) {
    return res.status(400).json({ error: "جميع الحقول مطلوبة" });
  }
  const validationError = validStudentFields({ monthly_fee, due_day: effectiveDueDay, billing_type: billingType });
  if (validationError) return res.status(400).json({ error: validationError });

  const info = db.prepare(`
    INSERT INTO students (name, parent_id, monthly_fee, due_day, status, first_due_date, created_at, billing_type)
    VALUES (?, ?, ?, ?, 'active', ?, datetime('now', 'localtime'), ?)
  `).run(name, parent_id, monthly_fee, effectiveDueDay, effectiveFirstDue, billingType);
  res.json({ student: db.prepare("SELECT * FROM students WHERE id = ?").get(info.lastInsertRowid) });
});

router.put("/:id", requireOwner, (req, res) => {
  const { name, parent_id, monthly_fee, due_day, status, first_due_date, billing_type } = req.body;
  const existing = db.prepare("SELECT * FROM students WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الطالب غير موجود" });

  const validationError = validStudentFields({ monthly_fee, due_day, status, billing_type });
  if (validationError) return res.status(400).json({ error: validationError });

  db.prepare(`
    UPDATE students SET
      name = COALESCE(?, name),
      parent_id = COALESCE(?, parent_id),
      monthly_fee = COALESCE(?, monthly_fee),
      due_day = COALESCE(?, due_day),
      status = COALESCE(?, status),
      first_due_date = COALESCE(?, first_due_date),
      billing_type = COALESCE(?, billing_type)
    WHERE id = ?
  `).run(
    name || null, parent_id || null, monthly_fee || null,
    due_day || null, status || null, first_due_date || null,
    billing_type || null,
    req.params.id
  );

  res.json({ student: db.prepare("SELECT * FROM students WHERE id = ?").get(req.params.id) });
});

// Deletion is only allowed when the student has no receipt history, to protect
// financial records. Students with past payments should be marked "healed"
// (متخرج, shown to users as "graduated") or "ended" (انهى الخدمة) instead --
// either one already hides them from active lists without destroying the
// audit trail.
router.delete("/:id", requireOwner, (req, res) => {
  const existing = db.prepare("SELECT * FROM students WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الطالب غير موجود" });

  const receiptCount = db.prepare("SELECT COUNT(*) as c FROM receipts WHERE student_id = ?").get(req.params.id).c;
  if (receiptCount > 0) {
    return res.status(400).json({
      error: "لا يمكن حذف هذا الطالب لوجود إيصالات مرتبطة به. يمكنك تحديد حالته كـ (متخرج) أو (انهى الخدمة) بدلاً من الحذف للحفاظ على السجل المالي."
    });
  }

  db.prepare("DELETE FROM dues WHERE student_id = ?").run(req.params.id);
  db.prepare("DELETE FROM students WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

router.put("/parents/:id", requireOwner, (req, res) => {
  const { name, phone } = req.body;
  const existing = db.prepare("SELECT * FROM parents WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "ولي الأمر غير موجود" });

  db.prepare(`
    UPDATE parents SET
      name = COALESCE(?, name),
      phone = COALESCE(?, phone)
    WHERE id = ?
  `).run(name || null, phone || null, req.params.id);

  res.json({ parent: db.prepare("SELECT * FROM parents WHERE id = ?").get(req.params.id) });
});

module.exports = router;
