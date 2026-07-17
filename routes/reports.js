const express = require("express");
const dayjs = require("dayjs");
const ExcelJS = require("exceljs");
const db = require("../db");
const { requireLogin, requireOwner } = require("../lib/auth");
const { overdueList, expectedThisMonth, collectedThisMonth, generateCurrentMonthDues } = require("../lib/dues");
const router = express.Router();

router.use(requireLogin);

router.get("/dashboard", requireOwner, (req, res) => {
  generateCurrentMonthDues();
  const overdue = overdueList();
  const recent = db.prepare(`
    SELECT r.*, s.name as student_name, sv.name as service_name, u.full_name as staff_name
    FROM receipts r
    JOIN students s ON s.id = r.student_id
    JOIN services sv ON sv.id = r.service_id
    JOIN users u ON u.id = r.created_by
    WHERE r.is_test = 0
    ORDER BY r.created_at DESC LIMIT 10
  `).all();

  res.json({
    expected: expectedThisMonth(),
    collected: collectedThisMonth(),
    overdue,
    recent,
    studentCount: db.prepare("SELECT COUNT(*) c FROM students WHERE status='active'").get().c,
  });
});

// Limited overdue view for staff: name + overdue date only, no amounts.
router.get("/overdue-limited", (req, res) => {
  generateCurrentMonthDues();
  const list = overdueList().map((d) => ({
    student_id: d.student_id,
    student_name: d.student_name,
    due_date: d.due_date,
  }));
  res.json({ overdue: list });
});

router.get("/export/receipts.xlsx", requireOwner, async (req, res) => {
  const { student, from, to, staff_id, payment_method, min_amount, max_amount, voided } = req.query;
  let sql = `
    SELECT r.receipt_number, r.created_at, s.name as student_name, sv.name as service_name,
           r.amount, r.payment_method, r.payment_method_other_note, u.full_name as staff_name,
           r.voided, r.void_reason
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

  const rows = db.prepare(sql).all(...params);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("الإيصالات");
  ws.views = [{ rightToLeft: true }];
  ws.columns = [
    { header: "رقم الإيصال", key: "receipt_number", width: 14 },
    { header: "التاريخ", key: "created_at", width: 18 },
    { header: "الطالب", key: "student_name", width: 24 },
    { header: "الخدمة", key: "service_name", width: 24 },
    { header: "المبلغ (BHD)", key: "amount", width: 14 },
    { header: "طريقة الدفع", key: "payment_method", width: 14 },
    { header: "ملاحظة", key: "payment_method_other_note", width: 18 },
    { header: "الموظف", key: "staff_name", width: 18 },
    { header: "ملغى", key: "voided", width: 10 },
    { header: "سبب الإلغاء", key: "void_reason", width: 22 },
  ];
  ws.getRow(1).font = { bold: true };
  const methodAr = { cash: "كاش", benefit: "بنفت", other: "أخرى" };
  rows.forEach((r) => ws.addRow({ ...r, payment_method: methodAr[r.payment_method] || r.payment_method, voided: r.voided ? "نعم" : "لا" }));

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", "attachment; filename=receipts_export.xlsx");
  await wb.xlsx.write(res);
  res.end();
});

router.get("/export/monthly.xlsx", requireOwner, async (req, res) => {
  const month = req.query.month || dayjs().format("YYYY-MM");
  const start = `${month}-01`;
  const end = dayjs(start).endOf("month").format("YYYY-MM-DD");

  const receipts = db.prepare(`
    SELECT r.receipt_number, r.created_at, s.name as student_name, sv.name as service_name,
           r.amount, r.payment_method, u.full_name as staff_name
    FROM receipts r
    JOIN students s ON s.id = r.student_id
    JOIN services sv ON sv.id = r.service_id
    JOIN users u ON u.id = r.created_by
    WHERE r.voided = 0 AND r.is_test = 0 AND date(r.created_at) BETWEEN ? AND ?
    ORDER BY r.created_at
  `).all(start, end);

  const overdue = db.prepare(`
    SELECT s.name as student_name, d.due_date, d.amount
    FROM dues d JOIN students s ON s.id = d.student_id
    WHERE d.paid = 0 AND d.due_date BETWEEN ? AND ?
  `).all(start, end);

  const total = receipts.reduce((sum, r) => sum + r.amount, 0);

  const wb = new ExcelJS.Workbook();
  const summary = wb.addWorksheet("ملخص الشهر");
  summary.views = [{ rightToLeft: true }];
  summary.addRow(["الشهر", month]);
  summary.addRow(["إجمالي المحصّل (BHD)", total.toFixed(3)]);
  summary.addRow(["عدد الإيصالات", receipts.length]);
  summary.addRow(["عدد المتأخرين عن الدفع", overdue.length]);
  summary.getColumn(1).font = { bold: true };
  summary.getColumn(1).width = 26;
  summary.getColumn(2).width = 20;

  const receiptsSheet = wb.addWorksheet("الإيصالات");
  receiptsSheet.views = [{ rightToLeft: true }];
  receiptsSheet.columns = [
    { header: "رقم الإيصال", key: "receipt_number", width: 14 },
    { header: "التاريخ", key: "created_at", width: 18 },
    { header: "الطالب", key: "student_name", width: 24 },
    { header: "الخدمة", key: "service_name", width: 24 },
    { header: "المبلغ (BHD)", key: "amount", width: 14 },
    { header: "الموظف", key: "staff_name", width: 18 },
  ];
  receiptsSheet.getRow(1).font = { bold: true };
  receipts.forEach((r) => receiptsSheet.addRow(r));

  const overdueSheet = wb.addWorksheet("المتأخرون عن الدفع");
  overdueSheet.views = [{ rightToLeft: true }];
  overdueSheet.columns = [
    { header: "الطالب", key: "student_name", width: 24 },
    { header: "تاريخ الاستحقاق", key: "due_date", width: 18 },
    { header: "المبلغ (BHD)", key: "amount", width: 14 },
  ];
  overdueSheet.getRow(1).font = { bold: true };
  overdue.forEach((o) => overdueSheet.addRow(o));

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename=monthly_report_${month}.xlsx`);
  await wb.xlsx.write(res);
  res.end();
});

module.exports = router;
