// Conexión a PostgreSQL (Neon) y esquema de la web.
//  - DATABASE_URL la crea Vercel al conectar Neon al proyecto.
//  - Las tablas se crean solas la primera vez (CREATE TABLE IF NOT EXISTS) y los datos que estaban en
//    documentos JSON (pagos.json, script/keys.json, clientes.json) se copian una sola vez a sus tablas.
//  - Reintenta los fallos de red y el «despertar» de Neon (el plan gratis duerme la base tras unos minutos sin uso).
const url = () => (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
export const hayBase = () => !!url();

const st = (globalThis.__jxDb ||= { sql: null, listo: null });

const ESQUEMA = [
  `CREATE TABLE IF NOT EXISTS jx_kv (nombre text PRIMARY KEY, data jsonb, version bigint NOT NULL DEFAULT 1, actualizado timestamptz NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS jx_pagos (
     id text PRIMARY KEY, uid text, metodo text, estado text NOT NULL, intentos int NOT NULL DEFAULT 0,
     datos jsonb NOT NULL DEFAULT '{}'::jsonb, creado bigint NOT NULL, actualizado bigint NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS jx_pagos_uid ON jx_pagos (uid)`,
  `CREATE INDEX IF NOT EXISTS jx_pagos_estado ON jx_pagos (estado) WHERE estado <> 'entregado'`,
  `CREATE INDEX IF NOT EXISTS jx_pagos_creado ON jx_pagos (creado DESC)`,
  `CREATE TABLE IF NOT EXISTS jx_script_keys (
     orden text PRIMARY KEY, uid text NOT NULL, email text, key text NOT NULL, dias int NOT NULL,
     plan text, regalo boolean NOT NULL DEFAULT false, creado bigint NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS jx_script_keys_uid ON jx_script_keys (uid, creado DESC)`,
  `CREATE TABLE IF NOT EXISTS jx_clientes (prefijo text PRIMARY KEY, email text NOT NULL, alta bigint NOT NULL, visto bigint NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS jx_clientes_email ON jx_clientes (email)`,
  // VPS (lib/vps.js): lo que se cobró, lo que tiene cada cliente y los servidores de Truobox a la venta
  `CREATE TABLE IF NOT EXISTS jx_vps_pedidos (
     id text PRIMARY KEY, uid text NOT NULL, email text, tipo text NOT NULL, plan text NOT NULL, vps text,
     ars double precision, usd double precision, orden text, aplicado boolean NOT NULL DEFAULT false, creado bigint NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS jx_vps_pedidos_uid ON jx_vps_pedidos (uid)`,
  `CREATE TABLE IF NOT EXISTS jx_vps (
     id text PRIMARY KEY, uid text NOT NULL, email text, plan text NOT NULL, servicio text, ip text, sistema text,
     estado text NOT NULL, vence bigint, orden text, op text, creado bigint NOT NULL, datos jsonb NOT NULL DEFAULT '{}'::jsonb)`,
  `CREATE INDEX IF NOT EXISTS jx_vps_uid ON jx_vps (uid)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS jx_vps_servicio ON jx_vps (servicio) WHERE estado NOT IN ('terminado', 'cancelado')`,
  `CREATE TABLE IF NOT EXISTS jx_vps_stock (servicio text PRIMARY KEY, plan text NOT NULL, ip text, estado text NOT NULL, agregado bigint NOT NULL)`,
];

const esTransitorio = (e) => {
  const t = (String(e?.message || "") + " " + String(e?.code || "") + " " + String(e?.name || "")).toLowerCase();
  if (/^(22|23|42)/.test(String(e?.code || ""))) return false; // errores de datos / SQL: no se reintentan
  return /fetch failed|econnreset|etimedout|eai_again|socket|network|terminat|timeout|connection|57p01|53300|08\d{3}|502|503|504|too many|compute/.test(t);
};

async function conexion() {
  if (!hayBase()) throw Object.assign(new Error("Falta DATABASE_URL en Vercel (conecta Neon en Storage)."), { almacen: true });
  if (!st.sql) { const { neon } = await import("@neondatabase/serverless"); st.sql = neon(url()); }
  return st.sql;
}

/** Ejecuta una consulta parametrizada ($1, $2…) con reintentos ante fallos de red. Devuelve las filas. */
export async function q(texto, params = []) {
  const sql = await conexion();
  for (let i = 0; ; i++) {
    try { return await sql.query(texto, params); }
    catch (e) {
      if (i >= 3 || !esTransitorio(e)) throw Object.assign(e, { almacen: true });
      await new Promise((r) => setTimeout(r, 250 * 2 ** i + Math.random() * 150));
    }
  }
}

/** Crea las tablas (una vez por instancia) y copia los datos antiguos de los documentos JSON. */
export function listo() {
  if (!st.listo) st.listo = (async () => {
    for (const s of ESQUEMA) await q(s);
    await importarAntiguos();
  })().catch((e) => { st.listo = null; throw e; });
  return st.listo;
}

async function doc(nombre) {
  const r = await q(`SELECT data FROM jx_kv WHERE nombre = $1`, [nombre]);
  return r[0]?.data ?? null;
}

/** Copia única de pagos.json, script/keys.json y clientes.json a sus tablas (idempotente). */
async function importarAntiguos() {
  const hecho = await q(`SELECT 1 FROM jx_kv WHERE nombre = 'migracion/tablas-v1'`);
  if (hecho.length) return;
  const pagos = (await doc("pagos.json"))?.lista || [];
  for (const p of pagos) {
    if (!p?.id) continue;
    const { id, uid, metodo, estado, intentos, creado, actualizado, ...datos } = p;
    await q(`INSERT INTO jx_pagos (id, uid, metodo, estado, intentos, datos, creado, actualizado) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT (id) DO NOTHING`,
      [String(id), uid || null, metodo || null, estado || "pendiente", Number(intentos) || 0, JSON.stringify(datos), Number(creado) || Date.now(), Number(actualizado) || Number(creado) || Date.now()]);
  }
  const keys = (await doc("script/keys.json"))?.lista || [];
  for (const k of keys) {
    if (!k?.orden || !k?.key) continue;
    await q(`INSERT INTO jx_script_keys (orden, uid, email, key, dias, plan, regalo, creado) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (orden) DO NOTHING`,
      [String(k.orden), k.uid, k.email || null, k.key, Number(k.dias) || 0, k.plan || null, !!k.regalo, Number(k.creado) || Date.now()]);
  }
  const cli = (await doc("clientes.json")) || {};
  for (const [pref, c] of Object.entries(cli)) {
    if (!c?.email) continue;
    await q(`INSERT INTO jx_clientes (prefijo, email, alta, visto) VALUES ($1,$2,$3,$4) ON CONFLICT (prefijo) DO NOTHING`,
      [pref, c.email, Number(c.alta) || Date.now(), Number(c.visto) || Date.now()]);
  }
  await q(`INSERT INTO jx_kv (nombre, data) VALUES ('migracion/tablas-v1', $1::jsonb) ON CONFLICT (nombre) DO NOTHING`,
    [JSON.stringify({ t: Date.now(), pagos: pagos.length, keys: keys.length, clientes: Object.keys(cli).length })]);
  console.log("db: datos antiguos copiados a tablas", pagos.length, "pagos,", keys.length, "keys,", Object.keys(cli).length, "clientes");
}
