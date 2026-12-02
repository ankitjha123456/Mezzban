// Live updates (Socket.io). Two kinds of client, both authenticated before they join anything:
//   cafe dashboard: auth { token }            -> room cafe:<id>   (new and updated orders)
//   guest phone:    auth { qr, orderId }      -> room order:<id>  (status of that one order only)
import { Server } from "socket.io";
import { authenticate } from "./auth.js";
import { query } from "./db.js";
import { setIo } from "./events.js";
import { log } from "./logger.js";

export function attachRealtime(httpServer) {
  const io = new Server(httpServer, { serveClient: true, maxHttpBufferSize: 1e4, pingInterval: 20_000, pingTimeout: 20_000 });
  io.use(async (socket, next) => {
    try {
      const a = socket.handshake.auth || {};
      if (typeof a.token === "string") {
        const admin = await authenticate(a.token);
        socket.join(`cafe:${admin.cafe_id}`);
        return next();
      }
      if (typeof a.qr === "string" && typeof a.orderId === "string") {
        const { rows } = await query(
          `select 1 from orders o join dining_tables t on t.cafe_id = o.cafe_id and t.id = o.table_id
           where o.public_id = $1 and t.qr_token = $2 and t.active`, [a.orderId, a.qr]);
        if (!rows[0]) throw new Error("no such order");
        socket.join(`order:${a.orderId}`);
        return next();
      }
      throw new Error("no credentials");
    } catch (e) {
      log.debug("socket rejected", { reason: e.message });
      next(new Error("unauthorized"));
    }
  });
  setIo(io);
  return io;
}
