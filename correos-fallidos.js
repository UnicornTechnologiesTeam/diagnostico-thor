// Correos que NO salieron o siguen pendientes, y destinatarios mal escritos.
// Lee la coleccion email_audit de Mongo (solo lee). Se corre desde la carpeta de
// notificaciones, que tiene su .env (MONGO_AUDIT_URI) y el modulo mongodb:
//
//   cd /home/desarrollo/notificaciones && NODE_PATH=$PWD/node_modules node /home/desarrollo/diagnostico-thor/correos-fallidos.js [dias]
//
// dias = cuantos dias hacia atras mirar (por defecto 2). email_audit guarda solo
// fallos y pendientes (no los envios buenos) y se borra sola a los 5 dias.
const fs = require('fs');
const { MongoClient } = require('mongodb');

const DIAS = Number(process.argv[2]) || 2;
const ESTADOS = {
  PENDING_PUBLISH: 'NO llego a la cola de RabbitMQ (app-jobs lo vuelve a publicar)',
  REPUBLISHING: 'app-jobs lo esta republicando (dura segundos)',
  SEND_FAILED: 'se intento enviar y FALLO (app-jobs lo reintenta, maximo 3 veces)',
  RETRY_QUEUED: 'en la cola esperando el resultado de un reintento',
  RESOLVED: 'enviado en un reintento, o reintentos agotados (mira la columna error)',
};

// Hora de Colombia (UTC-5) a partir de una fecha.
const col = (d) => new Date(new Date(d).getTime() - 5 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
const corto = (s, n) => (s && s.length > n ? s.slice(0, n) + '...' : s || '');

// Separa la lista de destinatarios (texto o lista) en direcciones sueltas.
function direcciones(para) {
  const lista = Array.isArray(para) ? para : [para];
  return lista
    .filter((x) => typeof x === 'string')
    .flatMap((x) => x.split(/[;,]/))
    .map((x) => x.trim())
    .filter(Boolean);
}

// null si la direccion esta bien; si no, el motivo.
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

// Si hay una direccion sin @ seguida de una con @, lo mas probable es una coma en lugar de un punto.
function sugerencias(dirs) {
  const out = [];
  for (let i = 0; i < dirs.length - 1; i++) {
    if (!dirs[i].includes('@') && /^[\w-]+$/.test(dirs[i]) && dirs[i + 1].includes('@') && !motivo(dirs[i + 1])) {
      out.push(`${dirs[i]}, ${dirs[i + 1]}  ->  ¿${dirs[i]}.${dirs[i + 1]}?`);
    }
  }
  return out;
}

(async () => {
  let texto = '';
  try {
    texto = fs.readFileSync('.env', 'utf8');
  } catch {
    throw new Error('No hay .env aqui: corre este script DESDE la carpeta /home/desarrollo/notificaciones');
  }
  const env = texto.match(/^MONGO_AUDIT_URI=(.*)$/m);
  if (!env) throw new Error('No encontre MONGO_AUDIT_URI en el .env de esta carpeta (¿es la de notificaciones?)');
  const cliente = new MongoClient(env[1].trim().replace(/^["']|["']$/g, ''));
  await cliente.connect();
  const desde = new Date(Date.now() - DIAS * 86400000);
  const docs = await cliente.db().collection('email_audit').find({ createdAt: { $gte: desde } }).sort({ createdAt: -1 }).limit(300).toArray();
  await cliente.close();

  console.log(`\n=== email_audit: ultimos ${DIAS} dia(s) (horas en Colombia) ===`);
  if (docs.length === 0) {
    console.log('Sin registros: no hay correos fallidos ni pendientes en ese periodo.');
    return;
  }

  const cuenta = {};
  for (const d of docs) cuenta[d.status] = (cuenta[d.status] || 0) + 1;
  console.log('\nPOR ESTADO:');
  for (const [e, n] of Object.entries(cuenta)) console.log(`  ${e}: ${n}  -> ${ESTADOS[e] || ''}`);

  console.log('\nULTIMOS 20:');
  console.table(
    docs.slice(0, 20).map((d) => ({
      hora_colombia: col(d.createdAt),
      tipo: d.type,
      para: corto(direcciones(d.to).join(' | '), 45),
      estado: d.status,
      intentos: d.attempts ?? 0,
      reintentos: d.retryAttempts ?? 0,
      error: corto(d.error, 60),
    })),
  );

  const raros = [];
  for (const d of docs) {
    const dirs = direcciones(d.to);
    for (const x of dirs) {
      const m = motivo(x);
      if (m) raros.push({ hora_colombia: col(d.createdAt), tipo: d.type, direccion: x, problema: m });
    }
    for (const s of sugerencias(dirs)) raros.push({ hora_colombia: col(d.createdAt), tipo: d.type, direccion: '(varias)', problema: s });
  }
  console.log('\nDESTINATARIOS CON PROBLEMAS DE ESCRITURA:');
  if (raros.length === 0) console.log('  Ninguno: los destinatarios tienen forma de correo valida.');
  else console.table(raros);
  console.log('\nNota: una direccion bien escrita pero que no existe (dominio con error de letras) NO se detecta aqui:');
  console.log('Outlook la acepta y el rebote llega a la bandeja como «No se pudo entregar».\n');
})().catch((e) => {
  console.log('Error:', e.message);
  process.exit(1);
});
