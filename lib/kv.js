// Documentos JSON pequeños (precios, cupones, planes del script, pruebas, códigos de acceso, órdenes de PayPal)
// en PostgreSQL (Neon), tabla jx_kv. Pagos, keys vendidas y clientes tienen tablas propias (lib/db.js).
// Las escrituras son seguras frente a peticiones simultáneas (columna version): si otra escribió antes, se relee y se reintenta.
// Si la base falla, el error lleva .almacen = true para que quien llama pueda seguir sin ella (p. ej. el login por «reto»).
import { q, listo } from "./db.js";

const errAlmacen = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { almacen: true });

/** Lee un documento: {data, etag} o null si no existe. */
export async function leer(nombre) {
  try {
    await listo();
    const r = await q(`SELECT data, version FROM jx_kv WHERE nombre = $1`, [nombre]);
    return r.length ? { data: r[0].data, etag: String(r[0].version) } : null;
  } catch (e) { throw errAlmacen(e); }
}

async function escribir(nombre, data, etag) {
  const txt = JSON.stringify(data);
  let r;
  try {
    r = etag
      ? await q(`UPDATE jx_kv SET data = $2::jsonb, version = version + 1, actualizado = now() WHERE nombre = $1 AND version = $3 RETURNING version`, [nombre, txt, Number(etag)])
      : await q(`INSERT INTO jx_kv (nombre, data) VALUES ($1, $2::jsonb) ON CONFLICT (nombre) DO NOTHING RETURNING version`, [nombre, txt]);
  } catch (e) { throw errAlmacen(e); }
  if (!r.length) throw Object.assign(new Error("otra petición escribió antes"), { conflicto: true });
}

/**
 * Lee, modifica y guarda un documento de forma segura frente a peticiones simultáneas.
 * fn(dataActual|null) devuelve {data, resultado}; si data es undefined no se escribe nada.
 */
export async function actualizar(nombre, fn, intentos = 6) {
  for (let i = 0; ; i++) {
    const act = await leer(nombre);
    const { data, resultado } = await fn(act ? act.data : null);
    if (data === undefined) return resultado;
    try { await escribir(nombre, data, act?.etag); return resultado; }
    catch (e) {
      if (i >= intentos - 1 || !e.conflicto) throw e;
      await new Promise((r) => setTimeout(r, 60 + Math.random() * 180));
    }
  }
}

export async function borrar(nombre) {
  try { await listo(); await q(`DELETE FROM jx_kv WHERE nombre = $1`, [nombre]); } catch {}
}
