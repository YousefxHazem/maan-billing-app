const dayjs = require("dayjs");
const db = require("../db");

// Ensure a due row exists for the given student for the given month (YYYY-MM).
function ensureDueForMonth(student, yearMonth) {
  const day = Math.min(student.due_day, 28);
  const dueDate = `${yearMonth}-${String(day).padStart(2, "0")}`;
  if (dayjs(dueDate).isBefore(dayjs(student.first_due_date), "day")) return null;

  const existing = db.prepare("SELECT * FROM dues WHERE student_id = ? AND due_date = ?").get(student.id, dueDate);
  if (existing) return existing;

  db.prepare("INSERT INTO dues (student_id, due_date, amount, paid) VALUES (?, ?, ?, 0)").run(student.id, dueDate, student.monthly_fee);
  return db.prepare("SELECT * FROM dues WHERE student_id = ? AND due_date = ?").get(student.id, dueDate);
}

// Generate this month's dues for every active student (auto-repeat monthly).
function generateCurrentMonthDues() {
  const yearMonth = dayjs().format("YYYY-MM");
  // Per-session students have no fixed recurring monthly obligation, so
  // they never get a "due" row generated for them at all -- each of their
  // receipts stands on its own (see routes/payments.js, which skips the
  // due-marking step entirely for these students too).
  const students = db.prepare("SELECT * FROM students WHERE status = 'active' AND billing_type = 'monthly'").all();
  for (const s of students) ensureDueForMonth(s, yearMonth);
}

function overdueList() {
  const today = dayjs().format("YYYY-MM-DD");
  return db.prepare(`
    SELECT d.*, s.name as student_name, s.id as student_id, p.phone as parent_phone
    FROM dues d
    JOIN students s ON s.id = d.student_id
    LEFT JOIN parents p ON p.id = s.parent_id
    WHERE d.paid = 0 AND d.due_date < ? AND s.status = 'active' AND s.billing_type = 'monthly'
    ORDER BY d.due_date ASC
  `).all(today);
}

function expectedThisMonth() {
  const start = dayjs().startOf("month").format("YYYY-MM-DD");
  const end = dayjs().endOf("month").format("YYYY-MM-DD");
  const row = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total FROM dues
    WHERE due_date BETWEEN ? AND ?
  `).get(start, end);
  return row.total;
}

function collectedThisMonth() {
  const start = dayjs().startOf("month").format("YYYY-MM-DD");
  const end = dayjs().endOf("month").format("YYYY-MM-DD");
  const row = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total FROM receipts
    WHERE voided = 0 AND is_test = 0 AND date(created_at) BETWEEN ? AND ?
  `).get(start, end);
  return row.total;
}

module.exports = { ensureDueForMonth, generateCurrentMonthDues, overdueList, expectedThisMonth, collectedThisMonth };
