// «Servidor» de la liga dentro de la app: el mismo código que antes corría en Netlify (src/server),
// ahora se ejecuta en el móvil y guarda en el repositorio privado de datos de GitHub.
// La app lo llama igual que antes llamaba a /api/...: PadelBackend.request("POST", "/api/data", {...}).
import data from "../server/data.mjs";
import auth from "../server/auth.mjs";
import admin from "../server/admin.mjs";
import { githubStore } from "./github-store.mjs";

// Motor ELO y emparejamiento: la app los usa como PadelBackend.Elo (los mismos que prueban los tests).
export * as Elo from "../shared/elo.mjs";

const routes = [["/api/data", data], ["/api/auth/", auth], ["/api/admin/", admin]];
const DEVICE_LS = "padel-liga-dispositivo";

export function install(cfg) {
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) throw new Error("Falta la configuración del repositorio de datos.");
  globalThis.__PADEL_STORE__ = cfg.store || githubStore(cfg);
}

function getDevice() { try { return localStorage.getItem(DEVICE_LS) || ""; } catch { return ""; } }
function setDevice(v) { try { if (v) localStorage.setItem(DEVICE_LS, v); else localStorage.removeItem(DEVICE_LS); } catch {} }

// Las operaciones se hacen de una en una, como en un servidor con un solo hilo: así dos acciones
// del mismo móvil no compiten entre sí por el mismo archivo.
let chain = Promise.resolve();

export function request(method, path, body) {
  const run = async () => {
    const url = new URL(path, "https://liga.local");
    const route = routes.find(([p]) => url.pathname === p || (p.endsWith("/") && url.pathname.startsWith(p)));
    if (!route) return { status: 404, body: { error: "No encontrado" } };
    const h = { "x-requested-with": "padel-elo", "content-type": "application/json", "x-padel-ua": (globalThis.navigator && navigator.userAgent) || "" };
    const dev = getDevice(); if (dev) h["x-padel-device"] = dev;
    const req = new Request(url, { method, headers: h, body: body === undefined || method === "GET" ? undefined : JSON.stringify(body) });
    const res = await route[1](req, { ip: "app" });
    const nd = res.headers.get("x-padel-device");
    if (nd !== null) setDevice(nd);                 // "" = este dispositivo deja de estar identificado
    let j = null; try { j = await res.json(); } catch {}
    return { status: res.status, body: j };
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

export function forgetDevice() { setDevice(""); }

/** Cupo de peticiones a GitHub que le queda al token ({ remaining, reset }), si se conoce. */
export function rateInfo() {
  const s = globalThis.__PADEL_STORE__;
  return s && typeof s.rate === "function" ? s.rate() : { remaining: null, reset: null };
}
