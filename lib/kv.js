// Almacén pequeño de documentos JSON (precios, cupones, pruebas, códigos de acceso, clientes).
//  - Con DATABASE_URL (Neon Postgres, lo crea Vercel al conectar la base de datos al proyecto): tabla jx_kv.
//    Sin límite práctico de operaciones; es lo recomendado.
//  - Sin DATABASE_URL: Vercel Blob privado (BLOB_READ_WRITE_TOKEN). OJO: el plan Hobby limita las operaciones
//    de Blob por mes y, al pasarse, Vercel suspende el almacén (lo que dejó sin login la web en diciembre de 2026).
// Las escrituras son seguras frente a peticiones simultáneas (versión / ETag): si otra escribió antes, se relee y se reintenta.
// Si el almacén falla, el error lleva .almacen = true para que quien llama pueda seguir sin él.
import { get, put, del, head, BlobNotFoundError } from "@vercel/blob";

const PREFIJO = "jx/";
const pgUrl = () => (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
const errAlmacen = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { almacen: true });

// ---------- Postgres (Neon) ----------
let _sql = null, _tabla = null;
async function sql() {
  if (!_sql) { const { neon } = await import("@neondatabase/serverless"); _sql = neon(pgUrl()); }
  if (!_tabla) _tabla = _sql`CREATE TABLE IF NOT EXISTS jx_kv (nombre text PRIMARY KEY, data jsonb, version bigint NOT NULL DEFAULT 1, actualizado timestamptz NOT NULL DEFAULT now())`.catch((e) => { _tabla = null; throw e; });
  await _tabla;
  return _sql;
}
async function pgLeer(nombre) {
  const q = await sql();
  const r = await q`SELECT data, version FROM jx_kv WHERE nombre = ${nombre}`;
  if (!r.length) return null;
  return { data: r[0].data, etag: String(r[0].version) };
}
async function pgEscribir(nombre, data, etag) {
  const q = await sql(); const txt = JSON.stringify(data);
  const r = etag
    ? await q`UPDATE jx_kv SET data = ${txt}::jsonb, version = version + 1, actualizado = now() WHERE nombre = ${nombre} AND version = ${Number(etag)} RETURNING version`
    : await q`INSERT INTO jx_kv (nombre, data) VALUES (${nombre}, ${txt}::jsonb) ON CONFLICT (nombre) DO NOTHING RETURNING version`;
  if (!r.length) throw Object.assign(new Error("precondition: otra petición escribió antes"), { conflicto: true });
  return String(r[0].version);
}

// ---------- Vercel Blob ----------
async function blobLeer(nombre) {
  if (!(process.env.BLOB_READ_WRITE_TOKEN || "").trim()) throw new Error("Falta DATABASE_URL (Neon) o BLOB_READ_WRITE_TOKEN en Vercel.");
  for (let i = 0; i < 3; i++) {
    let h;
    try { h = await head(PREFIJO + nombre); }
    catch (e) { if (e instanceof BlobNotFoundError || /not.?found|404/i.test(String(e?.message) + e?.name)) return null; throw e; }
    const r = await get(PREFIJO + nombre, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200) return null;
    const lm = Date.parse(r.headers?.get?.("last-modified") || "") || 0;
    if (lm && h.uploadedAt && lm < h.uploadedAt.getTime() - 1000) { if (i === 2) throw new Error("Blob devolvió una versión vieja; inténtalo de nuevo."); await new Promise((ok) => setTimeout(ok, 150)); continue; }
    const txt = await new Response(r.stream).text();
    try { return { data: JSON.parse(txt), etag: h.etag }; } catch { return { data: null, etag: h.etag }; }
  }
  return null;
}
async function blobEscribir(nombre, data, etag) {
  const opts = { access: "private", contentType: "application/json", addRandomSuffix: false, cacheControlMaxAge: 60 };
  if (etag) Object.assign(opts, { allowOverwrite: true, ifMatch: etag });
  else opts.allowOverwrite = false;
  const r = await put(PREFIJO + nombre, JSON.stringify(data), opts);
  return r.etag;
}

// ---------- API común ----------
export const usaPostgres = () => !!pgUrl();
const esConflicto = (e) => !!e?.conflicto || /precondition|already exists|etag|412|409/i.test(String(e?.message || "") + " " + (e?.name || "") + " " + (e?.constructor?.name || "") + " " + (e?.status || ""));

/** Lee un documento: {data, etag} o null si no existe. Con Postgres, si aún no está, intenta traerlo una vez desde Blob. */
export async function leer(nombre) {
  try {
    if (!usaPostgres()) return await blobLeer(nombre);
    const r = await pgLeer(nombre);
    if (r) return r;
    let viejo = null; // migración suave: lo que hubiera en Blob se copia la primera vez (si Blob responde)
    try { viejo = (process.env.BLOB_READ_WRITE_TOKEN || "").trim() ? await blobLeer(nombre) : null; } catch {}
    if (viejo && viejo.data != null) {
      try { await pgEscribir(nombre, viejo.data, null); } catch {}
      return await pgLeer(nombre);
    }
    return null;
  } catch (e) { throw errAlmacen(e); }
}

async function escribir(nombre, data, etag) {
  try { return usaPostgres() ? await pgEscribir(nombre, data, etag) : await blobEscribir(nombre, data, etag); }
  catch (e) { if (esConflicto(e)) throw e; throw errAlmacen(e); }
}

/**
 * Lee, modifica y guarda un documento de forma segura frente a peticiones simultáneas.
 * fn(dataActual|null) devuelve {data, resultado}; si data es undefined no se escribe nada.
 */
export async function actualizar(nombre, fn, intentos = 5) {
  for (let i = 0; ; i++) {
    const act = await leer(nombre);
    const { data, resultado } = await fn(act ? act.data : null);
    if (data === undefined) return resultado;
    try { await escribir(nombre, data, act?.etag); return resultado; }
    catch (e) {
      if (i >= intentos - 1 || !esConflicto(e)) throw e;
      await new Promise((r) => setTimeout(r, 80 + Math.random() * 200));
    }
  }
}

export async function borrar(nombre) {
  try {
    if (usaPostgres()) { const q = await sql(); await q`DELETE FROM jx_kv WHERE nombre = ${nombre}`; }
    else await del(PREFIJO + nombre);
  } catch {}
}
