const fs = require("fs");
const path = require("path");
const cron = require("node-cron");
const db = require("../db");

const RECEIPTS_DIR = path.join(__dirname, "..", "data", "receipts");

// Three independent backup destinations, chosen so a single failure (a dead
// hard drive, a stolen laptop, a disconnected network device) can't take out
// every copy at once:
//   - DESKTOP_BACKUP_DIR: a folder on the admin PC's own Desktop.
//   - NETWORK_BACKUP_DIR: a folder on the MyCloud network storage device,
//     which lives on different physical hardware than the admin PC itself.
//   - ONEDRIVE_BACKUP_DIR: a folder inside the admin PC's OneDrive, which
//     syncs itself off-site automatically once the OneDrive app is signed
//     in -- no extra code needed here, it's just a normal local folder that
//     happens to live inside the synced OneDrive directory.
// NETWORK_BACKUP_DIR is a UNC path (two backslashes, device name, share,
// then folder) rather than a mapped drive letter (like "Z:") on purpose --
// mapped drive letters can silently disconnect or fail to reconnect after a
// restart, which is exactly what happened here. A UNC path always reaches the same shared folder over
// the network directly, with no drive-mapping step that can go stale.
// ONEDRIVE_BACKUP_DIR below is a best guess ("C:\Users\admin\OneDrive\...").
// Personal OneDrive accounts use that exact folder name, but a work/school
// account can name it "OneDrive - <Organization Name>" instead -- open File
// Explorer on the admin PC, check the real OneDrive folder name under
// C:\Users\admin\, and update the constant below to match if it differs.
// If any device name or folder path ever changes, this is the only place
// that needs updating.
const DESKTOP_BACKUP_DIR = "C:\\Users\\admin\\Desktop\\maan-billing-backups";
const NETWORK_BACKUP_DIR = "\\\\MYCLOUD-1DHJSY\\osamamadbooly\\bill system backup";
const ONEDRIVE_BACKUP_DIR = "C:\\Users\\admin\\OneDrive\\maan-billing-backups";

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
}

// Receipt PDFs are never modified once created (only their "voided" flag in
// the database changes), so backing them up is just a matter of copying over
// any file that isn't already present at the destination -- no need to
// re-copy the whole folder on every run. This keeps a full, ever-growing
// mirror of every receipt ever issued inside each backup location, alongside
// the database snapshot.
function syncReceiptsInto(destDir) {
  if (!fs.existsSync(RECEIPTS_DIR)) return { copied: 0 };
  const receiptsBackupDir = path.join(destDir, "receipts");
  if (!fs.existsSync(receiptsBackupDir)) fs.mkdirSync(receiptsBackupDir, { recursive: true });
  let copied = 0;
  for (const fileName of fs.readdirSync(RECEIPTS_DIR)) {
    const src = path.join(RECEIPTS_DIR, fileName);
    const dest = path.join(receiptsBackupDir, fileName);
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
      copied++;
    }
  }
  return { copied };
}

function recordBackupSuccess(fileName) {
  // Stored the same way as every other timestamp in this app ("YYYY-MM-DD
  // HH:MM:SS" in local time, via SQLite's own clock) rather than
  // toISOString() (which is always UTC) -- keeping one consistent format
  // means the frontend can display every timestamp in the app the same way
  // without needing to know which ones are UTC and which are local.
  const at = db.prepare("SELECT datetime('now', 'localtime') as at").get().at;
  const upsert = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  upsert.run("last_backup_at", at);
  upsert.run("last_backup_file", fileName);
  return at;
}

function getLastBackupInfo() {
  const at = db.prepare("SELECT value FROM settings WHERE key = 'last_backup_at'").get();
  const file = db.prepare("SELECT value FROM settings WHERE key = 'last_backup_file'").get();
  return { at: at ? at.value : null, fileName: file ? file.value : null };
}

// The live database runs in WAL mode (see db.js), which means recently
// committed data can sit in the separate maan.db-wal file for a while before
// SQLite folds it into the main maan.db file on its own schedule. A plain
// file copy of just maan.db can therefore silently produce a backup that's
// missing the most recent receipts (or, on a quiet day, even the whole
// schema) -- copyFileSync doesn't know anything about the WAL file. Using
// better-sqlite3's db.backup() instead goes through SQLite's own online
// backup API, which always includes anything in the WAL, so the resulting
// file is a complete, self-contained, correct snapshot no matter when it runs.
// Each destination is backed up independently, inside its own try/catch --
// on purpose. Earlier this only had two destinations and one shared loop, so
// a single destination failing (e.g. a disconnected network drive) threw
// partway through and silently skipped every destination after it in the
// list, including ones that were perfectly reachable. With three
// destinations now in play that risk only grows, so a failure in any one of
// them is caught and recorded on its own, and the others still get their
// backup this run. The whole operation only counts as a failure if every
// single destination failed.
async function runBackup() {
  const stamp = timestamp();
  const fileName = `maan_backup_${stamp}.db`;
  const destinations = [
    { label: "سطح المكتب", dir: DESKTOP_BACKUP_DIR },
    { label: "الشبكة (MyCloud)", dir: NETWORK_BACKUP_DIR },
    { label: "OneDrive", dir: ONEDRIVE_BACKUP_DIR },
  ];

  const results = [];
  for (const dest of destinations) {
    try {
      if (!fs.existsSync(dest.dir)) fs.mkdirSync(dest.dir, { recursive: true });
      await db.backup(path.join(dest.dir, fileName));
      syncReceiptsInto(dest.dir);
      results.push({ label: dest.label, ok: true });
    } catch (e) {
      console.error(`[backup] failed for ${dest.label}:`, e);
      results.push({ label: dest.label, ok: false, error: e.message });
    }
  }

  const failed = results.filter((r) => !r.ok);
  if (failed.length === results.length) {
    // Every destination failed -- nothing was backed up this run at all.
    throw new Error(failed.map((r) => `${r.label}: ${r.error}`).join(" | "));
  }

  const at = recordBackupSuccess(fileName);
  return { fileName, at, results };
}

function scheduleDailyBackup() {
  // Every day at 19:50 (7:50 PM)
  cron.schedule("50 19 * * *", async () => {
    try {
      const res = await runBackup();
      console.log("[backup] automatic backup complete:", res.fileName);
    } catch (e) {
      console.error("[backup] failed:", e);
    }
  });
}

module.exports = {
  runBackup, scheduleDailyBackup, getLastBackupInfo,
  DESKTOP_BACKUP_DIR, NETWORK_BACKUP_DIR, ONEDRIVE_BACKUP_DIR,
};
