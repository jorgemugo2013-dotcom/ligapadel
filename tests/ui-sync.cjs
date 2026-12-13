// Prueba de extremo a extremo con dos móviles (iPhone y Android) contra el GitHub simulado.
// Requiere: build local (ver tools/dev-server.mjs) y `npm run dev` en marcha.
const { chromium } = require("playwright");
const path = require("path"), os = require("os");
const BASE = process.env.BASE || "http://localhost:8888/";
const PW = process.env.PW || "prueba-local-1234";
const SHOTS = process.env.SHOTS || os.tmpdir();
const ok = (c, m) => { if (!c) throw new Error("FALLO: " + m); console.log("✓", m); };
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36 PadelLigaAndroid/1";

(async () => {
  const b = await chromium.launch();
  const errs = [];
  const mk = async (ua) => {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, userAgent: ua });
    const p = await c.newPage();
    p.on("pageerror", e => errs.push(e.message));
    p.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
    return p;
  };
  const enter = async (pg) => { await pg.goto(BASE); await pg.waitForSelector("#pw"); await pg.fill("#pw", PW); await pg.click("#go"); };

  // iPhone: contraseña del grupo
  const ip = await mk(IPHONE);
  await ip.goto(BASE); await ip.waitForSelector("#pw");
  await ip.screenshot({ path: SHOTS + "/s-contrasena.png" });
  await ip.fill("#pw", "incorrecta"); await ip.click("#go");
  await ip.waitForFunction(() => document.getElementById("err").textContent.includes("incorrecta"));
  ok(true, "contraseña incorrecta: no abre");
  await ip.fill("#pw", PW); await ip.click("#go");
  await ip.waitForSelector(".authcard", { timeout: 20000 });
  ok((await ip.textContent(".authcard")).includes("Eres la primera persona"), "app descifrada; pantalla de bienvenida (sin administrador)");
  const ls = await ip.evaluate(() => JSON.stringify(Object.assign({}, localStorage)));
  ok(!ls.includes("padel-elo-key") && !ls.includes("Bearer"), "la clave del grupo no queda legible en localStorage");
  await ip.fill("[name=name]", "Jorge"); await ip.click("button[type=submit]");
  await ip.waitForSelector("nav.tabs button", { timeout: 15000 });
  ok(true, "Jorge entra (iPhone)");
  await ip.click('nav >> text=Más'); await ip.click('text=Jugadores'); await ip.waitForSelector('.row .name');
  for (const n of ["Ana", "Luis", "Pablo"]) {
    await ip.click('[data-act=newPlayer]'); await ip.fill('[data-input=pname]', n); await ip.click('#psave'); await ip.waitForTimeout(400);
  }
  await ip.waitForFunction(() => document.querySelectorAll('.row .name').length === 4, null, { timeout: 15000 });
  ok(true, "4 jugadores creados");

  // Recordar contraseña: al recargar entra directo
  await ip.reload(); await ip.waitForSelector("nav.tabs button", { timeout: 20000 });
  ok(await ip.locator("#pw").count() === 0, "al volver, no pide la contraseña (clave no exportable guardada)");

  // Android: entra Luis
  const an = await mk(ANDROID);
  await enter(an); await an.waitForSelector(".authcard", { timeout: 20000 });
  await an.fill("[name=name]", "luis"); await an.click("button[type=submit]");
  await an.waitForSelector("nav.tabs button", { timeout: 15000 });
  await an.waitForFunction(() => S.me && S.players[S.me.playerId], null, { timeout: 15000 });
  ok(await an.evaluate(() => S.players[S.me.playerId].name === "Luis"), "Luis entra en Android vinculado a su ficha");

  // Jorge registra un partido en el iPhone → aparece en Android
  const before = await an.evaluate(() => Object.keys(S.matches).length);
  await ip.evaluate(() => {
    const ids = Object.values(S.players).sort((a, b) => a.name.localeCompare(b.name)).map(p => p.id);
    return Store.putMatch({ id: "m-ip-1", date: todayStr(), a1: ids[0], a2: ids[1], b1: ids[2], b2: ids[3], setsA: 2, setsB: 1 });
  });
  const t0 = Date.now();
  await an.waitForFunction((n) => Object.keys(S.matches).length === n + 1, before, { timeout: 35000 });   // se lee cada 15 s
  ok(true, `partido del iPhone visible en Android en ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  // Luis registra uno en Android → aparece en el iPhone
  await an.evaluate(() => {
    const ids = Object.values(S.players).sort((a, b) => a.name.localeCompare(b.name)).map(p => p.id);
    return Store.putMatch({ id: "m-an-1", date: todayStr(), a1: ids[0], a2: ids[2], b1: ids[1], b2: ids[3], setsA: 0, setsB: 2 });
  });
  const t1 = Date.now();
  await ip.waitForFunction(() => !!S.matches["m-an-1"], null, { timeout: 35000 });
  ok(true, `partido de Android visible en el iPhone en ${((Date.now() - t1) / 1000).toFixed(1)} s`);

  // Los dos guardan a la vez
  await Promise.all([
    ip.evaluate(() => { const ids = Object.keys(S.players); return Store.putMatch({ id: "m-x-1", date: todayStr(), a1: ids[0], a2: ids[1], b1: ids[2], b2: ids[3], setsA: 1, setsB: 2 }); }),
    an.evaluate(() => { const ids = Object.keys(S.players); return Store.putMatch({ id: "m-x-2", date: todayStr(), a1: ids[0], a2: ids[2], b1: ids[1], b2: ids[3], setsA: 2, setsB: 0 }); })
  ]);
  await ip.waitForFunction(() => S.matches["m-x-1"] && S.matches["m-x-2"], null, { timeout: 35000 });
  await an.waitForFunction(() => S.matches["m-x-1"] && S.matches["m-x-2"], null, { timeout: 35000 });
  ok(true, "dos guardados simultáneos: los dos partidos están en ambos móviles");

  // Sin roles: Luis puede borrar un partido que registró Jorge y cambiar los ajustes
  const del = await an.evaluate(async () => { try { await API.req("POST", "/api/data", { opId: "opprueba" + Date.now(), ops: [{ op: "delete", path: "matches/m-x-1" }] }); return "borrado"; } catch (e) { return e.status; } });
  ok(del === "borrado", "cualquiera puede borrar un partido registrado por otro");
  const set = await an.evaluate(async () => { try { await API.req("POST", "/api/data", { opId: "opprueba2" + Date.now(), ops: [{ op: "set", path: "config/settings", data: { k: 32, bonus: 0.25 } }] }); return "cambiado"; } catch (e) { return e.status; } });
  ok(set === "cambiado", "cualquiera puede cambiar los ajustes");

  // Frases de la grada
  await ip.click('nav >> text=Más'); await ip.click('text=Frases de la grada');
  await ip.fill('#frasestext', "¡Vamos, Jorge!\n¡Qué bandeja!");
  await ip.click('[data-act=frasesSave]'); await ip.waitForTimeout(800);
  await an.waitForFunction(() => S.frases && S.frases.length === 2, null, { timeout: 35000 });
  ok(true, "las frases nuevas llegan a Android");

  // Vista del ranking para las capturas
  await ip.click('nav >> text=Ranking'); await ip.waitForTimeout(600);
  await ip.screenshot({ path: SHOTS + "/s-ranking-iphone.png" });
  await an.click('nav >> text=Partidos'); await an.waitForTimeout(600);
  await an.screenshot({ path: SHOTS + "/s-partidos-android.png" });

  const stats = await (await fetch("http://localhost:8897")).json();
  console.log("API simulada:", JSON.stringify(stats.stats));
  const bad = errs.filter(e => !/favicon|Failed to load resource/.test(e));
  ok(bad.length === 0, "sin errores en la consola" + (bad.length ? ": " + bad.join(" | ") : ""));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
