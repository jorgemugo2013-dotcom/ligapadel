// Carga del estado de la liga con migración automática y no destructiva desde la versión anterior.
import { readJSON, mutate } from "./kv.mjs";
import { migrate, emptyState } from "./state.mjs";

export const STATE_KEY = "estado-v2";
export const LEGACY_KEY = "estado";

async function seed() { return emptyState(); }

/** Primer arranque de la versión 2: copia el estado v1 a "copias/…" (sin borrarlo) y crea "estado-v2". */
async function initial(store) {
  const { data: legacy } = await readJSON(store, LEGACY_KEY);
  if (legacy) {
    const backupKey = "copias/estado-v1-" + new Date().toISOString().replace(/[:.]/g, "-");
    await store.setJSON(backupKey, legacy);
    const s = migrate(legacy);
    s.legacyBackupKey = backupKey;
    return s;
  }
  return migrate(await seed());
}

export async function loadLeague(store) {
  const { data } = await readJSON(store, STATE_KEY);
  if (data) return migrate(data);
  return mutate(store, STATE_KEY, async (cur, { isNew }) => (isNew ? { value: cur, result: cur } : { result: migrate(cur) }), { init: () => initial(store) });
}

export const mutateLeague = (store, fn) => mutate(store, STATE_KEY, (cur) => fn(migrate(cur)), { init: () => initial(store) });
