// Genera la web publicable en dist/:
//   1. Empaqueta el «servidor» (src/server + src/browser) en un solo script con esbuild.
//   2. Lo mete en la app (src/app.html) junto con la configuración del repositorio de datos.
//   3. Cifra la app con la contraseña del grupo (AES-256-GCM, PBKDF2-SHA256) dentro de la pantalla de entrada.
//
// Variables de entorno (en GitHub van como «secrets» del repositorio, nunca en el código):
//   GROUP_PASSWORD   contraseña del grupo (mínimo 12 caracteres)
//   DATA_TOKEN       token de GitHub con permiso «Contents: lectura y escritura» SOLO sobre el repositorio de datos
//   DATA_REPO        repositorio de datos, p. ej. jorgemugo2013-dotcom/datos_liga_padel
//   DATA_BRANCH      rama (opcional; por defecto la principal)
//   API_BASE         solo para pruebas locales (servidor que imita a GitHub)
//   SIN_CIFRAR=1     solo para pruebas locales: escribe también dist/sin-cifrar.html
import { build } from "esbuild";
import { readFile, writeFile, mkdir, cp, rm } from "node:fs/promises";
import { webcrypto as crypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SALT = "9L+9BRwhya0XG62bdXQj4A==";        // pública y fija: así los móviles que recuerdan la contraseña no la vuelven a pedir
const ITER = 600000;
const env = process.env;
const fail = (m) => { console.error("ERROR: " + m); process.exit(1); };

const password = env.GROUP_PASSWORD || "";
if (password.length < 12) fail("GROUP_PASSWORD debe tener al menos 12 caracteres (la web es pública y la contraseña protege la clave de datos).");
if (!env.DATA_TOKEN) fail("Falta DATA_TOKEN.");
const [owner, repo] = String(env.DATA_REPO || "").split("/");
if (!owner || !repo) fail("DATA_REPO debe tener la forma usuario/repositorio.");
const apiBase = env.API_BASE || "https://api.github.com";

const version = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
const CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", `connect-src 'self' ${new URL(apiBase).origin}`, "worker-src 'self'", "manifest-src 'self'",
  "object-src 'none'", "base-uri 'none'", "form-action 'none'"
].join("; ");

// 1. Empaquetar el servidor
const out = await build({
  entryPoints: [join(ROOT, "src/browser/entry.mjs")], bundle: true, write: false, format: "iife",
  globalName: "PadelBackend", target: ["es2020", "safari14"], minify: true, legalComments: "none", platform: "browser"
});
const backend = out.outputFiles[0].text;
if (/node:|require\(/.test(backend)) fail("El paquete del navegador contiene código de Node.");

// 2. App con configuración
const cfg = { owner, repo, token: env.DATA_TOKEN, branch: env.DATA_BRANCH || undefined, api: env.API_BASE || undefined, messagePrefix: "Liga: " };
const safeJson = (o) => JSON.stringify(o).replace(/</g, "\\u003c");
let app = await readFile(join(ROOT, "src/app.html"), "utf8");
if (!app.includes("<!--BACKEND-->")) fail("Falta <!--BACKEND--> en src/app.html");
app = app.replace("<!--BACKEND-->", () => `<script>window.PADEL_CFG=${safeJson(cfg)};window.PADEL_VERSION=${safeJson(version)};</script>\n<script>${backend}</script>`)
         .replace("__CSP__", CSP);

// 3. Cifrar
const enc = new TextEncoder();
const b64 = (u) => Buffer.from(u).toString("base64");
const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: Buffer.from(SALT, "base64"), iterations: ITER, hash: "SHA-256" },
  base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const iv = crypto.getRandomValues(new Uint8Array(12));
const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(app)));
let wrapper = await readFile(join(ROOT, "src/wrapper.html"), "utf8");
for (const [k, v] of [["__SALT__", SALT], ["__IV__", b64(iv)], ["__ITER__", String(ITER)], ["__DATA__", b64(data)], ["__CSP__", CSP]]) {
  if (!wrapper.includes(k)) fail("Falta " + k + " en src/wrapper.html");
  wrapper = wrapper.replace(k, () => v);
}
if (env.DATA_TOKEN.length >= 20 && wrapper.includes(env.DATA_TOKEN)) fail("La clave de datos aparece sin cifrar en la web.");

// 4. dist/
const dist = join(ROOT, "dist");
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(join(ROOT, "public"), dist, { recursive: true });
const sw = (await readFile(join(dist, "sw.js"), "utf8")).replace("__VERSION__", version);
await writeFile(join(dist, "sw.js"), sw);
await writeFile(join(dist, "index.html"), wrapper);
await writeFile(join(dist, ".nojekyll"), "");
if (env.SIN_CIFRAR === "1") await writeFile(join(dist, "sin-cifrar.html"), app);
console.log(`Web generada en dist/ (versión ${version}, app cifrada de ${Math.round(app.length / 1024)} KB, datos en ${owner}/${repo})`);
