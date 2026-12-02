// Realtime fan-out. Cafe dashboards join room cafe:<id>; guests join order:<publicId>.
let io = null;
export const setIo = (server) => { io = server; };

export function emitNewOrder(cafeId, adminOrder) {
  io?.to(`cafe:${cafeId}`).emit("order:new", adminOrder);
}
export function emitOrderUpdated(cafeId, adminOrder) {
  if (!io) return;
  io.to(`cafe:${cafeId}`).emit("order:updated", adminOrder);
  io.to(`order:${adminOrder.public_id}`).emit("order:updated", {
    public_id: adminOrder.public_id,
    status: adminOrder.status,
    payment_status: adminOrder.payment_status,
  });
}
