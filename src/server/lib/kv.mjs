// Acceso al almacén de datos con escritura condicional (control de concurrencia por ETag / SHA de Git).
// El almacén se inyecta en globalThis.__PADEL_STORE__: el repositorio de datos de GitHub en la app,
// o uno en memoria en las pruebas.
import { httpError } from "./util.mjs";

export function db() {
  if (globalThis.__PADEL_STORE__) return globalThis.__PADEL_STORE__;
  throw new Error("No hay almacén de datos configurado.");
}

export async function readJSON(store, key) {
  const r = await store.getWithMetadata(key, { type: "json" });
  return r && r.data != null ? { data: r.data, etag: r.etag } : { data: null, etag: null };
}

/**
 * Lee-modifica-escribe atómico: fn(actual) devuelve { value, result } o lanza un error.
 * Si otra petición escribió entretanto, se repite con el dato nuevo.
 */
export async function mutate(store, key, fn, { init = null, tries = 10 } = {}) {
  for (let i = 0; i < tries; i++) {
    const { data, etag } = await readJSON(store, key);
    const current = data ?? (typeof init === "function" ? await init() : init);
    const out = await fn(current, { isNew: !etag });
    if (!out || out.value === undefined) return out ? out.result : undefined;   // nada que escribir
    const res = await store.setJSON(key, out.value, etag ? { onlyIfMatch: etag } : { onlyIfNew: true });
    // otra escritura llegó antes: espera cada vez un poco más (con algo de azar para no chocar otra vez) y repite
    if (res && res.modified === false) { await new Promise(r => setTimeout(r, Math.min(2000, 40 * 2 ** i) + Math.random() * 150)); continue; }
    return out.result;
  }
  // retry: la app sabe que es un choque pasajero y reintenta más tarde sin perder el cambio
  throw httpError(409, "Otra persona estaba guardando a la vez. Se reintentará en unos segundos.", { retry: true });
}
