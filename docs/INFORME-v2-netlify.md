# Pádel ELO v2 — Informe de cambios, pruebas y plan

Fecha: 15/11/2026 · Alcance de esta entrega: **Fase 0 (acceso y permisos, revisada: acceso por dispositivo sin contraseñas)** y **Fase 1 (estadísticas avanzadas)**, terminadas y probadas. Las fases 2 a 7 están planificadas (sección 6) y **no se han empezado**.

---

## 1. Análisis del proyecto recibido

### Inventario (versión 1)

| Archivo | Tamaño | Función |
|---|---|---|
| `fuente-sin-cifrar/app.html` | 82,6 KB | App completa: vistas Ranking, Partidos, Emparejar, Jugadores y Ajustes; motor ELO; fondo animado |
| `index.html` | 138 KB | Pantalla de contraseña del grupo + app cifrada (AES-GCM, PBKDF2 600 000 iteraciones) |
| `netlify/functions/data.mjs` | 2,4 KB | `GET/POST /api/data` protegida con un token compartido |
| `netlify/functions/lib/state.mjs` | 2,2 KB | Aplica operaciones `set/delete` sobre `players/…`, `matches/…`, `config/settings` |
| `sw.js`, `manifest.webmanifest`, iconos | — | PWA instalable |
| `tools/encrypt.py` | 1,4 KB | Cifra la app reutilizando la sal |
| `data/padel-data.json` | 135 B | Semilla vacía (0 jugadores, 0 partidos, K = 32, bonus = 0,25) |

### Arquitectura de la v1 y problemas encontrados

- Todo el estado (jugadores, partidos, ajustes) es un único documento `estado` en Netlify Blobs.
- La app usaba una capa que imitaba una base de datos y enviaba un **token fijo** (`x-group-token`) que estaba escrito en el JavaScript del navegador y en el README. Cualquiera con la contraseña del grupo podía leerlo y modificar o borrar todos los datos.
- No había usuarios, roles, validación de datos ni registro de cambios.
- **Error de concurrencia:** `data.mjs` usaba escritura condicional (`onlyIfMatch` / `onlyIfNew`), pero `package.json` fijaba `@netlify/blobs ^8.2.0`, que no tiene esa función (comprobado en sus tipos: `setJSON` no acepta condiciones y devuelve `void`). Con dos guardados a la vez, uno podía pisar al otro sin aviso. Se ha corregido subiendo a `^10.7.0`, que sí la tiene.

### Copia de seguridad previa

En `copias-de-seguridad-originales.zip` (entregado aparte, **no** dentro del proyecto):

- `padel-data.original.json`: datos de la carpeta `data/`.
- `proyecto-original-v1.zip`: el proyecto tal y como llegó.
- `SHA256SUMS.txt`: huellas para comprobar que no se han alterado (`sha256sum -c SHA256SUMS.txt`).

Los datos reales que haya en Netlify Blobs no estaban en el zip. La migración los copia automáticamente a `copias/estado-v1-<fecha>` antes de tocarlos (sección 2.4), y el README pide además exportar una copia desde la app antes de desplegar.

---

## 2. Fase 0 — Acceso y permisos ✅

**Revisión del 15/11/2026:** a petición del propietario, se han sustituido los usuarios con contraseña, las invitaciones y los códigos de recuperación por un **acceso por dispositivo**, más sencillo, para un grupo de amigos.

### 2.1 Acceso por dispositivo
- **Primera visita:** se pide el nombre y el servidor crea el usuario y lo asocia al dispositivo con una cookie aleatoria de 256 bits (`HttpOnly; Secure; SameSite=Lax`, 400 días, se renueva en cada visita). El servidor solo guarda su SHA-256.
- **Primer usuario = administrador.** Los demás entran como jugadores. Dos altas simultáneas no pueden ser las dos «la primera»: la escritura es condicional.
- **Ficha de jugador:** si el nombre coincide con una ficha libre (sin distinguir mayúsculas ni tildes), se vincula y adopta su nombre. Si no, se crea con 1000 de ELO.
- **Nombre ya en uso:** el dispositivo nuevo queda **pendiente**. Lo aprueba la propia persona desde otro dispositivo suyo, o el administrador, con un aviso en la app. También se puede rechazar.
- **Bloqueo del administrador:** si el único administrador se queda sin dispositivos, se aprueba solo para no dejar la app sin administración.
- **Desactivar a alguien** le corta el acceso al momento en todos sus dispositivos. El administrador también puede «olvidar» un dispositivo concreto.
- **Salir de este dispositivo** (Ajustes): borra la asociación.

### 2.2 Permisos (comprobados en el servidor)

| Operación | Administrador | Jugador |
|---|---|---|
| Ver ranking, partidos, estadísticas y jugadores | ✓ | ✓ |
| Marcar quién juega hoy | ✓ | ✓ |
| Registrar partido | ✓ | ✓ (según la política; por defecto, cuenta al momento) |
| Corregir o borrar un partido | Todos | Solo los que registró él |
| Confirmar un pendiente (política «propuesta») | ✓ | Solo la pareja rival de quien lo registró |
| Crear, editar o borrar jugadores, ajustes del ELO y política | ✓ | ✗ |
| Exportar CSV, copia de seguridad y restaurar | ✓ | ✗ |
| Usuarios, dispositivos y registro de cambios | ✓ | ✗ |
| Aprobar un dispositivo nuevo | Todos | Solo los suyos |

El servidor pone siempre el autor, el estado y las fechas de auditoría de cada partido. Ignora lo que mande el navegador.

### 2.3 Seguridad de la API
- Ya no hay credenciales en el navegador. El token antiguo deja de funcionar.
- Validación de todos los datos: fechas `AAAA-MM-DD`, 4 jugadores distintos y existentes, sets enteros de 0 a 7 (no 0-0), nombres de 1 a 40 caracteres sin duplicados, ELO inicial de 0 a 5000, K de 1 a 100, bonus de 0 a 1, rutas e identificadores con formato cerrado, tamaño máximo por petición.
- **Límite de altas:** 20 cada 15 minutos por conexión, para que nadie llene la lista de usuarios.
- **CSRF:** las escrituras exigen la cabecera `x-requested-with: padel-elo` y el mismo origen.
- **Peticiones duplicadas:** cada operación lleva un `opId`. El servidor recuerda los últimos 1000 y no aplica dos veces la misma (por ejemplo, un reintento tras un corte de red).
- **Concurrencia:** lectura, modificación y escritura condicional con ETag, hasta 8 reintentos. Si aun así hay conflicto, devuelve 409 y la app reintenta con el mismo `opId`.
- **Registro de cambios:** `auditoria/AAAA-MM` con quién, qué, cuándo y el antes y después de cada cambio. Se consulta en la app (Más → Registro de cambios).

### 2.4 Modelo de datos y migración
- Claves en Blobs: `estado-v2` (liga), `usuarios` (usuarios y dispositivos; nunca se envía entero al navegador), `intentos/<sha256>`, `auditoria/AAAA-MM` y `copias/…`.
- **Decisión:** la liga sigue en un solo documento. Con 20 000 partidos ocupa unos 6 MB y garantiza que cada cambio es atómico y que el ELO se recalcula siempre sobre un histórico coherente. Usuarios, sesiones y auditoría van aparte para no inflarlo ni mezclar datos sensibles. Si en el futuro hiciera falta, se puede dividir por temporadas.
- **Migración v1 → v2 (versionada, `schema: 2`):** no destructiva. Copia el estado anterior a `copias/…`, mantiene todos los jugadores y partidos con los mismos identificadores y valores, marca los partidos antiguos como confirmados y añade `status`, `createdBy`, `createdByPlayer`, `updatedBy/At`, `confirmedBy/At` y `season` (vacío hasta la Fase 2), además de `matchPolicy` en los ajustes (por defecto, «directo»). El documento `estado` original no se modifica.
- **Copias de seguridad:** el formato v2 incluye los campos nuevos. Las copias v1 se siguen pudiendo restaurar (operación `import`, solo el administrador).

### 2.5 Interfaz
- Pantallas de acceso: nombre («serás el administrador» si es el primero), «Ya hay un X, ¿eres tú?» y «Esperando aprobación», que entra sola en cuanto se aprueba.
- Aviso de aprobación arriba en cualquier pantalla, con botones Aprobar y Rechazar.
- Navegación inferior: **Ranking · Partidos · Estadísticas · Emparejar · Más**. Más contiene Jugadores, Ajustes y mi cuenta y, para el administrador, Usuarios y dispositivos y Registro de cambios.
- Los jugadores no ven los botones de configuración ni de exportar datos.

---

## 3. Fase 1 — Estadísticas avanzadas ✅

Todo se calcula en el navegador a partir de los partidos confirmados. No se guarda ningún dato derivado.

- **Periodos:** últimos 7 días, últimos 30 días, este mes e histórico completo. «Temporada actual» se añadirá en la Fase 2: no se ha puesto un botón que no funcione.
- **Ficha del jugador:** avatar, puesto, ELO actual, ELO máximo histórico, partidos, victorias, derrotas, % de victorias, diferencia de ELO en el periodo, mejor racha de victorias, peor racha de derrotas, racha actual, sets a favor y en contra, últimos 5 resultados, gráfica del ELO del periodo, mejor compañero, rival favorito, rival más duro y partidos del periodo.
- **Sección Estadísticas (8 clasificaciones):** más victorias, mayor % de victorias (mínimo 3 partidos), mejor racha, mayor subida de ELO, más partidos, jugador revelación, mayor progresión mensual y mejor pareja (sin importar el orden de los dos jugadores, mínimo 3 partidos juntos).
- **Definiciones** (también se explican en pantalla):
  - **Jugador revelación:** menos de 10 partidos antes del periodo, al menos 3 en él y la mayor subida de ELO. En el histórico completo se miran los últimos 30 días.
  - **Mejor compañero:** % de victorias juntos (mínimo 2 partidos; si no hay ninguno, 1).
  - **Rivales:** mínimo 2 partidos en contra.
- **Avatares** con iniciales y un color fijo por jugador.

---

## 4. Pruebas realizadas (todas ejecutadas el 15/11/2026)

| Conjunto | Cómo | Resultado |
|---|---|---|
| API (`tests/api.test.mjs`) | `npm test`: funciones reales con un almacén en memoria compatible con Blobs | **18 de 18 correctas** |
| Interfaz, acceso y permisos (`tests/ui-fase0.cjs`) | Chromium sin pantalla, tres dispositivos a la vez, tamaño iPhone | **23 de 23 comprobaciones** |
| Interfaz y datos, Fase 1 (`tests/ui-fase1.cjs`) | 48 partidos generados respecto a la fecha del día e importados desde una copia v1 | **33 de 33 comprobaciones** |
| Flujo cifrado | `index.html` cifrado → contraseña del grupo → nombre → dentro → recarga sin pedir nada | Correcto, sin errores de JavaScript |

Qué se ha comprobado:

- **Acceso:**
  - Sin identificar → 401.
  - El primero es administrador y los demás, jugadores.
  - La cookie es `HttpOnly`, de 400 días, y se renueva.
  - Al volver se entra sin pedir nada.
  - Cada usuario se vincula con su ficha por el nombre, o se le crea una.
- **Dispositivos nuevos:**
  - Con un nombre repetido se pregunta y el dispositivo queda pendiente, sin acceso hasta que lo aprueban.
  - Lo aprueba la propia persona o el administrador, y un tercero no puede (403). El rechazo funciona.
  - El administrador sin dispositivos recupera el acceso.
- **Permisos del jugador:**
  - No crea, renombra ni cambia el ELO inicial de jugadores, ni cambia ajustes, restaura, exporta (`/api/admin/backup`) o ve usuarios (403), ni siquiera forzando la petición.
  - Sí registra partidos y corrige o borra los suyos, pero no los de otros.
  - Puede marcar quién juega hoy.
- **Políticas de resultados:** directo, propuesta (pendiente y confirmación de la pareja rival) y solo administrador.
- **Administración:**
  - Se ven los 2 dispositivos de un usuario y se puede olvidar uno.
  - Cambio de rol.
  - Desactivar corta el acceso al momento, también desde otro móvil.
  - Siempre queda un administrador y los nombres son únicos.
- **Datos:**
  - Migración v1 → v2 sin pérdidas, con el v1 intacto y copiado.
  - Copia v1 importada y v2 exportada.
  - Datos no válidos rechazados.
  - Operación repetida aplicada una sola vez.
  - 8 escrituras simultáneas de dos usuarios, todas guardadas.
  - 21 altas seguidas → 429.
- **ELO:** coincide con el cálculo de referencia (fórmulas del Excel) y con el motor original de la v1. Tras un 2-0 entre iguales, 1020.
- **Estadísticas:** 6 jugadores × 4 periodos iguales a la referencia independiente.
- **Código:** ni el token antiguo ni ninguna credencial aparecen en lo que llega al navegador.

**No probado todavía:**
- **Safari de un iPhone real y la app instalada en la pantalla de inicio.** En iOS, Safari y la app instalada no comparten cookies: quien entre por las dos vías tendrá que aprobar el segundo acceso. Está explicado en el README.
- **Netlify Blobs real.** La primera ejecución en Netlify será la prueba real de la migración. Por eso hay que exportar una copia antes de desplegar.

## 5. Variables de entorno

| Variable | Estado |
|---|---|
| `GROUP_TOKEN` | **Eliminar** (de la v1; ya no se usa) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Harán falta en la Fase 6 (notificaciones push) |

## 6. Plan técnico de las fases siguientes (pendientes)

Todas siguen el mismo patrón: datos en el estado v2 (o en documentos aparte si crecen mucho), operaciones nuevas en `applyOps` con permisos y validación, cálculos derivados en el navegador y pruebas de API e interfaz antes de pasar a la siguiente.

- **Fase 2 · Temporadas:** `seasons: { id: { name, start, end, status: pendiente|activa|cerrada, champion, standings congelados al cerrar } }`.
  - El partido pertenece a la temporada cuya franja contiene **su fecha de juego**, no la de registro. Así un resultado registrado con retraso cae en la temporada correcta.
  - Si la temporada ya está cerrada, el partido cuenta para el ELO histórico pero no altera la clasificación congelada, salvo que el administrador la reabra.
  - Clasificación de temporada: ELO de temporada desde un valor común o puntos por partido, a decidir contigo. El ELO histórico no se toca.
- **Fase 3 · Logros y retos:** logros calculados a partir de los partidos (sin guardar el progreso) y `playerAchievements` solo para fijar la fecha de desbloqueo y no concederlos dos veces. Retos con plantillas semanales y mensuales que crea el administrador.
- **Fase 4 · Convocatorias:** documento propio `convocatorias`, con plazas asignadas mediante escritura condicional (sin dobles reservas), suplentes con ascenso automático y un resultado vinculado que crea el partido con la política de validación.
- **Fase 5 · Cara a cara y parejas:** solo cálculo en el navegador (ya existe la base en `leagueStats`).
- **Fase 6 · Notificaciones:** centro de avisos interno (documento por usuario) y Web Push con claves VAPID y la librería `web-push` en una función.
  - En iOS solo funciona con la app añadida a la pantalla de inicio (iOS 16.4 o posterior) y pidiendo el permiso tras pulsar un botón.
  - Los recordatorios de partido necesitan una *Scheduled Function* de Netlify.
- **Fase 7 · Diseño:** revisión visual completa sobre lo ya hecho (navegación, tarjetas, estados de carga).

---

## 7. Mantenimiento

1. Edita `fuente-sin-cifrar/app.html` y las funciones.
2. Ejecuta `npm test` y las pruebas de interfaz.
3. Cifra con `python3 tools/encrypt.py`.
4. Despliega.

Cada cambio de esquema debe subir `SCHEMA` en `lib/state.mjs` y añadir su paso en `migrate()`. La versión de caché del Service Worker (`sw.js`) se sube en cada versión para que los móviles se actualicen.
