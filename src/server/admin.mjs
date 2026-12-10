// /api/admin/*: usuarios y dispositivos, registro de cambios y copia de seguridad. Solo administradores.
import { db } from "./lib/kv.mjs";
import { json, readBody, checkWriteOrigin, handleError, httpError } from "./lib/util.mjs";
import { requireUser, mutateUsers, publicUser, activeAdmins, cleanRole, cleanName, findUserByName, shortId } from "./lib/auth.mjs";
import { audit, readAudit } from "./lib/audit.mjs";
import { loadLeague } from "./lib/league.mjs";
import { toBackup } from "./lib/state.mjs";
import { saveFrases } from "./lib/frases.mjs";

export default async (req) => {
  const store = db();
  const url = new URL(req.url);
  const action = url.pathname.replace(/^\/api\/admin\/?/, "");
  try {
    const { user: me, users } = await requireUser(store, req, { role: "admin" });
    const actor = { id: me.id, username: me.displayName };

    if (req.method === "GET") {
      if (action === "users") return json({ users: Object.values(users.users).map(u => publicUser(u, users)) });
      if (action === "audit") {
        const month = /^\d{4}-\d{2}$/.test(url.searchParams.get("month") || "") ? url.searchParams.get("month") : new Date().toISOString().slice(0, 7);
        return json({ month, entries: (await readAudit(store, month)).slice(0, 1000) });
      }
      if (action === "backup") {
        const b = toBackup(await loadLeague(store));
        await audit(store, actor, [{ action: "backup.export", target: "backup" }]);
        return json(b);
      }
      return json({ error: "Acción no encontrada" }, 404);
    }

    if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
    checkWriteOrigin(req);
    const body = await readBody(req);

    if (action === "user") {                          // rol, activar/desactivar, ficha de jugador, nombre
      const userId = String(body.userId || "");
      const league = body.playerId ? await loadLeague(store) : null;
      const r = await mutateUsers(store, (doc) => {
        const u = doc.users[userId];
        if (!u) throw httpError(404, "Ese usuario no existe.");
        const next = { ...u };
        if (body.role !== undefined) next.role = cleanRole(body.role);
        if (body.active !== undefined) next.active = !!body.active;
        if (body.displayName !== undefined) {
          next.displayName = cleanName(body.displayName);
          const other = findUserByName(doc, next.displayName);
          if (other && other.id !== userId) throw httpError(409, "Ya hay otro usuario con ese nombre.");
        }
        if (body.playerId !== undefined) {
          const pid = body.playerId ? String(body.playerId) : null;
          if (pid && !league.players[pid]) throw httpError(400, "Ese jugador no existe.");
          if (pid && Object.values(doc.users).some(x => x.id !== userId && x.playerId === pid && x.active !== false)) throw httpError(409, "Esa ficha ya es de otro usuario.");
          next.playerId = pid;
        }
        if (userId === me.id && (next.active === false || next.role !== "admin")) throw httpError(400, "No puedes quitarte a ti mismo el rol de administrador ni desactivarte.");
        const docNext = { ...doc, users: { ...doc.users, [userId]: next } };
        if (activeAdmins(docNext).length === 0) throw httpError(400, "Debe quedar al menos un administrador activo.");
        return { value: docNext, result: { before: u, after: next, doc: docNext } };
      });
      await audit(store, actor, [{ action: "user.update", target: userId, before: publicUser(r.before), after: publicUser(r.after) }]);
      return json({ user: publicUser(r.after, r.doc) });
    }

    if (action === "frases") {                        // frases de la grada (solo se guardan en el repositorio privado)
      const r = await saveFrases(store, body.frases);
      await audit(store, actor, [{ action: "frases.update", target: "frases", after: { total: r.length } }]);
      return json({ frases: r });
    }

    if (action === "device-remove") {                 // olvida un dispositivo (tendrá que volver a identificarse)
      const id = String(body.deviceId || "");
      const r = await mutateUsers(store, (doc) => {
        const hash = Object.keys(doc.devices).find(h => shortId(h) === id);
        if (!hash) throw httpError(404, "Ese dispositivo ya no existe.");
        const d = doc.devices[hash];
        const left = Object.entries(doc.devices).filter(([h, x]) => h !== hash && x.status === "active" && x.userId === me.id).length;
        if (d.userId === me.id && left === 0) throw httpError(400, "Es tu único dispositivo: no lo puedes quitar desde aquí.");
        delete doc.devices[hash];
        return { value: doc, result: d.userId };
      });
      await audit(store, actor, [{ action: "device.remove", target: r }]);
      return json({ ok: true });
    }

    return json({ error: "Acción no encontrada" }, 404);
  } catch (e) { return handleError(e); }
};

export const config = { path: "/api/admin/*" };
