// Small in-memory limiter (fine for one server). Move to Redis only if you ever run several servers.
export function rateLimit({ windowMs, max, key }) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, windowMs).unref();
  return (req, res, next) => {
    const k = key(req);
    const now = Date.now();
    const h = hits.get(k);
    if (!h || h.reset < now) { hits.set(k, { n: 1, reset: now + windowMs }); return next(); }
    h.n += 1;
    if (h.n > max) return res.status(429).json({ error: "Too many requests. Please wait a moment." });
    next();
  };
}
