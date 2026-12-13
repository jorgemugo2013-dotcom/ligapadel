# Pádel ELO — Liga de pádel (web para iPhone + app de Android)

Ranking ELO de pádel por parejas para un grupo privado de amigos.

- **iPhone:** web en GitHub Pages, instalable en la pantalla de inicio.
- **Android:** app (APK) que abre esa misma web a pantalla completa.
- **Datos:** en el repositorio **privado** `datos_liga_padel`. Los dos móviles leen y escriben ahí, así que están siempre sincronizados (cada 15 s, y al momento al volver a abrir la app).

```
ligapadel (público)                         datos_liga_padel (privado)
├── src/app.html        la app              ├── estado-v2.json    jugadores, partidos y ajustes
├── src/server/         reglas y permisos   ├── usuarios.json     usuarios y dispositivos
├── src/browser/        conexión a GitHub   ├── frases.json       frases de la grada
├── src/wrapper.html    pantalla contraseña ├── auditoria/AAAA-MM.json  registro de cambios
├── public/             iconos, manifest    └── (historial de Git = copia de cada versión)
├── android/            app de Android
└── .github/workflows/  publicar web y compilar APK
```

## Cómo funciona

1. **Pantalla de entrada.** La web pública solo contiene la pantalla de la contraseña del grupo y la app **cifrada** (AES-256-GCM, PBKDF2-SHA256 con 600 000 iteraciones). Sin la contraseña no se puede leer nada, tampoco la clave de datos que va dentro.
2. **Reglas en la app.** Al descifrarse, la app lleva dentro el mismo código que antes se ejecutaba en Netlify (`src/server`): validación, permisos por rol, aprobación de dispositivos y registro de cambios.
3. **Lectura y escritura en GitHub.** La app lee y escribe en `datos_liga_padel` con la API de GitHub:
   - Cada guardado es una **escritura condicional**: si otro móvil guardó antes, GitHub la rechaza y la app vuelve a aplicar el cambio sobre la versión nueva. Nunca se pisa un cambio.
   - Las lecturas usan **ETag**: si nada ha cambiado, GitHub responde «sin cambios» y no se gasta cupo de peticiones.
4. **Cambios pendientes.** Se guardan en el móvil hasta que llegan a GitHub. Si cierras la app o te quedas sin conexión, se envían al volver.

## Puesta en marcha (una sola vez)

### 1. Token de datos (`DATA_TOKEN`)

GitHub → foto de perfil → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.

- **Token name:** `liga-padel-datos`.
- **Expiration:** 1 año. Apúntate renovarlo: cuando caduque, la app avisará de que la clave no es válida.
- **Repository access:** *Only select repositories* → `datos_liga_padel`. **Solo ese.**
- **Permissions → Repository permissions → Contents:** *Read and write*. Nada más.

### 2. Secrets del repositorio `ligapadel`

En **Settings → Secrets and variables → Actions → New repository secret**, crea estos secrets:

| Secret | Valor |
|---|---|
| `GROUP_PASSWORD` | Contraseña del grupo. **Mínimo 12 caracteres**; mejor una frase de 4 palabras. Protege la clave de datos y la web es pública: si es fácil de adivinar, alguien podría descifrarla probando contraseñas. |
| `DATA_TOKEN` | El token del paso 1. |
| `ANDROID_KEYSTORE_BASE64` | Contenido de `keystore-base64.txt` (te lo he entregado aparte). |
| `ANDROID_KEYSTORE_PASSWORD` | La contraseña que viene en `CLAVE-ANDROID-LEEME.txt`. |

### 3. Activar GitHub Pages

**Settings → Pages → Build and deployment → Source: GitHub Actions.**

### 4. Publicar

**Actions → «Publicar web» → Run workflow**, y lo mismo con **«App Android»**. Después de esto, todo se publica solo con cada cambio.

- **Web:** `https://jorgemugo2013-dotcom.github.io/ligapadel/`
- **APK:** pestaña **Releases** → «Pádel ELO para Android» → `PadelELO.apk`.

### 5. Pasar los datos desde Netlify

1. En la web de Netlify: **Ajustes → Copia de seguridad → Copiar**. Guarda el texto.
2. **Entra** en la web nueva con tu nombre. No hay administrador: todos los del grupo pueden hacer lo mismo.
3. **Ajustes → Copia de seguridad → Restaurar**: pega el texto y comprueba el ranking.
4. Pasa a tus amigos el enlace, la contraseña del grupo y el APK. Cada uno entra con su nombre, igual que antes, y queda vinculado a su ficha de jugador.
5. Cuando todo cuadre, borra el sitio de Netlify (**Site configuration → Delete site**).

## Instalar

- **iPhone:** abre el enlace en Safari → Compartir → «Añadir a pantalla de inicio».
- **Android:**
  1. Descarga `PadelELO.apk` desde Releases y ábrelo.
  2. Si Android lo pide, permite «instalar apps de origen desconocido» para el navegador.
  3. Las actualizaciones del APK se instalan encima, sin perder nada.

Casi nunca hace falta actualizar el APK: la app abre la web, así que los cambios de la web le llegan solos.

## Seguridad

**Qué protege:**
- **Datos privados.** Los partidos, usuarios y frases están en un repositorio privado.
- **Código público sin secretos.** El repositorio público no contiene contraseñas, tokens ni frases del grupo.
- **Web cifrada.** La web publicada va cifrada con la contraseña del grupo, y la clave de datos solo existe dentro de esa parte cifrada.
- **Token mínimo.** Solo sirve para leer y escribir contenido en `datos_liga_padel`: no puede tocar el código, la web ni otros repositorios.
- **Contraseña recordada sin exponerla.** «Recordar en este dispositivo» guarda la clave como **no exportable** (IndexedDB): ningún script puede leerla, solo usarla.
- **Dispositivos identificados.** Cada móvil tiene un identificador secreto aleatorio de 256 bits. En los datos solo se guarda su huella (SHA-256).
- **Validación y dispositivos.** No hay roles: todos pueden hacer lo mismo. Se validan los datos (nombres, sets de 0 a 7, fechas, identificadores) y un móvil nuevo que quiere entrar con un nombre ya usado lo tiene que aprobar alguien del grupo.
- **Copias automáticas.** Cada lunes, el repositorio de datos guarda una copia en zip en sus «Releases» (se conservan 26).
- **Cambios trazables.** Cada cambio es un commit en `datos_liga_padel`. Se puede ver quién cambió qué y **recuperar cualquier versión anterior** desde el historial de GitHub.
- **Política de seguridad de contenido (CSP).** La app solo puede conectarse a la propia web y a `api.github.com`.
- **El service worker no guarda datos.** Nunca guarda en caché peticiones a GitHub.

**Qué no protege (asumido para un grupo de amigos):** los permisos los aplica la app, no un servidor. Alguien del grupo con conocimientos técnicos podría sacar el token de la app descifrada y modificar los datos a mano. Si pasa:
1. Revoca el token en GitHub, crea otro y actualiza `DATA_TOKEN`. La web se vuelve a publicar sola.
2. Deshaz el cambio desde el historial de `datos_liga_padel`.

**Cambiar la contraseña del grupo:** actualiza `GROUP_PASSWORD` y vuelve a ejecutar «Publicar web». Todos tendrán que escribir la nueva la próxima vez.

## Desarrollo local

```bash
npm install
npm test                                   # pruebas de reglas, ELO, emparejamiento y almacén de GitHub
GROUP_PASSWORD=prueba-local-1234 DATA_TOKEN=local DATA_REPO=yo/datos \
  API_BASE=http://localhost:8899 SIN_CIFRAR=1 npm run build
npm run dev                                # web en :8888 y GitHub simulado en :8899
npm run test:ui                            # con el servidor recién arrancado: dos móviles sincronizándose y estadísticas
```

La primera vez, para las pruebas de interfaz: `npx playwright install chromium`.

Para simular un GitHub lento o con caché: `FAKE_LATENCY_MS=300 FAKE_STALE_MS=2500 npm run dev`.
