const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const OUT_DIR = path.join(__dirname, "..", "data", "receipts");
if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

const PY_SCRIPT = path.join(__dirname, "fill_receipt.py");
const PYTHON_BIN = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");

// Renders Arabic text to crisp raster images (PIL/FreeType) and composites them onto
// the real template PDF. This avoids pdf-lib's lack of Arabic shaping support, which
// produced broken/disconnected letters when tested against the real template.
async function fillReceipt({
  receiptNumber, dateStr, parentName, serviceName,
  amount, amountWords, paymentMethod, otherNote, isTest,
}) {
  const fileName = `receipt_${receiptNumber}.pdf`;
  const outPath = path.join(OUT_DIR, fileName);

  const payload = JSON.stringify({
    receiptNumber, dateStr, parentName, serviceName,
    amount, amountWords, paymentMethod, otherNote: otherNote || "",
    isTest: !!isTest,
    outPath,
  });

  try {
    execFileSync(PYTHON_BIN, [PY_SCRIPT, payload], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const stderr = e.stderr ? e.stderr.toString() : e.message;
    throw new Error("تعذر إنشاء ملف الإيصال (Python): " + stderr);
  }

  return outPath;
}

module.exports = { fillReceipt };
