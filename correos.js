// Diagnostico de correos de la Sergio. Solo LEE. Se puede correr desde cualquier carpeta:
//
//   node /home/desarrollo/diagnostico-thor/correos.js
//
// Hace dos revisiones:
//   A. Casos APROBADOS a los que NO se les pidio el correo de aprobacion
//      (compara el log del API con la base de datos).
//   B. Correos FALLIDOS o PENDIENTES (registro email_audit de Mongo): una ficha
//      por correo con su ID, el caso probable, la causa en español y, si el
//      destinatario esta mal escrito, un cuadro de ERROR DE TEXTO.
//
// Opciones:
//   --solo=aprobados   solo la revision A
//   --solo=fallidos    solo la revision B
//   --dias=5           cuantos dias hacia atras mirar (por defecto 2)
//   --comando          muestra siempre, al final, el comando para ENVIAR el correo
//                      (por defecto solo sale cuando hay correos por revisar)
//   --ayuda            esta ayuda
//
// Rutas (cambiables con variables de entorno): APP_JOBS (/home/desarrollo/app-jobs),
// NOTIF (/home/desarrollo/notificaciones), LOG (/root/.pm2/logs/api-principal-out.log).
const fs = require('fs');
const readline = require('readline');

const APP_JOBS = process.env.APP_JOBS || '/home/desarrollo/app-jobs';
const NOTIF = process.env.NOTIF || '/home/desarrollo/notificaciones';
const LOG = process.env.LOG || '/root/.pm2/logs/api-principal-out.log';
const SCHEMA = '"tenant-aca24624-3b73-4a53-8abe-31609309fed8"';
const MAX_FICHAS = 10;

// Comando para ENVIAR (o reenviar) el correo de aprobacion de un caso. Se pega en el NAVEGADOR, no en thor.
// Dos lineas para llenar (ID y CORREO); lo demas envia solo. Si no se cambian los dos textos AQUI_, no envia nada.
const COMANDO_ENVIO = `(()=>{
  const ID = 'AQUI_ID_DEL_CASO';
  const CORREO = 'AQUI_EL_CORREO';
  if (ID.includes('AQUI') || CORREO.includes('AQUI')) { console.log('Falta cambiar el ID y el CORREO. No se envio nada.'); return; }
  fetch('/app-server/workspace/send-approval-email/' + ID, { method: 'POST', headers: { 'Content-Type': 'application/json', AUTHORIZATION: localStorage.getItem('token') }, body: JSON.stringify({ customRecipient: CORREO }) }).then(r => r.json()).then(console.log);
})()`;

let DIAS = 2;
let SOLO = null;
let SIEMPRE_COMANDO = false;
for (const a of process.argv.slice(2)) {
  let m;
  if (a === '--ayuda' || a === '-h') {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(0, 23).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(0);
  } else if (a === '--comando') SIEMPRE_COMANDO = true;
  else if ((m = a.match(/^--dias=(\d+)$/))) DIAS = Math.max(1, +m[1]);
  else if ((m = a.match(/^--solo=(aprobados|fallidos)$/))) SOLO = m[1];
  else {
    console.error('Opcion desconocida: ' + a + '  (usa --ayuda)');
    process.exit(2);
  }
}

// ---------------------------------------------------------------- utilidades
function cargar(modulo, carpeta) {
  try {
    return require(require.resolve(modulo, { paths: [carpeta] }));
  } catch {
    throw new Error(`No encontre el modulo "${modulo}" en ${carpeta}/node_modules`);
  }
}

function leerEnv(carpeta, clave) {
  let texto;
  try {
    texto = fs.readFileSync(carpeta + '/.env', 'utf8');
  } catch {
    throw new Error(`No pude leer ${carpeta}/.env`);
  }
  const m = texto.match(new RegExp('^' + clave + '=(.*)$', 'm'));
  if (!m) throw new Error(`No encontre ${clave} en ${carpeta}/.env`);
  return m[1].trim().replace(/^["']|["']$/g, '');
}

const colombia = (d) => new Date(new Date(d).getTime() - 5 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
// Los logs de pm2 traen codigos de color (ANSI): se quitan para no pintar la terminal ni romper la lectura.
const sinAnsi = (s) => String(s == null ? '' : s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const corto = (s, n) => {
  const t = sinAnsi(s);
  return t.length > n ? t.slice(0, n) + '...' : t;
};
const titulo = (t) => console.log('\n' + '='.repeat(66) + '\n' + t + '\n' + '='.repeat(66));

// Cuadro de texto con borde. lineas = array de strings.
function caja(encabezado, lineas) {
  const ancho = Math.max(encabezado.length, ...lineas.map((l) => l.length)) + 2;
  const borde = '+' + '-'.repeat(ancho + 2) + '+';
  const fila = (t) => '| ' + t.padEnd(ancho) + ' |';
  console.log('\n' + borde);
  console.log(fila(encabezado));
  console.log('+' + '-'.repeat(ancho + 2) + '+');
  for (const l of lineas) console.log(fila(l));
  console.log(borde);
}

// ---------------------------------------------------------------- lectura del log del API (una sola vez)
let cacheLog = null;
async function leerLog() {
  if (cacheLog) return cacheLog;
  const fmt = (d) => String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0') + '/' + d.getUTCFullYear();
  const fechas = Array.from({ length: DIAS }, (_, i) => fmt(new Date(Date.now() - i * 86400000)));
  const RE_AP = /\[Nest\] \d+\s+- (\d\d\/\d\d\/\d{4}, \d+:\d\d:\d\d [AP]M).*POST \/workspace\/approve\/([0-9a-f-]{36})/;
  const RE_EM = /\[Nest\] \d+\s+- (\d\d)\/(\d\d)\/(\d{4}), (\d+):(\d\d):(\d\d) ([AP])M.*POST \/workspace\/send-approval-email\/([0-9a-f-]{36})/;

  const r = { fechas, aprobados: new Map(), conCorreo: new Set(), pedidos: [], sueltos: 0, lineasSueltas: [] };
  const rl = readline.createInterface({ input: fs.createReadStream(LOG), crlfDelay: Infinity });
  for await (const crudo of rl) {
    const line = sinAnsi(crudo);
    // El ultimo OK que hay en el log, de cualquier fecha (ayuda a ver si el log se roto o cambio de ruta).
    if (line.includes('POST /workspace/approve/')) {
      const u = line.match(RE_AP);
      if (u) r.ultimoOk = u[1];
    }
    if (!fechas.some((d) => line.includes(d))) continue;
    let m = line.match(RE_AP);
    if (m) {
      const a = r.aprobados.get(m[2]) || { veces: 0, ultima: '' };
      a.veces++;
      a.ultima = m[1];
      r.aprobados.set(m[2], a);
      continue;
    }
    m = line.match(RE_EM);
    if (m) {
      let h = +m[4] % 12;
      if (m[7] === 'P') h += 12;
      r.conCorreo.add(m[8]);
      r.pedidos.push({ ms: Date.UTC(+m[3], +m[1] - 1, +m[2], h, +m[5], +m[6]), id: m[8] });
      continue;
    }
    // Lineas de approve que no pude leer con el formato esperado (por si el formato cambia).
    if (/POST \/workspace\/approve\//.test(line)) {
      r.sueltos++;
      if (r.lineasSueltas.length < 2) r.lineasSueltas.push(line.slice(0, 150));
    }
  }
  const st = fs.statSync(LOG);
  r.archivo = `${LOG} (${(st.size / 1048576).toFixed(1)} MB, modificado ${colombia(st.mtime)} hora Colombia)`;
  cacheLog = r;
  return r;
}

// ---------------------------------------------------------------- A. Aprobados sin correo
async function revisionA() {
  titulo('A. CASOS APROBADOS SIN PEDIDO DE CORREO  (ultimos ' + DIAS + ' dia/s)');
  const l = await leerLog();
  const pendientes = [...l.aprobados.keys()].filter((id) => !l.conCorreo.has(id));
  console.log(`Log revisado: ${l.archivo}`);
  console.log(`Dias (UTC): ${l.fechas.join(', ')}`);
  console.log(`OK dados: ${l.aprobados.size} | pedidos de correo: ${l.conCorreo.size} | OK SIN pedido de correo: ${pendientes.length}`);
  if (l.sueltos > 0) {
    console.log(`AVISO: hay ${l.sueltos} linea/s de "approve" que no pude leer (formato distinto). Ejemplo:`);
    for (const x of l.lineasSueltas) console.log('   ' + x);
  }
  if (l.aprobados.size === 0 && l.conCorreo.size > 0) {
    console.log('AVISO: hay pedidos de correo pero NINGUN OK en estos dias. Puede que el log se haya');
    console.log('       rotado (mira la fecha de modificacion de arriba) o que los OK vengan por otra ruta.');
    console.log(`       Ultimo OK que aparece en el log (UTC): ${l.ultimoOk || 'ninguno en todo el archivo'}`);
  }
  if (pendientes.length === 0) {
    console.log('Nada pendiente.');
    return 0;
  }

  const { Client } = cargar('pg', APP_JOBS);
  const c = new Client({ connectionString: leerEnv(APP_JOBS, 'POSTGRES_URL') });
  await c.connect();
  await c.query('set default_transaction_read_only = on');
  const r = await c.query(
    `select id, coalesce(parameters->>'names', parameters->>'bussiness_name') as nombre, workflow_status::text as estado, response_date from ${SCHEMA}.client_tbl where id = any($1::uuid[])`,
    [pendientes],
  );
  await c.end();

  let porEnviar = 0;
  const filas = pendientes.map((id) => {
    const db = r.rows.find((x) => x.id === id);
    const a = l.aprobados.get(id);
    const ok = db && db.estado === 'APPROVED';
    if (ok) porEnviar++;
    return {
      id_del_caso: id,
      nombre: db ? db.nombre : '(no esta en la Sergio)',
      estado_bd: db ? db.estado : '-',
      aprobado_colombia: db && db.response_date ? colombia(db.response_date) : '-',
      intentos: a.veces,
      accion: ok ? 'ENVIAR CORREO' : 'revisar (no figura aprobado)',
    };
  });
  console.table(filas);
  if (porEnviar) console.log('Para reenviar: consola de la web (F12) con el comando de la guia, usando el id_del_caso.');
  return porEnviar;
}

// ---------------------------------------------------------------- B. Fallidos / pendientes / mal escritos
const TIPOS = {
  WORKSPACE_APPROVAL: 'Aprobacion de caso',
  WORKSPACE_CLARIFICATION: 'Aclaracion de un caso',
  WORKSPACE_MISSING_DOCS: 'Solicitud de documentos',
  REPORT_DOWNLOAD_LINK: 'Enlace de descarga de reporte',
};

const ESTADOS = {
  PENDING_PUBLISH: 'NO llego a la cola (app-jobs lo vuelve a publicar)',
  REPUBLISHING: 'app-jobs lo esta republicando (dura segundos)',
  SEND_FAILED: 'FALLO al enviar (app-jobs lo reintenta, maximo 3 veces)',
  RETRY_QUEUED: 'en la cola esperando el resultado de un reintento',
  RESOLVED: 'cerrado (salio en un reintento o se agotaron los reintentos)',
};

// Causas conocidas, en español. Un error puede traer varias (cada proveedor falla por su lado).
const CAUSAS = [
  [/ErrorInvalidRecipients|is not resolved/i, 'Outlook rechazo el mensaje: un destinatario esta mal escrito'],
  [/invalid_grant/i, 'Gmail (cuenta tecnica): la autorizacion vencio o fue revocada (invalid_grant); hay que renovarla'],
  [/resend[^|]*(validation|invalid)/i, 'Resend rechazo los datos del correo (suele ser un destinatario invalido)'],
  [/ErrorItemNotFound/i, 'Outlook ya no encuentra el correo original (¿lo movieron de carpeta?)'],
  [/InefficientFilter/i, 'Outlook rechazo la busqueda del hilo (defecto conocido)'],
  [/ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i, 'no se pudo conectar con un servicio de correo'],
  [/rabbit/i, 'RabbitMQ no disponible'],
];
function causas(error) {
  if (!error) return ['(sin detalle)'];
  const out = CAUSAS.filter(([re]) => re.test(error)).map(([, t]) => t);
  return out.length ? out : ['Error sin clasificar: ' + corto(error, 90)];
}

function direcciones(para) {
  const lista = Array.isArray(para) ? para : [para];
  return lista
    .filter((x) => typeof x === 'string')
    .flatMap((x) => x.split(/[;,]/))
    .map((x) => x.trim())
    .filter(Boolean);
}

function motivo(d) {
  if (/\s/.test(d)) return 'tiene espacios';
  if (!d.includes('@')) return 'falta el @ (¿coma en vez de punto?)';
  if ((d.match(/@/g) || []).length > 1) return 'tiene mas de un @';
  const [local, dominio] = d.split('@');
  if (!local) return 'falta lo de antes del @';
  if (!dominio) return 'falta el dominio despues del @';
  if (!dominio.includes('.')) return 'el dominio no tiene punto';
  if (/\.\./.test(d) || /^\./.test(local) || /\.$/.test(dominio) || /\.$/.test(local)) return 'puntos mal puestos';
  return null;
}

function sugerencias(dirs) {
  const out = [];
  for (let i = 0; i < dirs.length - 1; i++) {
    if (!dirs[i].includes('@') && /^[\w-]+$/.test(dirs[i]) && dirs[i + 1].includes('@') && !motivo(dirs[i + 1])) {
      out.push(`${dirs[i]}.${dirs[i + 1]}`);
    }
  }
  return out;
}

// Para cada correo de aprobacion busca a que caso pertenece. Tres caminos, del mas seguro al menos:
//   1) el id del correo original (payload.messageId) coincide con parameters.message_id del caso  -> SEGURO
//   2) el pedido de correo que llego al API justo antes del fallo (log)                           -> probable
//   3) casos aprobados en los 15 minutos anteriores al fallo (base de datos)                      -> candidatos
async function ubicarCasos(datos, log) {
  const aprob = datos.filter((x) => x.d.type === 'WORKSPACE_APPROVAL');
  if (aprob.length === 0) return;
  let c = null;
  try {
    const { Client } = cargar('pg', APP_JOBS);
    c = new Client({ connectionString: leerEnv(APP_JOBS, 'POSTGRES_URL') });
    await c.connect();
    await c.query('set default_transaction_read_only = on');
  } catch {
    c = null; /* sin base de datos: solo se usa el log */
  }
  const campos = `id, coalesce(parameters->>'names', parameters->>'bussiness_name') as nombre, response_date`;
  for (const x of aprob) {
    const t = new Date(x.d.createdAt).getTime();
    const orig = x.d.payload && x.d.payload.messageId;
    try {
      if (c && orig) {
        const r = await c.query(`select ${campos} from ${SCHEMA}.client_tbl where parameters->>'message_id' = $1 limit 3`, [orig]);
        if (r.rows.length) {
          x.caso = { nivel: 'seguro', casos: r.rows };
          continue;
        }
      }
      const pedido = log && log.pedidos.filter((p) => p.ms <= t + 10000 && t - p.ms <= 180000).sort((a, b) => b.ms - a.ms)[0];
      if (pedido) {
        let fila = { id: pedido.id, nombre: null, response_date: null };
        if (c) {
          const r = await c.query(`select ${campos} from ${SCHEMA}.client_tbl where id = $1`, [pedido.id]);
          if (r.rows[0]) fila = r.rows[0];
        }
        x.caso = { nivel: 'probable', casos: [fila] };
        continue;
      }
      if (c) {
        const r = await c.query(
          `select ${campos} from ${SCHEMA}.client_tbl where workflow_status::text = 'APPROVED' and response_date between $1 and $2 order by response_date desc limit 5`,
          [new Date(t - 15 * 60000), new Date(t + 60000)],
        );
        if (r.rows.length === 1) x.caso = { nivel: 'unico', casos: r.rows };
        else if (r.rows.length > 1) x.caso = { nivel: 'candidatos', casos: r.rows };
      }
    } catch {
      /* este correo queda sin caso */
    }
  }
  if (c) await c.end().catch(() => {});
}

async function revisionB() {
  titulo('B. CORREOS FALLIDOS O PENDIENTES  (ultimos ' + DIAS + ' dia/s, hora Colombia)');
  const { MongoClient } = cargar('mongodb', NOTIF);
  const cliente = new MongoClient(leerEnv(NOTIF, 'MONGO_AUDIT_URI'));
  await cliente.connect();
  const desde = new Date(Date.now() - DIAS * 86400000);
  const docs = await cliente.db().collection('email_audit').find({ createdAt: { $gte: desde } }).sort({ createdAt: -1 }).limit(300).toArray();
  await cliente.close();

  if (docs.length === 0) {
    console.log('Sin registros: no hay correos fallidos ni pendientes en ese periodo.');
    return 0;
  }

  // Cada correo: destinatarios con problemas de escritura.
  let log = null;
  try {
    log = await leerLog();
  } catch {
    /* sin log no hay caso por el pedido de correo */
  }
  const datos = docs.map((d) => {
    const dirs = direcciones(d.to);
    const raros = dirs.map((x) => ({ x, m: motivo(x) })).filter((y) => y.m);
    return { d, dirs, raros, sugs: sugerencias(dirs), caso: null };
  });
  await ubicarCasos(datos.slice(0, MAX_FICHAS), log);

  // Resumen por estado
  const cuenta = {};
  for (const d of docs) cuenta[d.status] = (cuenta[d.status] || 0) + 1;
  console.log('RESUMEN POR ESTADO:');
  for (const [e, n] of Object.entries(cuenta)) console.log(`  ${e}: ${n}  -> ${ESTADOS[e] || ''}`);

  // Cuadro de ERROR DE TEXTO
  const conTexto = datos.filter((x) => x.raros.length > 0);
  if (conTexto.length > 0) {
    const lineas = [];
    for (const x of conTexto) {
      lineas.push(`Correo ${corto(x.d.messageId || '(sin id)', 36)}   ${colombia(x.d.createdAt)}`);
      for (const r of x.raros) lineas.push(`   "${r.x}"  ->  ${r.m}`);
      for (const s of x.sugs) lineas.push(`   ¿Quisieron escribir:  ${s}  ?`);
      lineas.push('');
    }
    lineas.pop();
    caja('ERROR DE TEXTO EN EL DESTINATARIO  (el correo NO sale hasta corregirlo)', lineas);
  } else {
    console.log('\nERROR DE TEXTO: ninguno (los destinatarios tienen forma de correo valida).');
  }

  // Fichas
  const mostrar = datos.slice(0, MAX_FICHAS);
  console.log(mostrar.length === datos.length ? `\nFICHAS (${datos.length}):` : `\nFICHAS (los ${mostrar.length} mas recientes de ${datos.length}):`);
  mostrar.forEach((x, i) => {
    const d = x.d;
    console.log('\n' + '-'.repeat(66));
    console.log(`CORREO ${i + 1} de ${mostrar.length}${x.raros.length ? '     *** ERROR DE TEXTO ***' : ''}`);
    console.log(`  Hora (Colombia):  ${colombia(d.createdAt)}`);
    console.log(`  Tipo:             ${TIPOS[d.type] || d.type}`);
    console.log(`  Para:             ${x.dirs.join('  |  ') || '(vacio)'}`);
    console.log(`  Estado:           ${d.status} - ${ESTADOS[d.status] || ''}`);
    if (d.retryAttempts !== undefined) console.log(`  Reintentos:       ${d.retryAttempts} de 3`);
    console.log(`  ID del correo:    ${d.messageId || '(sin id)'}    <- sirve para buscarlo en el log de notificaciones`);
    if (d.type === 'WORKSPACE_APPROVAL') {
      const k = x.caso;
      const hora = (f) => (f ? colombia(f).slice(11) : '-');
      if (!k) {
        console.log('  ID del caso:      no se pudo ubicar (ni por el correo original, ni por el log, ni por los OK cercanos)');
      } else if (k.nivel === 'candidatos') {
        console.log('  ID del caso:      no es seguro. Estos casos se aprobaron poco antes del fallo:');
        for (const c of k.casos) console.log(`       - ${c.id}   ${c.nombre || '(sin nombre)'}   aprobado a las ${hora(c.response_date)}`);
      } else {
        const c = k.casos[0];
        console.log(`  ID del caso:      ${c.id}   (${{ seguro: 'SEGURO: coincide con el correo original', probable: 'probable: por el pedido de correo que llego antes del fallo', unico: 'probable: es el unico caso aprobado en los 15 minutos anteriores al fallo' }[k.nivel]})`);
        console.log(`  Persona:          ${c.nombre || '(sin nombre)'}${c.response_date ? '   aprobado a las ' + hora(c.response_date) : ''}`);
      }
    }
    console.log('  Causa:');
    for (const c of causas(d.error)) console.log('     - ' + c);
    let que;
    if (x.raros.length) que = 'Corregir la direccion y reenviar el correo (paso 6 de la guia, consola de la web).';
    else if (d.status === 'PENDING_PUBLISH') que = 'Esperar: app-jobs lo vuelve a publicar. Si pasan 10 minutos, revisar RabbitMQ.';
    else if (d.status === 'SEND_FAILED' || d.status === 'RETRY_QUEUED') que = 'app-jobs lo reintenta. Si agota los reintentos, reenviarlo a mano.';
    else que = 'Cerrado. Si la persona no lo recibio, reenviarlo a mano.';
    console.log('  Que hacer:        ' + que);
  });
  console.log('\n' + '-'.repeat(66));
  console.log('Nota: una direccion bien escrita pero que no existe (letras mal en el dominio) NO se detecta aqui:');
  console.log('Outlook la acepta y el rebote llega a la bandeja como «No se pudo entregar».');
  return datos.filter((x) => x.d.status !== 'RESOLVED').length + conTexto.filter((x) => x.d.status === 'RESOLVED').length;
}

// ---------------------------------------------------------------- comando para enviar el correo
function mostrarComandoEnvio() {
  caja('COMANDO PARA ENVIAR (O REENVIAR) EL CORREO DE UN CASO', [
    'Este comando ENVIA el correo de aprobacion de verdad.',
    'Se pega en el NAVEGADOR (F12 -> pestana Console), NO en thor.',
    'Si no deja pegar, escribe  allow pasting  y Enter; luego pega.',
    '',
    'ANTES DE PEGARLO, cambia solo 2 textos (estan al principio):',
    '  AQUI_ID_DEL_CASO  ->  el ID del CASO (NO el id del correo).',
    '                        Sale en id_del_caso (bloque A) o en "ID del caso" (fichas).',
    '  AQUI_EL_CORREO    ->  el correo al que debe llegar.',
    '',
    'Deja las comillas. Lo demas no se toca: el comando envia solo.',
    'Si no cambias los dos textos, NO envia nada.',
    'Enviarlo una sola vez por caso. Si el caso no es seguro, confirmalo antes.',
  ]);
  console.log('\nCOPIA DESDE AQUI (cambia el ID y el CORREO):\n');
  console.log(COMANDO_ENVIO);
  console.log('');
}

// ---------------------------------------------------------------- principal
(async () => {
  const resumen = [];
  let fallo = false;
  for (const [clave, fn, etiqueta] of [
    ['aprobados', revisionA, 'A. Aprobados sin correo por enviar'],
    ['fallidos', revisionB, 'B. Correos pendientes, fallidos o con error de texto'],
  ]) {
    if (SOLO && SOLO !== clave) continue;
    try {
      resumen.push([etiqueta, await fn()]);
    } catch (e) {
      fallo = true;
      console.log('\nNo se pudo hacer la revision ' + etiqueta.charAt(0) + ': ' + e.message);
      resumen.push([etiqueta, 'ERROR']);
    }
  }
  titulo('RESUMEN');
  for (const [e, n] of resumen) console.log(`  ${e}: ${n === 'ERROR' ? 'NO SE PUDO REVISAR' : n}`);
  const hay = resumen.some(([, n]) => n === 'ERROR' || n > 0);
  console.log(hay ? '\n>> HAY CORREOS QUE REVISAR (ver arriba).' : '\n>> Todo en orden: no hay correos pendientes ni mal escritos.');
  if (hay || SIEMPRE_COMANDO) mostrarComandoEnvio();
  process.exitCode = fallo ? 2 : hay ? 1 : 0;
})();
