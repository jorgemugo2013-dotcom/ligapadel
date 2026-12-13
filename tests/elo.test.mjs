// Pruebas del motor ELO y del emparejamiento (src/shared/elo.mjs). Ejecutar con:  npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { expected, multiplier, scoreA, matchDelta, computeElo, pairing, sortPlayers } from "../src/shared/elo.mjs";

const S = { k: 32, bonus: 0.25 };
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg || ""} esperado ${b}, obtenido ${a}`);

// Jugadores p1..pN con ELO inicial (por defecto 1000) y en orden de lista
const mkPlayers = (elos) => elos.map((e, i) => ({ id: "p" + (i + 1), name: "J" + (i + 1), initialElo: e, playsToday: true, sortIndex: i, createdAt: i }));
let seq = 0;
const mkMatch = (a1, a2, b1, b2, setsA, setsB, extra = {}) =>
  ({ id: "m" + (++seq), date: "2026-12-01", createdAt: seq, a1, a2, b1, b2, setsA, setsB, status: "confirmed", ...extra });
const run = (players, matches, settings = S) => computeElo({ players, matches, settings });

/* ---------- Fórmulas ---------- */

test("probabilidad: igualados 50 %, 400 puntos de ventaja ≈ 91 %, y suman 1", () => {
  near(expected(1000, 1000), 0.5);
  near(expected(1400, 1000), 10 / 11);
  near(expected(1100, 1000) + expected(1000, 1100), 1);
});

test("multiplicador por sets: 1 set o empate = ×1; cada set más suma el bonus", () => {
  near(multiplier(2, 1, 0.25), 1);
  near(multiplier(1, 1, 0.25), 1, "empate");
  near(multiplier(2, 0, 0.25), 1.25);
  near(multiplier(3, 0, 0.25), 1.5);
  near(multiplier(0, 3, 0.25), 1.5, "da igual quién gane");
  near(multiplier(6, 0, 0), 1, "bonus 0 = se ignoran los sets");
});

test("resultado: gana 1, pierde 0, empate 0,5", () => {
  assert.equal(scoreA(2, 0), 1); assert.equal(scoreA(0, 2), 0); assert.equal(scoreA(1, 1), 0.5);
});

/* ---------- Diferencia de sets (parejas igualadas, K = 32, bonus = 0,25) ---------- */

test("igualados: 2-1 = ±16, 2-0 = ±20, 3-0 = ±24", () => {
  near(matchDelta(1000, 1000, 2, 1, S).dA, 16);
  near(matchDelta(1000, 1000, 2, 0, S).dA, 20);
  near(matchDelta(1000, 1000, 3, 0, S).dA, 24);
  near(matchDelta(1000, 1000, 0, 2, S).dA, -20, "si gana B, A pierde lo mismo");
});

test("con bonus 0 los sets no importan: 6-0 = 2-1 = ±16", () => {
  near(matchDelta(1000, 1000, 6, 0, { k: 32, bonus: 0 }).dA, 16);
});

test("ganar a una pareja más fuerte da más puntos que ganar a una más débil", () => {
  const vsFuerte = matchDelta(1000, 1100, 2, 1, S).dA, vsDebil = matchDelta(1100, 1000, 2, 1, S).dA;
  near(vsFuerte, 32 * (1 - expected(1000, 1100)));
  near(vsDebil, 32 * (1 - expected(1100, 1000)));
  assert.ok(vsFuerte > vsDebil);
});

test("empate: igualados no se mueve nada; si empata el favorito, pierde puntos", () => {
  near(matchDelta(1000, 1000, 1, 1, S).dA, 0);
  assert.ok(matchDelta(1100, 1000, 1, 1, S).dA < 0);
});

/* ---------- Ranking completo ---------- */

test("un partido: los dos de la pareja ganadora suben lo mismo y los rivales bajan lo mismo", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000]);
  const C = run(P, [mkMatch("p1", "p2", "p3", "p4", 2, 0)]);
  near(C.stats.p1.elo, 1020); near(C.stats.p2.elo, 1020); near(C.stats.p3.elo, 980); near(C.stats.p4.elo, 980);
  assert.equal(C.stats.p1.wins, 1); assert.equal(C.stats.p3.losses, 1);
  assert.deepEqual(C.ranked.map(p => p.id), ["p1", "p2", "p3", "p4"]);
});

test("suma cero: el total de ELO de la liga no cambia nunca", () => {
  const P = mkPlayers([1000, 1050, 980, 1200, 1010, 900]);
  const ids = P.map(p => p.id);
  let rnd = 7; const r = () => (rnd = (rnd * 16807) % 2147483647) / 2147483647;
  const ms = [];
  for (let i = 0; i < 60; i++) {
    const pick = ids.slice().sort(() => r() - 0.5).slice(0, 4);
    ms.push(mkMatch(...pick, Math.floor(r() * 4), Math.floor(r() * 4) + (i % 2)));
  }
  const C = run(P, ms);
  near(P.reduce((s, p) => s + C.stats[p.id].elo, 0), P.reduce((s, p) => s + p.initialElo, 0), "suma");
});

test("ELO inicial distinto: la pareja vale la media y el favorito gana menos", () => {
  const P = mkPlayers([1200, 1000, 1000, 1000]);         // pareja A = (1200 + 1000) / 2 = 1100
  const C = run(P, [mkMatch("p1", "p2", "p3", "p4", 2, 1)]);
  const d = 32 * (1 - expected(1100, 1000));
  near(C.results[0].eA, 1100); near(C.stats.p1.elo, 1200 + d); near(C.stats.p2.elo, 1000 + d);
  assert.ok(d < 16, "menos que entre igualados");
});

test("los partidos pendientes no cuentan; al confirmarlos, sí", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000]);
  const m = mkMatch("p1", "p2", "p3", "p4", 2, 0, { status: "pending" });
  let C = run(P, [m]);
  assert.equal(C.results.length, 0); near(C.stats.p1.elo, 1000); assert.equal(C.pending.length, 1);
  C = run(P, [{ ...m, status: "confirmed" }]);
  assert.equal(C.results.length, 1); near(C.stats.p1.elo, 1020); assert.equal(C.pending.length, 0);
});

test("orden: por fecha y, el mismo día, por orden de registro; un partido con fecha antigua lo recalcula todo", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000]);
  const nuevo = mkMatch("p1", "p2", "p3", "p4", 2, 0, { date: "2026-12-05", createdAt: 1 });
  const viejo = mkMatch("p1", "p3", "p2", "p4", 0, 2, { date: "2026-12-01", createdAt: 99 });
  const C1 = run(P, [nuevo, viejo]), C2 = run(P, [viejo, nuevo]);
  assert.equal(C1.results[0].m.id, viejo.id, "primero el de fecha más antigua aunque se registrara después");
  near(C1.stats.p1.elo, C2.stats.p1.elo, "el orden de entrada no importa");
  // mismo día: manda createdAt
  const a = mkMatch("p1", "p2", "p3", "p4", 2, 0, { createdAt: 5 }), b = mkMatch("p1", "p3", "p2", "p4", 2, 0, { createdAt: 3 });
  assert.equal(run(P, [a, b]).results[0].m.id, b.id);
});

test("se ignoran partidos con un jugador repetido o que ya no existe", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000]);
  const C = run(P, [mkMatch("p1", "p1", "p3", "p4", 2, 0), mkMatch("p1", "p2", "p3", "borrado", 2, 0)]);
  assert.equal(C.results.length, 0); near(C.stats.p1.elo, 1000);
});

test("historial para la gráfica: un punto por partido jugado, empezando por el ELO inicial", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000, 1000]);
  const C = run(P, [mkMatch("p1", "p2", "p3", "p4", 2, 0), mkMatch("p1", "p5", "p2", "p3", 2, 1)]);
  assert.deepEqual(C.stats.p1.history.map(h => h.n), [0, 1, 2]);
  assert.deepEqual(C.stats.p4.history.map(h => h.n), [0, 1], "p4 solo jugó el primero");
  near(C.stats.p1.history[0].elo, 1000); near(C.stats.p1.history[1].elo, 1020);
});

test("orden de la lista: sortIndex, luego alta, luego nombre", () => {
  const ps = [{ id: "x", name: "B", sortIndex: 1, createdAt: 0 }, { id: "y", name: "A", sortIndex: 0, createdAt: 5 }, { id: "z", name: "C", sortIndex: 0, createdAt: 1 }];
  assert.deepEqual(sortPlayers(ps).map(p => p.id), ["z", "y", "x"]);
});

/* ---------- Emparejar ---------- */

const TODAY = "2026-12-13";
const pair = (players, matches = [], balanced = true) => {
  const C = run(players, matches);
  return pairing({ players, stats: C.stats, results: C.results, pending: C.pending, balanced, today: TODAY });
};
const ids = (team) => team.map(p => p.id).sort();

test("con menos de 4 jugadores disponibles no hay propuesta", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000]); P[3].playsToday = false;
  assert.equal(pair(P).sugg, null);
});

test("equilibrado con 4: el 1.º y el 4.º por ELO contra el 2.º y el 3.º", () => {
  const P = mkPlayers([1000, 1300, 1100, 1200]);           // por ELO: p2, p4, p3, p1
  const { sugg } = pair(P);
  assert.deepEqual(ids(sugg.A), ["p1", "p2"]); assert.deepEqual(ids(sugg.B), ["p3", "p4"]);
  near(sugg.eA, 1150); near(sugg.eB, 1150); near(sugg.prob, 0.5);
  assert.equal(sugg.resting.length, 0);
});

test("equilibrado: a igualdad de ELO desempata el orden de la lista", () => {
  const { sugg } = pair(mkPlayers([1000, 1000, 1000, 1000]));
  assert.deepEqual(ids(sugg.A), ["p1", "p4"]); assert.deepEqual(ids(sugg.B), ["p2", "p3"]);
});

test("sin equilibrar: parejas por orden de la lista (1.º + 2.º contra 3.º + 4.º)", () => {
  const { sugg } = pair(mkPlayers([1000, 1300, 1100, 1200]), [], false);
  assert.deepEqual(ids(sugg.A), ["p1", "p2"]); assert.deepEqual(ids(sugg.B), ["p3", "p4"]);
});

test("con 5: descansa quien más partidos lleva hoy", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000, 1000]);
  const { sugg, todayCount } = pair(P, [mkMatch("p1", "p2", "p3", "p4", 2, 0, { date: TODAY })]);
  assert.equal(todayCount.p1, 1); assert.equal(todayCount.p5, undefined);
  assert.ok(sugg.playing.has("p5"), "p5 no ha jugado hoy: juega");
  assert.equal(sugg.resting.length, 1);
});

test("con 5 y empate en partidos de hoy: descansa quien jugó más recientemente", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000, 1000]);
  const ms = [mkMatch("p1", "p2", "p3", "p5", 2, 0, { date: "2026-12-01" }), mkMatch("p1", "p2", "p3", "p4", 2, 0, { date: "2026-12-02" })];
  const { sugg } = pair(P, ms);
  // nadie ha jugado hoy; p5 jugó por última vez en el partido 1 y los demás en el 2 → entre p1..p4 descansa el último de la lista
  assert.ok(sugg.playing.has("p5"));
  assert.deepEqual(sugg.resting.map(p => p.id), ["p4"]);
});

test("con 6: descansan 2 y van rotando partido a partido", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000, 1000, 1000]);
  const ms = [];
  const veces = {}; P.forEach(p => veces[p.id] = 0);
  for (let i = 0; i < 3; i++) {
    const { sugg } = pair(P, ms);
    assert.equal(sugg.resting.length, 2);
    sugg.playing.forEach(id => veces[id]++);
    ms.push(mkMatch(...[...sugg.A, ...sugg.B].map(p => p.id), 2, 1, { date: TODAY }));
  }
  assert.deepEqual(Object.values(veces), [2, 2, 2, 2, 2, 2], "tras 3 partidos todos han jugado 2");
});

test("un partido de hoy pendiente de confirmar también cuenta para la rotación", () => {
  const P = mkPlayers([1000, 1000, 1000, 1000, 1000, 1000]);
  const { sugg, todayCount } = pair(P, [mkMatch("p1", "p2", "p3", "p4", 2, 0, { date: TODAY, status: "pending" })]);
  assert.equal(todayCount.p1, 1);
  assert.ok(sugg.playing.has("p5") && sugg.playing.has("p6"), "juegan los que aún no han jugado hoy");
});

test("el emparejamiento equilibrado es siempre el más igualado de los 3 posibles", () => {
  let rnd = 11; const r = () => (rnd = (rnd * 16807) % 2147483647) / 2147483647;
  for (let t = 0; t < 200; t++) {
    const P = mkPlayers([0, 0, 0, 0].map(() => 800 + Math.round(r() * 600)));
    const { sugg } = pair(P);
    const e = Object.fromEntries(P.map(p => [p.id, p.initialElo]));
    const diff = (a, b) => Math.abs(e[a[0]] + e[a[1]] - e[b[0]] - e[b[1]]);
    const best = Math.min(diff(["p1", "p2"], ["p3", "p4"]), diff(["p1", "p3"], ["p2", "p4"]), diff(["p1", "p4"], ["p2", "p3"]));
    assert.equal(diff(sugg.A.map(p => p.id), sugg.B.map(p => p.id)), best, JSON.stringify(e));
  }
});
