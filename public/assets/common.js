// Shared helpers for the guest page and the counter screen. No framework, no build step.
window.TT = (() => {
  // h("div", {class: "x", onclick: fn}, child, "text"): builds DOM safely. Text is never parsed as HTML.
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "value" || k === "checked") el[k] = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  };
  const money = (p) => "₹" + (p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2));
  const gstSplit = (sub, rate) => { const half = Math.round((sub * rate) / 20000); return { cgst: half, sgst: half, total: sub + half * 2 }; };
  // Pick black or white text so a cafe's chosen colour always stays readable.
  const textOn = (hex) => {
    const n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? "#1C1B19" : "#FFFFFF";
  };
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
  };
  let toastTimer;
  const toast = (msg) => {
    const box = document.getElementById("toast");
    if (!box) return;
    box.textContent = msg;
    box.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.remove("show"), 4000);
  };
  return { h, money, gstSplit, textOn, store, toast };
})();