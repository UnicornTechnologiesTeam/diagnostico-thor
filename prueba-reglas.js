'use strict';
// Prueba de las reglas con lineas REALES vistas en thor.
// Uso: node prueba-reglas.js   (sale con codigo 1 si algun caso falla)
const { amplio, clasifica } = require('./reglas');

// [linea, esperado]  esperado: 'real' | 'falso' | 'nada' (ni se marca)
const CASOS = [
  ['[Nest] 2554368  - 11/17/2026, 5:38:15 PM     LOG [RouterExplorer] Mapped {/terrorist-data/sync, POST} route +0ms', 'falso'],
  ['provisioning_error: null,', 'falso'],
  ['WorkspaceConnectionEntity {', 'nada'],
  ['2026-11-17 18:30:01,501 [INFO] df -h (tmpfs):', 'falso'],
  ['[Nest] LOG [CronManagerService] process_workspace_emails: terminó en 503 ms', 'falso'],
  ['[Nest] LOG [CronManagerService] trigger_rues_failed_queue: terminó en 5 ms', 'falso'],
  ['[Cron] === Iniciando ciclo sobre RUES_API_CALL_FAILED ===', 'falso'],
  ['[Nest] LOG [GeneratePendingPdfsTask] PDFs: 0 generados, 222 con error', 'real'],
  ['[Nest] LOG [GeneratePendingPdfsTask] PDFs: 5 generados, 0 con error', 'falso'],
  ['[Nest] WARN [GeneratePendingPdfsTask] [X] PDF del caso 2f31c0b2 falló: api-reportes respondió 404: {"allow":false}', 'real'],
  ['[Cron] → Reintentando RUES para 901601841 (falló originalmente en: getInfo)', 'real'],
  ['WARN [AccessGuard] 403 dependencia: x@y (ADMIN, dep a) pidio b en GET /dependences', 'real'],
  ['HttpException: request failed with status 502 en /pdf', 'real'],
  ['Error: ECONNREFUSED 10.0.0.1:443', 'real'],
  ['[Nest] LOG [NestApplication] Nest application successfully started +1ms', 'nada'],
  ['WebSocket connection failed: Unexpected response code: 502', 'real'],
  // 17-nov-2026, api-principal y cruce-secundario en thor
  ['at Function.generate (/home/desarrollo/api/node_modules/.pnpm/openai@4.76.3/node_modules/openai/src/error.ts:84:14)', 'falso'],
  ["type: 'invalid_request_error',", 'falso'],
  ['error: {', 'falso'],
  ['Error with gpt: NotFoundError: 404 The model `gpt-4` has been deprecated', 'real'],
  ['Error trying Groq model groq/compound: 404 The model `groq/compound` does not exist', 'real'],
  ['ERROR [PoliciaService] [Network Request Failed] URL: https://antecedentes.policia.gov.co/x | Error: net::ERR_ABORTED', 'real'],
  ['ERROR [PoliciaService] [Browser Console Error] Failed to load resource: the server responded with a status of 403 ()', 'real'],
  ["ERROR [FailedSearchQueueService] No se pudo encolar el reintento: No hay canal activo de RabbitMQ para la cola 'X'", 'real'],
];

// Pistas de los fallos de correo (27-nov-2026, notificaciones en thor).
const { pista } = require('./reglas');
const PISTAS = [
  ['WARN Outlook nuevo correo aprobacion - fallo: ErrorInvalidRecipients Recipient henry is not resolved', 'mal escrito'],
  ['WARN Correo fallido (WORKSPACE_APPROVAL -> henry, becerra@usa.edu.co) redirigido a germanjimenez@x.com', 'NO le llego'],
  ['WARN Outlook reply (msgId) aprobacion - fallo: 404 ErrorItemNotFound', 'carpeta'],
  ['WARN Outlook reply (conversationId) aprobacion - fallo: 400 InefficientFilter', 'conversacion'],
];
let fallosPista = 0;
for (const [linea, texto] of PISTAS) {
  const p = pista(linea);
  if (!p || !p.includes(texto)) {
    fallosPista++;
    console.log(`FALLA pista: esperaba algo con "${texto}", dio ${p} -> ${linea}`);
  }
}

// Fechas de linea (para separar errores viejos de los actuales).
const { fechaLinea } = require('./reglas');
const FECHAS = [
  ['[Nest] 2545538  - 11/17/2026, 7:15:26 PM     LOG x', new Date(2026, 10, 17, 19, 15, 26)],
  ['[Nest] 2545538  - 11/17/2026, 12:05:00 AM    LOG x', new Date(2026, 10, 17, 0, 5, 0)],
  ['[Nest] 2545538  - 11/17/2026, 12:30:00 PM    LOG x', new Date(2026, 10, 17, 12, 30, 0)],
  ['2026-11-17 19:45:03,500 [INFO] x', new Date(2026, 10, 17, 19, 45, 3)],
  ['sin fecha aqui', null],
];
let fallosFecha = 0;
for (const [l, esp] of FECHAS) {
  const f = fechaLinea(l);
  const ok = esp === null ? f === null : f && f.getTime() === esp.getTime();
  if (!ok) {
    fallosFecha++;
    console.log(`FALLA fecha: ${l} -> ${f}`);
  }
}

let fallos = 0;
for (const [linea, esperado] of CASOS) {
  let obtenido;
  if (!amplio(linea)) obtenido = 'nada';
  else obtenido = clasifica(linea).real ? 'real' : 'falso';
  if (obtenido !== esperado) {
    fallos++;
    console.log(`FALLA: esperaba ${esperado}, dio ${obtenido} -> ${linea}`);
  }
}
const total = fallos + fallosFecha + fallosPista;
console.log(total ? `${total} caso(s) fallaron` : `OK: ${CASOS.length} casos de reglas, ${FECHAS.length} de fechas y ${PISTAS.length} de pistas`);
process.exit(total ? 1 : 0);
