// Convert a number (0 - 999,999) into Arabic words.
const ones = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة"];
const onesFem = ["", "إحدى", "اثنتان", "ثلاث", "أربع", "خمس", "ست", "سبع", "ثمان", "تسع"];
const teens = ["عشرة", "أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر", "خمسة عشر", "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر"];
const tens = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
const hundreds = ["", "مئة", "مئتان", "ثلاثمئة", "أربعمئة", "خمسمئة", "ستمئة", "سبعمئة", "ثمانمئة", "تسعمئة"];

function threeDigits(n, fem) {
  const parts = [];
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const o = n % 10;
  if (h) parts.push(hundreds[h]);
  const rem = n % 100;
  if (rem >= 10 && rem <= 19) {
    parts.push(teens[rem - 10]);
  } else {
    if (o) parts.push(fem ? onesFem[o] : ones[o]);
    if (t) parts.push(tens[t]);
  }
  return parts.join(" و");
}

function numberToArabicWords(n, fem = false) {
  n = Math.floor(n);
  if (n === 0) return "صفر";
  if (n < 0) return "سالب " + numberToArabicWords(-n, fem);

  const chunks = [];
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;

  if (thousands) {
    if (thousands === 1) chunks.push("ألف");
    else if (thousands === 2) chunks.push("ألفان");
    else if (thousands >= 3 && thousands <= 10) chunks.push(threeDigits(thousands, false) + " آلاف");
    else chunks.push(threeDigits(thousands, false) + " ألفاً");
  }
  if (rest) chunks.push(threeDigits(rest, fem));

  return chunks.join(" و");
}

// BHD amount -> full Arabic sentence including fils, matching receipt convention:
// "مئة وأربعون ديناراً بحرينياً وخمسمائة فلس فقط لا غير"
function amountToArabicWords(amount) {
  const dinars = Math.floor(amount + 1e-9);
  const fils = Math.round((amount - dinars) * 1000);

  const dinarWord = dinars === 1 ? "دينار بحريني واحد" : dinars === 2 ? "ديناران بحرينيان" : dinars >= 3 && dinars <= 10 ? numberToArabicWords(dinars) + " دنانير بحرينية" : numberToArabicWords(dinars) + " ديناراً بحرينياً";

  let sentence = dinars > 0 ? dinarWord : "";

  if (fils > 0) {
    const filsWord = numberToArabicWords(fils) + " فلساً";
    sentence = sentence ? sentence + " و" + filsWord : filsWord;
  }
  if (!sentence) sentence = "صفر دينار بحريني";

  return sentence + " فقط لا غير";
}

module.exports = { numberToArabicWords, amountToArabicWords };
