// Entorno local de pruebas, sin tocar GitHub:
//  - http://localhost:8888      sirve dist/ (la web tal como se publica)
//  - http://localhost:8899      imita la API de contenidos de GitHub (ETag, 304, escritura condicional con 409/422, CORS)
// Uso:
//   GROUP_PASSWORD=... DATA_TOKEN=local DATA_REPO=yo/datos API_BASE=http://localhost:8899 SIN_CIFRAR=1 npm run build
//   npm run dev
// Opciones: FAKE_TOKEN (por defecto "local"), FAKE_LATENCY_MS (retardo de cada respuesta), FAKE_STALE_MS (lecturas
// que devuelven la versión anterior durante ese tiempo tras escribir, como la caché de GitHub).
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../dist", import.meta.url));
const TOKEN = process.env.FAKE_TOKEN || "local";
const LAT = Number(process.env.FAKE_LATENCY_MS || 0);
const STALE = Number(process.env.FAKE_STALE_MS || 0);

export function fakeGitHub({ stale = STALE } = {}) {
  const files = new Map();            // path → { text, sha, prev, changedAt }
  const stats = { get: 0, notModified: 0, put: 0, conflict: 0 };
  const sha1 = (t) => createHash("sha1").update(t).digest("hex");
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, if-none-match, accept, x-github-api-version",
    "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS", "access-control-expose-headers": "etag, x-ratelimit-remaining" };
  const send = (res, status, obj, h = {}) => { res.writeHead(status, { "content-type": "application/json", ...cors, ...h }); res.end(obj === undefined ? "" : JSON.stringify(obj)); };
  async function handler(req, res) {
    if (LAT) await new Promise(r => setTimeout(r, LAT));
    if (req.method === "OPTIONS") return send(res, 204);
    if (req.headers.authorization !== "Bearer " + TOKEN) return send(res, 401, { message: "Bad credentials" });
    const m = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/.exec(new URL(req.url, "http://x").pathname);
    if (!m) return send(res, 404, { message: "Not Found" });
    const path = decodeURIComponent(m[1]) + "/" + decodeURIComponent(m[2]) + "/" + decodeURIComponent(m[3]);
    const cur = files.get(path);
    if (req.method === "GET") {
      stats.get++;
      if (!cur) return send(res, 404, { message: "Not Found" });
      const v = stale && cur.prev && Date.now() - cur.changedAt < stale ? cur.prev : cur;
      const etag = '"' + v.sha + '"';
      if (req.headers["if-none-match"] === etag) { stats.notModified++; return send(res, 304, undefined, { etag }); }
      if ((req.headers.accept || "").includes("raw")) { res.writeHead(200, { ...cors, etag }); return res.end(v.text); }
      const content = Buffer.from(v.text).toString("base64").replace(/.{60}/g, "$&\n");
      return send(res, 200, { path, sha: v.sha, encoding: "base64", content }, { etag });
    }
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (req.method === "PUT") {
      stats.put++;
      if (cur && !body.sha) { stats.conflict++; return send(res, 422, { message: "Invalid request. \"sha\" wasn't supplied." }); }
      if (cur && body.sha !== cur.sha) { stats.conflict++; return send(res, 409, { message: "is at " + cur.sha + " but expected " + body.sha }); }
      if (!cur && body.sha) { stats.conflict++; return send(res, 409, { message: "file does not exist" }); }
      const text = Buffer.from(body.content, "base64").toString();
      const sha = sha1(text + Math.random());
      files.set(path, { text, sha, prev: cur ? { text: cur.text, sha: cur.sha } : null, changedAt: Date.now(), message: body.message });
      return send(res, cur ? 200 : 201, { content: { path, sha }, commit: { message: body.message } });
    }
    if (req.method === "DELETE") {
      if (!cur) return send(res, 404, { message: "Not Found" });
      if (body.sha !== cur.sha) return send(res, 409, { message: "conflict" });
      files.delete(path); return send(res, 200, { commit: {} });
    }
    return send(res, 405, { message: "Method not allowed" });
  }
  return { handler, files, stats };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
export function staticServer() {
  return async (req, res) => {
    try {
      let p = new URL(req.url, "http://x").pathname;
      if (p.endsWith("/")) p += "index.html";
      p = normalize(p).replace(/^(\.\.[/\\])+/, "");
      const data = await readFile(join(ROOT, p));
      res.writeHead(200, { "content-type": TYPES[extname(p)] || "application/octet-stream", "cache-control": "no-store" }); res.end(data);
    } catch { res.writeHead(404); res.end("No encontrado"); }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const gh = fakeGitHub();
  http.createServer(gh.handler).listen(8899, () => console.log("GitHub simulado en http://localhost:8899"));
  http.createServer(staticServer()).listen(8888, () => console.log("Web en http://localhost:8888  (sin cifrar: /sin-cifrar.html)"));
  http.createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ stats: gh.stats, files: [...gh.files.keys()] })); }).listen(8897);
}
