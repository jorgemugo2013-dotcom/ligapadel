// Motor ELO y emparejamiento de la liga (igual que el Excel original).
// Código puro, sin acceso a la pantalla ni a la red: lo usa la app (PadelBackend.Elo) y lo prueban los tests con node --test.

/** Probabilidad de que gane quien tiene `own` de ELO contra `rival`. */
export const expected = (own, rival) => 1 / (1 + Math.pow(10, (rival - own) / 400));

/** Multiplicador por diferencia de sets: 1 set (o empate) = ×1; cada set más suma `bonus`. */
export const multiplier = (sa, sb, bonus) => 1 + bonus * (Math.max(Math.abs(sa - sb), 1) - 1);

/** Resultado de la pareja A: 1 gana, 0 pierde, 0,5 empate. */
export const scoreA = (sa, sb) => sa > sb ? 1 : sa < sb ? 0 : 0.5;

/** Cambio de ELO de cada jugador de la pareja A (la pareja B cambia lo contrario). */
export function matchDelta(eloA, eloB, setsA, setsB, { k, bonus }) {
  const prob = expected(eloA, eloB), mult = multiplier(setsA, setsB, bonus);
  return { prob, mult, dA: k * mult * (scoreA(setsA, setsB) - prob) };
}

/** Orden de la lista de jugadores: sortIndex, luego fecha de alta, luego nombre. */
export const sortPlayers = (players) =>
  players.slice().sort((a, b) => a.sortIndex - b.sortIndex || a.createdAt - b.createdAt || a.name.localeCompare(b.name));

/** Orden en que se aplican los partidos: por fecha y, el mismo día, por orden de registro. */
const byDate = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt;

/**
 * Recalcula el ranking desde el principio.
 * players: lista ya ordenada (sortPlayers) con { id, name, initialElo, ... }
 * matches: lista de partidos { id, date, createdAt, a1, a2, b1, b2, setsA, setsB, status }
 * settings: { k, bonus }
 * Los partidos pendientes no cuentan. Se ignoran los que tienen jugadores repetidos o que ya no existen.
 */
export function computeElo({ players, matches, settings }) {
  const { k, bonus } = settings;
  const stats = {};
  players.forEach((p, i) => stats[p.id] = { elo: p.initialElo, initial: p.initialElo, played: 0, wins: 0, losses: 0, draws: 0, history: [{ n: 0, elo: p.initialElo }], list: i });
  const ms = matches.filter(m => m.status !== "pending").sort(byDate);
  const results = [], byId = {};
  let n = 0;
  for (const m of ms) {
    const ids = [m.a1, m.a2, m.b1, m.b2];
    if (new Set(ids).size !== 4 || !ids.every(id => stats[id])) continue;
    n++;
    const pre = {}; ids.forEach(id => pre[id] = stats[id].elo);
    const eA = (pre[m.a1] + pre[m.a2]) / 2, eB = (pre[m.b1] + pre[m.b2]) / 2;
    const { prob, mult, dA } = matchDelta(eA, eB, m.setsA, m.setsB, { k, bonus });
    const sA = scoreA(m.setsA, m.setsB);
    const outcome = sA === 1 ? "A" : sA === 0 ? "B" : "E";
    const r = { m, n, pre, eA, eB, prob, mult, dA, outcome };
    results.push(r); byId[m.id] = r;
    const apply = (id, d, isA) => {
      const s = stats[id]; s.elo += d; s.played++;
      if (outcome === "E") s.draws++; else if ((outcome === "A") === isA) s.wins++; else s.losses++;
      s.history.push({ n, elo: s.elo });
    };
    apply(m.a1, dA, true); apply(m.a2, dA, true); apply(m.b1, -dA, false); apply(m.b2, -dA, false);
  }
  const ranked = players.slice().sort((a, b) => (stats[b.id].elo - stats[a.id].elo) || (stats[a.id].list - stats[b.id].list));
  const pending = matches.filter(m => m.status === "pending").sort((a, b) => -byDate(a, b));
  return { stats, results, byId, ranked, pending };
}

/**
 * Propone el próximo partido entre los jugadores que juegan hoy (playsToday).
 * Juegan los 4 que menos partidos llevan hoy; si empatan, los que más tiempo llevan sin jugar; si no, el orden de la lista.
 * Cuentan también los partidos de hoy que están pendientes de confirmar (ya se han jugado).
 * balanced: el 1.º y el 4.º por ELO contra el 2.º y el 3.º (la combinación más igualada posible);
 * si no, por orden de la lista (1.º + 2.º contra 3.º + 4.º).
 */
export function pairing({ players, stats, results, pending = [], balanced, today }) {
  const todayCount = {}, last = {};
  const seen = (m, order) => {
    for (const id of [m.a1, m.a2, m.b1, m.b2]) {
      last[id] = order;
      if (m.date === today) todayCount[id] = (todayCount[id] || 0) + 1;
    }
  };
  for (const r of results) seen(r.m, r.n);
  // los pendientes van después de todos los confirmados, en el orden en que se registraron
  pending.slice().sort((a, b) => a.createdAt - b.createdAt).forEach((m, i) => seen(m, results.length + i + 1));
  const listIdx = {}; players.forEach((p, i) => listIdx[p.id] = i);
  const avail = players.filter(p => p.playsToday);
  if (avail.length < 4) return { todayCount, sugg: null };
  const prio = avail.slice().sort((a, b) => ((todayCount[a.id] || 0) - (todayCount[b.id] || 0)) || ((last[a.id] || 0) - (last[b.id] || 0)) || (listIdx[a.id] - listIdx[b.id]));
  const playing = prio.slice(0, 4);
  const pset = new Set(playing.map(p => p.id));
  const resting = avail.filter(p => !pset.has(p.id));
  const elo = p => stats[p.id].elo;
  let A, B;
  if (balanced) {
    const s = playing.slice().sort((a, b) => (elo(b) - elo(a)) || (listIdx[a.id] - listIdx[b.id]));
    A = [s[0], s[3]]; B = [s[1], s[2]];
  } else {
    const s = playing.slice().sort((a, b) => listIdx[a.id] - listIdx[b.id]);
    A = [s[0], s[1]]; B = [s[2], s[3]];
  }
  const eA = (elo(A[0]) + elo(A[1])) / 2, eB = (elo(B[0]) + elo(B[1])) / 2;
  return { todayCount, sugg: { A, B, resting, eA, eB, prob: expected(eA, eB), playing: pset } };
}
