# diagnostico-thor

Herramientas para revisar el servidor de la Sergio (thor) sin tocar nada.

Todas **solo leen**: no reinician, no borran y no modifican archivos
ni bases de datos.


## ¿Qué necesitas hacer?


**1. Algo falla y quiero ver los errores de los procesos**

   Usa `diagnostico.js` → [Herramienta 1](#herramienta-1--errores-en-los-procesos)


**2. Un bot no llega a un sitio, o quiero revisar puertos, firewall e IP**

   Usa `barrido-red.sh` → [Herramienta 2](#herramienta-2--red-puertos-y-salida-a-los-sitios)


**3. Di el OK a un caso y el correo de aprobación no salió**

   Usa `aprobados-sin-correo.js` → [Herramienta 3](#herramienta-3--correo-de-aprobación-que-no-salió)


**4. Un correo se quedó pendiente, falló o creo que el destinatario está mal escrito**

   Usa `correos-fallidos.js` → [Herramienta 4](#herramienta-4--correos-pendientes-fallidos-o-mal-escritos)


---


## Antes de empezar

Se hace una vez.

Los comandos de **copiar** se pegan en **PowerShell, en tu PC**.
Los de **correr** se pegan dentro de thor.


**Paso 1. Copiar los archivos a thor** (si ya estaban, los sobrescribe):

```bash
scp -r G:\USA\lexchains.co\diagnostico-thor root@168.228.124.134:/home/desarrollo/
```


**Paso 2. Entrar a thor:**

```bash
ssh root@168.228.124.134
```


**Paso 3. Ir a la carpeta:**

```bash
cd /home/desarrollo/diagnostico-thor
```


> **Atajo:** si solo cambió un archivo, cópialo solo. Por ejemplo:
>
> `scp G:\USA\lexchains.co\diagnostico-thor\barrido-red.sh root@168.228.124.134:/home/desarrollo/diagnostico-thor/`


---


## Herramienta 1 · Errores en los procesos

**Para qué sirve:** revisa los logs de todos los procesos de pm2 y muestra
**solo lo que parece error**, diciendo si es **real** o un **falso positivo**.


### Pasos

**1. Correrlo** (dentro de thor, en la carpeta):

```bash
node diagnostico.js
```


**2. Mirar la tabla ESTADO** (arriba). Hay una fila por proceso:

- `CAIDO` → el proceso no está `online`.
- `REINICIO RECIENTE` → lleva menos de 5 minutos arriba.
- `MUCHOS REINICIOS` → más de 5 reinicios en total. Es un contador
  histórico: lo que importa es si **sube**.


**3. Leer las líneas marcadas**, por proceso:

- `REAL x4 …` → error real. El `x4` es cuántas veces se repitió.
  Debajo hay una `pista:` con qué mirar primero.
- `FALSO …` → parecía error pero no lo es. Debajo dice el motivo.
- `ANTIGUO …` → error real, pero **anterior al último reinicio**.
  Probablemente ya está resuelto y no cuenta. Si vuelve, saldrá como `REAL`.


**4. Leer el RESUMEN** (abajo).

La última línea dice `ATENCION: error en …` o `Todo en orden`.


### Opciones más usadas

Se agregan después de `node diagnostico.js`:

- `--sin-falsos` → oculta los falsos positivos y deja solo lo real.
- `--proceso=app-jobs` → solo ese proceso. Varios, con coma:
  `--proceso=app-jobs,pdf-api`
- `--lineas=500` → revisa más líneas de cada log (por defecto, 100).
- `--watch` → se repite cada 10 s. `Ctrl+C` para salir.

Hay más (`--todo`, `--ultimas`, `--antiguos`, `--archivo`).
Se ven con `node diagnostico.js --ayuda`.


---


## Herramienta 2 · Red, puertos y salida a los sitios

**Para qué sirve:** revisa de una vez la red de thor, el firewall, los puertos,
los servicios, y **si thor llega a cada sitio que consultan los bots**.

No imprime contraseñas y no escanea rangos de red: solo prueba los destinos
de su lista.


### Pasos

**1. Correrlo** (dentro de thor, en la carpeta). Tarda cerca de 1 minuto:

```bash
bash barrido-red.sh
```


**2. Leer cada línea.** Empieza con un estado:

- `[OK]` → funciona.
- `[AVISO]` → la red llega, pero algo se ve raro (un 403, un certificado,
  un puerto repetido). Léelo, pero casi nunca es grave.
- `[FALLA]` → no llega. Es lo que hay que resolver.


**3. Ir directo al RESUMEN** (sección 7, al final).

Trae el conteo (OK / AVISO / FALLA), la lista de fallas y, si hay bloqueos de
red, un bloque **«PARA EL TI DE LA UNIVERSIDAD»** listo para copiar.


**4. Si hay algo en «PARA EL TI»:** copia ese bloque y mándaselo al TI.

Cuando respondan, repite el paso 1 para confirmar.


### Qué revisa (las 7 secciones)

1. **Red** → IP de thor, ruta de salida, DNS, proxy.
2. **Firewall** → resumen de ufw e iptables de thor.
3. **Puertos** → qué escucha en thor y qué proceso de pm2 hay detrás.
4. **Servicios** → si el `PORT=` de cada `.env` escucha y responde.
5. **Dependencias** → si thor llega a lo que nombran los `.env`
   (Postgres, Mongo, RabbitMQ, Redis…).
6. **Fuentes** → si thor llega a cada sitio de los bots (DNS, conexión y HTTPS),
   incluidos los puertos raros (7005, 8080, 8443, 8181, 448).
7. **Resumen** → lo que falló y qué pedir al TI.


### Opciones

- `--solo=fuentes` → corre solo esa sección. Las opciones son `red`, `firewall`,
  `puertos`, `servicios`, `internas` (la sección 5) y `fuentes`.
  Varias, con coma.
- `--ip-publica` → además dice con qué IP pública sale thor.
- `--sin-guardar` → no guarda copia. Por defecto guarda en
  `reportes/barrido-red-<fecha>.log` (esa carpeta no se sube a GitHub).
- `--ayuda` → muestra todas las opciones.


### Qué NO es una falla (ya sabido)

- **Un `403` en la raíz de un sitio** (Rama Judicial, Interpol, DEA, RUES
  elastic…). Sale igual desde otras redes: es el sitio, no la red.
- **`DATABASE_URL=127.0.0.1:3307`** en `api` y `app-jobs`. No es una conexión:
  el código solo lee su texto para reconocer la Sergio. **No la cambies.**
- **Variables que solo usa el navegador** (`FRONTEND_URL`,
  `MICROSOFT_REDIRECT_URI`…). Salen como `AVISO` y no hay que hacer nada.


---


## Herramienta 3 · Correo de aprobación que no salió

**Cuándo usarla:** diste el OK a un caso en el Workspace de la Sergio, el
navegador mostró un error y el correo de aprobación nunca salió.

**Qué pasó:** el `approve` guarda el caso como aprobado y luego sube documentos
a SharePoint antes de responder. Si tarda más de 60 s, nginx corta con un
**504** (se ve en F12 → Network) y el front no llega a pedir el correo.

**El caso sí quedó aprobado. Solo falta el correo.**

> **No repitas el OK.** Cada reintento repite todo el `approve` y puede
> duplicar documentos en SharePoint.


### Pasos

**1. Encontrar los casos aprobados sin correo.** Dentro de thor:

```bash
cd /home/desarrollo/app-jobs && NODE_PATH=$PWD/node_modules node /home/desarrollo/diagnostico-thor/aprobados-sin-correo.js
```

Busca hoy y ayer (en hora UTC). La tabla marca `ENVIAR CORREO` en los casos
que figuran aprobados. **Copia el `id` del caso.**


**2. Pedir el correo, un caso a la vez.**

En el navegador donde tienes la sesión de la Sergio:

- Pulsa `F12` y entra a la pestaña **Console**.
- Si no deja pegar, escribe `allow pasting` y Enter.
- Pega esto y Enter. Te pide el id:

```js
const id=prompt('Id del caso'); if(id) fetch('/app-server/workspace/send-approval-email/'+id.trim(),{method:'POST',headers:{'Content-Type':'application/json',AUTHORIZATION:localStorage.getItem('token')},body:'{}'}).then(r=>r.json()).then(console.log)
```

La respuesta dice:

- `success: true` → el correo quedó pedido.
- `deferred: true` → espera a otras personas del mismo correo.
- `success: false` → trae el motivo.

> La anotación y los destinatarios que escribiste en la ventana original se
> perdieron con el 504. El correo sale sin ellos.


**3. Confirmar que salió.** Dentro de thor:

```bash
pm2 logs notificaciones --nostream --lines 200 | grep -E "WORKSPACE_APPROVAL|aprobacion" | tail -6
```

Debe aparecer una de estas dos:

- `Outlook reply … aprobacion - OK` → salió dentro del hilo.
- `Outlook nuevo correo aprobacion - OK` → salió como correo nuevo.

Búscalo también en **Elementos enviados** de la cuenta de la Sergio.


**4. Repetir el paso 1.** Ese caso ya no debe aparecer en la lista.


### Pendiente (no está hecho)

Que el problema no vuelva. Hay dos caminos:

- Subir el `proxy_read_timeout` de nginx para `/app-server/`.
- Cambiar el código para que el `approve` no espere la subida a SharePoint.


---


## Herramienta 4 · Correos pendientes, fallidos o mal escritos

**Cuándo usarla:** quieres saber si un correo se quedó sin salir (en la cola, en
espera o fallido) o si no salió porque un destinatario está mal escrito
(por ejemplo, una coma en lugar de un punto).

**Qué hace:** lee el registro de correos fallidos o pendientes (`email_audit`,
en Mongo). Solo guarda fallos y pendientes, **no los envíos buenos**, y se
borra sola a los 5 días. Marca los destinatarios mal escritos y sugiere la
corrección.


### Pasos

**1. Correrlo.** Dentro de thor, desde la carpeta de `notificaciones`
(ahí están su `.env` y el módulo de Mongo):

```bash
cd /home/desarrollo/notificaciones && NODE_PATH=$PWD/node_modules node /home/desarrollo/diagnostico-thor/correos-fallidos.js
```

Mira 2 días por defecto. Para 5 días, agrega `5` al final.

**2. Leer el estado de cada correo** (sale en «POR ESTADO» y en la tabla):

- `PENDING_PUBLISH` → no llegó a la cola; `app-jobs` lo vuelve a publicar.
- `SEND_FAILED` → se intentó y falló; `app-jobs` lo reintenta hasta 3 veces.
- `RETRY_QUEUED` → está en la cola esperando el resultado de un reintento.
- `RESOLVED` → salió en un reintento, o se agotaron los reintentos.
  La columna `error` lo dice.

**3. Ir a «DESTINATARIOS CON PROBLEMAS DE ESCRITURA».** Marca: sin `@`, más de
un `@`, espacios, dominio sin punto, puntos mal puestos. Si hay una dirección
suelta seguida de una con `@`, sugiere la unión con punto.

**4. Corregir y reenviar.** Con el correo ya corregido, usa el paso 2 de la
Herramienta 3 (la consola del navegador): te pregunta el id del caso y el correo.

**Importante:** una dirección bien formada pero que no existe (letras mal en el
dominio) no la detecta esta herramienta. Outlook la acepta y el rebote llega a
la bandeja de entrada como «No se pudo entregar».


---


## Casos conocidos


### 26-nov-2026 · El firewall de la universidad cambia los certificados

- **Cómo se vio:** los bots fallaban con `unable to verify the first certificate`
  (por ejemplo CourtListener) y `barrido-red.sh` mostraba
  `certificado emitido por: Fortinet` en 13 sitios.
- **Causa:** el firewall de la universidad (Fortinet) hace inspección SSL a esos
  sitios. Desde otras redes no pasa.
- **Otra falla ese día:** el puerto 8181 de `sgr.jcc.gov.co` (Junta Central de
  Contadores) no tenía salida.
- **Qué se hizo:** se envió un correo al TI pidiendo excluir a thor de la
  inspección y abrir el 8181.


### 17-nov-2026 · PDFs de la Sergio con error 404

- **Cómo se vio:** en `app-jobs`, cada 15 min `PDFs: 0 generados, 222 con error`,
  con `api-reportes respondió 404: No se encontró el registro`.
- **Causa:** el `.env` de `app-jobs` tenía `REPORTS_URL=https://reports.lexchains.co`
  (producción de LexChains), así que pedía los PDF al servicio equivocado.
- **Comprobarlo:**

```bash
grep -E '^REPORTS_URL=' /home/desarrollo/app-jobs/.env
```

- **Corrección:** hacer copia del `.env`, poner `REPORTS_URL=http://127.0.0.1:5000`
  y reiniciar con `pm2 restart app-jobs --update-env`.

Copia del `.env`:

```bash
cp /home/desarrollo/app-jobs/.env /home/desarrollo/app-jobs/.env.bak-$(date +%F)
```

- **Verificar:** tras el siguiente ciclo debe aparecer `PDFs: N generados, M con error`:

```bash
pm2 logs app-jobs --nostream --lines 300 | grep -E "PDFs:|Corrida cortada|casos listos" | tail -5
```


---


## Comandos de apoyo (solo lectura)

**Ver todos los procesos:**

```bash
pm2 list
```

**Últimos errores de un proceso** (cambia `app-jobs` por el nombre):

```bash
pm2 logs app-jobs --err --nostream --lines 60
```

**Ver en qué puerto escucha cada proceso:**

```bash
ss -ltnp | grep node
```

**Qué `.env` de thor apuntan a producción de LexChains.** Enmascara las
contraseñas, pero revisa la salida antes de pegarla en un chat:

```bash
grep -niE 'lexchains\.co|142\.93\.59\.27' /home/desarrollo/*/.env | sed -E 's#(://[^:/@]+:)[^@]+@#\1***@#'
```

**Comparar la `JWT_KEY` de dos servicios** sin mostrarla (huellas iguales =
misma clave):

```bash
for d in app-jobs reportes; do echo -n "$d: "; grep -h '^JWT_KEY=' /home/desarrollo/$d/.env | sha256sum | cut -c1-12; done
```


---


## Para quien mantiene este repo


### Archivos

- `diagnostico.js` → Herramienta 1.
- `reglas.js` → decide qué es error real y qué falso positivo, y las pistas.
  Aquí se agregan reglas.
- `prueba-reglas.js` → prueba con líneas reales ya vistas. Se corre después de
  tocar `reglas.js`.
- `barrido-red.sh` → Herramienta 2. La lista de sitios está dentro, una línea
  por sitio.
- `aprobados-sin-correo.js` → Herramienta 3, paso 1.


### Agregar un falso positivo nuevo

1. Copia la línea que se marcó mal.
2. Agrégala en `prueba-reglas.js` con lo que **debería** dar
   (`'real'`, `'falso'` o `'nada'`).
3. Ajusta `clasifica()` en `reglas.js` hasta que pase.

Se prueba en tu PC, antes de copiar a thor:

```bash
cd G:\USA\lexchains.co\diagnostico-thor; node prueba-reglas.js
```

Debe decir `OK: <n> casos`.


### Reglas para no equivocarse

- En thor **no** se edita código para «probar». La configuración (`.env`) sí se
  ajusta a mano, **con copia antes**.
- Lo de la Sergio apunta a la Sergio y lo de LexChains a LexChains. Lo único que
  apunta a producción a propósito es `rues-search-by-queue` (RabbitMQ y Mongo).
- **Este repo es público** (`github.com/UnicornTechnologiesTeam/diagnostico-thor`):
  nunca subas contraseñas, claves, IPs internas ni el contenido de `reportes/`.
- No pegues contraseñas ni tokens en chats: usa los comandos que enmascaran.
