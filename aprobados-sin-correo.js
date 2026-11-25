const fs = require('fs');
const readline = require('readline');
const { Client } = require('pg');

// Casos aprobados (POST /workspace/approve/<id>) a los que NO se les pidio el correo
// (POST /workspace/send-approval-email/<id>) hoy o ayer (el log va en UTC). Solo lee.
const LOG = process.env.LOG || '/root/.pm2/logs/api-principal-out.log';
const SCHEMA = '"tenant-aca24624-3b73-4a53-8abe-31609309fed8"';
const fmt = (d) =>
  String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0') + '/' + d.getUTCFullYear();
const DIAS = [fmt(new Date()), fmt(new Date(Date.now() - 86400000))];
const RE_AP = /\[Nest\] \d+\s+- (\d\d\/\d\d\/\d{4}, \d+:\d\d:\d\d [AP]M).*POST \/workspace\/approve\/([0-9a-f-]{36})/;
const RE_EM = /POST \/workspace\/send-approval-email\/([0-9a-f-]{36})/;

(async () => {
  const aprobados = new Map();
  const conCorreo = new Set();
  const rl = readline.createInterface({ input: fs.createReadStream(LOG), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!DIAS.some((d) => line.includes(d))) continue;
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
  console.log('Dias revisados (UTC): ' + DIAS.join(', '));
  console.log('Aprobaciones: ' + aprobados.size + ' | con pedido de correo: ' + conCorreo.size + ' | SIN pedido de correo: ' + pendientes.length);
  if (pendientes.length === 0) {
    console.log('Nada pendiente.');
    return;
  }

  const env = fs.readFileSync('.env', 'utf8').match(/^POSTGRES_URL=(.*)$/m);
  if (!env) throw new Error('No encontre POSTGRES_URL en .env');
  const c = new Client({ connectionString: env[1].trim().replace(/^["']|["']$/g, '') });
  await c.connect();
  await c.query('set default_transaction_read_only = on');
  const r = await c.query(
    `select id, parameters->>'names' as nombre, workflow_status::text as estado, response_date from ${SCHEMA}.client_tbl where id = any($1::uuid[])`,
    [pendientes],
  );
  await c.end();

  const filas = pendientes.map((id) => {
    const db = r.rows.find((x) => x.id === id);
    const a = aprobados.get(id);
    return {
      id,
      nombre: db ? db.nombre : '(no esta en la Sergio)',
      estado_bd: db ? db.estado : '-',
      aprobado_utc: db && db.response_date ? new Date(db.response_date).toISOString().replace('T', ' ').slice(0, 19) : '-',
      intentos: a.veces,
      ultimo_intento_log: a.ultima,
      accion: db && db.estado === 'APPROVED' ? 'ENVIAR CORREO' : 'revisar (no figura aprobado)',
    };
  });
  console.table(filas);
})().catch((e) => {
  console.log('Error:', e.message);
  process.exit(1);
});
