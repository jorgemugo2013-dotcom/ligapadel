// Registro de modificaciones: un documento por mes ("auditoria/AAAA-MM"), con las últimas 5000 entradas.
import { mutate, readJSON } from "./kv.mjs";

export async function audit(store, user, entries, meta = {}) {
  if (!entries || !entries.length) return;
  const ts = Date.now();
  const month = new Date(ts).toISOString().slice(0, 7);
  const rows = entries.map(e => ({ ts, userId: user ? user.id : null, user: user ? (user.displayName || user.username) : null, ...meta, ...e }));
  try {
    await mutate(store, "auditoria/" + month, (doc) => ({ value: { entries: [...rows, ...((doc && doc.entries) || [])].slice(0, 5000) } }), { init: { entries: [] } });
  } catch (e) { console.error("auditoría", e); }
}
export async function readAudit(store, month) {
  const { data } = await readJSON(store, "auditoria/" + month);
  return (data && data.entries) || [];
}
