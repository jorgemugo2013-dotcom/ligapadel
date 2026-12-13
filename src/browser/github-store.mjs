// Almacén de datos sobre un repositorio privado de GitHub (API de contenidos).
// Cada clave es un archivo JSON: "estado-v2" → estado-v2.json, "auditoria/2026-12" → auditoria/2026-12.json.
// Imita la parte de Netlify Blobs que usa el código del servidor:
//  - getWithMetadata(key) → { data, etag } (etag = SHA del archivo en Git)
//  - setJSON(key, value, { onlyIfMatch | onlyIfNew }) → { modified } — escritura condicional: si otro móvil
//    guardó entretanto, GitHub la rechaza y el código vuelve a leer y a aplicar el cambio.
// Las lecturas usan ETag: si el archivo no ha cambiado, GitHub responde 304 y no gasta cupo de peticiones.
import { httpError } from "../server/lib/util.mjs";

const enc = new TextEncoder(), dec = new TextDecoder();
function toB64(str) {
  const bytes = enc.encode(str); let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64) {
  const s = atob(String(b64).replace(/\s/g, "")), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return dec.decode(u);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const KEY_RE = /^[A-Za-z0-9_\-.]+(\/[A-Za-z0-9_\-.]+)*$/;

/**
 * cfg: { owner, repo, token, branch?, api? (por defecto https://api.github.com), fetch? }
 */
export function githubStore(cfg) {
  const api = (cfg.api || "https://api.github.com").replace(/\/$/, "");
  const doFetch = cfg.fetch || ((...a) => fetch(...a));
  const cache = new Map();            // key → { etag, sha, data }
  let rate = { remaining: null, reset: null };   // cupo de peticiones a GitHub que le queda al token
  const superseded = new Map();       // key → Set de SHA que este móvil ya ha sustituido (lecturas atrasadas de GitHub)
  const base = `${api}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/`;
  const fileUrl = (key) => {
    if (!KEY_RE.test(key) || key.includes("..")) throw httpError(400, "Clave de datos no válida");
    return base + key.split("/").map(encodeURIComponent).join("/") + ".json";
  };
  const headers = (extra = {}) => ({
    accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28",
    authorization: "Bearer " + cfg.token, ...extra
  });

  async function call(url, opts) {
    let r;
    try { r = await doFetch(url, { cache: "no-store", ...opts }); }
    catch (e) { throw httpError(503, "No hay conexión con GitHub. Revisa tu conexión a internet."); }
    const left = r.headers.get("x-ratelimit-remaining"), reset = r.headers.get("x-ratelimit-reset");
    if (left !== null && left !== "") rate = { remaining: Number(left), reset: reset ? Number(reset) * 1000 : null };
    if (r.status === 401) throw httpError(503, "La clave de acceso a los datos no es válida o ha caducado. Avisa a quien gestiona la app.");
    if (r.status === 403 || r.status === 429) {
      if (left === "0" || r.status === 429) throw httpError(503, "Demasiadas peticiones a GitHub en poco tiempo. Espera un minuto.");
      throw httpError(503, "La clave de acceso a los datos no tiene permiso sobre el repositorio. Avisa a quien gestiona la app.");
    }
    return r;
  }

  async function readRaw(key, { fresh = false } = {}) {
    const url = fileUrl(key) + (cfg.branch ? "?ref=" + encodeURIComponent(cfg.branch) : "");
    const c = cache.get(key);
    const r = await call(url, { method: "GET", headers: headers(!fresh && c && c.etag ? { "if-none-match": c.etag } : {}) });
    if (r.status === 304 && c) return c;
    if (r.status === 404) { const e = { etag: r.headers.get("etag"), sha: null, data: null }; cache.set(key, e); return e; }
    if (!r.ok) throw httpError(503, "GitHub no responde ahora mismo (" + r.status + "). Inténtalo en un momento.");
    const j = await r.json();
    const old = superseded.get(key);
    if (old && old.has(j.sha) && c && c.sha) return c;     // GitHub aún sirve la versión anterior a nuestro cambio
    let text;
    if (j.encoding === "base64" && j.content) text = fromB64(j.content);
    else {                                   // archivos de más de 1 MB: la API no incluye el contenido
      const rr = await call(url, { method: "GET", headers: headers({ accept: "application/vnd.github.raw" }) });
      if (!rr.ok) throw httpError(503, "No se ha podido leer " + key + " (" + rr.status + ").");
      text = await rr.text();
    }
    let data;
    try { data = JSON.parse(text); } catch { throw httpError(500, "El archivo " + key + ".json del repositorio de datos no es JSON válido."); }
    const e = { etag: r.headers.get("etag"), sha: j.sha, data };
    cache.set(key, e);
    return e;
  }

  return {
    kind: "github",
    rate() { return { ...rate }; },
    async getWithMetadata(key) {
      const e = await readRaw(key);
      return e.sha ? { data: structuredClone(e.data), etag: e.sha, metadata: {} } : null;
    },
    async get(key) { const r = await this.getWithMetadata(key); return r ? r.data : null; },
    async setJSON(key, value, opts = {}) {
      const body = { message: (cfg.messagePrefix || "Liga: ") + key, content: toB64(JSON.stringify(value, null, 1) + "\n") };
      if (cfg.branch) body.branch = cfg.branch;
      if (opts.onlyIfMatch) body.sha = opts.onlyIfMatch;
      else if (!opts.onlyIfNew) { const cur = await readRaw(key, { fresh: true }); if (cur.sha) body.sha = cur.sha; }
      const r = await call(fileUrl(key), { method: "PUT", headers: headers({ "content-type": "application/json" }), body: JSON.stringify(body) });
      // 409: el archivo cambió (otro móvil guardó antes). 422: se quería crear y ya existe. → volver a leer y repetir.
      if (r.status === 409 || r.status === 422) {
        cache.delete(key);
        await sleep(300 + Math.random() * 700);
        return { modified: false };
      }
      if (!r.ok) throw httpError(503, "GitHub no ha aceptado el cambio (" + r.status + "). Inténtalo en un momento.");
      const j = await r.json();
      const sha = j && j.content && j.content.sha;
      if (body.sha) { const set = superseded.get(key) || new Set(); set.add(body.sha); if (set.size > 50) set.delete(set.values().next().value); superseded.set(key, set); }
      cache.set(key, { etag: null, sha, data: structuredClone(value) });   // sin ETag: la próxima lectura trae la versión nueva
      return { modified: true, etag: sha };
    },
    async delete(key) {
      const cur = await readRaw(key, { fresh: true });
      if (!cur.sha) return;
      const body = { message: (cfg.messagePrefix || "Liga: ") + "borra " + key, sha: cur.sha };
      if (cfg.branch) body.branch = cfg.branch;
      await call(fileUrl(key), { method: "DELETE", headers: headers({ "content-type": "application/json" }), body: JSON.stringify(body) });
      cache.delete(key);
    },
  };
}
