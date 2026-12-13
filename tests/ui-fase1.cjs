// Fase 1: estadísticas comparadas con un cálculo de referencia independiente (tests/fixtures-stats-gen.mjs)
// y ELO comparado con el motor de la versión original (opcional, ORIG=ruta/al/app.html antiguo).
// Requiere: build local con SIN_CIFRAR=1 y `npm run dev` recién arrancado (datos vacíos). Ver CLAUDE.md.
const { chromium } = require("playwright");
const fs = require("fs"), vm = require("vm"), path = require("path"), os = require("os");
const BASE = process.env.BASE || "http://localhost:8888/sin-cifrar.html";
const SHOTS = process.env.SHOTS || os.tmpdir();
const ORIG = process.env.ORIG;   // app.html de la versión anterior (opcional)
// las fechas de los partidos se generan respecto a hoy, así que la referencia se recalcula en cada ejecución
require("child_process").execFileSync(process.execPath, [path.join(__dirname, "fixtures-stats-gen.mjs")]);
const { backup, ref } = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures-stats.json"), "utf8"));
const ok = (c, m) => { if (!c) throw new Error("FALLO: " + m); console.log("✓", m); };
const close = (a, b) => Math.abs(a - b) < 1e-6;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", e => errs.push(e.message));
  await pg.goto(BASE); await pg.waitForSelector(".authcard");
  await pg.fill('[name=name]', "Admin"); await pg.click('button[type=submit]'); await pg.waitForSelector("nav.tabs button");
  const imp = await pg.evaluate(async (bk) => { const r = await API.req("POST", "/api/data", { opId: "importfase1" + Date.now(), ops: [{ op: "import", path: "backup", data: bk }] }); applyServer(r); return Object.keys(r.matches).length; }, backup);
  ok(imp === backup.matches.length, "copia antigua (v1) importada: " + imp + " partidos");
  // ELO igual que la referencia
  const elo = await pg.evaluate(() => Object.fromEntries(Object.entries(compute().stats).map(([k, v]) => [k, v.elo])));
  ok(Object.keys(ref.elo).every(k => close(elo[k], ref.elo[k])), "ELO = cálculo de referencia (fórmulas del Excel)");
  // ELO igual que el motor original
  if (ORIG) {
    const src = fs.readFileSync(ORIG, "utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
    const grab = (name) => { const i = src.indexOf(name); let j = src.indexOf("\n}\n", i); if (src.slice(i, i + 6) === "const ") j = src.indexOf(";\n", i); return src.slice(i, j + 2); };
    const code = ["const expected", "const multiplier", "const scoreA", "function sortedPlayers()", "function compute()"].map(grab).join("\n");
    const S = { players: Object.fromEntries(backup.players.map(p => [p.id, p])), matches: Object.fromEntries(backup.matches.map(m => [m.id, m])), settings: backup.settings };
    const out = vm.runInNewContext(code + "\ncompute()", { S, Math, Object });
    ok(Object.keys(ref.elo).every(k => close(out.stats[k].elo, elo[k])), "ELO = motor de la versión anterior");
  }
  // estadísticas por periodo
  for (const per of ["7d", "30d", "mes", "all"]) {
    const got = await pg.evaluate((per) => { const C = compute(); return Object.fromEntries(C.players.map(p => { const s = playerStats(C, p.id, per); return [p.id, { played: s.played, wins: s.wins, losses: s.losses, draws: s.draws, eloDiff: s.eloDiff, bestWin: s.bestWin, worstLoss: s.worstLoss, max: s.maxElo }]; })); }, per);
    for (const [pid, r] of Object.entries(ref.periods[per])) {
      const g = got[pid];
      ok(g.played === r.played && g.wins === r.wins && g.losses === r.losses && g.draws === r.draws && g.bestWin === r.bestWin && g.worstLoss === r.worstLoss && close(g.eloDiff, r.eloDiff) && close(g.max, ref.max[pid]),
        `${per} · ${pid}: ${g.played} PJ, ${g.wins}V ${g.losses}D ${g.draws}E, racha ${g.bestWin}/${g.worstLoss}, ΔELO ${g.eloDiff.toFixed(2)}`);
    }
  }
  // pantallas
  await pg.click('nav >> text=Estadísticas'); await pg.waitForSelector('.lb');
  ok(await pg.locator('.lb').count() === 8, "8 clasificaciones en Estadísticas");
  await pg.screenshot({ path: path.join(SHOTS, "f1-estadisticas.png"), fullPage: true });
  await pg.selectOption('[data-input=statPeriod]', "30d"); await pg.waitForTimeout(200);
  const lead = await pg.textContent('.lb >> nth=0');
  const exp30 = Object.entries(ref.periods["30d"]).sort((a, b) => b[1].wins - a[1].wins)[0];
  ok(lead.includes(backup.players.find(p => p.id === exp30[0]).name), "líder en victorias (30 días) correcto");
  await pg.click('.lb .row.tap >> nth=0'); await pg.waitForSelector('.sheet .hero'); await pg.waitForTimeout(400);
  ok(await pg.locator('.sheet .res').count() === 5, "ficha: últimos 5 resultados");
  ok(await pg.locator('.sheet .chart svg').count() === 1, "ficha: gráfica del periodo");
  const txt = await pg.textContent('.sheet');
  ok(txt.includes("Mejor compañero") && txt.includes("Rival favorito") && txt.includes("Rival más duro") && txt.includes("Máximo"), "ficha: compañero, rivales y ELO máximo");
  await pg.screenshot({ path: path.join(SHOTS, "f1-ficha.png"), fullPage: false });
  await pg.click('[data-act=close]');
  await pg.setViewportSize({ width: 1440, height: 900 }); await pg.waitForTimeout(500);
  await pg.screenshot({ path: path.join(SHOTS, "f1-escritorio.png") });
  ok(errs.length === 0, "sin errores de JavaScript " + JSON.stringify(errs));
  await b.close();
})().catch(e => { console.error(e.message); process.exit(1); });
