// Frases de los bocadillos de la grada. Se guardan en el repositorio privado de datos, no en el código público.
import { readJSON, mutate } from "./kv.mjs";
import { httpError } from "./util.mjs";

export const FRASES_KEY = "frases";
const MAX = 400, MAX_LEN = 80;

export function cleanFrases(list) {
  if (!Array.isArray(list)) throw httpError(400, "Lista de frases no válida.");
  const out = [], seen = new Set();
  for (const f of list) {
    const s = String(f ?? "").trim().replace(/\s+/g, " ");
    if (!s) continue;
    if (s.length > MAX_LEN) throw httpError(400, `Cada frase puede tener como mucho ${MAX_LEN} caracteres.`);
    if (!seen.has(s)) { seen.add(s); out.push(s); }
  }
  if (out.length > MAX) throw httpError(400, `Como mucho ${MAX} frases.`);
  return out;
}

/** null = todavía no se han configurado (la app usa las frases genéricas). */
export async function loadFrases(store) {
  const { data } = await readJSON(store, FRASES_KEY);
  return data && Array.isArray(data.frases) ? data.frases : null;
}

export async function saveFrases(store, list) {
  const frases = cleanFrases(list);
  await mutate(store, FRASES_KEY, () => ({ value: { frases }, result: frases }), { init: { frases: [] } });
  return frases;
}
