const express = require("express");
const path = require("path");
const fs = require("fs");
const dayjs = require("dayjs");
const db = require("../db");
const { requireLogin, requireOwner } = require("../lib/auth");
const { amountToArabicWords } = require("../lib/words");
const { fillReceipt } = require("../lib/pdfReceipt");
const { ensureDueForMonth } = require("../lib/dues");
const router = express.Router();

router.use(requireLogin);

router.get("/services", (req, res) => {
  res.json({ services: db.prepare("SELECT * FROM services WHERE active = 1 ORDER BY id").all() });
});

function nextReceiptNumber() {
  const row = db.prepare("SELECT next_number FROM receipt_counter WHERE id = 1").get();
  const num = row.next_number;
  db.prepare("UPDATE receipt_counter SET next_number = next_number + 1 WHERE id = 1").run();
  return String(num).padStart(5, "0");
}

// Lets a receipt be backdated (e.g. entering a cash payment that actually
// happened yesterday) instead of always stamping the exact moment it was
// typed in. Rules, per request:
//   - neither date nor time given -> right now, exactly like before.
//   - date given, no time -> that date, but the CURRENT time, not midnight.
//     A receipt entered with a date but no time is almost always someone
//     who cares about which day it happened, not the exact minute, so
//     defaulting the time to 00:00 would be a worse guess than "now".
//   - both date and time given -> exactly what was entered.
//   - time given, no date -> today's date with that time.
// Returns null if a date/time was supplied but doesn't parse, so the caller
// can reject the request with a clean error instead of silently falling
// back to "now" and hiding a typo.
function resolveReceiptDateTime(dateInput, timeInput) {
  const now = dayjs();
  if (!dateInput && !timeInput) return now;

  if (dateInput && !dayjs(dateInput, "YYYY-MM-DD", true).isValid()) return null;
  if (timeInput && !dayjs(timeInput, "HH:mm", true).isValid()) return null;

  const datePart = dateInput || now.format("YYYY-MM-DD");
  const timePart = timeInput || now.format("HH:mm");
  const combined = dayjs(`${datePart} ${timePart}`, "YYYY-MM-DD HH:mm", true);
  return combined.isValid() ? combined : null;
}

// Create a payment -> auto-generates the receipt (this IS the trigger).
router.post("/", async (req, res) => {
  const {
    student_id, service_id, amount, payment_method, payment_method_other_note, date, time,
    service_note, recipient_override,
  } = req.body;

  if (!student_id || !service_id || !amount || !payment_method) {
    return res.status(400).json({ error: "جميع الحقول مطلوبة" });
  }
  const receiptDateTime = resolveReceiptDateTime(date, time);
  if (!receiptDateTime) {
    return res.status(400).json({ error: "التاريخ أو الوقت المدخل غير صالح" });
  }
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    return res.status(400).json({ error: "المبلغ يجب أن يكون رقماً أكبر من صفر" });
  }
  if (!["cash", "benefit", "other"].includes(payment_method)) {
    return res.status(400).json({ error: "طريقة دفع غير صالحة" });
  }
  if (payment_method === "other" && !payment_method_other_note) {
    return res.status(400).json({ error: "يرجى تحديد طريقة الدفع الأخرى" });
  }

  const student = db.prepare("SELECT * FROM students WHERE id = ?").get(student_id);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });
  const service = db.prepare("SELECT * FROM services WHERE id = ?").get(service_id);
  if (!service) return res.status(404).json({ error: "الخدمة غير موجودة" });

  const receiptNumber = nextReceiptNumber();
  const amountNum = Number(amount);
  const amountWords = amountToArabicWords(amountNum);
  const dateStr = receiptDateTime.format("YYYY-MM-DD");
  const createdAtStr = receiptDateTime.format("YYYY-MM-DD HH:mm:ss");

  // "parentName" is the receipt template's field name (the "استلمنا من:" /
  // "Received from" line). It defaults to the student's own name, per
  // request, but recipient_override lets it be replaced with a different
  // name/entity entirely -- e.g. a sponsoring organization paying on a
  // student's behalf -- without touching lib/pdfReceipt.js or
  // fill_receipt.py for a pure value change.
  const recipientName = (recipient_override && recipient_override.trim()) || student.name;
  // A service's fixed name can optionally get a one-off bracketed note
  // appended just for this receipt (e.g. "معسكر صيفي (تخفيض خاص)"), without
  // creating a new services entry for every minor variation.
  const serviceDisplayName = (service_note && service_note.trim())
    ? `${service.name} (${service_note.trim()})`
    : service.name;

  let pdfPath;
  try {
    pdfPath = await fillReceipt({
      receiptNumber,
      dateStr,
      parentName: recipientName,
      serviceName: serviceDisplayName,
      amount: amountNum,
      amountWords,
      paymentMethod: payment_method,
      otherNote: payment_method_other_note || "",
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "تعذر إنشاء ملف الإيصال" });
  }

  const info = db.prepare(`
    INSERT INTO receipts
      (receipt_number, student_id, service_id, amount, payment_method, payment_method_other_note,
       amount_in_words, created_by, pdf_path, created_at, service_note, recipient_override)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    receiptNumber, student_id, service_id, amountNum, payment_method,
    payment_method_other_note || null, amountWords, req.session.user.id, pdfPath, createdAtStr,
    (service_note && service_note.trim()) || null, (recipient_override && recipient_override.trim()) || null
  );

  // Per-session students have no fixed recurring monthly obligation to mark
  // paid -- each receipt already stands on its own as the complete record,
  // so there's no "due" to reconcile against (see lib/dues.js, which also
  // excludes these students from overdue calculations entirely).
  if (student.billing_type === "monthly") {
    // Mark the due for whichever month the receipt is actually dated in --
    // not necessarily the current month -- so a backdated receipt correctly
    // clears that earlier month's due instead of the current one.
    const yearMonth = receiptDateTime.format("YYYY-MM");
    const due = ensureDueForMonth(student, yearMonth);
    if (due) {
      db.prepare("UPDATE dues SET paid = 1, receipt_id = ? WHERE id = ?").run(info.lastInsertRowid, due.id);
    }
  }

  const receipt = db.prepare("SELECT * FROM receipts WHERE id = ?").get(info.lastInsertRowid);
  res.json({ receipt });
});

// Test receipt numbers are shaped differently on purpose (TEST-XXXXX instead
// of the real 00001-style padded numbers) and are never drawn from
// receipt_counter -- so creating any number of test bills can never shift,
// skip, or collide with the real sequential numbering used for actual
// financial receipts. Collisions against other test numbers are vanishingly
// unlikely (90000 possible values) but still checked for, just in case.
function nextTestReceiptNumber() {
  let num;
  do {
    num = "TEST-" + String(Math.floor(10000 + Math.random() * 90000));
  } while (db.prepare("SELECT 1 FROM receipts WHERE receipt_number = ?").get(num));
  return num;
}

// Test billing: lets an owner or co-admin produce a real-looking, watermarked
// receipt PDF for practice/training or to preview formatting changes, without
// touching real financial records in any way -- it never advances the real
// receipt_counter, never creates or marks a "dues" row as paid, and is
// excluded from every report, export, and total elsewhere in the app (see
// routes/reports.js, routes/admin.js, lib/dues.js, and the GET "/" search
// route below, which all filter on is_test = 0 for real figures).
router.post("/test", requireOwner, async (req, res) => {
  const { student_id, service_id, amount, payment_method, payment_method_other_note } = req.body;

  if (!student_id || !service_id || !amount || !payment_method) {
    return res.status(400).json({ error: "جميع الحقول مطلوبة" });
  }
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    return res.status(400).json({ error: "المبلغ يجب أن يكون رقماً أكبر من صفر" });
  }
  if (!["cash", "benefit", "other"].includes(payment_method)) {
    return res.status(400).json({ error: "طريقة دفع غير صالحة" });
  }
  if (payment_method === "other" && !payment_method_other_note) {
    return res.status(400).json({ error: "يرجى تحديد طريقة الدفع الأخرى" });
  }

  const student = db.prepare("SELECT * FROM students WHERE id = ?").get(student_id);
  if (!student) return res.status(404).json({ error: "الطالب غير موجود" });
  const service = db.prepare("SELECT * FROM services WHERE id = ?").get(service_id);
  if (!service) return res.status(404).json({ error: "الخدمة غير موجودة" });

  const receiptNumber = nextTestReceiptNumber();
  const amountNum = Number(amount);
  const amountWords = amountToArabicWords(amountNum);
  const dateStr = dayjs().format("YYYY-MM-DD");

  let pdfPath;
  try {
    pdfPath = await fillReceipt({
      receiptNumber,
      dateStr,
      parentName: student.name,
      serviceName: service.name,
      amount: amountNum,
      amountWords,
      paymentMethod: payment_method,
      otherNote: payment_method_other_note || "",
      isTest: true,
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "تعذر إنشاء ملف الإيصال" });
  }

  const info = db.prepare(`
    INSERT INTO receipts
      (receipt_number, student_id, service_id, amount, payment_method, payment_method_other_note,
       amount_in_words, created_by, pdf_path, created_at, is_test)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'), 1)
  `).run(
    receiptNumber, student_id, service_id, amountNum, payment_method,
    payment_method_other_note || null, amountWords, req.session.user.id, pdfPath
  );

  const receipt = db.prepare("SELECT * FROM receipts WHERE id = ?").get(info.lastInsertRowid);
  res.json({ receipt });
});

router.get("/test", requireOwner, (req, res) => {
  const rows = db.prepare(`
    SELECT r.*, s.name as student_name, sv.name as service_name, u.full_name as staff_name
    FROM receipts r
    JOIN students s ON s.id = r.student_id
    JOIN services sv ON sv.id = r.service_id
    JOIN users u ON u.id = r.created_by
    WHERE r.is_test = 1
    ORDER BY r.created_at DESC
  `).all();
  res.json({ receipts: rows });
});

router.delete("/test/:id", requireOwner, (req, res) => {
  const receipt = db.prepare("SELECT * FROM receipts WHERE id = ? AND is_test = 1").get(req.params.id);
  if (!receipt) return res.status(404).json({ error: "الإيصال التجريبي غير موجود" });
  try {
    if (receipt.pdf_path && fs.existsSync(receipt.pdf_path)) fs.unlinkSync(receipt.pdf_path);
  } catch (e) {
    console.error("[test-billing] failed to remove PDF file:", e);
  }
  db.prepare("DELETE FROM receipts WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

// A plain staff account can only ever see amounts for receipts it created
// itself (enforced in the search-list route below by stripping amount
// fields for other staff's receipts) -- so the PDF itself, which always
// contains the amount, must respect the same boundary. Without this check
// a staff member could simply guess/increment receipt IDs in the URL and
// open any other staff member's (or the owner's) receipts directly.
function canAccessReceipt(user, receipt) {
  if (user.role === "owner" || user.role === "admin") return true;
  return receipt.created_by === user.id;
}

router.get("/:id/pdf", (req, res) => {
  const receipt = db.prepare("SELECT * FROM receipts WHERE id = ?").get(req.params.id);
  if (!receipt) return res.status(404).send("Not found");
  if (!canAccessReceipt(req.session.user, receipt)) return res.status(403).send("Forbidden");
  res.download(receipt.pdf_path, `receipt_${receipt.receipt_number}.pdf`);
});

// Same file, but served "inline" (Content-Disposition: inline) instead of forcing
// a download -- this lets the browser display it directly (new tab, or a hidden
// iframe) so it can be printed straight from the built-in PDF viewer.
router.get("/:id/pdf/view", (req, res) => {
  const receipt = db.prepare("SELECT * FROM receipts WHERE id = ?").get(req.params.id);
  if (!receipt) return res.status(404).send("Not found");
  if (!canAccessReceipt(req.session.user, receipt)) return res.status(403).send("Forbidden");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="receipt_${receipt.receipt_number}.pdf"`);
  res.sendFile(path.resolve(receipt.pdf_path));
});

router.post("/:id/void", requireOwner, (req, res) => {
  const { reason } = req.body;
  if (!reason || !reason.trim()) return res.status(400).json({ error: "يجب كتابة سبب الإلغاء" });
  const receipt = db.prepare("SELECT * FROM receipts WHERE id = ?").get(req.params.id);
  if (!receipt) return res.status(404).json({ error: "الإيصال غير موجود" });
  if (receipt.voided) return res.status(400).json({ error: "الإيصال ملغى مسبقاً" });

  db.prepare(`
    UPDATE receipts SET voided = 1, void_reason = ?, voided_by = ?, voided_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(reason, req.session.user.id, req.params.id);

  db.prepare("UPDATE dues SET paid = 0, receipt_id = NULL WHERE receipt_id = ?").run(req.params.id);

  res.json({ ok: true });
});

// Search / filter (owner sees amounts; staff sees own entries without totals — enforced on frontend routing,
// but we also strip amount-related fields here if a staff member is not viewing their own scope broadly).
router.get("/", (req, res) => {
  const { student, from, to, staff_id, payment_method, min_amount, max_amount, voided } = req.query;

  let sql = `
    SELECT r.*, s.name as student_name, sv.name as service_name, u.full_name as staff_name
    FROM receipts r
    JOIN students s ON s.id = r.student_id
    JOIN services sv ON sv.id = r.service_id
    JOIN users u ON u.id = r.created_by
    WHERE r.is_test = 0
  `;
  const params = [];

  if (student) { sql += " AND normalize_ar(s.name) LIKE '%' || normalize_ar(?) || '%'"; params.push(student); }
  if (from) { sql += " AND date(r.created_at) >= ?"; params.push(from); }
  if (to) { sql += " AND date(r.created_at) <= ?"; params.push(to); }
  if (staff_id) { sql += " AND r.created_by = ?"; params.push(staff_id); }
  if (payment_method) { sql += " AND r.payment_method = ?"; params.push(payment_method); }
  if (min_amount) { sql += " AND r.amount >= ?"; params.push(min_amount); }
  if (max_amount) { sql += " AND r.amount <= ?"; params.push(max_amount); }
  if (voided === "1") sql += " AND r.voided = 1";
  if (voided === "0") sql += " AND r.voided = 0";

  sql += " ORDER BY r.created_at DESC";

  let rows = db.prepare(sql).all(...params);

  if (req.session.user.role === "staff") {
    rows = rows
      .filter((r) => r.created_by === req.session.user.id)
      .map((r) => ({ ...r, amount: undefined, amount_in_words: undefined }));
  }

  res.json({ receipts: rows });
});

module.exports = router;
