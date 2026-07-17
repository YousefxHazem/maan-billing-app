function requireLogin(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: "يجب تسجيل الدخول" });
  next();
}

// Owner-level access: the real owner AND any staff member promoted to
// co-admin ("admin" role) both pass this check. Used for the vast majority
// of management actions (students, services, reports, staff, backups).
function requireOwner(req, res, next) {
  if (!req.session.user || (req.session.user.role !== "owner" && req.session.user.role !== "admin")) {
    return res.status(403).json({ error: "هذا الإجراء متاح لمدير المركز فقط" });
  }
  next();
}

// Reserved for the one real owner account only (role === "owner"), never a
// co-admin. Used specifically for granting/revoking co-admin power itself,
// so a co-admin can never create or remove other co-admins.
function requireTrueOwner(req, res, next) {
  if (!req.session.user || req.session.user.role !== "owner") {
    return res.status(403).json({ error: "هذا الإجراء متاح لمدير المركز الأساسي فقط" });
  }
  next();
}

module.exports = { requireLogin, requireOwner, requireTrueOwner };
