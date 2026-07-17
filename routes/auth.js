const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db");
const router = express.Router();

router.post("/login", (req, res) => {
  const { username, password } = req.body;
  const user = db.prepare("SELECT * FROM users WHERE username = ? AND active = 1").get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: "اسم المستخدم أو كلمة المرور غير صحيحة" });
  }
  req.session.user = { id: user.id, username: user.username, role: user.role, full_name: user.full_name };
  res.json({ user: req.session.user });
});

router.post("/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

router.get("/me", (req, res) => {
  res.json({ user: req.session.user || null });
});

router.post("/change-password", (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: "يجب تسجيل الدخول" });
  const { oldPassword, newPassword } = req.body;
  if (!oldPassword || !newPassword || String(newPassword).length < 4) {
    return res.status(400).json({ error: "يرجى إدخال كلمة مرور حالية وكلمة مرور جديدة (4 أحرف على الأقل)" });
  }
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.session.user.id);
  if (!bcrypt.compareSync(oldPassword, user.password_hash)) {
    return res.status(400).json({ error: "كلمة المرور الحالية غير صحيحة" });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, user.id);
  res.json({ ok: true });
});

module.exports = router;
