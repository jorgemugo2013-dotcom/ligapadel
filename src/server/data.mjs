// API de datos de la liga: lectura (cualquier usuario con sesión) y escritura con permisos por rol.
import { db } from "./lib/kv.mjs";
import { json, readBody, checkWriteOrigin, handleError, httpError } from "./lib/util.mjs";
import { requireUser, shortId } from "./lib/auth.mjs";
import { applyOps, publicState } from "./lib/state.mjs";
import { loadLeague, mutateLeague } from "./lib/league.mjs";
import { audit } from "./lib/audit.mjs";
import { loadFrases } from "./lib/frases.mjs";

export default async (req) => {
  const store = db();
  try {
    if (req.method === "GET") {
      const { user, users } = await requireUser(store, req);
      const [league, frases] = await Promise.all([loadLeague(store), loadFrases(store)]);
      return json({ ...publicState(league, users), frases, deviceRequests: deviceRequests(users, user) });
    }
    if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
    checkWriteOrigin(req);
    const { user, users } = await requireUser(store, req);
    const body = await readBody(req, 6 * 1024 * 1024);
    const opId = typeof body.opId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.opId) ? body.opId : null;
    if (!opId) throw httpError(400, "Falta el identificador de la operación.");
    if (!Array.isArray(body.ops)) throw httpError(400, "Operaciones no válidas");
    const bigOps = body.ops.some(o => o && o.op === "import");
    if (!bigOps && JSON.stringify(body).length > 256 * 1024) throw httpError(413, "Petición demasiado grande");

    const actor = { id: user.id, role: user.role, playerId: user.playerId || null };
    let changes = [], duplicate = false;
    const state = await mutateLeague(store, (cur) => {
      if ((cur.recentOps || []).some(([id]) => id === opId)) { duplicate = true; return { result: cur }; }   // petición repetida: no se aplica dos veces
      const out = applyOps(cur, body.ops, actor, { opId });
      changes = out.changes;
      return { value: out.state, result: out.state };
    });
    if (!duplicate) await audit(store, user, changes, { opId });
    return json({ ...publicState(state, users), frases: await loadFrases(store), deviceRequests: deviceRequests(users, user), duplicate });
  } catch (e) { return handleError(e); }
};

// Dispositivos nuevos esperando aprobación que puede aprobar este usuario (los suyos; el administrador, todos).
function deviceRequests(users, me) {
  return Object.entries(users.devices).filter(([, d]) => d.status === "pending" && (me.role === "admin" || d.userId === me.id))
    .map(([h, d]) => ({ id: shortId(h), userId: d.userId, name: users.users[d.userId] ? users.users[d.userId].displayName : "?", ua: d.ua || "", createdAt: d.createdAt }));
}

export const config = { path: "/api/data" };
