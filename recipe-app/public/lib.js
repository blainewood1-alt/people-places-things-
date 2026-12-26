// Small helpers: safe HTML templates, the API client, and an offline queue for the grocery list.
class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const put = (v) => (v instanceof Html ? v.s : Array.isArray(v) ? v.map(put).join('') : v === null || v === undefined || v === false || v === true ? '' : String(v).replace(/[&<>"']/g, (c) => ESC[c]));
/** Every value is escaped unless it came from another html`` template. */
export const html = (parts, ...vals) => new Html(parts.reduce((out, p, i) => out + put(vals[i - 1]) + p));

export class ApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, headers: body !== undefined || ['POST', 'PATCH'].includes(method) ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : ['POST', 'PATCH'].includes(method) ? '{}' : undefined });
  } catch { throw new ApiError("You're offline. Reconnect and try again.", 0); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || 'Something went wrong. Try again.', r.status);
  if (r.headers.get('X-Larder-Offline')) data.offline = true;
  return data;
}

// Ticking groceries has to work in a shop with no signal, so those changes wait here until they can be sent.
const KEY = 'larder-queue';
export const queue = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; } };
const setQueue = (q) => localStorage.setItem(KEY, JSON.stringify(q));
export async function tick(id, checked) {
  setQueue({ ...queue(), [id]: checked });
  return flush();
}
let flushing;
export function flush() {
  return (flushing ??= (async () => {
    try {
      for (let ids; (ids = Object.keys(queue())).length;) {
        const id = ids[0], checked = queue()[id];
        try { await api('PATCH', `/grocery/${id}`, { checked }); } catch (e) { if (e.status !== 404 && e.status !== 400) return false; }
        const q = queue();
        if (q[id] === checked) { delete q[id]; setQueue(q); }
      }
      return true;
    } finally { flushing = null; }
  })());
}

/** Shrinks a photo in the browser. Also turns iPhone HEIC into JPEG where the browser can open it. */
export async function shrink(file, max = 2000) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { throw new Error(`Couldn't open ${file.name}. Use a JPEG or PNG.`); }
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.86);
  } finally { URL.revokeObjectURL(url); }
}
