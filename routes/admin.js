const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db");
const { requireLogin, requireOwner, requireTrueOwner } = require("../lib/auth");
const { runBackup, getLastBackupInfo } = require("../lib/backup");
const router = express.Router();

// requireLogin first so an anonymous request gets a proper 401 ("please log
// in") instead of requireOwner's 403 ("owner only") -- matches the pattern
// used in routes/students.js, routes/payments.js, and routes/reports.js.
router.use(requireLogin);
router.use(requireOwner);

router.get("/staff", (req, res) => {
  res.json({ staff: db.prepare("SELECT id, username, full_name, role, active, created_at FROM users WHERE role IN ('staff','admin') ORDER BY role, full_name").all() });
});

router.post("/staff", (req, res) => {
  const { username, password, full_name } = req.body;
  if (!username || !password || !full_name) return res.status(400).json({ error: "جميع الحقول مطلوبة" });
  const exists = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
  if (exists) return res.status(400).json({ error: "اسم المستخدم مستخدم مسبقاً" });

  const hash = bcrypt.hashSync(password, 10);
  const info = db.prepare("INSERT INTO users (username, password_hash, role, full_name, created_at) VALUES (?, ?, 'staff', ?, datetime('now', 'localtime'))")
    .run(username, hash, full_name);
  res.json({ staff: db.prepare("SELECT id, username, full_name, active FROM users WHERE id = ?").get(info.lastInsertRowid) });
});

router.put("/staff/:id/reset-password", (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: "كلمة المرور مطلوبة" });
  const hash = bcrypt.hashSync(password, 10);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ? AND role IN ('staff','admin')").run(hash, req.params.id);
  res.json({ ok: true });
});

router.put("/staff/:id/toggle", (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('staff','admin')").get(req.params.id);
  if (!user) return res.status(404).json({ error: "غير موجود" });
  db.prepare("UPDATE users SET active = ? WHERE id = ?").run(user.active ? 0 : 1, user.id);
  res.json({ ok: true, active: user.active ? 0 : 1 });
});

// Grant/revoke co-admin power. Restricted to the real owner only
// (requireTrueOwner), so a co-admin can never mint or remove other
// co-admins -- keeps a single source of truth for who holds full access.
router.put("/staff/:id/promote", requireTrueOwner, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'").get(req.params.id);
  if (!user) return res.status(404).json({ error: "الموظف غير موجود" });
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(user.id);
  res.json({ ok: true });
});

router.put("/staff/:id/demote", requireTrueOwner, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'").get(req.params.id);
  if (!user) return res.status(404).json({ error: "غير موجود" });
  db.prepare("UPDATE users SET role = 'staff' WHERE id = ?").run(user.id);
  res.json({ ok: true });
});

// Deleting a staff/co-admin account is intentionally restricted to the real
// owner only (requireTrueOwner), never a co-admin -- even though a co-admin
// otherwise has the same power as the owner everywhere else. This keeps
// account removal as a single point of control, same reasoning as
// promote/demote above. Also guarded against deleting an account that has
// created receipts: those rows reference users(id) with foreign_keys ON, so
// deleting the user would either fail the FK constraint or (worse) orphan
// financial records -- deactivate the account instead to preserve the audit
// trail, matching the pattern already used for students/services.
router.delete("/staff/:id", requireTrueOwner, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('staff','admin')").get(req.params.id);
  if (!user) return res.status(404).json({ error: "الحساب غير موجود" });

  const receiptCount = db.prepare("SELECT COUNT(*) as c FROM receipts WHERE created_by = ?").get(req.params.id).c;
  if (receiptCount > 0) {
    return res.status(400).json({
      error: "لا يمكن حذف هذا الحساب لوجود إيصالات تم إنشاؤها بواسطته. يمكنك تعطيل الحساب بدلاً من ذلك للحفاظ على السجل المالي."
    });
  }

  db.prepare("DELETE FROM users WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

router.get("/staff-activity", (req, res) => {
  const rows = db.prepare(`
    SELECT r.receipt_number, r.created_at, r.amount, r.voided, s.name as student_name, u.full_name as staff_name
    FROM receipts r
    JOIN students s ON s.id = r.student_id
    JOIN users u ON u.id = r.created_by
    WHERE u.role IN ('staff','admin') AND r.is_test = 0
    ORDER BY r.created_at DESC LIMIT 200
  `).all();
  res.json({ activity: rows });
});

// Services management (owner-only, via router.use(requireOwner) above).
router.get("/services", (req, res) => {
  res.json({ services: db.prepare("SELECT * FROM services ORDER BY id").all() });
});

router.post("/services", (req, res) => {
  const name = (req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "اسم الخدمة مطلوب" });
  const exists = db.prepare("SELECT id FROM services WHERE name = ?").get(name);
  if (exists) return res.status(400).json({ error: "هذه الخدمة موجودة مسبقاً" });
  const info = db.prepare("INSERT INTO services (name, active) VALUES (?, 1)").run(name);
  res.json({ service: db.prepare("SELECT * FROM services WHERE id = ?").get(info.lastInsertRowid) });
});

router.put("/services/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM services WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الخدمة غير موجودة" });

  const name = req.body.name !== undefined ? String(req.body.name).trim() : null;
  if (name) {
    const dup = db.prepare("SELECT id FROM services WHERE name = ? AND id != ?").get(name, req.params.id);
    if (dup) return res.status(400).json({ error: "هذا الاسم مستخدم لخدمة أخرى" });
  }
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : null;

  db.prepare(`
    UPDATE services SET
      name = COALESCE(?, name),
      active = COALESCE(?, active)
    WHERE id = ?
  `).run(name || null, active, req.params.id);

  res.json({ service: db.prepare("SELECT * FROM services WHERE id = ?").get(req.params.id) });
});

router.delete("/services/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM services WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "الخدمة غير موجودة" });
  const usedCount = db.prepare("SELECT COUNT(*) as c FROM receipts WHERE service_id = ?").get(req.params.id).c;
  if (usedCount > 0) {
    return res.status(400).json({ error: "لا يمكن حذف هذه الخدمة لوجود إيصالات تستخدمها. يمكنك تعطيلها بدلاً من ذلك." });
  }
  db.prepare("DELETE FROM services WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

router.get("/backup-status", (req, res) => {
  res.json(getLastBackupInfo());
});

router.post("/backup-now", async (req, res) => {
  try {
    const result = await runBackup();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: "فشل النسخ الاحتياطي: " + e.message });
  }
});

module.exports = router;
