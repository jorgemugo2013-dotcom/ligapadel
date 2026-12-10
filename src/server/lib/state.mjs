// Estado de la liga (jugadores, partidos, ajustes): esquema, migraciones, validación y permisos.
// Lógica pura: no accede a la red ni al almacén.
import { httpError } from "./util.mjs";

export const SCHEMA = 2;
const ID_RE = /^[A-Za-z0-9_\-.~:@+]{1,100}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PLAYERS = 200, MAX_MATCHES = 20000, MAX_RECENT_OPS = 1000;
export const MATCH_POLICIES = ["admin", "propuesta", "directo"];
export const DEFAULT_SETTINGS = { k: 32, bonus: 0.25, balanced: true, matchPolicy: "directo" };

export const emptyState = () => ({ schema: SCHEMA, rev: 0, players: {}, matches: {}, settings: { ...DEFAULT_SETTINGS }, recentOps: [] });

/* ---------- Migraciones versionadas ---------- */
// v1 (sin "schema"): { rev, players:{id:{...}}, matches:{id:{...}}, settings|null }
// v2: añade estado de validación y auditoría a los partidos, política de registro y control de duplicados.
export function migrate(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return emptyState();
  let s = raw;
  if (!s.schema || s.schema < 2) {
    const out = emptyState();
    out.rev = Number(s.rev) || 0;
    for (const [id, p] of Object.entries(s.players || {})) { try { out.players[id] = cleanPlayer(p, null); } catch { out.players[id] = legacyPlayer(p); } }
    for (const [id, m] of Object.entries(s.matches || {})) out.matches[id] = legacyMatch(m);
    out.settings = cleanSettings({ ...DEFAULT_SETTINGS, ...(s.settings || {}) });
    out.migratedFrom = 1; out.migratedAt = now;
    s = out;
  }
  if (!Array.isArray(s.recentOps)) s.recentOps = [];
  if (!s.settings) s.settings = { ...DEFAULT_SETTINGS };
  return s;
}
// Los datos antiguos se conservan aunque no pasen la validación estricta (no se pierde nada).
function legacyPlayer(p) {
  return { name: String(p && p.name || "Jugador").slice(0, 60), initialElo: num(p && p.initialElo, 1000), playsToday: !(p && p.playsToday === false),
           sortIndex: num(p && p.sortIndex, 0), createdAt: num(p && p.createdAt, 0) };
}
function legacyMatch(m) {
  m = m || {};
  return { date: DATE_RE.test(String(m.date)) ? String(m.date) : "1970-01-01", createdAt: num(m.createdAt, 0),
           a1: String(m.a1 || ""), a2: String(m.a2 || ""), b1: String(m.b1 || ""), b2: String(m.b2 || ""),
           setsA: int(m.setsA, 0, 9), setsB: int(m.setsB, 0, 9),
           status: m.status === "pending" ? "pending" : "confirmed", createdBy: m.createdBy || null, createdByPlayer: m.createdByPlayer || null,
           updatedBy: m.updatedBy || null, updatedAt: m.updatedAt || null, confirmedBy: m.confirmedBy || null, confirmedAt: m.confirmedAt || null,
           season: m.season || null };
}

/* ---------- Copias de seguridad (formato v1 y v2) ---------- */
export function fromBackup(d) {
  const s = emptyState();
  if (!d || typeof d !== "object") return s;
  for (const p of Array.isArray(d.players) ? d.players : []) if (p && ID_RE.test(String(p.id))) s.players[String(p.id)] = legacyPlayer(p);
  for (const m of Array.isArray(d.matches) ? d.matches : []) if (m && ID_RE.test(String(m.id))) s.matches[String(m.id)] = legacyMatch(m);
  if (d.settings && typeof d.settings === "object") s.settings = cleanSettings({ ...DEFAULT_SETTINGS, ...d.settings });
  return s;
}
export function toBackup(state) {
  return { app: "padel-elo", version: 2, exportedAt: new Date().toISOString(),
           players: Object.entries(state.players).map(([id, p]) => ({ id, ...p })),
           matches: Object.entries(state.matches).map(([id, m]) => ({ id, ...m })),
           settings: state.settings };
}

/* ---------- Validación ---------- */
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(num(v, 0))));
function obj(d) { if (!d || typeof d !== "object" || Array.isArray(d)) throw httpError(400, "Datos no válidos"); if (JSON.stringify(d).length > 4000) throw httpError(413, "Documento demasiado grande"); return d; }

export function cleanPlayer(d, prev) {
  obj(d);
  const name = String(d.name ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 40) throw httpError(400, "El nombre del jugador debe tener entre 1 y 40 caracteres.");
  const initialElo = Number(d.initialElo);
  if (!Number.isFinite(initialElo) || initialElo < 0 || initialElo > 5000) throw httpError(400, "ELO inicial no válido (0 a 5000).");
  return { name, initialElo, playsToday: d.playsToday !== false, sortIndex: int(d.sortIndex, -1e6, 1e6),
           createdAt: prev ? prev.createdAt : num(d.createdAt, Date.now()) };
}
export function cleanMatchCore(d) {
  obj(d);
  const date = String(d.date || "");
  if (!DATE_RE.test(date) || isNaN(Date.parse(date + "T00:00:00Z"))) throw httpError(400, "Fecha no válida.");
  const ids = ["a1", "a2", "b1", "b2"].map(k => String(d[k] || ""));
  if (!ids.every(x => ID_RE.test(x))) throw httpError(400, "Faltan jugadores.");
  if (new Set(ids).size !== 4) throw httpError(400, "Un jugador no puede estar dos veces en el mismo partido.");
  const setsA = Number(d.setsA), setsB = Number(d.setsB);
  if (![setsA, setsB].every(x => Number.isInteger(x) && x >= 0 && x <= 7)) throw httpError(400, "Los sets deben estar entre 0 y 7.");
  if (setsA + setsB === 0) throw httpError(400, "Introduce los sets de cada pareja.");
  return { date, a1: ids[0], a2: ids[1], b1: ids[2], b2: ids[3], setsA, setsB };
}
export function cleanSettings(d) {
  obj(d);
  const k = Number(d.k), bonus = Number(d.bonus);
  if (!Number.isFinite(k) || k < 1 || k > 100) throw httpError(400, "Factor K no válido (1 a 100).");
  if (!Number.isFinite(bonus) || bonus < 0 || bonus > 1) throw httpError(400, "Bonus no válido (0 a 1).");
  const matchPolicy = MATCH_POLICIES.includes(d.matchPolicy) ? d.matchPolicy : DEFAULT_SETTINGS.matchPolicy;
  return { k, bonus: Math.round(bonus * 100) / 100, balanced: d.balanced !== false, matchPolicy };
}

/* ---------- Operaciones con permisos ---------- */
// actor: { id, role, playerId }. Las rutas son las mismas que usa la app: players/<id>, matches/<id>, config/settings.
// Devuelve { state, changes } (changes = lista para el registro de auditoría).
export function applyOps(state, ops, actor, { now = Date.now(), opId = null } = {}) {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 500) throw httpError(400, "Operaciones no válidas");
  if (!actor || !actor.id) throw httpError(401, "Inicia sesión para continuar.");
  const isAdmin = actor.role === "admin";
  const next = { ...state, rev: (state.rev || 0) + 1, players: { ...state.players }, matches: { ...state.matches }, settings: { ...state.settings } };
  const changes = [];
  const used = (pid) => Object.values(next.matches).some(m => [m.a1, m.a2, m.b1, m.b2].includes(pid));

  for (const o of ops) {
    if (!o || typeof o.path !== "string" || !["set", "delete", "confirm", "import"].includes(o.op)) throw httpError(400, "Operación no válida");

    if (o.op === "import") {
      if (!isAdmin) throw httpError(403, "Solo el administrador puede restaurar copias de seguridad.");
      const b = fromBackup(o.data);
      let np = 0, nm = 0;
      for (const [id, p] of Object.entries(b.players)) { next.players[id] = { ...p, createdAt: p.createdAt || now }; np++; }
      for (const [id, m] of Object.entries(b.matches)) { next.matches[id] = m; nm++; }
      if (o.data && o.data.settings) next.settings = b.settings;
      changes.push({ action: "import", target: "backup", after: { players: np, matches: nm } });
      continue;
    }

    if (o.path === "config/settings") {
      if (!isAdmin) throw httpError(403, "Solo el administrador puede cambiar los ajustes.");
      if (o.op !== "set") throw httpError(400, "Operación no válida");
      const before = next.settings;
      next.settings = cleanSettings({ ...next.settings, ...obj(o.data) });
      changes.push({ action: "settings.update", target: "settings", before, after: next.settings });
      continue;
    }

    const m = /^(players|matches)\/(.+)$/.exec(o.path);
    if (!m || !ID_RE.test(m[2])) throw httpError(400, "Ruta no válida");
    const [, col, id] = m;

    if (col === "players") {
      const prev = next.players[id];
      if (o.op === "delete") {
        if (!isAdmin) throw httpError(403, "Solo el administrador puede borrar jugadores.");
        if (!prev) continue;
        if (used(id)) throw httpError(409, "Ese jugador tiene partidos registrados y no se puede borrar.");
        delete next.players[id];
        changes.push({ action: "player.delete", target: id, before: prev });
        continue;
      }
      if (o.op !== "set") throw httpError(400, "Operación no válida");
      const p = cleanPlayer(o.data, prev);
      if (!isAdmin) {
        // Un jugador solo puede marcar quién juega hoy (para organizar el partido).
        const onlyToday = prev && p.name === prev.name && p.initialElo === prev.initialElo && p.sortIndex === prev.sortIndex;
        if (!onlyToday) throw httpError(403, "Solo el administrador puede modificar jugadores.");
      }
      const dup = Object.entries(next.players).some(([oid, q]) => oid !== id && q.name.toLowerCase() === p.name.toLowerCase());
      if (dup) throw httpError(409, "Ya hay un jugador con ese nombre.");
      next.players[id] = p;
      changes.push({ action: prev ? "player.update" : "player.create", target: id, before: prev || null, after: p });
      continue;
    }

    // Partidos
    const prev = next.matches[id];
    const policy = next.settings.matchPolicy || DEFAULT_SETTINGS.matchPolicy;
    if (o.op === "delete") {
      if (!prev) continue;
      if (!isAdmin && prev.createdBy !== actor.id) throw httpError(403, "Solo quien registró el partido o el administrador pueden borrarlo.");
      delete next.matches[id];
      changes.push({ action: "match.delete", target: id, before: prev });
      continue;
    }
    if (o.op === "confirm") {
      if (!prev) throw httpError(404, "Ese partido ya no existe.");
      if (prev.status !== "pending") continue;                              // ya confirmado: no se repite
      if (!isAdmin) {
        const rival = rivalTeamOf(prev, prev.createdByPlayer);
        if (!actor.playerId || !rival.includes(actor.playerId)) throw httpError(403, "Solo un jugador de la pareja rival o el administrador puede confirmar este resultado.");
      }
      next.matches[id] = { ...prev, status: "confirmed", confirmedBy: actor.id, confirmedAt: now };
      changes.push({ action: "match.confirm", target: id, before: prev, after: next.matches[id] });
      continue;
    }
    if (o.op !== "set") throw httpError(400, "Operación no válida");
    const core = cleanMatchCore(o.data);
    for (const k of ["a1", "a2", "b1", "b2"]) if (!next.players[core[k]]) throw httpError(400, "Uno de los jugadores no existe.");
    let rec;
    if (!prev) {
      if (!isAdmin && policy === "admin") throw httpError(403, "Solo el administrador puede registrar partidos.");
      const status = isAdmin || policy === "directo" ? "confirmed" : "pending";
      rec = { ...core, createdAt: now, status, createdBy: actor.id, createdByPlayer: actor.playerId || null, updatedBy: null, updatedAt: null,
              confirmedBy: status === "confirmed" ? actor.id : null, confirmedAt: status === "confirmed" ? now : null, season: null };
    } else {
      if (!isAdmin && prev.createdBy !== actor.id) throw httpError(403, "Solo quien registró el partido o el administrador pueden corregirlo.");
      rec = { ...prev, ...core, updatedBy: actor.id, updatedAt: now };
    }
    next.matches[id] = rec;
    changes.push({ action: prev ? "match.update" : "match.create", target: id, before: prev || null, after: rec });
  }

  if (Object.keys(next.players).length > MAX_PLAYERS || Object.keys(next.matches).length > MAX_MATCHES) throw httpError(413, "Demasiados datos");
  if (opId) next.recentOps = [[opId, now], ...(state.recentOps || [])].slice(0, MAX_RECENT_OPS);
  return { state: next, changes };
}

function rivalTeamOf(m, creatorPlayer) {
  if ([m.a1, m.a2].includes(creatorPlayer)) return [m.b1, m.b2];
  if ([m.b1, m.b2].includes(creatorPlayer)) return [m.a1, m.a2];
  return [m.a1, m.a2, m.b1, m.b2];        // lo registró alguien que no jugó: vale cualquiera de los cuatro
}

/** Estado que se envía al navegador (sin datos internos). */
export function publicState(state, usersDoc) {
  const directory = {};
  for (const u of Object.values(usersDoc.users)) directory[u.id] = { name: u.displayName, playerId: u.playerId || null };
  return { schema: state.schema, rev: state.rev, players: state.players, matches: state.matches, settings: state.settings, users: directory };
}
