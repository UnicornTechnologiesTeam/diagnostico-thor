// Diagnostico de correos de la Sergio. Solo LEE. Se puede correr desde cualquier carpeta:
//
//   node /home/desarrollo/diagnostico-thor/correos.js
//
// Hace dos revisiones:
//   A. Casos APROBADOS a los que NO se les pidio el correo de aprobacion
//      (compara el log del API con la base de datos).
//   B. Correos FALLIDOS o PENDIENTES (registro email_audit de Mongo) y
//      destinatarios mal escritos (coma en lugar de punto, sin @, etc.).
//
// Opciones:
//   --solo=aprobados   solo la revision A
//   --solo=fallidos    solo la revision B
//   --dias=5           cuantos dias hacia atras mirar (por defecto 2)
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

let DIAS = 2;
let SOLO = null;
for (const a of process.argv.slice(2)) {
  let m;
  if (a === '--ayuda' || a === '-h') {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(0, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(0);
  } else if ((m = a.match(/^--dias=(\d+)$/))) DIAS = Math.max(1, +m[1]);
  else if ((m = a.match(/^--solo=(aprobados|fallidos)$/))) SOLO = m[1];
  else {
    console.error('Opcion desconocida: ' + a + '  (usa --ayuda)');
    process.exit(2);
  }
}

// Carga un modulo (pg, mongodb) desde la carpeta de otro proyecto.
function cargar(modulo, carpeta) {
  try {
    return require(require.resolve(modulo, { paths: [carpeta] }));
  } catch {
    throw new Error(`No encontre el modulo "${modulo}" en ${carpeta}/node_modules`);
  }
}

// Lee una variable del .env de otro proyecto (sin mostrarla).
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
const corto = (s, n) => (s && s.length > n ? s.slice(0, n) + '...' : s || '');
const titulo = (t) => console.log('\n' + '='.repeat(64) + '\n' + t + '\n' + '='.repeat(64));

// ---------------------------------------------------------------- A. Aprobados sin correo
async function revisionA() {
  titulo('A. CASOS APROBADOS SIN PEDIDO DE CORREO  (ultimos ' + DIAS + ' dia/s)');
  const fmt = (d) => String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0') + '/' + d.getUTCFullYear();
  const fechas = Array.from({ length: DIAS }, (_, i) => fmt(new Date(Date.now() - i * 86400000)));
  const RE_AP = /\[Nest\] \d+\s+- (\d\d\/\d\d\/\d{4}, \d+:\d\d:\d\d [AP]M).*POST \/workspace\/approve\/([0-9a-f-]{36})/;
  const RE_EM = /POST \/workspace\/send-approval-email\/([0-9a-f-]{36})/;

  const aprobados = new Map();
  const conCorreo = new Set();
  const rl = readline.createInterface({ input: fs.createReadStream(LOG), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!fechas.some((d) => line.includes(d))) continue;
    let m = line.match(RE_AP);
    if (m) {
      const a = aprobados.get(m[2]) || { veces: 0, ultima: '' };
      a.veces++;
      a.ultima = m[1];
      aprobados.set(m[2], a);
      continue;
    }
    m = line.match(RE_EM);
    if (m) conCorreo.add(m[1]);
  }

  const pendientes = [...aprobados.keys()].filter((id) => !conCorreo.has(id));
  console.log(`Dias (UTC): ${fechas.join(', ')}`);
  console.log(`OK dados: ${aprobados.size} | con pedido de correo: ${conCorreo.size} | SIN pedido de correo: ${pendientes.length}`);
  if (pendientes.length === 0) {
    console.log('Nada pendiente.');
    return 0;
  }

  const { Client } = cargar('pg', APP_JOBS);
  const c = new Client({ connectionString: leerEnv(APP_JOBS, 'POSTGRES_URL') });
  await c.connect();
  await c.query('set default_transaction_read_only = on');
  const r = await c.query(
    `select id, parameters->>'names' as nombre, workflow_status::text as estado, response_date from ${SCHEMA}.client_tbl where id = any($1::uuid[])`,
    [pendientes],
  );
  await c.end();

  let porEnviar = 0;
  const filas = pendientes.map((id) => {
    const db = r.rows.find((x) => x.id === id);
    const a = aprobados.get(id);
    const ok = db && db.estado === 'APPROVED';
    if (ok) porEnviar++;
    return {
      id,
      nombre: db ? db.nombre : '(no esta en la Sergio)',
      estado_bd: db ? db.estado : '-',
      aprobado_colombia: db && db.response_date ? colombia(db.response_date) : '-',
      intentos: a.veces,
      accion: ok ? 'ENVIAR CORREO' : 'revisar (no figura aprobado)',
    };
  });
  console.table(filas);
  if (porEnviar) console.log('Para reenviar: consola de la web (F12) con el comando de la guia, usando el id de arriba.');
  return porEnviar;
}

// ---------------------------------------------------------------- B. Fallidos / pendientes / mal escritos
const ESTADOS = {
  PENDING_PUBLISH: 'NO llego a la cola de RabbitMQ (app-jobs lo vuelve a publicar)',
  REPUBLISHING: 'app-jobs lo esta republicando (dura segundos)',
  SEND_FAILED: 'se intento enviar y FALLO (app-jobs reintenta, maximo 3 veces)',
  RETRY_QUEUED: 'en la cola esperando el resultado de un reintento',
  RESOLVED: 'enviado en un reintento, o reintentos agotados (mira la columna error)',
};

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
  if (!d.includes('@')) return 'no tiene @ (¿coma en vez de punto?)';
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
      out.push(`${dirs[i]}, ${dirs[i + 1]}  ->  ¿${dirs[i]}.${dirs[i + 1]}?`);
    }
  }
  return out;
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
  const cuenta = {};
  for (const d of docs) cuenta[d.status] = (cuenta[d.status] || 0) + 1;
  console.log('POR ESTADO:');
  for (const [e, n] of Object.entries(cuenta)) console.log(`  ${e}: ${n}  -> ${ESTADOS[e] || ''}`);

  console.log('\nULTIMOS 20:');
  console.table(
    docs.slice(0, 20).map((d) => ({
      hora_colombia: colombia(d.createdAt),
      tipo: d.type,
      para: corto(direcciones(d.to).join(' | '), 45),
      estado: d.status,
      reintentos: d.retryAttempts ?? 0,
      error: corto(d.error, 60),
    })),
  );

  const raros = [];
  for (const d of docs) {
    const dirs = direcciones(d.to);
    for (const x of dirs) {
      const m = motivo(x);
      if (m) raros.push({ hora_colombia: colombia(d.createdAt), tipo: d.type, direccion: x, problema: m });
    }
    for (const s of sugerencias(dirs)) raros.push({ hora_colombia: colombia(d.createdAt), tipo: d.type, direccion: '(varias)', problema: s });
  }
  console.log('\nDESTINATARIOS CON PROBLEMAS DE ESCRITURA:');
  if (raros.length === 0) console.log('  Ninguno: tienen forma de correo valida.');
  else console.table(raros);
  console.log('Nota: una direccion bien escrita pero que no existe (letras mal en el dominio) NO se detecta aqui:');
  console.log('Outlook la acepta y el rebote llega a la bandeja como «No se pudo entregar».');
  return docs.filter((d) => d.status !== 'RESOLVED').length + raros.length;
}

// ---------------------------------------------------------------- principal
(async () => {
  const resumen = [];
  let fallo = false;
  for (const [clave, fn, etiqueta] of [
    ['aprobados', revisionA, 'A. Aprobados sin correo por enviar'],
    ['fallidos', revisionB, 'B. Correos pendientes/fallidos o mal escritos'],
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
  process.exitCode = fallo ? 2 : hay ? 1 : 0;
})();
