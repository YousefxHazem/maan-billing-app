const state = { user: null, services: [], students: [] };

async function api(path, opts = {}) {
  const res = await fetch("/api" + path, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "حدث خطأ");
  return data;
}

const app = document.getElementById("app");
const methodAr = { cash: "كاش", benefit: "بنفت", other: "أخرى" };

// Both the real owner and any staff member promoted to co-admin ("admin"
// role) get full owner-level access in the UI. Only the real "owner" role
// can grant/revoke that co-admin power (see renderStaffAdmin).
function isOwnerLike(user) { return user.role === "owner" || user.role === "admin"; }
function roleLabelAr(role) {
  if (role === "owner") return "مدير المركز";
  if (role === "admin") return "مدير مشارك";
  return "موظف";
}

function fmt(n) { return Number(n).toFixed(3); }

function fmtDateTime(sqlDateTime) {
  if (!sqlDateTime) return null;
  // The backend always sends "YYYY-MM-DD HH:MM:SS" already in local time (see
  // db.js / routes/payments.js). We parse it with a plain regex instead of
  // `new Date(sqlDateTime)` on purpose: that non-ISO, space-separated format
  // isn't covered by the ECMAScript spec, so different browsers are free to
  // interpret it differently (some as local time, some as UTC) -- which could
  // silently reintroduce a several-hour offset depending on the browser. A
  // direct string parse has no timezone interpretation to get wrong.
  const m = String(sqlDateTime).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return sqlDateTime;
  const [, y, mo, da, h, mi] = m;
  return `${y}-${mo}-${da} ${h}:${mi}`;
}

// Mirrors db.js's normalize_ar SQL function, so client-side filtering (the
// students list) matches the same loose Arabic letter-variant rules as the
// server-side receipts search (e.g. "احمد" matches "أحمد").
function normalizeArabicClient(text) {
  return String(text || "")
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ـ/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}


async function boot() {
  try {
    const { user } = await api("/auth/me");
    state.user = user;
  } catch (e) { state.user = null; }
  if (state.user) renderApp("dashboard"); else renderLogin();
}

function renderLogin(errorMsg) {
  app.innerHTML = `
    <div class="login-wrap">
      <div class="login-box">
        <img src="/img/logo.png" alt="شعار مركز معا" class="login-logo" />
        <h1>نظام إيصالات مركز معا</h1>
        <p class="sub">تسجيل الدخول</p>
        ${errorMsg ? `<div class="msg error">${errorMsg}</div>` : ""}
        <form id="loginForm" class="stacked" style="text-align:right">
          <div><label>اسم المستخدم</label><input name="username" required /></div>
          <div><label>كلمة المرور</label><input type="password" name="password" required /></div>
          <button class="primary" type="submit" style="width:100%">دخول</button>
        </form>
      </div>
    </div>
  `;
  document.getElementById("loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const { user } = await api("/auth/login", { method: "POST", body: { username: fd.get("username"), password: fd.get("password") } });
      state.user = user;
      renderApp("dashboard");
    } catch (err) { renderLogin(err.message); }
  };
}

function shellTabs() {
  if (isOwnerLike(state.user)) {
    return [
      ["dashboard", "لوحة القيادة"],
      ["newpayment", "إنشاء إيصال"],
      ["students", "الطلاب"],
      ["services", "الخدمات"],
      ["search", "البحث والإيصالات"],
      ["reports", "التقارير"],
      ["staff", "إدارة الموظفين"],
      ["backup", "النسخ الاحتياطي"],
      ["testbilling", "اختبار الفوترة"],
    ];
  }
  return [
    ["dashboard", "الرئيسية"],
    ["newpayment", "إنشاء إيصال"],
    ["search", "إيصالاتي"],
  ];
}

function renderApp(tab) {
  const tabs = shellTabs();
  app.innerHTML = `
    <header class="topbar">
      <h1><img src="/img/logo.png" alt="شعار مركز معا" class="brand-logo" />نظام إيصالات مركز معا للتربية الخاصة</h1>
      <div class="user-info">
        <span>${state.user.full_name} (${roleLabelAr(state.user.role)})</span>
        <button id="changePasswordBtn">تغيير كلمة المرور</button>
        <button id="logoutBtn">تسجيل الخروج</button>
      </div>
    </header>
    <nav class="tabs">
      ${tabs.map(([id, label]) => `<button data-tab="${id}" class="${id === tab ? "active" : ""}">${label}</button>`).join("")}
    </nav>
    <main id="main"></main>
  `;
  document.getElementById("logoutBtn").onclick = async () => { await api("/auth/logout", { method: "POST" }); state.user = null; renderLogin(); };
  document.getElementById("changePasswordBtn").onclick = () => renderApp("changePassword");
  document.querySelectorAll("nav.tabs button").forEach((btn) => {
    btn.onclick = () => renderApp(btn.dataset.tab);
  });
  const main = document.getElementById("main");
  const renderers = {
    dashboard: isOwnerLike(state.user) ? renderOwnerDashboard : renderStaffHome,
    newpayment: renderNewPayment,
    students: renderStudents,
    services: renderServices,
    search: renderSearch,
    reports: renderReports,
    staff: renderStaffAdmin,
    backup: renderBackup,
    testbilling: renderTestBilling,
    changePassword: renderChangePassword,
  };
  (renderers[tab] || renderOwnerDashboard)(main);
}

// Every account type (owner, co-admin, staff) can change its own password
// through this form -- reachable via the "تغيير كلمة المرور" button in the
// topbar rather than the main nav tabs, since it's an account action, not a
// section of the app. Uses the existing /auth/change-password endpoint,
// which previously had no UI calling it at all.
async function renderChangePassword(main) {
  main.innerHTML = `
    <div class="card" style="max-width:420px">
      <h2>تغيير كلمة المرور</h2>
      <div id="msgArea"></div>
      <form id="changePasswordForm" class="stacked">
        <div><label>كلمة المرور الحالية</label><input type="password" name="oldPassword" required /></div>
        <div><label>كلمة المرور الجديدة</label><input type="password" name="newPassword" required minlength="4" /></div>
        <div><label>تأكيد كلمة المرور الجديدة</label><input type="password" name="confirmPassword" required minlength="4" /></div>
        <button class="primary" type="submit">تغيير كلمة المرور</button>
      </form>
    </div>
  `;
  document.getElementById("changePasswordForm").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msgArea = document.getElementById("msgArea");
    const oldPassword = fd.get("oldPassword");
    const newPassword = fd.get("newPassword");
    const confirmPassword = fd.get("confirmPassword");
    if (newPassword !== confirmPassword) {
      msgArea.innerHTML = `<div class="msg error">كلمة المرور الجديدة وتأكيدها غير متطابقين.</div>`;
      return;
    }
    try {
      await api("/auth/change-password", { method: "POST", body: { oldPassword, newPassword } });
      msgArea.innerHTML = `<div class="msg success">تم تغيير كلمة المرور بنجاح.</div>`;
      e.target.reset();
    } catch (err) {
      msgArea.innerHTML = `<div class="msg error">${err.message}</div>`;
    }
  };
}

async function renderOwnerDashboard(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  const d = await api("/reports/dashboard");
  const pct = d.expected > 0 ? Math.min(100, Math.round((d.collected / d.expected) * 100)) : 0;
  main.innerHTML = `
    <div class="card stat-strip">
      <div class="stat">
        <div class="stat-label">المتوقع هذا الشهر</div>
        <div class="stat-value">${fmt(d.expected)} د.ب</div>
      </div>
      <div class="stat">
        <div class="stat-label">المحصّل هذا الشهر</div>
        <div class="stat-value">${fmt(d.collected)} د.ب</div>
        <div class="progress-bar"><div class="fill" style="width:${pct}%"></div></div>
        <div class="stat-sub">${pct}% من المتوقع</div>
      </div>
      <div class="stat">
        <div class="stat-label">المتأخرون عن الدفع</div>
        <div class="stat-value${d.overdue.length > 0 ? " stat-danger" : ""}">${d.overdue.length}</div>
      </div>
      <div class="stat">
        <div class="stat-label">الطلاب النشطون</div>
        <div class="stat-value">${d.studentCount}</div>
      </div>
    </div>

    <div class="card">
      <h2>الطلاب المتأخرون عن الدفع</h2>
      ${d.overdue.length === 0 ? "<p class='muted'>لا يوجد متأخرون</p>" : `
      <table><thead><tr><th>الطالب</th><th>تاريخ الاستحقاق</th><th>المبلغ</th><th>هاتف ولي الأمر</th></tr></thead>
      <tbody>${d.overdue.map(o => `<tr class="row-late"><td>${o.student_name}</td><td>${o.due_date}</td><td>${fmt(o.amount)} د.ب</td><td>${o.parent_phone || "—"}</td></tr>`).join("")}</tbody></table>
      `}
    </div>

    <div class="card">
      <h2>آخر الإيصالات</h2>
      <table><thead><tr><th>رقم</th><th>التاريخ والوقت</th><th>الطالب</th><th>الخدمة</th><th>المبلغ</th><th>الموظف</th><th>الحالة</th></tr></thead>
      <tbody>${d.recent.map(r => `<tr>
        <td>${r.receipt_number}</td><td>${fmtDateTime(r.created_at)}</td><td>${r.student_name}</td><td>${r.service_name}</td>
        <td>${fmt(r.amount)} د.ب</td><td>${r.staff_name}</td>
        <td>${r.voided ? '<span class="badge voided">ملغى</span>' : '<span class="badge ok">ساري</span>'}</td>
      </tr>`).join("")}</tbody></table>
    </div>
  `;
}

async function renderStaffHome(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  const { overdue } = await api("/reports/overdue-limited");
  main.innerHTML = `
    <div class="card">
      <h2>تنبيهات: طلاب متأخرون عن الدفع</h2>
      ${overdue.length === 0 ? "<p class='muted'>لا يوجد متأخرون</p>" : `
      <div class="notif-list">
        ${overdue.map(o => `<div class="notif-item" data-name="${o.student_name}" data-date="${o.due_date}">
          <strong style="color:var(--danger)">${o.student_name}</strong> — متأخر منذ ${o.due_date}
        </div>`).join("")}
      </div>`}
    </div>
  `;
  main.querySelectorAll(".notif-item").forEach(el => {
    el.onclick = () => alert(`الطالب: ${el.dataset.name}\nتاريخ الاستحقاق: ${el.dataset.date}\n\n(بدون تفاصيل المبلغ)`);
  });
}

async function loadLookups() {
  const [{ students }, { services }, { overdue }] = await Promise.all([
    api("/students"), api("/payments/services"), api("/reports/overdue-limited"),
  ]);
  state.students = students;
  state.services = services;
  state.overdueStudentIds = new Set(overdue.map(o => o.student_id));
}

async function renderNewPayment(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  await loadLookups();
  const activeStudents = state.students.filter(s => s.status === "active");
  main.innerHTML = `
    <div class="card" style="max-width:520px">
      <h2>إنشاء إيصال جديد (يُنشئ الإيصال تلقائياً عند الحفظ)</h2>
      <div id="msgArea"></div>
      <form id="payForm" class="stacked">
        <div><label>الطالب</label>
          <select name="student_id" required>
            <option value="">اختر الطالب</option>
            ${activeStudents.map(s => {
              const late = state.overdueStudentIds.has(s.id);
              const label = late ? `${s.name} (${s.parent_name}) — متأخر` : `${s.name} (${s.parent_name})`;
              return `<option value="${s.id}" ${late ? 'style="color:#b3382c;font-weight:700"' : ""}>${label}</option>`;
            }).join("")}
          </select>
          ${activeStudents.some(s => state.overdueStudentIds.has(s.id)) ? '<div class="muted" style="color:var(--danger);margin-top:4px">الأسماء المكتوب بجانبها "متأخر" لم تسدد دفعتها في موعدها</div>' : ""}
        </div>
        <div><label>الخدمة</label>
          <select name="service_id" required>
            <option value="">اختر الخدمة</option>
            ${state.services.map(s => `<option value="${s.id}">${s.name}</option>`).join("")}
          </select>
        </div>
        <div><label>ملاحظة إضافية على الخدمة (اختياري)</label><input name="service_note" placeholder="مثال: تخفيض خاص" /></div>
        <p class="muted" style="margin-top:-8px">تُطبع بجانب اسم الخدمة بين قوسين، دون تغيير اسم الخدمة نفسه في قائمة الخدمات.</p>
        <div><label>استلمنا من (اختياري)</label><input name="recipient_override" placeholder="اتركه فارغاً لاستخدام اسم الطالب تلقائياً" /></div>
        <p class="muted" style="margin-top:-8px">اكتب هنا فقط إذا كان المستلم منه جهة أو شخصاً آخر غير الطالب نفسه (مثل جهة راعية).</p>
        <div><label>المبلغ (BHD)</label><input type="number" step="0.001" min="0.001" name="amount" required /></div>
        <div><label>طريقة الدفع</label>
          <select name="payment_method" id="pmSelect" required>
            <option value="cash">كاش</option>
            <option value="benefit">بنفت</option>
            <option value="other">أخرى</option>
          </select>
        </div>
        <div id="otherNoteWrap" style="display:none"><label>حدد طريقة الدفع الأخرى</label><input name="payment_method_other_note" /></div>
        <div><label>التاريخ (اختياري)</label><input type="date" name="date" /></div>
        <div><label>الوقت (اختياري)</label><input type="time" name="time" /></div>
        <p class="muted" style="margin-top:-8px">اتركهما فارغين لاستخدام الوقت الحالي تلقائياً. إذا أدخلت التاريخ فقط بدون وقت، سيُستخدم الوقت الحالي مع ذلك التاريخ.</p>
        <button class="primary" type="submit">حفظ وإنشاء الإيصال</button>
      </form>
    </div>
    <div id="receiptResult"></div>
  `;
  document.getElementById("pmSelect").onchange = (e) => {
    document.getElementById("otherNoteWrap").style.display = e.target.value === "other" ? "block" : "none";
  };
  document.getElementById("payForm").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    const msgArea = document.getElementById("msgArea");
    try {
      const { receipt } = await api("/payments", { method: "POST", body });
      msgArea.innerHTML = `<div class="msg success">تم إنشاء الإيصال رقم ${receipt.receipt_number} بنجاح.</div>`;
      document.getElementById("receiptResult").innerHTML = `
        <div class="card">
          <a class="secondary" style="text-decoration:none;display:inline-block;padding:9px 18px;border:1px solid #1F4E78;border-radius:6px;color:#1F4E78"
             href="/api/payments/${receipt.id}/pdf/view" target="_blank">عرض / تحميل الإيصال (PDF)</a>
        </div>`;
      e.target.reset();
      document.getElementById("otherNoteWrap").style.display = "none";
    } catch (err) {
      msgArea.innerHTML = `<div class="msg error">${err.message}</div>`;
    }
  };
}

// Shared with the read-only badge and the edit-mode <select> so the three
// student statuses (active / graduated / service ended) are labeled the
// same way everywhere in the UI.
const STUDENT_STATUS_LABELS = { active: "نشط", healed: "متخرج", ended: "انهى الخدمة" };
const STUDENT_STATUS_BADGE_CLASS = { active: "ok", healed: "voided", ended: "ended" };
function statusBadge(status) {
  const label = STUDENT_STATUS_LABELS[status] || status;
  const cls = STUDENT_STATUS_BADGE_CLASS[status] || "voided";
  return `<span class="badge ${cls}">${label}</span>`;
}

function billingTypeLabel(billingType) {
  return billingType === "per_session" ? "بالجلسة" : "شهري";
}

function renderStudentRow(s) {
  return `<tr data-student-row="${s.id}">
    <td class="col-name">${s.name}</td>
    <td class="col-parent">${s.parent_name}</td>
    <td class="col-fee">${fmt(s.monthly_fee)} د.ب</td>
    <td class="col-billing">${billingTypeLabel(s.billing_type)}</td>
    <td class="col-dueday">${s.billing_type === "per_session" ? "—" : s.due_day}</td>
    <td class="col-firstdue">${s.billing_type === "per_session" ? "—" : s.first_due_date}</td>
    <td class="col-status">${statusBadge(s.status)}</td>
    <td class="col-actions">
      <button class="secondary small" data-edit-student="${s.id}">تعديل</button>
      <button class="danger small" data-delete-student="${s.id}">حذف</button>
    </td>
  </tr>`;
}

function wireStudentRows(main, students, parents) {
  main.querySelectorAll("[data-edit-student]").forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.editStudent;
      const student = students.find(s => String(s.id) === String(id));
      const row = main.querySelector(`[data-student-row="${id}"]`);

      row.querySelector(".col-name").innerHTML = `<input type="text" class="e-name" value="${student.name}" style="width:120px" />`;
      row.querySelector(".col-parent").innerHTML = `<select class="e-parent">${parents.map(p => `<option value="${p.id}" ${p.id === student.parent_id ? "selected" : ""}>${p.name}</option>`).join("")}</select>`;
      row.querySelector(".col-fee").innerHTML = `<input type="number" step="0.001" class="e-fee" value="${student.monthly_fee}" style="width:90px" />`;
      row.querySelector(".col-billing").innerHTML = `
        <select class="e-billing">
          <option value="monthly" ${student.billing_type !== "per_session" ? "selected" : ""}>شهري</option>
          <option value="per_session" ${student.billing_type === "per_session" ? "selected" : ""}>بالجلسة</option>
        </select>`;
      row.querySelector(".col-dueday").innerHTML = `<input type="number" min="1" max="28" class="e-dueday" value="${student.due_day}" style="width:60px" />`;
      row.querySelector(".col-firstdue").innerHTML = `<input type="date" class="e-firstdue" value="${student.first_due_date}" style="width:140px" />`;
      row.querySelector(".col-status").innerHTML = `
        <select class="e-status">
          <option value="active" ${student.status === "active" ? "selected" : ""}>نشط</option>
          <option value="healed" ${student.status === "healed" ? "selected" : ""}>متخرج</option>
          <option value="ended" ${student.status === "ended" ? "selected" : ""}>انهى الخدمة</option>
        </select>`;
      row.querySelector(".col-actions").innerHTML = `
        <button class="primary small" data-save-student="${id}">حفظ</button>
        <button class="secondary small" data-cancel-student="${id}">إلغاء</button>`;

      row.querySelector("[data-save-student]").onclick = async () => {
        try {
          await api(`/students/${id}`, { method: "PUT", body: {
            name: row.querySelector(".e-name").value.trim(),
            parent_id: row.querySelector(".e-parent").value,
            monthly_fee: row.querySelector(".e-fee").value,
            billing_type: row.querySelector(".e-billing").value,
            due_day: row.querySelector(".e-dueday").value,
            status: row.querySelector(".e-status").value,
            first_due_date: row.querySelector(".e-firstdue").value,
          }});
          renderStudents(main);
        } catch (err) { alert(err.message); }
      };
      row.querySelector("[data-cancel-student]").onclick = () => renderStudents(main);
    };
  });

  main.querySelectorAll("[data-delete-student]").forEach(btn => {
    btn.onclick = async () => {
      if (!confirm("هل أنت متأكد من حذف هذا الطالب؟ لا يمكن التراجع عن هذا الإجراء.")) return;
      try {
        await api(`/students/${btn.dataset.deleteStudent}`, { method: "DELETE" });
        renderStudents(main);
      } catch (err) { alert(err.message); }
    };
  });
}

async function renderStudents(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  const [{ students }, { parents }] = await Promise.all([api("/students"), api("/students/parents")]);
  main.innerHTML = `
    <div class="card">
      <h2>إضافة طالب جديد</h2>
      <div id="msgArea"></div>
      <form id="studentForm" class="stacked">
        <div><label>اسم الطالب</label><input name="name" required /></div>
        <div><label>ولي الأمر</label>
          <select name="parent_id" id="parentSelect">
            <option value="">اختر ولي أمر موجود</option>
            ${parents.map(p => `<option value="${p.id}">${p.name}</option>`).join("")}
          </select>
        </div>
        <div class="row"><span class="muted">أو أضف ولي أمر جديد:</span></div>
        <div><label>اسم ولي الأمر الجديد</label><input name="new_parent_name" /></div>
        <div><label>هاتف ولي الأمر</label><input name="new_parent_phone" /></div>
        <div><label id="feeLabel">الرسوم الشهرية (BHD)</label><input type="number" step="0.001" name="monthly_fee" required /></div>
        <div><label>طريقة الفوترة</label>
          <select name="billing_type" id="billingTypeSelect">
            <option value="monthly">شهري (رسوم ثابتة كل شهر)</option>
            <option value="per_session">بالجلسة (لا يوجد استحقاق شهري ثابت)</option>
          </select>
        </div>
        <div id="monthlyFieldsWrap">
          <div><label>يوم الاستحقاق من كل شهر</label><input type="number" min="1" max="28" name="due_day" /></div>
          <div><label>تاريخ أول استحقاق</label><input type="date" name="first_due_date" /></div>
        </div>
        <button class="primary" type="submit">إضافة الطالب</button>
      </form>
    </div>
    <div class="card">
      <h2>قائمة الطلاب</h2>
      <p class="muted">يمكن حذف الطالب فقط إن لم يكن لديه إيصالات سابقة. إن كان لديه سجل مدفوعات، استخدم "تعديل" لتغيير حالته إلى (متخرج) أو (انهى الخدمة) بدلاً من الحذف.</p>
      <div class="field" style="max-width:320px;margin-bottom:14px">
        <label>بحث</label>
        <input type="text" id="studentSearchInput" placeholder="ابحث بالاسم (اسم الطالب أو ولي الأمر)" />
      </div>
      <table><thead><tr><th>الاسم</th><th>ولي الأمر</th><th>الرسوم</th><th>طريقة الفوترة</th><th>يوم الاستحقاق</th><th>تاريخ أول استحقاق</th><th>الحالة</th><th></th></tr></thead>
      <tbody id="studentsTbody">${students.map(renderStudentRow).join("")}</tbody></table>
      <p class="muted" id="studentSearchEmpty" style="display:none">لا توجد نتائج مطابقة.</p>
    </div>
  `;
  document.getElementById("billingTypeSelect").onchange = (e) => {
    const isPerSession = e.target.value === "per_session";
    document.getElementById("monthlyFieldsWrap").style.display = isPerSession ? "none" : "block";
    document.querySelector('[name="due_day"]').required = !isPerSession;
    document.querySelector('[name="first_due_date"]').required = !isPerSession;
    document.getElementById("feeLabel").textContent = isPerSession ? "السعر المعتاد للجلسة (BHD)" : "الرسوم الشهرية (BHD)";
  };
  document.getElementById("studentForm").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msgArea = document.getElementById("msgArea");
    try {
      let parentId = fd.get("parent_id");
      if (!parentId) {
        if (!fd.get("new_parent_name")) throw new Error("يرجى اختيار ولي أمر أو إضافة واحد جديد");
        const { parent } = await api("/students/parents", { method: "POST", body: { name: fd.get("new_parent_name"), phone: fd.get("new_parent_phone") } });
        parentId = parent.id;
      }
      await api("/students", { method: "POST", body: {
        name: fd.get("name"), parent_id: parentId, monthly_fee: fd.get("monthly_fee"),
        due_day: fd.get("due_day"), first_due_date: fd.get("first_due_date"),
        billing_type: fd.get("billing_type"),
      }});
      msgArea.innerHTML = `<div class="msg success">تمت إضافة الطالب.</div>`;
      renderStudents(main);
    } catch (err) { msgArea.innerHTML = `<div class="msg error">${err.message}</div>`; }
  };
  wireStudentRows(main, students, parents);

  const tbody = document.getElementById("studentsTbody");
  const emptyMsg = document.getElementById("studentSearchEmpty");
  document.getElementById("studentSearchInput").oninput = (e) => {
    const q = normalizeArabicClient(e.target.value);
    const filtered = !q ? students : students.filter((s) =>
      normalizeArabicClient(s.name).includes(q) || normalizeArabicClient(s.parent_name).includes(q)
    );
    tbody.innerHTML = filtered.map(renderStudentRow).join("");
    emptyMsg.style.display = filtered.length === 0 ? "block" : "none";
    wireStudentRows(main, students, parents);
  };
}

function renderServiceRow(s) {
  return `<tr data-service-row="${s.id}">
    <td class="svc-name">${s.name}</td>
    <td class="svc-status">${s.active ? '<span class="badge ok">مفعّلة</span>' : '<span class="badge voided">معطّلة</span>'}</td>
    <td class="svc-actions">
      <button class="secondary small" data-edit-service="${s.id}">تعديل</button>
      <button class="secondary small" data-toggle-service="${s.id}" data-active="${s.active}">${s.active ? "تعطيل" : "تفعيل"}</button>
      <button class="danger small" data-delete-service="${s.id}">حذف</button>
    </td>
  </tr>`;
}

function wireServiceRows(main) {
  main.querySelectorAll("[data-edit-service]").forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.editService;
      const row = main.querySelector(`[data-service-row="${id}"]`);
      const currentName = row.querySelector(".svc-name").textContent;
      row.querySelector(".svc-name").innerHTML = `<input type="text" class="e-svc-name" value="${currentName}" style="width:100%" />`;
      row.querySelector(".svc-actions").innerHTML = `
        <button class="primary small" data-save-service="${id}">حفظ</button>
        <button class="secondary small" data-cancel-service="${id}">إلغاء</button>`;

      row.querySelector("[data-save-service]").onclick = async () => {
        const newName = row.querySelector(".e-svc-name").value.trim();
        if (!newName) return alert("اسم الخدمة مطلوب");
        try {
          await api(`/admin/services/${id}`, { method: "PUT", body: { name: newName } });
          renderServices(main);
        } catch (err) { alert(err.message); }
      };
      row.querySelector("[data-cancel-service]").onclick = () => renderServices(main);
    };
  });

  main.querySelectorAll("[data-toggle-service]").forEach(btn => {
    btn.onclick = async () => {
      const active = btn.dataset.active === "1" ? 0 : 1;
      try {
        await api(`/admin/services/${btn.dataset.toggleService}`, { method: "PUT", body: { active } });
        renderServices(main);
      } catch (err) { alert(err.message); }
    };
  });

  main.querySelectorAll("[data-delete-service]").forEach(btn => {
    btn.onclick = async () => {
      if (!confirm("هل أنت متأكد من حذف هذه الخدمة؟")) return;
      try {
        await api(`/admin/services/${btn.dataset.deleteService}`, { method: "DELETE" });
        renderServices(main);
      } catch (err) { alert(err.message); }
    };
  });
}

async function renderServices(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  const { services } = await api("/admin/services");
  main.innerHTML = `
    <div class="card" style="max-width:480px">
      <h2>إضافة خدمة جديدة</h2>
      <div id="msgArea"></div>
      <form id="serviceForm" class="stacked">
        <div><label>اسم الخدمة</label><input name="name" required /></div>
        <button class="primary" type="submit">إضافة</button>
      </form>
    </div>
    <div class="card">
      <h2>الخدمات</h2>
      <p class="muted">الخدمات المعطّلة لا تظهر في قائمة "إنشاء إيصال". يمكن حذف خدمة فقط إن لم تُستخدم في أي إيصال سابق.</p>
      <table><thead><tr><th>الاسم</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${services.map(renderServiceRow).join("")}</tbody></table>
    </div>
  `;
  document.getElementById("serviceForm").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msgArea = document.getElementById("msgArea");
    try {
      await api("/admin/services", { method: "POST", body: { name: fd.get("name") } });
      msgArea.innerHTML = `<div class="msg success">تمت إضافة الخدمة.</div>`;
      renderServices(main);
    } catch (err) { msgArea.innerHTML = `<div class="msg error">${err.message}</div>`; }
  };
  wireServiceRows(main);
}

async function renderSearch(main) {
  const isOwner = isOwnerLike(state.user);
  main.innerHTML = `
    <div class="card">
      <h2>${isOwner ? "البحث والفلترة في الإيصالات" : "إيصالاتي"}</h2>
      <form id="filterForm" class="filters">
        <div class="field"><label>اسم الطالب</label><input name="student" /></div>
        <div class="field"><label>من تاريخ</label><input type="date" name="from" /></div>
        <div class="field"><label>إلى تاريخ</label><input type="date" name="to" /></div>
        <div class="field"><label>طريقة الدفع</label>
          <select name="payment_method"><option value="">الكل</option><option value="cash">كاش</option><option value="benefit">بنفت</option><option value="other">أخرى</option></select>
        </div>
        <div class="field"><label>الحد الأدنى للمبلغ</label><input type="number" step="0.001" name="min_amount" /></div>
        <div class="field"><label>الحد الأعلى للمبلغ</label><input type="number" step="0.001" name="max_amount" /></div>
        <div class="field"><label>الحالة</label>
          <select name="voided"><option value="">الكل</option><option value="0">ساري</option><option value="1">ملغى</option></select>
        </div>
        <div class="field"><button class="primary" type="submit">بحث</button></div>
        ${isOwner ? `<div class="field"><button class="secondary" type="button" id="exportBtn">تصدير Excel</button></div>` : ""}
      </form>
      <div id="resultsArea"></div>
    </div>
  `;
  const form = document.getElementById("filterForm");
  const doSearch = async () => {
    const params = new URLSearchParams(new FormData(form));
    for (const [k, v] of [...params.entries()]) if (!v) params.delete(k);
    const { receipts } = await api("/payments?" + params.toString());
    document.getElementById("resultsArea").innerHTML = `
      <table><thead><tr><th>رقم</th><th>التاريخ والوقت</th><th>الطالب</th><th>الخدمة</th>
      ${isOwner ? "<th>المبلغ</th>" : ""}<th>طريقة الدفع</th><th>الموظف</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${receipts.map(r => `<tr>
        <td>${r.receipt_number}</td><td>${fmtDateTime(r.created_at)}</td><td>${r.student_name}</td><td>${r.service_name}</td>
        ${isOwner ? `<td>${fmt(r.amount)} د.ب</td>` : ""}
        <td>${methodAr[r.payment_method] || r.payment_method}</td><td>${r.staff_name}</td>
        <td>${r.voided ? '<span class="badge voided">ملغى</span>' : '<span class="badge ok">ساري</span>'}</td>
        <td>
          <a href="/api/payments/${r.id}/pdf/view" target="_blank">PDF</a>
          ${isOwner && !r.voided ? ` | <button class="danger small" data-void="${r.id}">إلغاء</button>` : ""}
        </td>
      </tr>`).join("")}</tbody></table>
    `;
    if (isOwner) {
      document.querySelectorAll("[data-void]").forEach(btn => {
        btn.onclick = async () => {
          const reason = prompt("سبب إلغاء الإيصال:");
          if (!reason) return;
          try { await api(`/payments/${btn.dataset.void}/void`, { method: "POST", body: { reason } }); doSearch(); }
          catch (e) { alert(e.message); }
        };
      });
    }
  };
  form.onsubmit = (e) => { e.preventDefault(); doSearch(); };
  doSearch();
  if (isOwner) {
    document.getElementById("exportBtn").onclick = () => {
      const params = new URLSearchParams(new FormData(form));
      for (const [k, v] of [...params.entries()]) if (!v) params.delete(k);
      window.open("/api/reports/export/receipts.xlsx?" + params.toString(), "_blank");
    };
  }
}

async function renderReports(main) {
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  main.innerHTML = `
    <div class="card" style="max-width:460px">
      <h2>التقرير الشهري</h2>
      <p class="muted">يحتوي التقرير على جميع الإيصالات والمبالغ المحصّلة والمتأخرات لهذا الشهر بصيغة Excel.</p>
      <div class="stacked">
        <div><label>الشهر</label><input type="month" id="monthInput" value="${currentMonth}" /></div>
        <button class="primary" id="downloadReport">تحميل التقرير (Excel)</button>
      </div>
    </div>
  `;
  document.getElementById("downloadReport").onclick = () => {
    const month = document.getElementById("monthInput").value;
    window.open(`/api/reports/export/monthly.xlsx?month=${month}`, "_blank");
  };
}

async function renderStaffAdmin(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  const [{ staff }, { activity }] = await Promise.all([api("/admin/staff"), api("/admin/staff-activity")]);
  main.innerHTML = `
    <div class="card" style="max-width:480px">
      <h2>إضافة موظف جديد</h2>
      <div id="msgArea"></div>
      <form id="staffForm" class="stacked">
        <div><label>الاسم الكامل</label><input name="full_name" required /></div>
        <div><label>اسم المستخدم</label><input name="username" required /></div>
        <div><label>كلمة المرور</label><input type="password" name="password" required /></div>
        <button class="primary" type="submit">إضافة</button>
      </form>
    </div>
    <div class="card">
      <h2>الموظفون</h2>
      ${state.user.role === "owner" ? '<p class="muted">يمكنك منح أحد الموظفين صلاحيات "مدير مشارك" لتكون له نفس صلاحياتك الكاملة في النظام.</p>' : ""}
      <table><thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>الصلاحية</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${staff.map(s => `<tr>
        <td>${s.full_name}</td><td>${s.username}</td>
        <td>${s.role === "admin" ? '<span class="badge ok">مدير مشارك</span>' : "موظف"}</td>
        <td>${s.active ? '<span class="badge ok">مفعّل</span>' : '<span class="badge voided">معطّل</span>'}</td>
        <td>
          <button class="secondary small" data-reset="${s.id}">إعادة تعيين كلمة المرور</button>
          <button class="danger small" data-toggle="${s.id}">${s.active ? "تعطيل" : "تفعيل"}</button>
          ${state.user.role === "owner" ? (s.role === "admin"
            ? `<button class="secondary small" data-demote="${s.id}">إلغاء صلاحيات المدير</button>`
            : `<button class="secondary small" data-promote="${s.id}">منح صلاحيات مدير مشارك</button>`) : ""}
          ${state.user.role === "owner" ? `<button class="danger small" data-delete-staff="${s.id}">حذف الحساب</button>` : ""}
        </td>
      </tr>`).join("")}</tbody></table>
    </div>
    <div class="card">
      <h2>سجل نشاط الموظفين (آخر 200 عملية)</h2>
      <table><thead><tr><th>رقم الإيصال</th><th>التاريخ والوقت</th><th>الطالب</th><th>المبلغ</th><th>الموظف</th><th>الحالة</th></tr></thead>
      <tbody>${activity.map(a => `<tr>
        <td>${a.receipt_number}</td><td>${fmtDateTime(a.created_at)}</td><td>${a.student_name}</td>
        <td>${fmt(a.amount)} د.ب</td><td>${a.staff_name}</td>
        <td>${a.voided ? '<span class="badge voided">ملغى</span>' : '<span class="badge ok">ساري</span>'}</td>
      </tr>`).join("")}</tbody></table>
    </div>
  `;
  document.getElementById("staffForm").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msgArea = document.getElementById("msgArea");
    try {
      await api("/admin/staff", { method: "POST", body: Object.fromEntries(fd.entries()) });
      msgArea.innerHTML = `<div class="msg success">تمت إضافة الموظف.</div>`;
      renderStaffAdmin(main);
    } catch (err) { msgArea.innerHTML = `<div class="msg error">${err.message}</div>`; }
  };
  main.querySelectorAll("[data-reset]").forEach(btn => {
    btn.onclick = async () => {
      const pw = prompt("كلمة المرور الجديدة:");
      if (!pw) return;
      await api(`/admin/staff/${btn.dataset.reset}/reset-password`, { method: "PUT", body: { password: pw } });
      alert("تم تغيير كلمة المرور.");
    };
  });
  main.querySelectorAll("[data-toggle]").forEach(btn => {
    btn.onclick = async () => { await api(`/admin/staff/${btn.dataset.toggle}/toggle`, { method: "PUT" }); renderStaffAdmin(main); };
  });
  main.querySelectorAll("[data-promote]").forEach(btn => {
    btn.onclick = async () => {
      if (!confirm("منح هذا الموظف صلاحيات مدير مشارك؟ سيصبح له نفس صلاحياتك الكاملة في النظام.")) return;
      try { await api(`/admin/staff/${btn.dataset.promote}/promote`, { method: "PUT" }); renderStaffAdmin(main); }
      catch (err) { alert(err.message); }
    };
  });
  main.querySelectorAll("[data-demote]").forEach(btn => {
    btn.onclick = async () => {
      if (!confirm("إلغاء صلاحيات المدير المشارك لهذا الموظف؟ سيعود موظفاً عادياً.")) return;
      try { await api(`/admin/staff/${btn.dataset.demote}/demote`, { method: "PUT" }); renderStaffAdmin(main); }
      catch (err) { alert(err.message); }
    };
  });
  // Deleting an account is intentionally restricted to the real owner only
  // (server also enforces this with requireTrueOwner) -- even a co-admin
  // cannot remove staff accounts.
  main.querySelectorAll("[data-delete-staff]").forEach(btn => {
    btn.onclick = async () => {
      if (!confirm("هل أنت متأكد من حذف هذا الحساب نهائياً؟ لا يمكن التراجع عن هذا الإجراء.")) return;
      try { await api(`/admin/staff/${btn.dataset.deleteStaff}`, { method: "DELETE" }); renderStaffAdmin(main); }
      catch (err) { alert(err.message); }
    };
  });
}

function backupStatusHtml(status) {
  if (!status.at) {
    return `<div class="msg error">لم يتم إجراء أي نسخة احتياطية بعد على هذا الجهاز.</div>`;
  }
  return `<p class="muted">آخر نسخة احتياطية ناجحة: <strong style="color:var(--navy-900)">${fmtDateTime(status.at)}</strong> (${status.fileName})</p>`;
}

async function renderBackup(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  const status = await api("/admin/backup-status");
  main.innerHTML = `
    <div class="card" style="max-width:520px">
      <h2>النسخ الاحتياطي</h2>
      <p class="muted">يتم أخذ نسخة احتياطية تلقائياً يومياً الساعة 7:50 مساءً إلى ثلاثة أماكن منفصلة: مجلد على سطح المكتب، ومجلد على جهاز التخزين الشبكي (MyCloud)، ومجلد على OneDrive، وتشمل قاعدة البيانات بالكامل مع جميع ملفات الإيصالات (PDF).</p>
      <div id="statusArea">${backupStatusHtml(status)}</div>
      <div id="msgArea"></div>
      <button class="primary" id="backupNowBtn">نسخ احتياطي الآن</button>
    </div>
  `;
  document.getElementById("backupNowBtn").onclick = async () => {
    const msgArea = document.getElementById("msgArea");
    const btn = document.getElementById("backupNowBtn");
    btn.disabled = true;
    try {
      const res = await api("/admin/backup-now", { method: "POST" });
      const failed = (res.results || []).filter(r => !r.ok);
      const succeeded = (res.results || []).filter(r => r.ok);
      let html = `<div class="msg success">تم أخذ نسخة احتياطية: ${res.fileName}</div>`;
      if (failed.length) {
        html += `<div class="msg error">تعذر الوصول إلى: ${failed.map(f => f.label).join("، ")} (نجحت النسخة إلى: ${succeeded.map(s => s.label).join("، ") || "لا شيء"})</div>`;
      }
      msgArea.innerHTML = html;
      document.getElementById("statusArea").innerHTML = backupStatusHtml({ at: res.at, fileName: res.fileName });
    } catch (err) { msgArea.innerHTML = `<div class="msg error">${err.message}</div>`; }
    btn.disabled = false;
  };
}

// Test billing: lets owners/co-admins produce a real-looking, clearly
// watermarked practice receipt (for training new staff, or previewing a
// template/format change) without touching any real financial record --
// see the matching comment on POST /payments/test in routes/payments.js for
// exactly what stays untouched (receipt_counter, dues, all reports/totals).
async function renderTestBilling(main) {
  main.innerHTML = "<p>جارِ التحميل...</p>";
  await loadLookups();
  const [{ receipts: testReceipts }] = await Promise.all([api("/payments/test")]);
  main.innerHTML = `
    <div class="card" style="max-width:520px">
      <h2>اختبار الفوترة</h2>
      <p class="muted">إيصالات تجريبية فقط، للتدريب أو المعاينة. تحمل علامة مائية "TEST" واضحة على ملف PDF، ولا تؤثر إطلاقاً على ترقيم الإيصالات الحقيقية، أو مدفوعات الطلاب، أو أي تقرير أو مجموع في النظام.</p>
      <div id="msgArea"></div>
      <form id="testPayForm" class="stacked">
        <div><label>الطالب</label>
          <select name="student_id" required>
            <option value="">اختر الطالب</option>
            ${state.students.map(s => `<option value="${s.id}">${s.name} (${s.parent_name})</option>`).join("")}
          </select>
        </div>
        <div><label>الخدمة</label>
          <select name="service_id" required>
            <option value="">اختر الخدمة</option>
            ${state.services.map(s => `<option value="${s.id}">${s.name}</option>`).join("")}
          </select>
        </div>
        <div><label>ملاحظة إضافية على الخدمة (اختياري)</label><input name="service_note" placeholder="مثال: تخفيض خاص" /></div>
        <p class="muted" style="margin-top:-8px">تُطبع بجانب اسم الخدمة بين قوسين، دون تغيير اسم الخدمة نفسه في قائمة الخدمات.</p>
        <div><label>استلمنا من (اختياري)</label><input name="recipient_override" placeholder="اتركه فارغاً لاستخدام اسم الطالب تلقائياً" /></div>
        <p class="muted" style="margin-top:-8px">اكتب هنا فقط إذا كان المستلم منه جهة أو شخصاً آخر غير الطالب نفسه (مثل جهة راعية).</p>
        <div><label>المبلغ (BHD)</label><input type="number" step="0.001" min="0.001" name="amount" required /></div>
        <div><label>طريقة الدفع</label>
          <select name="payment_method" id="testPmSelect" required>
            <option value="cash">كاش</option>
            <option value="benefit">بنفت</option>
            <option value="other">أخرى</option>
          </select>
        </div>
        <div id="testOtherNoteWrap" style="display:none"><label>حدد طريقة الدفع الأخرى</label><input name="payment_method_other_note" /></div>
        <button class="secondary" type="submit">إنشاء إيصال تجريبي</button>
      </form>
    </div>
    <div id="testReceiptResult"></div>
    <div class="card">
      <h2>الإيصالات التجريبية</h2>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>الطالب</th><th>الخدمة</th><th>المبلغ</th><th>الموظف</th><th></th></tr></thead>
      <tbody>${testReceipts.map(r => `<tr data-test-row="${r.id}">
        <td>${r.receipt_number}</td><td>${fmtDateTime(r.created_at)}</td><td>${r.student_name}</td>
        <td>${r.service_name}</td><td>${fmt(r.amount)} د.ب</td><td>${r.staff_name}</td>
        <td>
          <a class="secondary small" style="text-decoration:none;display:inline-block;padding:5px 10px;border:1px solid #1F4E78;border-radius:6px;color:#1F4E78"
             href="/api/payments/${r.id}/pdf/view" target="_blank">عرض</a>
          <button class="danger small" data-delete-test="${r.id}">حذف</button>
        </td>
      </tr>`).join("") || `<tr><td colspan="7" class="muted">لا توجد إيصالات تجريبية بعد.</td></tr>`}</tbody></table>
    </div>
  `;
  document.getElementById("testPmSelect").onchange = (e) => {
    document.getElementById("testOtherNoteWrap").style.display = e.target.value === "other" ? "block" : "none";
  };
  document.getElementById("testPayForm").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    const msgArea = document.getElementById("msgArea");
    try {
      const { receipt } = await api("/payments/test", { method: "POST", body });
      msgArea.innerHTML = `<div class="msg success">تم إنشاء إيصال تجريبي رقم ${receipt.receipt_number}.</div>`;
      document.getElementById("testReceiptResult").innerHTML = `
        <div class="card">
          <a class="secondary" style="text-decoration:none;display:inline-block;padding:9px 18px;border:1px solid #1F4E78;border-radius:6px;color:#1F4E78"
             href="/api/payments/${receipt.id}/pdf/view" target="_blank">عرض / تحميل الإيصال التجريبي (PDF)</a>
        </div>`;
      renderTestBilling(main);
    } catch (err) {
      msgArea.innerHTML = `<div class="msg error">${err.message}</div>`;
    }
  };
  main.querySelectorAll("[data-delete-test]").forEach(btn => {
    btn.onclick = async () => {
      if (!confirm("حذف هذا الإيصال التجريبي نهائياً؟")) return;
      try {
        await api(`/payments/test/${btn.dataset.deleteTest}`, { method: "DELETE" });
        renderTestBilling(main);
      } catch (err) { alert(err.message); }
    };
  });
}

boot();
