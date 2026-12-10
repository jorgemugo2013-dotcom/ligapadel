// /api/auth/*: identificación del dispositivo. La primera persona que entra es la administradora.
import { db } from "./lib/kv.mjs";
import { json, readBody, checkWriteOrigin, handleError, httpError, newId, clientIp, sha256 } from "./lib/util.mjs";
import {
  loadUsers, mutateUsers, publicUser, findUserByName, cleanName, nameKey, deviceHash, deviceHeader, newDeviceToken,
  requireUser, rateLimit, uaShort, shortId, activeAdmins
} from "./lib/auth.mjs";
import { audit } from "./lib/audit.mjs";
import { mutateLeague } from "./lib/league.mjs";

export default async (req, context) => {
  const store = db();
  const action = new URL(req.url).pathname.replace(/^\/api\/auth\/?/, "");
  try {
    if (req.method === "GET" && action === "me") {
      const dh = deviceHash(req);
      const users = await loadUsers(store);
      const dev = dh && users.devices[dh.hash];
      if (dev && dev.status === "active") {
        const { user } = await requireUser(store, req);
        return json({ user: publicUser(user) }, 200, deviceHeader(dh.token));
      }
      const pending = dev && dev.status === "pending" && users.users[dev.userId] ? { name: users.users[dev.userId].displayName } : null;
      return json({ user: null, firstUser: Object.keys(users.users).length === 0, pending }, 401);
    }
    if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
    checkWriteOrigin(req);
    const body = await readBody(req);

    if (action === "register") {
      await rateLimit(store, "register", clientIp(req, context));
      const name = cleanName(body.name);
      const dh = deviceHash(req);
      const token = dh ? dh.token : newDeviceToken();
      const hash = dh ? dh.hash : sha256(token);
      const now = Date.now(), ua = uaShort(req);
      const out = await mutateUsers(store, (doc) => {
        const dev = doc.devices[hash];
        if (dev && dev.status === "active" && doc.users[dev.userId]) return { result: { user: doc.users[dev.userId], already: true } };
        const taken = findUserByName(doc, name);
        if (taken) {
          if (!body.claim) throw httpError(409, `Ya hay alguien llamado ${taken.displayName}.`, { nameTaken: true, name: taken.displayName });
          if (taken.active === false) throw httpError(403, "Ese usuario está desactivado. Habla con el administrador.");
          // Si es el único administrador y no le queda ningún dispositivo, se aprueba solo (si no, nadie podría administrar).
          const hasDevices = Object.values(doc.devices).some(d => d.userId === taken.id && d.status === "active");
          const lockedOutAdmin = taken.role === "admin" && !hasDevices && activeAdmins(doc).length === 1;
          doc.devices[hash] = { status: lockedOutAdmin ? "active" : "pending", userId: taken.id, createdAt: now, lastSeenAt: now, ua };
          return { value: doc, result: lockedOutAdmin ? { user: taken, claimed: true } : { pending: true, name: taken.displayName } };
        }
        const first = Object.keys(doc.users).length === 0;
        const u = { id: newId(), displayName: name, role: first ? "admin" : "jugador", playerId: null, active: true, createdAt: now, lastSeenAt: now };
        doc.users[u.id] = u;
        doc.devices[hash] = { status: "active", userId: u.id, createdAt: now, lastSeenAt: now, ua };
        return { value: doc, result: { user: u, created: true } };
      });
      const headers = deviceHeader(token);
      if (out.pending) {
        await audit(store, null, [{ action: "device.request", target: out.name }]);
        return json({ pending: { name: out.name } }, 202, headers);
      }
      let user = out.user;
      if (out.created) {
        user = await linkPlayer(store, user);
        await audit(store, { id: user.id, username: user.displayName }, [{ action: user.role === "admin" ? "user.first-admin" : "user.register", target: user.id, after: { name: user.displayName, role: user.role } }]);
      } else if (out.claimed) {
        await audit(store, { id: user.id, username: user.displayName }, [{ action: "device.auto-approve", target: user.id }]);
      }
      return json({ user: publicUser(user) }, 200, headers);
    }

    if (action === "cancel") {              // cancela una petición de acceso pendiente
      const dh = deviceHash(req);
      if (dh) await mutateUsers(store, (doc) => { const d = doc.devices[dh.hash]; if (!d || d.status !== "pending") return { result: null }; delete doc.devices[dh.hash]; return { value: doc }; });
      return json({ ok: true }, 200, deviceHeader(null));
    }

    if (action === "logout") {              // este dispositivo deja de estar identificado
      const { user, deviceHash: hash } = await requireUser(store, req);
      await mutateUsers(store, (doc) => { delete doc.devices[hash]; return { value: doc }; });
      await audit(store, { id: user.id, username: user.displayName }, [{ action: "device.logout", target: user.id }]);
      return json({ ok: true }, 200, deviceHeader(null));
    }

    if (action === "approve") {             // aprobar o rechazar un dispositivo nuevo
      const { user } = await requireUser(store, req);
      const id = String(body.deviceId || "");
      const res = await mutateUsers(store, (doc) => {
        const hash = Object.keys(doc.devices).find(h => shortId(h) === id && doc.devices[h].status === "pending");
        if (!hash) throw httpError(404, "Esa petición ya no existe.");
        const d = doc.devices[hash];
        if (user.role !== "admin" && d.userId !== user.id) throw httpError(403, "Solo esa persona o el administrador pueden aprobarlo.");
        if (body.approve) doc.devices[hash] = { ...d, status: "active", approvedBy: user.id, approvedAt: Date.now() };
        else delete doc.devices[hash];
        return { value: doc, result: { userId: d.userId, name: doc.users[d.userId] && doc.users[d.userId].displayName } };
      });
      await audit(store, { id: user.id, username: user.displayName }, [{ action: body.approve ? "device.approve" : "device.reject", target: res.userId, after: { name: res.name } }]);
      return json({ ok: true });
    }

    return json({ error: "Acción no encontrada" }, 404);
  } catch (e) { return handleError(e); }
};

/** Vincula al usuario nuevo con la ficha de jugador de su mismo nombre, o la crea. */
async function linkPlayer(store, user) {
  const users = await loadUsers(store);
  const taken = new Set(Object.values(users.users).filter(u => u.id !== user.id && u.playerId).map(u => u.playerId));
  let playerName = null;
  const playerId = await mutateLeague(store, (st) => {
    const found = Object.entries(st.players).find(([id, p]) => !taken.has(id) && nameKey(p.name) === nameKey(user.displayName));
    if (found) { playerName = found[1].name; return { result: found[0] }; }
    if (Object.values(st.players).some(p => nameKey(p.name) === nameKey(user.displayName))) return { result: null };
    const id = newId(9);
    const maxIdx = Math.max(-1, ...Object.values(st.players).map(p => p.sortIndex || 0));
    const next = { ...st, rev: (st.rev || 0) + 1, players: { ...st.players, [id]: { name: user.displayName, initialElo: 1000, playsToday: true, sortIndex: maxIdx + 1, createdAt: Date.now() } } };
    return { value: next, result: id };
  });
  if (!playerId) return user;
  // con la ficha ya existente se usa su nombre tal cual está escrito (mayúsculas y tildes)
  return mutateUsers(store, (doc) => {
    if (!doc.users[user.id]) return { result: user };
    doc.users[user.id].playerId = playerId;
    if (playerName) doc.users[user.id].displayName = playerName;
    return { value: doc, result: doc.users[user.id] };
  });
}

export const config = { path: "/api/auth/*" };
