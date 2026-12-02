// Cafe dashboard API. The cafe is ALWAYS taken from the verified login (req.admin.cafe_id), never from the request.
// Roles: "owner" can do everything; "staff" can run orders and mark items sold out.
import { Router } from "express";
import QRCode from "qrcode";
import { config } from "../config.js";
import { query } from "../db.js";
import { checkPassword, hashPassword, signToken, requireAdmin, requireOwner, loginLimiter, clearLoginAttempts } from "../auth.js";
import { HttpError, cleanText, isInt, token } from "../util.js";
import { adminView, loadOrderForDashboard } from "../services/orders.js";
import { emitOrderUpdated } from "../events.js";

const router = Router();
const DUMMY_HASH = hashPassword("not-a-real-password"); // keeps login timing equal for unknown emails
const IST_TODAY = "(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const idParam = (req) => { const n = Number(req.params.id); if (!Number.isInteger(n) || n < 1) throw new HttpError(404, "Not found"); return n; };

// ---- small validators and a safe partial-update builder -------------------------------------
const text = (max, min = 0) => (v) => {
  if (typeof v !== "string") throw new HttpError(400, "Expected text");
  const s = v.trim();
  if (s.length < min || s.length > max) throw new HttpError(400, `Text must be ${min} to ${max} characters`);
  return s;
};
const bool = (v) => { if (typeof v !== "boolean") throw new HttpError(400, "Expected true or false"); return v; };
const int = (min, max) => (v) => { if (!isInt(v, min, max)) throw new HttpError(400, `Expected a whole number from ${min} to ${max}`); return v; };
const oneOf = (list) => (v) => { if (!list.includes(v)) throw new HttpError(400, `Must be one of: ${list.join(", ")}`); return v; };
const hex = (v) => { if (typeof v !== "string" || !HEX.test(v)) throw new HttpError(400, "Colour must look like #1F3D36"); return v; };
const logoUrl = (v) => {
  if (v === null || v === "") return null;
  let u; try { u = new URL(v); } catch { throw new HttpError(400, "Logo must be a valid web address"); }
  if (u.protocol !== "https:" || String(v).length > 300) throw new HttpError(400, "Logo must be an https address under 300 characters");
  return u.toString();
};
const gstin = (v) => {
  if (v === null || v === "") return null;
  const s = String(v).trim().toUpperCase();
  if (!GSTIN.test(s)) throw new HttpError(400, "GSTIN format is not valid");
  return s;
};
function buildPatch(fields, body) {
  const sets = [], vals = [];
  for (const [k, fn] of Object.entries(fields)) {
    if (body[k] !== undefined) { vals.push(fn(body[k])); sets.push(`${k} = $${vals.length}`); }
  }
  if (!sets.length) throw new HttpError(400, "Nothing to change");
  return { sets, vals };
}

// ---- login, profile, password ---------------------------------------------------------------
router.post("/login", async (req, res) => {
  const email = cleanText(req.body?.email, 120).toLowerCase();
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  loginLimiter(req.ip, email);
  const { rows } = await query(
    `select u.id, u.cafe_id, u.role, u.password_hash, c.name, c.slug, c.active
     from admin_users u join cafes c on c.id = u.cafe_id where u.email = $1`, [email]);
  const u = rows[0];
  const ok = await checkPassword(password, u ? u.password_hash : await DUMMY_HASH);
  if (!u || !ok) throw new HttpError(401, "Wrong email or password");
  if (!u.active) throw new HttpError(403, "This cafe is not active");
  clearLoginAttempts(req.ip, email);
  res.json({ token: signToken(u), role: u.role, cafe: { id: u.cafe_id, name: u.name, slug: u.slug } });
});

router.use(requireAdmin); // everything below needs a valid login

router.get("/me", async (req, res) => {
  const { rows } = await query(
    `select c.id, c.name, c.slug, c.gstin, c.gst_rate_bp, b.tagline, b.welcome_message, b.logo_url, b.primary_color, b.accent_color, b.layout
     from cafes c join cafe_branding b on b.cafe_id = c.id where c.id = $1`, [req.admin.cafe_id]);
  res.json({ cafe: rows[0], role: req.admin.role });
});

router.post("/password", async (req, res) => {
  const { current_password: cur, new_password: next } = req.body || {};
  if (typeof next !== "string" || next.length < 8 || next.length > 200) throw new HttpError(400, "New password must be at least 8 characters");
  const u = (await query("select password_hash from admin_users where id = $1", [req.admin.uid])).rows[0];
  if (typeof cur !== "string" || !(await checkPassword(cur, u.password_hash))) throw new HttpError(401, "Current password is wrong");
  await query("update admin_users set password_hash = $1, password_changed_at = now() where id = $2", [await hashPassword(next), req.admin.uid]);
  res.json({ ok: true, note: "Please log in again on every device." });
});

// ---- orders (only PAID orders ever reach the kitchen) ---------------------------------------
async function withItems(rows) {
  if (!rows.length) return [];
  const items = (await query("select order_id, name, qty, price_paise from order_items where order_id = any($1::int[]) order by id", [rows.map((r) => r.id)])).rows;
  return rows.map((o) => adminView(o, items.filter((i) => i.order_id === o.id), o.table_label));
}

router.get("/orders", async (req, res) => {
  const served = req.query.scope === "served";
  const where = served ? `o.status = 'served' and o.paid_at >= ${IST_TODAY}` : "o.status in ('new','preparing','ready')";
  const { rows } = await query(
    `select o.*, t.label as table_label from orders o join dining_tables t on t.cafe_id = o.cafe_id and t.id = o.table_id
     where o.cafe_id = $1 and o.payment_status = 'paid' and ${where} order by o.paid_at asc limit 200`, [req.admin.cafe_id]);
  res.json({ orders: await withItems(rows) });
});

router.get("/stats", async (req, res) => {
  const r = (await query(
    `select count(*) filter (where status in ('new','preparing','ready'))::int as active,
            count(*) filter (where status = 'new')::int as new_orders,
            count(*) filter (where status = 'ready')::int as ready,
            count(*) filter (where status = 'served' and paid_at >= ${IST_TODAY})::int as served_today,
            coalesce(sum(total_paise) filter (where status <> 'cancelled' and paid_at >= ${IST_TODAY}), 0)::bigint as paid_today_paise
     from orders where cafe_id = $1 and payment_status = 'paid'`, [req.admin.cafe_id])).rows[0];
  res.json({ ...r, paid_today_paise: Number(r.paid_today_paise) });
});

const NEXT = { new: ["preparing", "cancelled"], preparing: ["ready", "cancelled"], ready: ["served"] };
router.patch("/orders/:id/status", async (req, res) => {
  const id = idParam(req);
  const to = req.body?.status;
  const from = Object.keys(NEXT).filter((k) => NEXT[k].includes(to));
  if (!from.length) throw new HttpError(400, "status must be preparing, ready, served or cancelled");
  // One atomic statement: it only succeeds if the order is paid, is this cafe's, and is in an allowed earlier stage.
  const r = await query(
    "update orders set status = $1, updated_at = now() where id = $2 and cafe_id = $3 and payment_status = 'paid' and status = any($4::text[]) returning id",
    [to, id, req.admin.cafe_id, from]);
  if (!r.rows[0]) {
    const ex = (await query("select status, payment_status from orders where id = $1 and cafe_id = $2", [id, req.admin.cafe_id])).rows[0];
    if (!ex || ex.payment_status !== "paid") throw new HttpError(404, "Order not found");
    throw new HttpError(409, `This order is ${ex.status}, so it cannot be changed to ${to}`);
  }
  const order = await loadOrderForDashboard(id);
  emitOrderUpdated(req.admin.cafe_id, order);
  res.json({ order });
});

// ---- bill register (for your accountant) -----------------------------------------------------
const DATE = /^\d{4}-\d{2}-\d{2}$/;
async function invoiceRows(cafeId, q) {
  for (const k of ["from", "to"]) if (q[k] !== undefined && (!DATE.test(q[k]) || Number.isNaN(Date.parse(q[k])))) throw new HttpError(400, `${k} must look like 2026-04-01`);
  return (await query(
    `select o.invoice_no, o.paid_at, t.label as table_label, o.subtotal_paise, o.cgst_paise, o.sgst_paise, o.total_paise, o.gst_rate_bp, o.status
     from orders o join dining_tables t on t.cafe_id = o.cafe_id and t.id = o.table_id
     where o.cafe_id = $1 and o.payment_status = 'paid' and o.invoice_no is not null
       and (o.paid_at at time zone 'Asia/Kolkata')::date between coalesce($2::date, (now() at time zone 'Asia/Kolkata')::date - 30) and coalesce($3::date, (now() at time zone 'Asia/Kolkata')::date)
     order by o.paid_at desc limit 5000`, [cafeId, q.from ?? null, q.to ?? null])).rows;
}
router.get("/invoices", async (req, res) => {
  const rows = await invoiceRows(req.admin.cafe_id, req.query);
  const t = { count: 0, taxable_paise: 0, gst_paise: 0, total_paise: 0 };
  for (const r of rows) if (r.status !== "cancelled") { t.count++; t.taxable_paise += r.subtotal_paise; t.gst_paise += r.cgst_paise + r.sgst_paise; t.total_paise += r.total_paise; }
  res.json({ invoices: rows, totals_excluding_cancelled: t });
});
const rupees = (p) => `${Math.trunc(p / 100)}.${String(p % 100).padStart(2, "0")}`;
const csv = (v) => `"${String(v).replace(/"/g, '""')}"`;
router.get("/invoices.csv", async (req, res) => {
  const rows = await invoiceRows(req.admin.cafe_id, req.query);
  const lines = ["invoice_no,paid_at_ist,table,taxable_rs,cgst_rs,sgst_rs,total_rs,gst_rate_percent,status"];
  for (const r of rows) {
    const ist = new Date(r.paid_at.getTime() + 5.5 * 3600e3).toISOString().replace("T", " ").slice(0, 19);
    lines.push([r.invoice_no, ist, r.table_label, rupees(r.subtotal_paise), rupees(r.cgst_paise), rupees(r.sgst_paise), rupees(r.total_paise), r.gst_rate_bp / 100, r.status].map(csv).join(","));
  }
  res.type("text/csv").set("content-disposition", 'attachment; filename="invoices.csv"').send(lines.join("\n") + "\n");
});

// ---- menu --------------------------------------------------------------------------------------
router.get("/menu", async (req, res) => {
  const { rows } = await query(
    `select c.id as category_id, c.name as category, c.sort as category_sort, i.id, i.name, i.description, i.price_paise, i.is_veg, i.available, i.sort
     from categories c left join menu_items i on i.cafe_id = c.cafe_id and i.category_id = c.id
     where c.cafe_id = $1 order by c.sort, c.id, i.sort, i.id`, [req.admin.cafe_id]);
  const cats = [];
  for (const r of rows) {
    let c = cats.find((x) => x.id === r.category_id);
    if (!c) { c = { id: r.category_id, name: r.category, sort: r.category_sort, items: [] }; cats.push(c); }
    if (r.id) c.items.push({ id: r.id, name: r.name, description: r.description, price_paise: r.price_paise, is_veg: r.is_veg, available: r.available, sort: r.sort });
  }
  res.json({ categories: cats });
});
router.post("/categories", requireOwner, async (req, res) => {
  const name = text(60, 1)(req.body?.name);
  const r = await query("insert into categories(cafe_id, name, sort) values ($1, $2, coalesce((select max(sort) + 1 from categories where cafe_id = $1), 0)) returning id, name, sort", [req.admin.cafe_id, name]);
  res.status(201).json({ category: r.rows[0] });
});
router.patch("/categories/:id", requireOwner, async (req, res) => {
  const { sets, vals } = buildPatch({ name: text(60, 1), sort: int(0, 10000) }, req.body || {});
  vals.push(idParam(req), req.admin.cafe_id);
  const r = await query(`update categories set ${sets.join(", ")} where id = $${vals.length - 1} and cafe_id = $${vals.length} returning id, name, sort`, vals);
  if (!r.rows[0]) throw new HttpError(404, "Category not found");
  res.json({ category: r.rows[0] });
});
router.post("/menu-items", requireOwner, async (req, res) => {
  const b = req.body || {};
  const r = await query(
    `insert into menu_items(cafe_id, category_id, name, description, price_paise, is_veg, sort)
     select $1, c.id, $3, $4, $5, $6, coalesce((select max(sort) + 1 from menu_items where cafe_id = $1 and category_id = c.id), 0)
     from categories c where c.id = $2 and c.cafe_id = $1 returning *`,
    [req.admin.cafe_id, int(1, 2147483647)(b.category_id), text(80, 1)(b.name), text(200)(b.description ?? ""), int(100, 10000000)(b.price_paise), b.is_veg === undefined ? true : bool(b.is_veg)]);
  if (!r.rows[0]) throw new HttpError(404, "Category not found");
  res.status(201).json({ item: r.rows[0] });
});
router.patch("/menu-items/:id", async (req, res) => {
  const body = req.body || {};
  // Staff may only switch items on and off (sold out); every other change needs the owner.
  if (req.admin.role !== "owner" && Object.keys(body).some((k) => k !== "available")) throw new HttpError(403, "Only the owner can change item details or prices");
  const { sets, vals } = buildPatch({
    available: bool, name: text(80, 1), description: text(200), price_paise: int(100, 10000000),
    is_veg: bool, sort: int(0, 10000), category_id: int(1, 2147483647),
  }, body);
  vals.push(idParam(req), req.admin.cafe_id);
  const r = await query(`update menu_items set ${sets.join(", ")} where id = $${vals.length - 1} and cafe_id = $${vals.length} returning *`, vals);
  if (!r.rows[0]) throw new HttpError(404, "Item not found");
  res.json({ item: r.rows[0] }); // old orders keep the price they were placed with
});

// ---- cafe settings and branding (owner) --------------------------------------------------------
router.patch("/cafe", requireOwner, async (req, res) => {
  const { sets, vals } = buildPatch({ name: text(80, 2), gstin, gst_rate_bp: oneOf([0, 500, 1200, 1800]) }, req.body || {});
  vals.push(req.admin.cafe_id);
  const r = await query(`update cafes set ${sets.join(", ")} where id = $${vals.length} returning id, name, gstin, gst_rate_bp`, vals);
  res.json({ cafe: r.rows[0], note: "Applies to new orders only." });
});
router.get("/branding", requireOwner, async (req, res) => {
  const r = await query("select tagline, welcome_message, logo_url, primary_color, accent_color, layout from cafe_branding where cafe_id = $1", [req.admin.cafe_id]);
  res.json({ branding: r.rows[0] });
});
router.put("/branding", requireOwner, async (req, res) => {
  const { sets, vals } = buildPatch({
    tagline: text(80), welcome_message: text(200), logo_url: logoUrl,
    primary_color: hex, accent_color: hex, layout: oneOf(["list", "grid", "compact"]),
  }, req.body || {});
  vals.push(req.admin.cafe_id);
  const r = await query(`update cafe_branding set ${sets.join(", ")} where cafe_id = $${vals.length} returning tagline, welcome_message, logo_url, primary_color, accent_color, layout`, vals);
  res.json({ branding: r.rows[0] });
});

// ---- tables and QR codes (owner) ---------------------------------------------------------------
const tableView = (t) => ({ id: t.id, label: t.label, active: t.active, qr_token: t.qr_token, url: `${config.publicBaseUrl}/m/${t.qr_token}` });
router.get("/tables", requireOwner, async (req, res) => {
  const r = await query("select id, label, active, qr_token from dining_tables where cafe_id = $1 order by id", [req.admin.cafe_id]);
  res.json({ tables: r.rows.map(tableView) });
});
router.post("/tables", requireOwner, async (req, res) => {
  const label = text(20, 1)(req.body?.label);
  const count = (await query("select count(*)::int n from dining_tables where cafe_id = $1", [req.admin.cafe_id])).rows[0].n;
  if (count >= 200) throw new HttpError(400, "Table limit reached");
  const r = await query("insert into dining_tables(cafe_id, label, qr_token) values ($1, $2, $3) returning id, label, active, qr_token", [req.admin.cafe_id, label, token()]);
  res.status(201).json({ table: tableView(r.rows[0]) });
});
router.patch("/tables/:id", requireOwner, async (req, res) => {
  const { sets, vals } = buildPatch({ label: text(20, 1), active: bool }, req.body || {});
  vals.push(idParam(req), req.admin.cafe_id);
  const r = await query(`update dining_tables set ${sets.join(", ")} where id = $${vals.length - 1} and cafe_id = $${vals.length} returning id, label, active, qr_token`, vals);
  if (!r.rows[0]) throw new HttpError(404, "Table not found");
  res.json({ table: tableView(r.rows[0]) });
});

// Printable QR image for a table (SVG, so it stays sharp at any size).
router.get("/tables/:id/qr.svg", requireOwner, async (req, res) => {
  const r = await query("select qr_token from dining_tables where id = $1 and cafe_id = $2", [idParam(req), req.admin.cafe_id]);
  if (!r.rows[0]) throw new HttpError(404, "Table not found");
  const svg = await QRCode.toString(`${config.publicBaseUrl}/m/${r.rows[0].qr_token}`, { type: "svg", margin: 2, errorCorrectionLevel: "M" });
  res.type("image/svg+xml").set("Cache-Control", "no-store").send(svg);
});
// If a QR photo leaks, rotate the token: the old printed QR stops working immediately.
router.post("/tables/:id/rotate-token", requireOwner, async (req, res) => {
  const r = await query("update dining_tables set qr_token = $1 where id = $2 and cafe_id = $3 returning id, label, active, qr_token", [token(), idParam(req), req.admin.cafe_id]);
  if (!r.rows[0]) throw new HttpError(404, "Table not found");
  res.json({ table: tableView(r.rows[0]) });
});

// ---- staff accounts (owner) --------------------------------------------------------------------
router.get("/staff", requireOwner, async (req, res) => {
  const r = await query("select id, email, role, created_at from admin_users where cafe_id = $1 order by id", [req.admin.cafe_id]);
  res.json({ users: r.rows });
});
router.post("/staff", requireOwner, async (req, res) => {
  const email = cleanText(req.body?.email, 120).toLowerCase();
  const password = req.body?.password;
  if (!EMAIL.test(email)) throw new HttpError(400, "A valid email is required");
  if (typeof password !== "string" || password.length < 8 || password.length > 200) throw new HttpError(400, "Password must be at least 8 characters");
  const r = await query("insert into admin_users(cafe_id, email, password_hash, role) values ($1, $2, $3, 'staff') returning id, email, role", [req.admin.cafe_id, email, await hashPassword(password)]);
  res.status(201).json({ user: r.rows[0] });
});
router.delete("/staff/:id", requireOwner, async (req, res) => {
  const id = idParam(req);
  if (id === req.admin.uid) throw new HttpError(400, "You cannot delete your own account");
  const r = await query("delete from admin_users where id = $1 and cafe_id = $2 and role = 'staff' returning id", [id, req.admin.cafe_id]);
  if (!r.rows[0]) throw new HttpError(404, "Staff account not found");
  res.json({ ok: true });
});

export default router;
