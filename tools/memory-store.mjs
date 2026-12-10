// Almacén en memoria compatible con la parte de Netlify Blobs que usa el proyecto (pruebas y servidor local).
// Si se indica un archivo, se guarda en disco para no perder los datos al reiniciar.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export function memoryStore(file = null) {
  const m = new Map();
  if (file && existsSync(file)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(file, "utf8")))) m.set(k, v);
  let n = 0;
  const save = () => { if (file) writeFileSync(file, JSON.stringify(Object.fromEntries(m), null, 1)); };
  return {
    _map: m,
    async getWithMetadata(key) { const e = m.get(key); return e ? { data: JSON.parse(e.v), etag: e.etag, metadata: {} } : null; },
    async get(key) { const e = m.get(key); return e ? JSON.parse(e.v) : null; },
    async setJSON(key, value, opts = {}) {
      const e = m.get(key);
      if (opts.onlyIfNew && e) return { modified: false };
      if (opts.onlyIfMatch && (!e || e.etag !== opts.onlyIfMatch)) return { modified: false };
      const etag = '"' + (++n) + "-" + Date.now() + '"';
      m.set(key, { v: JSON.stringify(value), etag }); save();
      return { modified: true, etag };
    },
    async delete(key) { m.delete(key); save(); },
    async list({ prefix = "" } = {}) { return { blobs: [...m.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }; }
  };
}
