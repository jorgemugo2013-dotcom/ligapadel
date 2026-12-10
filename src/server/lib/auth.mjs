// Identificación por dispositivo: cada móvil guarda un identificador secreto propio y queda asociado a un usuario.
// Sin contraseñas (web privada para amigos, detrás de la contraseña del grupo).
import { readJSON, mutate } from "./kv.mjs";
import { httpError, sha256, newId, randomBytes, base64url } from "./util.mjs";

export const USERS_KEY = "usuarios";
// El identificador secreto del dispositivo lo guarda la app en el propio móvil y lo envía en esta cabecera.
// Aquí solo se guarda su SHA-256: quien lea los datos no puede hacerse pasar por nadie.
export const DEVICE_HEADER = "x-padel-device";
const SEEN_EVERY_MS = 12 * 60 * 60e3;         // «última vez» se actualiza como mucho cada 12 h (cada cambio es un commit)
const ROLES = ["admin", "jugador"];

export const emptyUsers = () => ({ schema: 2, users: {}, devices: {} });

/* ---------- Validación ---------- */
export function cleanName(n) {
  const s = String(n || "").trim().replace(/\s+/g, " ");
  if (s.length < 2 || s.length > 30) throw httpError(400, "El nombre debe tener entre 2 y 30 caracteres.");
  if (/[<>]/.test(s)) throw httpError(400, "El nombre no puede llevar los símbolos < ni >.");
  return s;
}
export const nameKey = (s) => String(s).trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
export function cleanRole(r) { if (!ROLES.includes(r)) throw httpError(400, "Rol no válido."); return r; }

/* ---------- Usuarios ---------- */
export async function loadUsers(store) {
  const d = (await readJSON(store, USERS_KEY)).data;
  return d && d.schema === 2 ? d : emptyUsers();
}
export const mutateUsers = (store, fn) => mutate(store, USERS_KEY, (cur) => fn(cur && cur.schema === 2 ? cur : emptyUsers()), { init: emptyUsers });

export const findUserByName = (doc, name) => Object.values(doc.users).find(u => nameKey(u.displayName) === nameKey(name)) || null;
export const activeAdmins = (doc) => Object.values(doc.users).filter(u => u.role === "admin" && u.active !== false);
export const shortId = (hash) => hash.slice(0, 12);

export function publicUser(u, doc) {
  if (!u) return null;
  const devices = doc ? Object.entries(doc.devices).filter(([, d]) => d.userId === u.id && d.status === "active")
    .map(([h, d]) => ({ id: shortId(h), createdAt: d.createdAt, lastSeenAt: d.lastSeenAt || d.createdAt, ua: d.ua || "" })) : undefined;
  return { id: u.id, displayName: u.displayName, role: u.role, playerId: u.playerId || null, active: u.active !== false,
           createdAt: u.createdAt, lastSeenAt: u.lastSeenAt || null, ...(devices ? { devices } : {}) };
}

/* ---------- Identificador del dispositivo ---------- */
export const deviceHeader = (token) => ({ [DEVICE_HEADER]: token || "" });       // "" = olvidar el dispositivo
export const newDeviceToken = () => base64url(randomBytes(32));
export function deviceHash(req) {
  const t = req.headers.get(DEVICE_HEADER);
  return t && t.length <= 200 ? { token: t, hash: sha256(t) } : null;
}
export const uaShort = (req) => {
  const ua = req.headers.get("x-padel-ua") || req.headers.get("user-agent") || "";
  const dev = /PadelLigaAndroid/.test(ua) ? "App Android" : /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Dispositivo";
  const br = /CriOS|Chrome/.test(ua) ? "Chrome" : /FxiOS|Firefox/.test(ua) ? "Firefox" : /Safari/.test(ua) ? "Safari" : "";
  return (dev + (br ? " · " + br : "")).slice(0, 40);
};

/** Usuario del dispositivo o error 401. Los usuarios desactivados pierden el acceso al momento. */
export async function requireUser(store, req, { role } = {}) {
  const dh = deviceHash(req);
  const users = await loadUsers(store);
  const dev = dh && users.devices[dh.hash];
  if (!dev || dev.status !== "active") throw httpError(401, "Este dispositivo todavía no está identificado.");
  const user = users.users[dev.userId];
  if (!user || user.active === false) throw httpError(401, "Tu acceso está desactivado. Habla con el administrador.");
  if (role === "admin" && user.role !== "admin") throw httpError(403, "Solo el administrador puede hacer esto.");
  if (!dev.lastSeenAt || Date.now() - dev.lastSeenAt > SEEN_EVERY_MS) {
    await mutateUsers(store, (doc) => {
      const d = doc.devices[dh.hash]; if (!d) return { result: null };
      d.lastSeenAt = Date.now(); if (doc.users[d.userId]) doc.users[d.userId].lastSeenAt = Date.now();
      return { value: doc };
    }).catch(() => {});
  }
  return { user, users, deviceHash: dh.hash };
}

/* ---------- Límite de altas por IP (evita que alguien llene la lista de usuarios) ---------- */
const WINDOW_MS = 15 * 60e3, MAX_HITS = 20;
export async function rateLimit(store, scope, ip) {
  const key = "intentos/" + sha256(scope + "|" + ip);
  await mutate(store, key, (d) => {
    const now = Date.now();
    const cur = d && now - d.first < WINDOW_MS ? d : { hits: 0, first: now };
    if (cur.hits >= MAX_HITS) throw httpError(429, "Demasiados intentos seguidos. Espera unos minutos.");
    return { value: { hits: cur.hits + 1, first: cur.first } };
  });
}

export { newId };
