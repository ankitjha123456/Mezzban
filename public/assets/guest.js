// Guest ordering page: scan, order, pay, track. Everything for one table, identified by the secret QR token in the address.
(() => {
  const { h, money, gstSplit, textOn, store, toast } = TT;
  const app = document.getElementById("app");
  const token = decodeURIComponent(location.pathname.split("/")[2] || "");
  const KEY = "tt:order:" + token.slice(0, 12);
  const S = { menu: null, cat: null, cart: {}, note: "", view: "menu", order: null, pending: null, pendingKey: "", busy: false, sock: null, poll: null };
  const UPI = [["Google Pay", "#2F6FE4", "G"], ["PhonePe", "#5F259F", "P"], ["Paytm", "#0A7DC2", "Pt"], ["Any UPI app", "#1F7A55", "U"]];
  const STATUS = {
    new: ["Order received", "The kitchen has your order"], preparing: ["Being prepared", "The kitchen is working on it"],
    ready: ["Ready to serve", "Coming to your table"], served: ["Enjoy your meal", "Served at your table"],
  };

  async function api(path, opts = {}) {
    const r = await fetch(path, { method: opts.method || "GET", headers: opts.body ? { "content-type": "application/json" } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(data.error || "Something went wrong. Please try again."); e.status = r.status; throw e; }
    return data;
  }
  const items = () => S.menu.categories.flatMap((c) => c.items);
  const count = () => Object.values(S.cart).reduce((a, b) => a + b, 0);
  const subtotal = () => items().reduce((s, i) => s + (S.cart[i.id] || 0) * i.price_paise, 0);
  const tint = (name) => { let n = 0; for (const c of name) n = (n * 31 + c.charCodeAt(0)) % 360; return `hsl(${n} 38% 42%)`; };

  function applyTheme(c) {
    const root = document.documentElement.style;
    root.setProperty("--brand", c.primary_color); root.setProperty("--on-brand", textOn(c.primary_color));
    root.setProperty("--accent", c.accent_color); root.setProperty("--on-accent", textOn(c.accent_color));
    document.title = `${c.name} · Menu`;
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute("content", c.primary_color);
  }

  const header = () => {
    const c = S.menu.cafe;
    return h("header", { class: "hdr" },
      h("div", { class: "top" }, c.logo_url ? h("img", { src: c.logo_url, alt: "", width: 44, height: 44 }) : null,
        h("h1", null, c.name), h("span", { class: "chip" }, S.menu.table.label)),
      c.tagline ? h("p", { class: "tag" }, c.tagline) : null);
  };

  function add(id, d) {
    const n = Math.max(0, Math.min(20, (S.cart[id] || 0) + d));
    if (n) S.cart[id] = n; else delete S.cart[id];
    if (!count() && S.view === "cart") S.view = "menu";
    render();
  }

  const control = (m) => {
    if (!m.available) return h("span", { class: "mu" }, "Sold out");
    const q = S.cart[m.id] || 0;
    if (!q) return h("button", { class: "add", "aria-label": `Add ${m.name}`, onclick: () => add(m.id, 1) }, "ADD");
    return h("div", { class: "stepper" },
      h("button", { "aria-label": `Remove one ${m.name}`, onclick: () => add(m.id, -1) }, "−"), h("span", null, q),
      h("button", { "aria-label": `Add one more ${m.name}`, onclick: () => add(m.id, 1) }, "+"));
  };

  function menuView() {
    const cat = S.menu.categories.find((c) => c.id === S.cat) || S.menu.categories[0];
    const c = S.menu.cafe;
    return [header(),
      c.welcome_message ? h("p", { class: "welcome" }, c.welcome_message) : null,
      h("div", { class: "tabs", role: "tablist" }, S.menu.categories.map((k) =>
        h("button", { class: "tab", role: "tab", "aria-selected": String(k.id === cat.id), onclick: () => { S.cat = k.id; render(); } }, k.name))),
      h("ul", { class: "items" }, cat.items.map((m) => h("li", { class: "item" + (m.available ? "" : " off") },
        h("div", { class: "thumb", style: { background: tint(m.name) }, "aria-hidden": "true" }, m.name.charAt(0).toUpperCase()),
        h("div", { class: "info" },
          h("div", { class: "name" }, h("span", { class: "veg" + (m.is_veg ? "" : " nv"), role: "img", "aria-label": m.is_veg ? "Vegetarian" : "Non-vegetarian" }), m.name),
          m.description ? h("p", { class: "desc" }, m.description) : null,
          h("div", { class: "row" }, h("span", { class: "price" }, money(m.price_paise)), control(m)))))),
      count() ? h("button", { class: "bar", onclick: () => { S.view = "cart"; render(); window.scrollTo(0, 0); } },
        h("span", null, `${count()} item${count() > 1 ? "s" : ""} · ${money(subtotal())}`), h("span", null, "View cart ›")) : null];
  }

  const billRows = (sub, cg, sg, tot, rate) => h("div", { class: "bill" },
    h("div", null, h("span", { class: "mu" }, "Subtotal"), h("span", null, money(sub))),
    h("div", null, h("span", { class: "mu" }, `CGST ${rate / 200}%`), h("span", null, money(cg))),
    h("div", null, h("span", { class: "mu" }, `SGST ${rate / 200}%`), h("span", null, money(sg))),
    h("div", { class: "total" }, h("span", null, "Total"), h("span", null, money(tot))));

  function cartView() {
    const rate = S.menu.cafe.gst_rate_bp, g = gstSplit(subtotal(), rate), canPay = S.menu.payments !== "none";
    return [header(), h("div", { class: "pad" },
      h("button", { class: "back", onclick: () => { S.view = "menu"; render(); } }, "‹ Back to menu"),
      h("h2", null, "Your order"),
      items().filter((i) => S.cart[i.id]).map((m) => h("div", { class: "item" },
        h("div", { class: "info" }, h("div", { class: "name" }, m.name), h("span", { class: "mu" }, money(m.price_paise))), control(m))),
      h("label", { for: "note", class: "mu" }, "Note for the kitchen (optional)"),
      h("textarea", { id: "note", maxlength: 200, placeholder: "For example: less sugar", value: S.note, oninput: (e) => { S.note = e.target.value; } }),
      billRows(subtotal(), g.cgst, g.sgst, g.total, rate),
      canPay ? null : h("p", { class: "demo" }, "Online payment is not switched on for this cafe yet. Please ask staff to take your order."),
      h("button", { class: "btn", disabled: S.busy || !canPay, onclick: checkout }, S.busy ? "Please wait…" : `Pay ${money(g.total)} with UPI`))];
  }

  async function checkout() {
    if (S.busy) return;
    S.busy = true; render();
    try {
      const key = JSON.stringify([S.cart, S.note]);
      if (!S.pending || S.pendingKey !== key) { // reuse the same unpaid order if nothing changed
        const lines = Object.entries(S.cart).map(([id, qty]) => ({ menu_item_id: Number(id), qty }));
        S.pending = (await api(`/api/m/${token}/orders`, { method: "POST", body: { items: lines, note: S.note } })).order;
        S.pendingKey = key;
      }
      S.view = "pay";
    } catch (e) { toast(e.message); if (e.status === 400) await reloadMenu(); }
    S.busy = false; render();
  }

  function payView() {
    const o = S.pending;
    return [header(), h("div", { class: "pad" },
      h("button", { class: "back", onclick: () => { S.view = "cart"; render(); } }, "‹ Back"),
      h("div", { class: "track" }, h("div", { class: "mu" }, `Pay ${S.menu.cafe.name}`), h("h2", null, money(o.total_paise))),
      S.menu.payments === "mock" ? h("p", { class: "demo" }, "Demo payment: no real money moves.") : null,
      UPI.map(([name, color, ini]) => h("button", { class: "upi", disabled: S.busy, onclick: payNow },
        h("i", { style: { background: color }, "aria-hidden": "true" }, ini), name)))];
  }

  async function payNow() {
    if (S.busy) return;
    S.busy = true; render();
    try {
      const r = await api(`/api/m/${token}/orders/${S.pending.public_id}/mock-pay`, { method: "POST" });
      S.order = r.order; S.pending = null; S.cart = {}; S.note = ""; S.view = "track";
      store.set(KEY, S.order.public_id); live();
    } catch (e) { toast(e.message); }
    S.busy = false; render();
  }

  function trackView() {
    const o = S.order, g = S.menu.cafe;
    const idx = ["new", "preparing", "ready", "served"].indexOf(o.status);
    const [title, sub] = o.status === "cancelled" ? ["Order cancelled", "Please ask the staff about your refund"] : STATUS[o.status];
    return [header(), h("div", { class: "pad" },
      h("div", { class: "track" }, h("div", { class: "mu" }, "Paid · thank you"), h("h2", null, title), h("div", { class: "mu" }, sub),
        o.status === "cancelled" ? null : h("div", { class: "steps" }, ["Paid", "Preparing", "Ready", "Served"].map((s, i) =>
          h("div", { class: "st" + (i < idx || o.status === "served" ? " d" : i === idx ? " c" : "") }, h("i", null, i < idx || o.status === "served" ? "✓" : i + 1), s)))),
      o.bill ? h("div", { class: "bill invoice" },
        h("h3", null, "Tax invoice " + o.bill.invoice_no),
        h("small", null, [o.bill.cafe_name, o.bill.gstin ? " · GSTIN " + o.bill.gstin : "", " · " + o.bill.table_label].join("")),
        o.items.map((i) => h("div", null, h("span", null, `${i.qty} × ${i.name}`), h("span", null, money(i.line_paise)))),
        h("div", null, h("span", { class: "mu" }, `CGST ${o.gst_rate_bp / 200}%`), h("span", null, money(o.cgst_paise))),
        h("div", null, h("span", { class: "mu" }, `SGST ${o.gst_rate_bp / 200}%`), h("span", null, money(o.sgst_paise))),
        h("div", { class: "total" }, h("span", null, "Total paid"), h("span", null, money(o.total_paise)))) : null,
      h("button", { class: "btn alt", onclick: () => { stopLive(); store.del(KEY); S.order = null; S.view = "menu"; render(); window.scrollTo(0, 0); } }, "Order something more"))];
  }

  // Live status: socket first, with a slow poll as a safety net if the connection drops.
  function live() {
    stopLive();
    if (!S.order) return;
    const id = S.order.public_id;
    if (window.io) {
      S.sock = window.io({ auth: { qr: token, orderId: id }, transports: ["websocket", "polling"] });
      S.sock.on("order:updated", refresh);
      S.sock.on("connect", refresh);
    }
    S.poll = setInterval(refresh, 12000);
  }
  function stopLive() { if (S.sock) S.sock.close(); S.sock = null; clearInterval(S.poll); S.poll = null; }
  async function refresh() {
    if (!S.order) return;
    try {
      S.order = (await api(`/api/m/${token}/orders/${S.order.public_id}`)).order;
      if (S.view === "track") render();
    } catch (e) { if (e.status === 404) { stopLive(); store.del(KEY); } }
  }

  async function reloadMenu() { try { S.menu = await api(`/api/m/${token}/menu`); } catch { /* keep what we have */ } }

  function render() {
    const parts = S.view === "pay" ? payView() : S.view === "cart" ? cartView() : S.view === "track" ? trackView() : menuView();
    app.replaceChildren(...parts.flat().filter(Boolean));
    app.className = "layout-" + S.menu.cafe.layout;
  }

  async function init() {
    try {
      S.menu = await api(`/api/m/${token}/menu`);
    } catch (e) {
      app.replaceChildren(h("div", { class: "err" }, h("h1", null, "This QR code isn’t working"), h("p", { class: "mu" }, "Please ask a member of staff for help.")));
      return;
    }
    applyTheme(S.menu.cafe);
    S.cat = S.menu.categories[0]?.id;
    const saved = store.get(KEY);
    if (saved) {
      try {
        const o = (await api(`/api/m/${token}/orders/${saved}`)).order;
        if (o.payment_status === "paid") { S.order = o; S.view = "track"; live(); } else store.del(KEY);
      } catch { store.del(KEY); }
    }
    render();
  }
  init();
})();