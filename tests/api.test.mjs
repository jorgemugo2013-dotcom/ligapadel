// Pruebas de la API. Ejecutar con:  npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore } from "../tools/memory-store.mjs";

const store = memoryStore();
globalThis.__PADEL_STORE__ = store;

// Estado v1 tal y como lo guardaba la versión anterior (para comprobar la migración sin pérdidas)
const V1 = {
  rev: 7,
  players: {
    p1: { name: "Ana", initialElo: 1000, playsToday: true, sortIndex: 0, createdAt: 1 },
    p2: { name: "Luis", initialElo: 1000, playsToday: true, sortIndex: 1, createdAt: 2 },
    p3: { name: "Pablo", initialElo: 1000, playsToday: true, sortIndex: 2, createdAt: 3 },
    p4: { name: "Marta", initialElo: 1050, playsToday: false, sortIndex: 3, createdAt: 4 },
    p5: { name: "Carlos", initialElo: 1000, playsToday: true, sortIndex: 4, createdAt: 5 }
  },
  matches: {
    m1: { date: "2026-11-10", createdAt: 10, a1: "p1", a2: "p2", b1: "p3", b2: "p4", setsA: 2, setsB: 0 },
    m2: { date: "2026-11-12", createdAt: 11, a1: "p1", a2: "p3", b1: "p2", b2: "p5", setsA: 1, setsB: 2 }
  },
  settings: { k: 32, bonus: 0.25, balanced: true }
};
await store.setJSON("estado", V1);

const data = (await import("../src/server/data.mjs")).default;
const auth = (await import("../src/server/auth.mjs")).default;
const admin = (await import("../src/server/admin.mjs")).default;

let ipN = 0;
async function call(handler, method, path, { body, cookie, headers = {}, ip } = {}) {
  const h = { host: "padel.test", origin: "https://padel.test", "x-requested-with": "padel-elo", "content-type": "application/json", "user-agent": "Mozilla/5.0 (iPhone) Safari", ...headers };
  if (cookie) h["x-padel-device"] = cookie;
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
  const req = new Request("https://padel.test" + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const res = await handler(req, { ip: ip || "10.0.0." + (++ipN % 200) });
  const text = await res.text();
  const dev = res.headers.get("x-padel-device");
  return { status: res.status, body: text ? JSON.parse(text) : null, cookie: dev || null, setCookie: dev };   // null = sin cambios, "" = olvidar
}
const op = () => "op" + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
const post = (cookie, ops, opId = op()) => call(data, "POST", "/api/data", { cookie, body: { opId, ops } });
const register = (name, cookie, claim) => call(auth, "POST", "/api/auth/register", { cookie, body: { name, claim } });

let jorge, luis, pablo, luisId, jorgeId;

test("sin identificar no se puede leer ni escribir", async () => {
  assert.equal((await call(data, "GET", "/api/data")).status, 401);
  assert.equal((await post(null, [{ op: "delete", path: "matches/m1" }])).status, 401);
  const me = await call(auth, "GET", "/api/auth/me");
  assert.equal(me.status, 401); assert.equal(me.body.firstUser, true);
});

test("el primero que entra es el administrador; el identificador secreto reconoce al dispositivo", async () => {
  assert.equal((await register("J")).status, 400, "nombre demasiado corto");
  const r = await register("Jorge");
  assert.equal(r.status, 200); assert.equal(r.body.user.role, "admin"); assert.equal(r.body.user.displayName, "Jorge");
  assert.match(r.setCookie, /^[A-Za-z0-9_-]{43}$/, "identificador aleatorio de 256 bits");
  jorge = r.cookie; jorgeId = r.body.user.id;
  const me = await call(auth, "GET", "/api/auth/me", { cookie: jorge });
  assert.equal(me.status, 200); assert.equal(me.body.user.displayName, "Jorge");
  assert.equal(me.setCookie, jorge, "el dispositivo sigue reconocido");
  assert.equal((await call(auth, "GET", "/api/auth/me")).body.firstUser, false);
});

test("migración v1 → v2 sin perder datos y con copia del estado original", async () => {
  const r = await call(data, "GET", "/api/data", { cookie: jorge });
  assert.equal(r.status, 200);
  for (const id of ["p1", "p2", "p3", "p4", "p5"]) assert.deepEqual({ ...r.body.players[id] }, { ...V1.players[id], name: V1.players[id].name });
  for (const id of ["m1", "m2"]) for (const k of ["date", "a1", "a2", "b1", "b2", "setsA", "setsB", "createdAt"]) assert.equal(r.body.matches[id][k], V1.matches[id][k]);
  assert.equal(r.body.matches.m1.status, "confirmed");
  assert.equal(r.body.settings.matchPolicy, "directo");
  assert.deepEqual(await store.get("estado"), V1, "el estado v1 no se modifica");
  const copias = (await store.list({ prefix: "copias/" })).blobs;
  assert.equal(copias.length, 1); assert.deepEqual(await store.get(copias[0].key), V1);
  assert.equal(r.body.recentOps, undefined, "no se envían datos internos");
});

test("los siguientes son jugadores y se vinculan a su ficha por el nombre", async () => {
  let r = await register("luis");                       // ya existe la ficha «Luis»
  assert.equal(r.status, 200); assert.equal(r.body.user.role, "jugador"); assert.equal(r.body.user.playerId, "p2");
  luis = r.cookie; luisId = r.body.user.id;
  r = await register("Pablo"); pablo = r.cookie; assert.equal(r.body.user.playerId, "p3");
  r = await register("Rocío");                          // no hay ficha: se crea
  const d = await call(data, "GET", "/api/data", { cookie: jorge });
  assert.equal(d.body.players[r.body.user.playerId].name, "Rocío");
  assert.equal(d.body.players[r.body.user.playerId].initialElo, 1000);
  const again = await register("Otro nombre", luis);   // el dispositivo ya está identificado: sigue siendo Luis
  assert.equal(again.body.user.id, luisId);
});

test("el mismo nombre desde otro móvil necesita aprobación", async () => {
  let r = await register("LUIS");
  assert.equal(r.status, 409); assert.equal(r.body.nameTaken, true);
  r = await register("Luis", null, true);
  assert.equal(r.status, 202); assert.equal(r.body.pending.name, "Luis");
  const nuevo = r.cookie;
  assert.equal((await call(data, "GET", "/api/data", { cookie: nuevo })).status, 401, "pendiente: aún sin acceso");
  const me = await call(auth, "GET", "/api/auth/me", { cookie: nuevo });
  assert.equal(me.body.pending.name, "Luis");
  // Pablo no puede aprobarlo; Luis (desde su móvil) sí lo ve y lo aprueba
  const reqP = (await call(data, "GET", "/api/data", { cookie: pablo })).body.deviceRequests;
  assert.equal(reqP.length, 0);
  const reqL = (await call(data, "GET", "/api/data", { cookie: luis })).body.deviceRequests;
  assert.equal(reqL.length, 1);
  const reqA = (await call(data, "GET", "/api/data", { cookie: jorge })).body.deviceRequests;
  assert.equal(reqA.length, 1, "el administrador también lo ve");
  assert.equal((await call(auth, "POST", "/api/auth/approve", { cookie: pablo, body: { deviceId: reqL[0].id, approve: true } })).status, 403);
  assert.equal((await call(auth, "POST", "/api/auth/approve", { cookie: luis, body: { deviceId: reqL[0].id, approve: true } })).status, 200);
  const ok = await call(auth, "GET", "/api/auth/me", { cookie: nuevo });
  assert.equal(ok.status, 200); assert.equal(ok.body.user.id, luisId);
  // una petición rechazada
  r = await register("Pablo", null, true);
  const rq = (await call(data, "GET", "/api/data", { cookie: jorge })).body.deviceRequests[0];
  assert.equal((await call(auth, "POST", "/api/auth/approve", { cookie: jorge, body: { deviceId: rq.id, approve: false } })).status, 200);
  const me2 = await call(auth, "GET", "/api/auth/me", { cookie: r.cookie });
  assert.equal(me2.status, 401); assert.equal(me2.body.pending, null);
});

test("un jugador no puede tocar la configuración ni exportar datos", async () => {
  assert.equal((await post(luis, [{ op: "set", path: "players/p9", data: { name: "Nuevo", initialElo: 1000 } }])).status, 403);
  assert.equal((await post(luis, [{ op: "set", path: "players/p2", data: { ...V1.players.p2, name: "Luisito" } }])).status, 403);
  assert.equal((await post(luis, [{ op: "set", path: "players/p1", data: { ...V1.players.p1, initialElo: 2000 } }])).status, 403);
  assert.equal((await post(luis, [{ op: "set", path: "config/settings", data: { k: 99, bonus: 0 } }])).status, 403);
  assert.equal((await post(luis, [{ op: "delete", path: "matches/m1" }])).status, 403, "no borra partidos de otros");
  assert.equal((await post(luis, [{ op: "import", path: "backup", data: { players: [] } }])).status, 403);
  assert.equal((await call(admin, "GET", "/api/admin/backup", { cookie: luis })).status, 403);
  assert.equal((await call(admin, "GET", "/api/admin/users", { cookie: luis })).status, 403);
  // sí puede organizar: marcar quién juega hoy
  assert.equal((await post(luis, [{ op: "set", path: "players/p1", data: { ...V1.players.p1, playsToday: false } }])).status, 200);
});

test("los jugadores registran partidos y pueden corregir o borrar los suyos", async () => {
  const m = { date: "2026-11-14", a1: "p1", a2: "p4", b1: "p3", b2: "p5", setsA: 2, setsB: 1, status: "pending", createdBy: "trampa" };
  let r = await post(luis, [{ op: "set", path: "matches/m3", data: m }]);
  assert.equal(r.status, 200, "puede registrar aunque no juegue (lo apunta por el grupo)");
  assert.equal(r.body.matches.m3.status, "confirmed", "política por defecto: directo");
  assert.equal(r.body.matches.m3.createdBy, luisId, "el autor lo pone el servidor");
  r = await post(luis, [{ op: "set", path: "matches/m3", data: { ...m, setsA: 0, setsB: 2 } }]);
  assert.equal(r.status, 200); assert.equal(r.body.matches.m3.setsB, 2);
  assert.equal((await post(pablo, [{ op: "set", path: "matches/m3", data: { ...m, setsA: 2, setsB: 0 } }])).status, 403, "no corrige los de otro");
  assert.equal((await post(pablo, [{ op: "delete", path: "matches/m3" }])).status, 403);
  assert.equal((await post(luis, [{ op: "delete", path: "matches/m3" }])).status, 200);
  assert.equal((await post(jorge, [{ op: "set", path: "matches/m4", data: m }])).body.matches.m4.status, "confirmed");
});

test("política «propuesta y confirmación» elegida por el administrador", async () => {
  assert.equal((await post(jorge, [{ op: "set", path: "config/settings", data: { k: 32, bonus: 0.25, matchPolicy: "propuesta" } }])).status, 200);
  const m = { date: "2026-11-14", a1: "p2", a2: "p1", b1: "p3", b2: "p5", setsA: 2, setsB: 1 };
  let r = await post(luis, [{ op: "set", path: "matches/m5", data: m }]);
  assert.equal(r.body.matches.m5.status, "pending");
  assert.equal((await post(luis, [{ op: "confirm", path: "matches/m5" }])).status, 403, "no se confirma su propio resultado");
  r = await post(pablo, [{ op: "confirm", path: "matches/m5" }]);
  assert.equal(r.status, 200); assert.equal(r.body.matches.m5.status, "confirmed");
  assert.equal((await post(jorge, [{ op: "set", path: "config/settings", data: { k: 32, bonus: 0.25, matchPolicy: "admin" } }])).status, 200);
  assert.equal((await post(luis, [{ op: "set", path: "matches/m6", data: m }])).status, 403);
  await post(jorge, [{ op: "set", path: "config/settings", data: { k: 32, bonus: 0.25, matchPolicy: "directo" } }]);
});

test("validación de datos", async () => {
  const bad = [
    { date: "14/11/2026", a1: "p1", a2: "p2", b1: "p3", b2: "p5", setsA: 2, setsB: 0 },
    { date: "2026-11-14", a1: "p1", a2: "p1", b1: "p3", b2: "p5", setsA: 2, setsB: 0 },
    { date: "2026-11-14", a1: "p1", a2: "p2", b1: "p3", b2: "nadie", setsA: 2, setsB: 0 },
    { date: "2026-11-14", a1: "p1", a2: "p2", b1: "p3", b2: "p5", setsA: 9, setsB: 0 },
    { date: "2026-11-14", a1: "p1", a2: "p2", b1: "p3", b2: "p5", setsA: 0, setsB: 0 }
  ];
  for (const d of bad) assert.equal((await post(jorge, [{ op: "set", path: "matches/mx", data: d }])).status, 400, JSON.stringify(d));
  assert.equal((await post(jorge, [{ op: "set", path: "players/px", data: { name: "", initialElo: 1000 } }])).status, 400);
  assert.equal((await post(jorge, [{ op: "set", path: "players/px", data: { name: "ana", initialElo: 1000 } }])).status, 409);
  assert.equal((await post(jorge, [{ op: "set", path: "config/settings", data: { k: 0, bonus: 0.25 } }])).status, 400);
  assert.equal((await post(jorge, [{ op: "set", path: "../../x", data: {} }])).status, 400);
  assert.equal((await post(jorge, [{ op: "delete", path: "players/p1" }])).status, 409, "no se borra un jugador con partidos");
  assert.equal((await register("<script>")).status, 400);
});

test("las escrituras exigen la cabecera de la app y el mismo origen", async () => {
  assert.equal((await call(data, "POST", "/api/data", { cookie: jorge, headers: { "x-requested-with": null }, body: { opId: op(), ops: [] } })).status, 403);
  assert.equal((await call(data, "POST", "/api/data", { cookie: jorge, headers: { origin: "https://malicioso.example" }, body: { opId: op(), ops: [] } })).status, 403);
});

test("una petición repetida no se aplica dos veces", async () => {
  const id = op();
  const ops = [{ op: "set", path: "players/p6", data: { name: "Lucía", initialElo: 1000, sortIndex: 5 } }];
  const a = await post(jorge, ops, id), b = await post(jorge, ops, id);
  assert.equal(a.status, 200); assert.equal(b.body.duplicate, true); assert.equal(a.body.rev, b.body.rev);
});

test("escrituras simultáneas: no se pierde ninguna", async () => {
  const res = await Promise.all(Array.from({ length: 8 }, (_, i) => post(i % 2 ? luis : jorge, [{ op: "set", path: "matches/c" + i, data: { date: "2026-11-13", a1: "p1", a2: "p2", b1: "p3", b2: "p5", setsA: 2, setsB: 1 } }])));
  assert.ok(res.every(r => r.status === 200), res.map(r => r.status).join(","));
  const r = await call(data, "GET", "/api/data", { cookie: jorge });
  for (let i = 0; i < 8; i++) assert.ok(r.body.matches["c" + i]);
});

test("copias de seguridad: importa una antigua (v1) y exporta la nueva (v2), solo el administrador", async () => {
  const oldBackup = { app: "padel-elo", version: 1, players: [{ id: "q1", name: "Rosa", initialElo: 1000, playsToday: true, sortIndex: 9, createdAt: 5 }],
    matches: [{ id: "qm1", date: "2026-10-01", createdAt: 3, a1: "q1", a2: "p1", b1: "p2", b2: "p3", setsA: 2, setsB: 1 }], settings: { k: 32, bonus: 0.25, balanced: true } };
  let r = await post(jorge, [{ op: "import", path: "backup", data: oldBackup }]);
  assert.equal(r.status, 200); assert.equal(r.body.players.q1.name, "Rosa"); assert.equal(r.body.matches.qm1.status, "confirmed");
  r = await call(admin, "GET", "/api/admin/backup", { cookie: jorge });
  assert.equal(r.status, 200); assert.equal(r.body.version, 2); assert.ok(r.body.matches.find(m => m.id === "m1"));
});

test("administración de usuarios y dispositivos", async () => {
  let r = await call(admin, "GET", "/api/admin/users", { cookie: jorge });
  const L = r.body.users.find(u => u.id === luisId);
  assert.equal(L.devices.length, 2, "Luis tiene dos dispositivos");
  assert.equal(L.devices[0].ua, "iPhone · Safari");
  // quitar uno de sus dispositivos
  r = await call(admin, "POST", "/api/admin/device-remove", { cookie: jorge, body: { deviceId: L.devices[1].id } });
  assert.equal(r.status, 200);
  // hacerle administrador y volver a jugador
  assert.equal((await call(admin, "POST", "/api/admin/user", { cookie: jorge, body: { userId: luisId, role: "admin" } })).status, 200);
  assert.equal((await call(admin, "GET", "/api/admin/users", { cookie: luis })).status, 200);
  assert.equal((await call(admin, "POST", "/api/admin/user", { cookie: jorge, body: { userId: luisId, role: "jugador" } })).status, 200);
  // desactivar: pierde el acceso al momento
  assert.equal((await call(admin, "POST", "/api/admin/user", { cookie: jorge, body: { userId: luisId, active: false } })).status, 200);
  assert.equal((await call(data, "GET", "/api/data", { cookie: luis })).status, 401);
  assert.equal((await register("Luis", null, true)).status, 403, "desactivado: tampoco desde otro móvil");
  await call(admin, "POST", "/api/admin/user", { cookie: jorge, body: { userId: luisId, active: true } });
  assert.equal((await call(data, "GET", "/api/data", { cookie: luis })).status, 200);
  // siempre queda un administrador
  assert.equal((await call(admin, "POST", "/api/admin/user", { cookie: jorge, body: { userId: jorgeId, role: "jugador" } })).status, 400);
  assert.equal((await call(admin, "POST", "/api/admin/user", { cookie: jorge, body: { userId: luisId, displayName: "jorge" } })).status, 409, "nombres únicos");
});

test("registro de cambios", async () => {
  const r = await call(admin, "GET", "/api/admin/audit", { cookie: jorge });
  const acts = r.body.entries.map(e => e.action);
  for (const a of ["user.first-admin", "user.register", "device.request", "device.approve", "device.reject", "match.create", "match.confirm", "import", "user.update", "device.remove"]) assert.ok(acts.includes(a), a);
});

test("identificador inventado: sin acceso; salir de este dispositivo", async () => {
  assert.equal((await call(data, "GET", "/api/data", { cookie: "inventada" })).status, 401);
  const r = await call(auth, "POST", "/api/auth/logout", { cookie: pablo });
  assert.equal(r.setCookie, "", "la app borra el identificador");
  assert.equal((await call(data, "GET", "/api/data", { cookie: pablo })).status, 401);
});

test("si el único administrador pierde su dispositivo, puede volver a entrar con su nombre", async () => {
  const r = await call(auth, "POST", "/api/auth/logout", { cookie: jorge });
  assert.equal(r.status, 200);
  const back = await register("Jorge", null, true);
  assert.equal(back.status, 200); assert.equal(back.body.user.role, "admin");
  jorge = back.cookie;
});

test("límite de altas seguidas desde la misma conexión", async () => {
  let last;
  for (let i = 0; i < 21; i++) last = await call(auth, "POST", "/api/auth/register", { ip: "9.9.9.9", body: { name: "Spam" + i } });
  assert.equal(last.status, 429);
});

test("frases de la grada: solo el administrador las cambia y se limpian", async () => {
  const adm = jorge;
  assert.equal((await call(data, "GET", "/api/data", { cookie: adm })).body.frases, null, "sin configurar: la app usa las genéricas");
  assert.equal((await call(admin, "POST", "/api/admin/frases", { cookie: luis, body: { frases: ["x"] } })).status, 403);
  const r = await call(admin, "POST", "/api/admin/frases", { cookie: adm, body: { frases: ["  Vamos  ", "Vamos", "", "Otra   más"] } });
  assert.equal(r.status, 200); assert.deepEqual(r.body.frases, ["Vamos", "Otra más"]);
  assert.deepEqual((await call(data, "GET", "/api/data", { cookie: luis })).body.frases, ["Vamos", "Otra más"]);
  assert.equal((await call(admin, "POST", "/api/admin/frases", { cookie: adm, body: { frases: ["x".repeat(81)] } })).status, 400);
});

test("SHA-256 propio coincide con el de Node", async () => {
  const { sha256 } = await import("../src/server/lib/util.mjs");
  const { createHash } = await import("node:crypto");
  for (const s of ["", "abc", "ñandú 🎾", "x".repeat(1000), "a".repeat(55), "a".repeat(56), "a".repeat(64)])
    assert.equal(sha256(s), createHash("sha256").update(s).digest("hex"));
});
