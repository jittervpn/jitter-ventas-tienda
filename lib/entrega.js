// Entrega tras un pago aprobado. Compartido por /api/pagar, /api/confirmar, /api/mp-webhook, /api/paypal y /admin.
// Valida importe y moneda contra el catálogo del servidor; idempotente por pago.
// Cada pago queda anotado en pagos.json (lib/pagos.js) con su estado: entregado, pendiente, devuelto, fallido o revisar.
// external_reference:  uid:cdn30:...  (CDN, ver lib/cdnventa.js)  ·  uid:scr:idPlan:dias  (key del script, ver lib/script.js)
//                      uid:vps:idPedido  (VPS, ver lib/vps.js)
import { MONEDA, CATALOGO, PLAN_CDN, cargarPrecios, importeValido } from "./precios.js";
import { entregarCdn } from "./cdnventa.js";
import { importeConCupon, marcarUsado } from "./cupones.js";
import { anotar, estadoDe } from "./pagos.js";
import { ppDevolver } from "./paypal.js";
import { PLAN_SCRIPT, importeScriptValido, entregarScript } from "./script.js";
import { PLAN_VPS, importeVpsValido, entregarVps } from "./vps.js";
import { emailDePrefijo } from "./clientes.js";
import { prefijo } from "./cdn.js";
import { enviarKeyScript } from "./correo.js";

/** Correo de la cuenta del cliente (el que usa para entrar), si lo sabemos. */
async function emailDe(uid, alternativo) {
  try { const e = await emailDePrefijo(prefijo(uid)); if (e) return e; } catch {}
  return alternativo || null;
}

/** Qué compró el cliente, según la referencia del pago: "script", "vps" o "cdn". */
export const tipoDe = (ref) => { const p = String(ref || "").split(":")[1]; return p === PLAN_SCRIPT ? "script" : p === PLAN_VPS ? "vps" : "cdn"; };

/** Crea el CDN o genera la key, según el pedido. Mismo resultado que entregarCdn: {ok, op?, key?, devuelto?, ignorado?, error?}. */
export async function entregarPedido(pay, { email = null, aviso = true } = {}) {
  const [uid, plan] = String(pay.external_reference || "").split(":");
  if (plan === PLAN_SCRIPT) {
    const correo = await emailDe(uid, email);
    const r = await entregarScript(pay, { email: correo });
    if (r.ok && aviso && correo && !r.repetida) await enviarKeyScript(correo, { key: r.key, dias: Number(String(pay.external_reference).split(":")[3]) }).catch((e) => console.error("script: no se pudo enviar la key por correo", e.message));
    return r;
  }
  if (plan === PLAN_VPS) return entregarVps(pay);
  return entregarCdn(pay);
}

/** Entrega un pago de Mercado Pago aprobado. */
export async function entregar(pay) {
  const ref = String(pay.external_reference || "");
  const [uid, plan, , dias] = ref.split(":");
  const base = { id: "mp-" + pay.id, metodo: "mp", mpId: String(pay.id), uid: uid || null, ref, monto: pay.transaction_amount, moneda: pay.currency_id, email: pay.payer?.email || null };
  await cargarPrecios();
  let normal = false, cupon = false;
  if (plan === PLAN_SCRIPT) {
    normal = !!uid && pay.currency_id === MONEDA && await importeScriptValido(ref.split(":")[2], dias, pay.transaction_amount, MONEDA);
  } else if (plan === PLAN_VPS) {
    normal = !!uid && pay.currency_id === MONEDA && await importeVpsValido(ref, pay.transaction_amount, MONEDA);
  } else if (uid && plan === PLAN_CDN && CATALOGO.some((c) => c.id === plan)) {
    normal = importeValido(pay.transaction_amount, MONEDA);
    cupon = !normal ? await importeConCupon(uid, pay.transaction_amount, MONEDA) : false;
  } else {
    console.error("MP: pago aprobado con referencia desconocida", pay.id, ref.slice(0, 40));
    return { ok: false, ignorado: true };
  }
  if (!(normal || cupon) || pay.currency_id !== MONEDA) {
    // El importe lo fija siempre el servidor, así que esto solo pasa si el precio cambió mientras el cliente pagaba.
    // Queda en /admin → Pagos para entregarlo con un clic (antes se ignoraba en silencio: cobrado y sin servicio).
    console.error("MP: pago aprobado que no coincide con el precio", pay.id, pay.transaction_amount, pay.currency_id);
    await anotar({ ...base, estado: "revisar", error: `El importe (${pay.currency_id} ${pay.transaction_amount}) no coincide con el precio actual.` });
    return { ok: false, ignorado: true, revisar: true };
  }
  let r;
  try { r = await entregarPedido(pay, { email: base.email }); } catch (e) { r = { ok: false, error: e.message }; }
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
  try { r = await entregarPedido(pay, { email: p.email }); } catch (e) { r = { ok: false, error: e.message }; }
  if (r.ok && p.cupon) await marcarUsado(p.uid, p.id);
  await anotar({ id: p.id, estado: estadoDe(r), error: r.ok ? null : r.error || null, op: r.op || p.op || null, intento: true, ...(forzar ? { manual: true } : {}) });
  return r;
}
