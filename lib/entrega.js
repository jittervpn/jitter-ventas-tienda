// Entrega tras un pago aprobado. Compartido por /api/pagar, /api/confirmar, /api/mp-webhook y /api/paypal.
// Valida importe y moneda contra el catálogo del servidor; idempotente por pago.
// Cada pago queda anotado en pagos.json (lib/pagos.js) con su estado: entregado, pendiente, devuelto, fallido o revisar.
// external_reference: ver lib/cdnventa.js  (uid:cdn30:...)
import { MONEDA, CATALOGO, PLAN_CDN, cargarPrecios, importeValido } from "./precios.js";
import { entregarCdn } from "./cdnventa.js";
import { importeConCupon, marcarUsado } from "./cupones.js";
import { anotar, estadoDe } from "./pagos.js";
import { ppDevolver } from "./paypal.js";

/** Entrega un pago de Mercado Pago aprobado. */
export async function entregar(pay) {
  const ref = String(pay.external_reference || "");
  const [uid, plan] = ref.split(":");
  const base = { id: "mp-" + pay.id, metodo: "mp", mpId: String(pay.id), uid: uid || null, ref, monto: pay.transaction_amount, moneda: pay.currency_id, email: pay.payer?.email || null };
  await cargarPrecios();
  const item = CATALOGO.find((c) => c.id === plan);
  if (!uid || !item || plan !== PLAN_CDN) {
    console.error("MP: pago aprobado con referencia desconocida", pay.id, ref.slice(0, 40));
    return { ok: false, ignorado: true };
  }
  const normal = importeValido(pay.transaction_amount, MONEDA);
  const cupon = !normal ? await importeConCupon(uid, pay.transaction_amount, MONEDA) : false;
  if (!(normal || cupon) || pay.currency_id !== MONEDA) {
    // El importe lo fija siempre el servidor, así que esto solo pasa si el precio cambió mientras el cliente pagaba.
    // Antes se ignoraba en silencio (cobrado y sin servicio). Ahora queda en /admin → Pagos para entregarlo con un clic.
    console.error("MP: pago aprobado que no coincide con el precio", pay.id, pay.transaction_amount, pay.currency_id);
    await anotar({ ...base, estado: "revisar", error: `El importe (${pay.currency_id} ${pay.transaction_amount}) no coincide con el precio actual ni con el cupón del cliente.` });
    return { ok: false, ignorado: true, revisar: true };
  }
  let r;
  try { r = await entregarCdn(pay); } catch (e) { r = { ok: false, error: e.message }; }
  if (r.ok && cupon) await marcarUsado(uid, pay.id);
  await anotar({ ...base, cupon: !!cupon, estado: estadoDe(r), error: r.ok ? null : r.error || null, op: r.op || null, intento: true });
  return r;
}

/** Vuelve a intentar la entrega de un pago anotado (pendiente o, desde /admin, «revisar»). */
export async function reintentar(p, { forzar = false } = {}) {
  if (!p || !p.ref) return { ok: false, error: "Pago sin datos." };
  if (p.estado === "entregado") return { ok: true };
  if (p.estado === "revisar" && !forzar) return { ok: false, error: "Revísalo en /admin." };
  const pay = { id: p.metodo === "paypal" ? p.id : p.mpId || String(p.id).replace(/^mp-/, ""), status: "approved", external_reference: p.ref };
  if (p.metodo === "paypal" && p.capId) pay.devolver = (m) => ppDevolver(p.capId, m);
  let r;
  try { r = await entregarCdn(pay); } catch (e) { r = { ok: false, error: e.message }; }
  if (r.ok && p.cupon) await marcarUsado(p.uid, p.id);
  await anotar({ id: p.id, estado: estadoDe(r), error: r.ok ? null : r.error || null, op: r.op || p.op || null, intento: true, ...(forzar ? { manual: true } : {}) });
  return r;
}
