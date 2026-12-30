// Registro de pagos y entregas (tabla jx_pagos en PostgreSQL).
// Sirve para dos cosas:
//  1) Que el admin vea en /admin → Pagos cada pago aprobado y si se entregó, quedó pendiente o falló.
//  2) Reintentar solo las entregas pendientes (p. ej. la API del CDN o el bot de keys no respondió justo después de cobrar).
import { q, listo } from "./db.js";

const COLS = new Set(["id", "uid", "metodo", "estado", "intentos", "creado", "actualizado", "intento"]);

/** Estado de una entrega a partir del resultado de entregarCdn() / entregarScript(). */
export function estadoDe(r) {
  if (!r) return "pendiente";
  if (r.ok) return r.espera ? "espera" : "entregado"; // espera: VPS pagado sin stock, se entrega al añadir uno
  if (r.revisar) return "revisar";
  if (r.devuelto) return "devuelto";
  if (r.ignorado) return "fallido";
  return "pendiente";
}

const fila = (r) => ({ ...(r.datos || {}), id: r.id, uid: r.uid, metodo: r.metodo, estado: r.estado, intentos: r.intentos, creado: Number(r.creado), actualizado: Number(r.actualizado) });

/** Crea o actualiza el registro de un pago (por id). Nunca lanza: el registro no puede romper un cobro. */
export async function anotar(p) {
  try {
    await listo();
    const ahora = Date.now();
    const datos = Object.fromEntries(Object.entries(p).filter(([k, v]) => !COLS.has(k) && v !== undefined));
    // Un pago ya «entregado» no vuelve a otro estado por un reintento que llega tarde. Los datos se fusionan (jsonb ||).
    await q(`INSERT INTO jx_pagos (id, uid, metodo, estado, intentos, datos, creado, actualizado)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $7)
             ON CONFLICT (id) DO UPDATE SET
               uid = COALESCE(EXCLUDED.uid, jx_pagos.uid),
               metodo = COALESCE(EXCLUDED.metodo, jx_pagos.metodo),
               estado = CASE WHEN jx_pagos.estado = 'entregado' THEN 'entregado' ELSE EXCLUDED.estado END,
               intentos = jx_pagos.intentos + EXCLUDED.intentos,
               datos = jx_pagos.datos || EXCLUDED.datos,
               actualizado = EXCLUDED.actualizado`,
      [String(p.id), p.uid ?? null, p.metodo ?? null, p.estado || "pendiente", p.intento ? 1 : 0, JSON.stringify(datos), ahora]);
  } catch (e) { console.error("pagos: no se pudo anotar", p.id, e.message); }
}

/** Últimos pagos (más antiguos primero, como antes). */
export async function lista(limite = 400) {
  await listo();
  const r = await q(`SELECT * FROM jx_pagos ORDER BY creado DESC LIMIT $1`, [limite]);
  return r.map(fila).reverse();
}

/** Pagos de un cliente. */
export async function pagosDe(uid) {
  await listo();
  return (await q(`SELECT * FROM jx_pagos WHERE uid = $1 ORDER BY creado`, [uid])).map(fila);
}

/** Entregas pendientes de un cliente (o de todos si no se pasa uid). */
export async function pendientes(uid) {
  await listo();
  const r = uid
    ? await q(`SELECT * FROM jx_pagos WHERE estado = 'pendiente' AND uid = $1 AND intentos < 50 ORDER BY creado`, [uid])
    : await q(`SELECT * FROM jx_pagos WHERE estado = 'pendiente' AND intentos < 50 ORDER BY creado LIMIT 200`);
  return r.map(fila);
}

/** Un pago por id (o null). */
export async function pago(id) {
  await listo();
  const r = await q(`SELECT * FROM jx_pagos WHERE id = $1`, [String(id)]);
  return r.length ? fila(r[0]) : null;
}
