# Ma'an Billing & Receipts

A local-first billing and receipt management system built for **Ma'an Center for Special Education** (Bahrain) to replace manual, paper-based tracking of student fees and payments. Runs entirely on the center's own computer — no cloud dependency, no internet connection required.

> This repository is a public, sanitized version of a real production system. All client data (student names, parent contact info, payment records, receipt PDFs, and the live database) has been removed and replaced with clearly-labeled demo data so the app can be explored safely.

## What it does

- Tracks students, their guardians, and monthly billing plans (fixed monthly fee or per-session)
- Auto-generates each month's dues for active students
- Records payments and instantly produces an official, print-ready PDF receipt — including correctly shaped and joined Arabic text on the center's own receipt template
- Sequentially numbers receipts and keeps a running ledger, with support for voiding a receipt (with a reason) if a mistake is made
- Role-based accounts (owner / co-admin / staff) with the owner able to manage staff logins
- Automatic daily backups of the database and generated receipts to local and Dropbox-synced folders
- Reports view for reviewing payment history and outstanding dues

## Tech stack

- **Backend:** Node.js, Express, better-sqlite3 (SQLite)
- **PDF generation:** Python (ReportLab + Arabic-reshaper + python-bidi) invoked from Node, to correctly render right-to-left Arabic text onto the receipt template
- **Frontend:** Vanilla JS single-page app served as static files (no framework/build step)
- **Auth:** Session-based, bcrypt password hashing

## Running it locally

Requires Node.js and Python 3 installed.

```bash
npm install
pip install -r requirements.txt

npm start
```

The app seeds a demo account and demo students automatically on first run:

- Username: `owner`
- Password: `owner123`

(Change this immediately if you ever point this at real data — see `.env.example` for the session secret you should set.)

Then open `http://localhost:3000`.

On Windows, `start.bat` handles the install + launch in one double-click.

## Project structure

```
routes/     Express route handlers (auth, students, payments, reports, admin)
lib/        Business logic: due-date generation, PDF receipt filling, backups
public/     Static frontend (HTML/CSS/JS)
templates/  Blank receipt PDF template + Arabic fonts
data/       Runtime SQLite DB + generated receipts (gitignored, created on first run)
```

## Notes for reviewers

This was built and delivered as a real freelance project for a special-education center that needed something simple, offline-friendly, and staff could use without training. The Arabic PDF text rendering (shaping + bidi reordering) was the trickiest part — Node has no reliable native support for it, hence the small Python bridge just for that one step.
