// Pruebas del almacén sobre GitHub contra un GitHub simulado (tools/dev-server.mjs).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fakeGitHub } from "../tools/dev-server.mjs";
import { githubStore } from "../src/browser/github-store.mjs";
import { mutate } from "../src/server/lib/kv.mjs";
import { applyOps, emptyState } from "../src/server/lib/state.mjs";

const gh = fakeGitHub();
const srv = http.createServer(gh.handler);
await new Promise(r => srv.listen(0, r));
const api = "http://localhost:" + srv.address().port;
after(() => srv.close());
const mk = (token = "local") => githubStore({ owner: "yo", repo: "datos", token, api });

test("crear, leer con ETag (304) y actualizar con escritura condicional", async () => {
  const s = mk();
  assert.equal(await s.getWithMetadata("estado-v2"), null);
  assert.deepEqual(await s.setJSON("estado-v2", { a: 1, ñ: "ü🎾" }, { onlyIfNew: true }).then(r => r.modified), true);
  const r1 = await s.getWithMetadata("estado-v2");
  assert.deepEqual(r1.data, { a: 1, ñ: "ü🎾" });
  const before = gh.stats.notModified;
  const r2 = await s.getWithMetadata("estado-v2");
  assert.equal(gh.stats.notModified, before + 1, "la segunda lectura sin cambios es un 304 (no gasta cupo)");
  assert.deepEqual(r2.data, r1.data);
  assert.equal((await s.setJSON("estado-v2", { a: 2 }, { onlyIfMatch: "otro-sha" })).modified, false, "SHA antiguo: rechazado");
  assert.equal((await s.setJSON("estado-v2", { a: 2 }, { onlyIfNew: true })).modified, false, "crear lo que ya existe: rechazado");
  assert.equal((await s.setJSON("estado-v2", { a: 2 }, { onlyIfMatch: r2.etag })).modified, true);
  assert.deepEqual((await mk().getWithMetadata("estado-v2")).data, { a: 2 }, "otro móvil ve el cambio");
});

test("rutas con carpetas y caracteres no válidos", async () => {
  const s = mk();
  await s.setJSON("auditoria/2026-12", { entries: [1] }, { onlyIfNew: true });
  assert.deepEqual((await s.getWithMetadata("auditoria/2026-12")).data, { entries: [1] });
  await assert.rejects(s.getWithMetadata("../fuera"), /no válida/);
});

test("dos móviles guardan a la vez: no se pierde ningún partido", async () => {
  const phones = [mk(), mk(), mk()];
  const st = emptyState();
  for (const id of ["a", "b", "c", "d"]) st.players[id] = { name: id, initialElo: 1000, playsToday: true, sortIndex: 0, createdAt: 1 };
  await phones[0].setJSON("liga", st, { onlyIfNew: true });
  const actor = { id: "u1", role: "admin", playerId: null };
  await Promise.all(phones.flatMap((s, i) => [0, 1].map(j => mutate(s, "liga", (cur) => {
    const out = applyOps(cur, [{ op: "set", path: `matches/m${i}${j}`, data: { date: "2026-12-10", a1: "a", a2: "b", b1: "c", b2: "d", setsA: 2, setsB: 1 } }], actor);
    return { value: out.state, result: true };
  }))));
  const final = (await mk().getWithMetadata("liga")).data;
  assert.equal(Object.keys(final.matches).length, 6, "los 6 partidos están guardados");
  assert.ok(gh.stats.conflict > 0, "hubo conflictos y se resolvieron solos");
});

test("token incorrecto: mensaje claro y estado 503 (la app lo muestra como sin conexión)", async () => {
  await assert.rejects(mk("malo").getWithMetadata("liga"), (e) => e.status === 503 && /clave de acceso/.test(e.message));
});

test("sin conexión: 503 con mensaje de conexión", async () => {
  const s = githubStore({ owner: "yo", repo: "datos", token: "local", api: "http://localhost:1" });
  await assert.rejects(s.getWithMetadata("liga"), (e) => e.status === 503 && /conexión/.test(e.message));
});

test("la API completa funciona sobre GitHub (registro, partido, frases)", async () => {
  const { install, request } = await import("../src/browser/entry.mjs");
  const ls = new Map();
  globalThis.localStorage = { getItem: k => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) };
  install({ owner: "yo", repo: "datos2", token: "local", api });
  assert.equal((await request("GET", "/api/auth/me")).body.firstUser, true);
  const r = await request("POST", "/api/auth/register", { name: "Jorge" });
  assert.equal(r.status, 200); assert.equal(r.body.user.role, "admin");
  assert.match(ls.get("padel-liga-dispositivo"), /^[A-Za-z0-9_-]{43}$/);
  const d = await request("GET", "/api/data");
  assert.equal(d.status, 200); assert.equal(Object.keys(d.body.players).length, 1);
  const f = await request("POST", "/api/admin/frases", { frases: ["¡Vamos!"] });
  assert.deepEqual(f.body.frases, ["¡Vamos!"]);
  const keys = [...gh.files.keys()].filter(k => k.startsWith("yo/datos2/")).map(k => k.slice(10)).sort();
  assert.deepEqual(keys, ["auditoria/" + new Date().toISOString().slice(0, 7) + ".json", "estado-v2.json", "frases.json", "intentos/" + keys.find(k => k.startsWith("intentos/")).slice(9), "usuarios.json"].sort());
  delete globalThis.localStorage;
});

test("si GitHub devuelve un momento la versión anterior, el móvil que guardó no «retrocede»", async () => {
  const s = mk();
  await s.setJSON("retro", { v: 1 }, { onlyIfNew: true });
  const r = await s.getWithMetadata("retro");
  const oldFile = gh.files.get("yo/datos/retro.json");
  await s.setJSON("retro", { v: 2 }, { onlyIfMatch: r.etag });
  const newFile = gh.files.get("yo/datos/retro.json");
  gh.files.set("yo/datos/retro.json", oldFile);                 // GitHub sirve la versión vieja
  assert.deepEqual((await s.getWithMetadata("retro")).data, { v: 2 });
  gh.files.set("yo/datos/retro.json", newFile);
  assert.deepEqual((await s.getWithMetadata("retro")).data, { v: 2 });
});
