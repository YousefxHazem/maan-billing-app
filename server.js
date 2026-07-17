const express = require("express");
const session = require("express-session");
const path = require("path");
const { seed } = require("./seed");
const { scheduleDailyBackup } = require("./lib/backup");
const { generateCurrentMonthDues } = require("./lib/dues");

seed();
generateCurrentMonthDues();
scheduleDailyBackup();

const app = express();
app.use(express.json());
app.use(session({
  secret: process.env.SESSION_SECRET || "dev-only-secret-change-me",
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 12 }, // 12h
}));

app.use("/api/auth", require("./routes/auth"));
app.use("/api/students", require("./routes/students"));
app.use("/api/payments", require("./routes/payments"));
app.use("/api/reports", require("./routes/reports"));
app.use("/api/admin", require("./routes/admin"));

app.use(express.static(path.join(__dirname, "public")));

app.use((req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Safety net: catches anything that slips past a route's own validation (e.g.
// a SQLite CHECK constraint violation from an unexpected value) so the
// response is always a clean JSON error instead of Express's default
// handler, which dumps a full stack trace -- including real server file
// paths -- straight into the HTTP response body.
app.use((err, req, res, next) => {
  console.error("[unhandled error]", err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "حدث خطأ غير متوقع في الخادم" });
});

const PORT = process.env.PORT || 3000;
const HOST = "0.0.0.0"; // listen on LAN too, not just localhost
app.listen(PORT, HOST, () => {
  console.log(`\n  نظام إيصالات مركز معا يعمل الآن`);
  console.log(`  افتح المتصفح على: http://localhost:${PORT}\n`);
});
