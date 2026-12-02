import { query, tx } from "../db.js";
import { HttpError, financialYear } from "../util.js";
import { emitNewOrder } from "../events.js";

// Shape used by the cafe dashboard (Step 4) and live events.
export function adminView(o, items, tableLabel) {
  return {
    id: o.id, public_id: o.public_id, table_label: tableLabel, status: o.status, payment_status: o.payment_status,
    note: o.note, items: items.map((i) => ({ name: i.name, qty: i.qty, price_paise: i.price_paise })),
    subtotal_paise: o.subtotal_paise, cgst_paise: o.cgst_paise, sgst_paise: o.sgst_paise, total_paise: o.total_paise,
    gst_rate_bp: o.gst_rate_bp, invoice_no: o.invoice_no, paid_at: o.paid_at, created_at: o.created_at,
  };
}

// Shape sent to the guest's phone. The GST bill appears only once the order is paid.
export function guestView(o, items, cafe) {
  const view = {
    public_id: o.public_id, status: o.status, payment_status: o.payment_status, note: o.note,
    items: items.map((i) => ({ name: i.name, qty: i.qty, price_paise: i.price_paise, line_paise: i.qty * i.price_paise })),
    subtotal_paise: o.subtotal_paise, cgst_paise: o.cgst_paise, sgst_paise: o.sgst_paise, total_paise: o.total_paise,
    gst_rate_bp: o.gst_rate_bp, created_at: o.created_at,
  };
  if (o.payment_status === "paid") {
    view.bill = { invoice_no: o.invoice_no, cafe_name: cafe.name, gstin: cafe.gstin, table_label: cafe.label, paid_at: o.paid_at };
  }
  return view;
}

export async function itemsOf(orderId) {
  return (await query("select name, qty, price_paise from order_items where order_id = $1 order by id", [orderId])).rows;
}

export async function loadOrderForDashboard(orderId) {
  const o = (await query("select o.*, t.label as table_label from orders o join dining_tables t on t.cafe_id = o.cafe_id and t.id = o.table_id where o.id = $1", [orderId])).rows[0];
  return adminView(o, await itemsOf(orderId), o.table_label);
}

// Marks an order paid and gives it the next invoice number for that cafe's financial year.
// Safe to call twice (a gateway may repeat its message): the second call changes nothing.
export async function markPaid(publicId) {
  const result = await tx(async (c) => {
    const o = (await c.query("select * from orders where public_id = $1 for update", [publicId])).rows[0];
    if (!o) throw new HttpError(404, "Order not found");
    if (o.payment_status === "paid") return { id: o.id, cafeId: o.cafe_id, changed: false };
    if (o.status === "cancelled") throw new HttpError(409, "This order was cancelled");
    const prefix = (await c.query("select invoice_prefix from cafes where id = $1", [o.cafe_id])).rows[0].invoice_prefix;
    const fy = financialYear();
    const n = (await c.query(
      `insert into invoice_counters(cafe_id, fy, last) values ($1, $2, 1)
       on conflict (cafe_id, fy) do update set last = invoice_counters.last + 1 returning last`, [o.cafe_id, fy])).rows[0].last;
    const invoice = `${prefix}/${fy}/${String(n).padStart(4, "0")}`;
    await c.query("update orders set payment_status = 'paid', paid_at = now(), invoice_no = $1, updated_at = now() where id = $2", [invoice, o.id]);
    return { id: o.id, cafeId: o.cafe_id, changed: true };
  });
  if (result.changed) emitNewOrder(result.cafeId, await loadOrderForDashboard(result.id));
  return result;
}
