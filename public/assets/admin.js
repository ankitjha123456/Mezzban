// Counter screen: login, live paid orders with sound, menu and stock, bills, QR cards, settings.
(() => {
  const { h, money, store, toast } = TT;
  const app = document.getElementById("app");
  const A = { token: store.get("tt:admin"), me: null, orders: [], served: [], stats: {}, tab: "orders", sock: null, online: true, ctx: null, sound: true, busy: new Set() };
  const R = {}; // shell element references
  const NEXT = { new: "preparing", preparing: "ready", ready: "served" };
  const LABEL = { new: "Start preparing", preparing: "Mark ready", ready: "Served to table" };
  let timers = [];

  async function api(path, opts = {}) {
    const headers = {};
    if (opts.body) headers["content-type"] = "application/json";
    if (A.token) headers.authorization = "Bearer " + A.token;
    const r = await fetch(path, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    if (r.status === 401 && A.token && path !== "/api/admin/login") { logout(); throw new Error("Please log in again"); }
    if (opts.raw && r.ok) return r;
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: r.status });
    return data;
  }
  const owner = () => A.me && A.me.role === "owner";

  // ---------- sound (browsers allow audio only after a tap, so we unlock on the first click) ----------
  function unlock() {
    if (A.ctx) { if (A.ctx.state === "suspended") A.ctx.resume(); return; }
    try { A.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no audio */ }
    banner();
  }
  function beep() {
    if (!A.sound || !A.ctx) return;
    try {
      [880, 1175].forEach((f, i) => {
        const o = A.ctx.createOscillator(), g = A.ctx.createGain(), t = A.ctx.currentTime + i * 0.22;
        o.frequency.value = f; g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
        o.connect(g); g.connect(A.ctx.destination); o.start(t); o.stop(t + 0.2);
      });
    } catch { /* ignore */ }
  }
  document.addEventListener("click", unlock);

  // ---------- login ----------
  function loginView(msg) {
    clearTimers();
    const err = h("p", { class: "err", role: "alert" }, msg || "");
    const email = h("input", { type: "email", name: "email", autocomplete: "username", required: true });
    const pass = h("input", { type: "password", name: "password", autocomplete: "current-password", required: true });
    const btn = h("button", { class: "btn", type: "submit" }, "Log in");
    app.replaceChildren(h("form", { class: "login", onsubmit: async (e) => {
      e.preventDefault(); btn.disabled = true; err.textContent = "";
      try {
        const d = await api("/api/admin/login", { method: "POST", body: { email: email.value, password: pass.value } });
        A.token = d.token; store.set("tt:admin", d.token); start();
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    } }, h("h1", null, "Counter screen"), h("label", { class: "f" }, "Email", email), h("label", { class: "f" }, "Password", pass), err, btn));
  }
  function logout() {
    store.del("tt:admin"); A.token = null; A.me = null;
    if (A.sock) A.sock.close(); A.sock = null; clearTimers();
    loginView("Please log in.");
  }
  const clearTimers = () => { timers.forEach(clearInterval); timers = []; };

  // ---------- data ----------
  async function loadOrders() {
    const [a, s, st] = await Promise.all([api("/api/admin/orders"), api("/api/admin/orders?scope=served"), api("/api/admin/stats")]);
    A.orders = a.orders; A.served = s.orders; A.stats = st; updateTitle(); renderIf("orders");
  }
  const loadStats = () => api("/api/admin/stats").then((s) => { A.stats = s; renderIf("orders"); }).catch(() => {});
  function upsert(o) {
    A.orders = A.orders.filter((x) => x.id !== o.id); A.served = A.served.filter((x) => x.id !== o.id);
    if (["new", "preparing", "ready"].includes(o.status)) { A.orders.push(o); A.orders.sort((x, y) => new Date(x.paid_at) - new Date(y.paid_at)); }
    else if (o.status === "served") A.served.unshift(o);
    updateTitle(); loadStats();
  }
  const newCount = () => A.orders.filter((o) => o.status === "new").length;
  function updateTitle() { document.title = (newCount() ? `(${newCount()}) New order · ` : "") + (A.me ? A.me.cafe.name : "Counter screen"); }
  const renderIf = (tab) => { if (A.tab === tab && R.main) renderTab(); };

  async function move(o, to) {
    if (A.busy.has(o.id)) return;
    if (to === "cancelled" && !confirm("Cancel this PAID order? You will need to refund the guest.")) return;
    A.busy.add(o.id);
    try { upsert((await api(`/api/admin/orders/${o.id}/status`, { method: "PATCH", body: { status: to } })).order); }
    catch (e) { toast(e.message); loadOrders(); }
    A.busy.delete(o.id); renderIf("orders");
  }

  // ---------- live connection ----------
  function connect() {
    if (!window.io) return;
    A.sock = window.io({ auth: { token: A.token }, transports: ["websocket", "polling"] });
    A.sock.on("connect", () => { A.online = true; banner(); loadOrders().catch(() => {}); });
    A.sock.on("disconnect", () => { A.online = false; banner(); });
    A.sock.on("connect_error", (e) => { A.online = false; banner(); if (e.message === "unauthorized") logout(); });
    A.sock.on("order:new", (o) => { upsert(o); beep(); renderIf("orders"); });
    A.sock.on("order:updated", (o) => { upsert(o); renderIf("orders"); });
  }
  function banner() {
    if (!R.banner) return;
    R.banner.className = "banner" + (A.online ? "" : " bad");
    R.banner.hidden = A.online && !!A.ctx;
    R.banner.textContent = !A.online ? "Offline: reconnecting. New orders will NOT appear until this clears." : "Tap anywhere on this screen once to turn on the new-order sound.";
  }

  // ---------- shell ----------
  async function start() {
    try {
      const me = await api("/api/admin/me");
      A.me = { role: me.role, cafe: me.cafe };
    } catch (e) { if (A.token) logout(); return; }
    R.dot = h("span", { class: "dot", "aria-hidden": "true" });
    R.sound = h("button", { class: "btn ghost sm", "aria-pressed": "true", onclick: () => { unlock(); A.sound = !A.sound; R.sound.textContent = A.sound ? "Sound on" : "Sound off"; R.sound.setAttribute("aria-pressed", String(A.sound)); if (A.sound) beep(); } }, "Sound on");
    R.banner = h("div", { class: "banner", role: "status" });
    R.tabs = h("nav", { class: "tabs", role: "tablist" });
    R.main = h("main", { id: "content" });
    app.replaceChildren(
      h("header", { class: "top" }, h("h1", null, R.dot, A.me.cafe.name), h("div", { class: "r" }, R.sound, h("button", { class: "btn ghost sm", onclick: logout }, "Log out"))),
      R.banner, R.tabs, R.main);
    drawTabs(); banner(); connect();
    await loadOrders().catch((e) => toast(e.message));
    timers.push(setInterval(() => { if (A.tab === "orders") loadOrders().catch(() => {}); }, 30000)); // refreshes ages and catches anything missed
    timers.push(setInterval(() => { if (newCount() > 0) beep(); }, 6000)); // keeps ringing until someone accepts
    timers.push(setInterval(() => R.dot.classList.toggle("off", !A.online), 1000));
  }
  function drawTabs() {
    const tabs = [["orders", "Orders"], ["menu", "Menu & stock"], ["bills", "Bills"]];
    if (owner()) tabs.push(["qr", "QR codes"], ["settings", "Settings"]);
    R.tabs.replaceChildren(...tabs.map(([k, n]) => h("button", { role: "tab", "aria-selected": String(A.tab === k), onclick: () => { A.tab = k; drawTabs(); renderTab(); } }, n)));
  }
  async function renderTab() {
    try {
      const view = { orders: ordersTab, menu: menuTab, bills: billsTab, qr: qrTab, settings: settingsTab }[A.tab];
      const content = await view();
      if (A.tab) R.main.replaceChildren(...[].concat(content).filter(Boolean));
    } catch (e) { toast(e.message); }
  }

  // ---------- orders ----------
  function card(o) {
    const m = Math.floor((Date.now() - new Date(o.paid_at)) / 60000);
    return h("article", { class: "oc s-" + o.status },
      h("div", { class: "oh" }, h("span", { class: "tn" }, o.table_label), h("span", { class: "tm" + (m >= 5 && o.status !== "ready" ? " late" : "") }, `#${o.id} · ${m < 1 ? "just now" : m + " min ago"}`)),
      h("span", { class: "paid" }, "Paid " + money(o.total_paise)),
      h("ul", null, o.items.map((i) => h("li", null, h("b", null, i.qty + "×"), " ", i.name))),
      o.note ? h("div", { class: "nt" }, "Note: " + o.note) : null,
      h("div", { class: "acts" },
        h("button", { class: "btn" + (o.status === "new" ? "" : " alt"), onclick: () => move(o, NEXT[o.status]) }, LABEL[o.status]),
        o.status === "ready" ? null : h("button", { class: "btn ghost sm", onclick: () => move(o, "cancelled") }, "Cancel")));
  }
  function ordersTab() {
    const s = A.stats, col = (st, title) => {
      const list = A.orders.filter((o) => o.status === st);
      return h("section", { class: "col" }, h("h2", null, `${title} · ${list.length}`), list.length ? list.map(card) : h("p", { class: "empty" }, "No orders"));
    };
    return [h("div", { class: "stats" }, [[s.active ?? 0, "Active orders"], [s.ready ?? 0, "Ready to serve"], [s.served_today ?? 0, "Served today"], [money(s.paid_today_paise || 0), "Paid today"]]
      .map(([v, l]) => h("div", { class: "sc" }, h("b", null, v), h("span", null, l)))),
      h("div", { class: "cols" }, col("new", "New (paid)"), col("preparing", "Preparing"), col("ready", "Ready to serve")),
      A.served.length ? h("details", { class: "card", style: { marginTop: "16px" } }, h("summary", null, `Served today (${A.served.length})`),
        A.served.map((o) => h("div", { class: "mrow" }, h("span", null, `${o.table_label} · #${o.id} · ${o.items.map((i) => i.qty + "× " + i.name).join(", ")}`), h("span", null, money(o.total_paise))))) : null];
  }

  // ---------- menu & stock ----------
  async function menuTab() {
    const { categories } = await api("/api/admin/menu");
    const save = async (m, body, ok) => { try { await api(`/api/admin/menu-items/${m.id}`, { method: "PATCH", body }); toast(ok); } catch (e) { toast(e.message); renderTab(); } };
    const sections = categories.map((c) => h("div", { class: "card" }, h("h2", null, c.name), c.items.length ? c.items.map((m) => {
      const price = h("input", { type: "number", class: "pr", min: "1", step: "0.5", value: String(m.price_paise / 100), "aria-label": `Price of ${m.name}`, disabled: !owner() });
      if (owner()) price.addEventListener("change", () => save(m, { price_paise: Math.round(Number(price.value) * 100) }, "Price saved (applies to new orders)"));
      return h("div", { class: "mrow" }, h("span", { class: "nm" }, h("b", null, m.name), h("br"), h("small", null, m.available ? "In stock" : "Sold out")), price,
        h("label", { class: "sw" }, h("input", { type: "checkbox", "aria-label": `${m.name} in stock`, checked: m.available, onchange: (e) => save(m, { available: e.target.checked }, e.target.checked ? "Back in stock" : "Marked sold out") }), h("span")));
    }) : h("p", { class: "empty" }, "No items yet")));
    if (!owner()) return sections;
    const cat = h("select", { id: "nc", "aria-label": "Category" }, categories.map((c) => h("option", { value: c.id }, c.name)));
    const name = h("input", { type: "text", placeholder: "Item name", maxlength: 80, "aria-label": "Item name" });
    const price = h("input", { type: "number", min: "1", step: "0.5", placeholder: "Price in ₹", "aria-label": "Price in rupees" });
    const veg = h("input", { type: "checkbox", checked: true });
    const catName = h("input", { type: "text", placeholder: "New category name", maxlength: 60, "aria-label": "New category name" });
    return [...sections,
      h("div", { class: "card" }, h("h2", null, "Add an item"), h("div", { class: "grid2" }, cat, name, price, h("label", { class: "mrow", style: { border: 0 } }, veg, " Vegetarian")),
        h("button", { class: "btn alt", onclick: async () => { try { await api("/api/admin/menu-items", { method: "POST", body: { category_id: Number(cat.value), name: name.value, price_paise: Math.round(Number(price.value) * 100), is_veg: veg.checked } }); toast("Item added"); renderTab(); } catch (e) { toast(e.message); } } }, "Add item")),
      h("div", { class: "card" }, h("h2", null, "Add a category"), h("div", { class: "grid2" }, catName),
        h("button", { class: "btn alt", style: { marginTop: "10px" }, onclick: async () => { try { await api("/api/admin/categories", { method: "POST", body: { name: catName.value } }); toast("Category added"); renderTab(); } catch (e) { toast(e.message); } } }, "Add category"))];
  }

  // ---------- bills ----------
  let range = { from: "", to: "" };
  const qs = () => { const p = new URLSearchParams(); if (range.from) p.set("from", range.from); if (range.to) p.set("to", range.to); const s = p.toString(); return s ? "?" + s : ""; };
  async function billsTab() {
    const d = await api("/api/admin/invoices" + qs()), t = d.totals_excluding_cancelled;
    const from = h("input", { type: "date", value: range.from, "aria-label": "From date" }), to = h("input", { type: "date", value: range.to, "aria-label": "To date" });
    return [h("div", { class: "card" }, h("h2", null, "Bill register"), h("p", { class: "empty" }, "Shows the last 30 days unless you pick dates."),
      h("div", { class: "grid2" }, h("label", { class: "f" }, "From", from), h("label", { class: "f" }, "To", to)),
      h("div", { style: { display: "flex", gap: "8px", marginTop: "12px", flexWrap: "wrap" } },
        h("button", { class: "btn alt", onclick: () => { range = { from: from.value, to: to.value }; renderTab(); } }, "Show"),
        h("button", { class: "btn ghost", onclick: async () => { try { const r = await api("/api/admin/invoices.csv" + qs(), { raw: true }); const a = h("a", { href: URL.createObjectURL(await r.blob()), download: "invoices.csv" }); document.body.append(a); a.click(); a.remove(); } catch (e) { toast(e.message); } } }, "Download CSV for accountant"))),
      h("div", { class: "stats" }, [[t.count, "Bills"], [money(t.taxable_paise), "Taxable value"], [money(t.gst_paise), "GST collected"], [money(t.total_paise), "Total"]].map(([v, l]) => h("div", { class: "sc" }, h("b", null, v), h("span", null, l)))),
      h("div", { class: "card tw" }, d.invoices.length ? h("table", { class: "t" }, h("thead", null, h("tr", null, ["Invoice", "Date", "Table", "Taxable", "GST", "Total", "Status"].map((x) => h("th", null, x)))),
        h("tbody", null, d.invoices.map((r) => h("tr", null, h("td", null, r.invoice_no), h("td", null, new Date(r.paid_at).toLocaleString()), h("td", null, r.table_label), h("td", null, money(r.subtotal_paise)), h("td", null, money(r.cgst_paise + r.sgst_paise)), h("td", null, money(r.total_paise)), h("td", null, r.status))))) : h("p", { class: "empty" }, "No bills in this period."))];
  }

  // ---------- QR codes ----------
  async function qrTab() {
    const { tables } = await api("/api/admin/tables");
    const cards = await Promise.all(tables.map(async (t) => {
      const svg = await (await api(`/api/admin/tables/${t.id}/qr.svg`, { raw: true })).text();
      return h("div", { class: "qrcard" }, h("div", null, h("b", null, A.me.cafe.name)), h("p", null, "Scan to order and pay"),
        h("img", { src: "data:image/svg+xml;utf8," + encodeURIComponent(svg), alt: `QR code for table ${t.label}` }), h("h3", null, t.label),
        h("p", { class: "noprint" }, h("a", { href: t.url, target: "_blank", rel: "noopener" }, "Open ordering page")),
        h("button", { class: "btn ghost sm noprint", onclick: async () => { if (!confirm(`Replace the QR code for ${t.label}? The printed one will stop working.`)) return; try { await api(`/api/admin/tables/${t.id}/rotate-token`, { method: "POST" }); toast("New QR created. Print it."); renderTab(); } catch (e) { toast(e.message); } } }, "Replace QR"));
    }));
    const label = h("input", { type: "text", placeholder: "Table name, e.g. T9 or Garden 1", maxlength: 20, "aria-label": "New table name" });
    return [h("div", { class: "card noprint" }, h("h2", null, "Table QR codes"), h("p", { class: "empty" }, "Print these and put one on each table. If a QR is photographed or misused, replace it."),
      h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } }, h("button", { class: "btn alt", onclick: () => window.print() }, "Print all"), label,
        h("button", { class: "btn ghost", onclick: async () => { try { await api("/api/admin/tables", { method: "POST", body: { label: label.value } }); renderTab(); } catch (e) { toast(e.message); } } }, "Add table"))),
      h("div", { class: "qrs" }, cards)];
  }

  // ---------- settings ----------
  async function settingsTab() {
    const [{ cafe }, { branding: b }] = await Promise.all([api("/api/admin/me"), api("/api/admin/branding")]);
    const f = (label, el) => h("label", { class: "f" }, label, el);
    const name = h("input", { type: "text", value: cafe.name, maxlength: 80 }), gstin = h("input", { type: "text", value: cafe.gstin || "", maxlength: 15, placeholder: "15-character GSTIN" });
    const rate = h("select", null, [0, 500, 1200, 1800].map((r) => h("option", { value: r, selected: r === cafe.gst_rate_bp }, `${r / 100}% (CGST ${r / 200}% + SGST ${r / 200}%)`)));
    const tag = h("input", { type: "text", value: b.tagline, maxlength: 80 }), wel = h("input", { type: "text", value: b.welcome_message, maxlength: 200 });
    const logo = h("input", { type: "url", value: b.logo_url || "", placeholder: "https://…" });
    const c1 = h("input", { type: "color", value: b.primary_color }), c2 = h("input", { type: "color", value: b.accent_color });
    const lay = h("select", null, ["list", "grid", "compact"].map((l) => h("option", { value: l, selected: l === b.layout }, l)));
    const cur = h("input", { type: "password", autocomplete: "current-password" }), nw = h("input", { type: "password", autocomplete: "new-password" });
    const run = (fn, ok) => async () => { try { await fn(); toast(ok); } catch (e) { toast(e.message); } };
    return [
      h("div", { class: "card" }, h("h2", null, "Cafe details and GST"), h("div", { class: "grid2" }, f("Cafe name", name), f("GSTIN", gstin), f("GST rate on food", rate)),
        h("p", { class: "empty" }, "Applies to new orders only. Confirm the rate and your GSTIN with your accountant."),
        h("button", { class: "btn alt", onclick: run(async () => { await api("/api/admin/cafe", { method: "PATCH", body: { name: name.value, gstin: gstin.value, gst_rate_bp: Number(rate.value) } }); A.me.cafe.name = name.value; updateTitle(); }, "Saved") }, "Save")),
      h("div", { class: "card" }, h("h2", null, "Look of your ordering page"), h("div", { class: "grid2" }, f("Tagline", tag), f("Welcome message", wel), f("Logo address (https)", logo), f("Menu layout", lay), f("Main colour", c1), f("Button colour", c2)),
        h("button", { class: "btn alt", style: { marginTop: "12px" }, onclick: run(() => api("/api/admin/branding", { method: "PUT", body: { tagline: tag.value, welcome_message: wel.value, logo_url: logo.value || null, primary_color: c1.value, accent_color: c2.value, layout: lay.value } }), "Saved. Guests see it now.") }, "Save look")),
      h("div", { class: "card" }, h("h2", null, "Change password"), h("div", { class: "grid2" }, f("Current password", cur), f("New password (8+ characters)", nw)),
        h("button", { class: "btn alt", style: { marginTop: "12px" }, onclick: async () => { try { await api("/api/admin/password", { method: "POST", body: { current_password: cur.value, new_password: nw.value } }); toast("Password changed. Please log in again."); logout(); } catch (e) { toast(e.message); } } }, "Change password"))];
  }

  if (A.token) start(); else loginView();
})();