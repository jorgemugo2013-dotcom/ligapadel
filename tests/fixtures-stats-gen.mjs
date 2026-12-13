// Datos de prueba deterministas + resultados de referencia calculados de forma independiente (fórmulas del Excel).
// No usa el código de la app a propósito: así sirve para comprobarlo. Lo ejecuta tests/ui-fase1.cjs.
// (Sustituye a fixtures-stats-gen.py: ya no hace falta Python.)
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

let seed = 7;                                           // generador pseudoaleatorio con semilla fija
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const sample = (arr, k) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, k); };
const pad = n => String(n).padStart(2, "0");
const iso = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const today = new Date(); today.setHours(12, 0, 0, 0);
const daysAgo = n => { const d = new Date(today); d.setDate(d.getDate() - n); return d; };

const P = ["Ana", "Luis", "Pablo", "Marta", "Carlos", "Lucía"].map((n, i) => ["p" + (i + 1), n]);
const players = P.map(([id, name], i) => ({ id, name, initialElo: id === "p4" ? 1050 : 1000, playsToday: true, sortIndex: i, createdAt: i }));
const RES = [[2, 0], [2, 1], [1, 2], [0, 2], [3, 0], [1, 1]];
const matches = [];
for (let i = 0; i < 48; i++) {
  const ids = sample(P.map(p => p[0]), 4), [sa, sb] = RES[Math.floor(rnd() * RES.length)];
  matches.push({ id: "m" + pad(i), date: iso(daysAgo(Math.floor(70 - i * 1.45))), createdAt: 1000 + i, a1: ids[0], a2: ids[1], b1: ids[2], b2: ids[3], setsA: sa, setsB: sb });
}

const K = 32, BONUS = 0.25;
const elo = Object.fromEntries(players.map(p => [p.id, p.initialElo]));
const hist = Object.fromEntries(players.map(p => [p.id, [p.initialElo]]));
const rows = [];
for (const m of matches.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt)) {
  const ea = (elo[m.a1] + elo[m.a2]) / 2, eb = (elo[m.b1] + elo[m.b2]) / 2;
  const prob = 1 / (1 + 10 ** ((eb - ea) / 400)), mult = 1 + BONUS * (Math.max(Math.abs(m.setsA - m.setsB), 1) - 1);
  const s = m.setsA > m.setsB ? 1 : m.setsA < m.setsB ? 0 : 0.5;
  const d = K * mult * (s - prob);
  rows.push([m, d, s]);
  for (const id of [m.a1, m.a2]) { elo[id] += d; hist[id].push(elo[id]); }
  for (const id of [m.b1, m.b2]) { elo[id] -= d; hist[id].push(elo[id]); }
}
const periodFrom = key => key === "7d" ? iso(daysAgo(6)) : key === "30d" ? iso(daysAgo(29)) : key === "mes" ? iso(new Date(today.getFullYear(), today.getMonth(), 1)) : null;
const r6 = v => Math.round(v * 1e6) / 1e6;
const ref = { elo: {}, max: {}, periods: {} };
for (const id in elo) { ref.elo[id] = r6(elo[id]); ref.max[id] = r6(Math.max(...hist[id])); }
for (const key of ["7d", "30d", "mes", "all"]) {
  const from = periodFrom(key), out = {};
  for (const [pid] of P) {
    const seq = []; let diff = 0;
    for (const [m, d, s] of rows) {
      if (from && m.date < from) continue;
      let delta, res;
      if (pid === m.a1 || pid === m.a2) { delta = d; res = s === 1 ? "V" : s === 0 ? "D" : "E"; }
      else if (pid === m.b1 || pid === m.b2) { delta = -d; res = s === 0 ? "V" : s === 1 ? "D" : "E"; }
      else continue;
      seq.push(res); diff += delta;
    }
    let bw = 0, bl = 0, cw = 0, cl = 0;
    for (const x of seq) { if (x === "V") { cw++; cl = 0; } else if (x === "D") { cl++; cw = 0; } else { cw = cl = 0; } bw = Math.max(bw, cw); bl = Math.max(bl, cl); }
    out[pid] = { played: seq.length, wins: seq.filter(x => x === "V").length, losses: seq.filter(x => x === "D").length, draws: seq.filter(x => x === "E").length, eloDiff: r6(diff), bestWin: bw, worstLoss: bl };
  }
  ref.periods[key] = out;
}
const file = fileURLToPath(new URL("./fixtures-stats.json", import.meta.url));
writeFileSync(file, JSON.stringify({ backup: { app: "padel-elo", version: 1, players, matches, settings: { k: 32, bonus: 0.25, balanced: true } }, ref }, null, 1));
console.log("partidos", matches.length, "elo", ref.elo);
