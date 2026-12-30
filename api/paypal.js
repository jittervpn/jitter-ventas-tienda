// POST /api/paypal
//   {accion:"crear", cdn:{origen,ruta}|{renovar:id}} -> valida el pedido y crea la orden de PayPal (USD). Devuelve {id}.
//   {accion:"crear", script:{plan}}                 -> lo mismo para una key del Jitterx Script (si el plan tiene precio en USD).
//   {accion:"crear", vps:{plan}|{renovar:id}}       -> lo mismo para un VPS.
//   {accion:"capturar", id}                         -> cobra la orden aprobada y entrega el CDN. Se puede repetir sin cobrar dos veces.
// El pedido se guarda en la base de datos ligado a la orden y a la cuenta: el navegador no puede cambiar qué se entrega ni el importe.
import { requireUser } from "../lib/auth.js";
import { limit } from "../lib/ratelimit.js";
import { cors } from "../lib/cors.js";
import { prepararCdn } from "../lib/cdnventa.js";
import { prepararScript } from "../lib/script.js";
import { prepararVps } from "../lib/vps.js";
import { entregarPedido, tipoDe } from "../lib/entrega.js";
import { mensaje, estadoHttp } from "../lib/cdn.js";
import { leer, actualizar } from "../lib/kv.js";
import { precioPara, marcarUsado } from "../lib/cupones.js";
import { pp, ppActivo, ppPrecio, ppDevolver, PP_MONEDA } from "../lib/paypal.js";
import { anotar, estadoDe } from "../lib/pagos.js";

const ORDEN_RE = /^[A-Z0-9]{8,40}$/;
const doc = (id) => "paypal/" + id + ".json";

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });
  if (limit(req, { max: 10, windowMs: 60000 })) return res.status(429).json({ error: "Demasiadas peticiones. Espera un minuto." });
  const user = await requireUser(req, res); if (!user) return;
  if (!ppActivo()) return res.status(503).json({ error: "PayPal no está disponible ahora mismo." });
  if (limit(req, { max: 15, windowMs: 3600000, key: "pp:" + user.uid })) return res.status(429).json({ error: "Hiciste demasiados intentos de pago. Espera una hora o escríbenos por Telegram." });

  let b = {};
  try { b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; } catch { return res.status(400).json({ error: "Datos inválidos." }); }

  try {
    if (b.accion === "crear") {
      let ped, monto, cupon = false;
      if (b.script || b.vps) {
        ped = b.vps ? await prepararVps(user, b.vps) : await prepararScript(user, b.script);
        if (ped.error) return res.status(ped.status).json({ error: ped.error });
        if (!ped.usd) return res.status(400).json({ error: "Este plan no se puede pagar con PayPal. Usa tarjeta o Mercado Pago." });
        monto = ped.usd.toFixed(2);
      } else {
        try { ped = await prepararCdn(user, b.cdn); }
        catch (e) { const c = e.codigo || "INTERNAL_ERROR"; return res.status(estadoHttp(c)).json({ error: mensaje(c), codigo: c }); }
        if (ped.error) return res.status(ped.status).json({ error: ped.error, codigo: ped.codigo });
        const pr = await precioPara(user.uid);
        monto = pr.usd.toFixed(2); cupon = pr.cupon;
      }
      const o = await pp("POST", "/v2/checkout/orders", {
        intent: "CAPTURE",
        purchase_units: [{ reference_id: b.vps ? "vps" : b.script ? "scr" : "cdn30", description: ped.descripcion.slice(0, 127), amount: { currency_code: PP_MONEDA, value: monto } }],
        payment_source: { paypal: { experience_context: { brand_name: "Jitterx Panel Cloud", shipping_preference: "NO_SHIPPING", user_action: "PAY_NOW", locale: "es-AR" } } },
      });
      await actualizar(doc(o.id), () => ({ data: { uid: user.uid, ref: ped.ref, monto, cupon, creada: Date.now() } }));
      return res.status(200).json({ id: o.id });
    }

    if (b.accion === "capturar") {
      const id = String(b.id || "");
      if (!ORDEN_RE.test(id)) return res.status(400).json({ error: "Orden inválida." });
      const g = await leer(doc(id));
      const ped = g?.data;
      if (!ped || ped.uid !== user.uid) return res.status(404).json({ error: "No encontramos esa orden en tu cuenta." });

      let o;
      try { o = await pp("POST", `/v2/checkout/orders/${id}/capture`, {}, { "PayPal-Request-Id": "cap-" + id }); }
      catch (e) {
        if (e.detalle === "ORDER_ALREADY_CAPTURED") o = await pp("GET", `/v2/checkout/orders/${id}`);
        else if (e.detalle === "INSTRUMENT_DECLINED") return res.status(402).json({ error: "PayPal rechazó ese medio de pago. Prueba con otro.", reintentar: true });
        else throw e;
      }
      const cap = o.purchase_units?.[0]?.payments?.captures?.[0];
      if (o.status !== "COMPLETED" || !cap || cap.status !== "COMPLETED") {
        return res.status(200).json({ status: (cap?.status || o.status || "PENDIENTE").toLowerCase() });
      }
      if (cap.amount?.currency_code !== PP_MONEDA || cap.amount?.value !== ped.monto) {
        console.error("PayPal: importe no coincide", id, cap.amount);
        await ppDevolver(cap.id, "IMPORTE");
        return res.status(400).json({ error: "El importe no coincide. Te devolvimos el dinero." });
      }
      const pay = { id: "pp-" + cap.id, status: "approved", external_reference: ped.ref, devolver: (m) => ppDevolver(cap.id, m) };
      const base = { id: pay.id, metodo: "paypal", capId: cap.id, orden: id, uid: ped.uid, email: user.email, ref: ped.ref, monto: ped.monto, moneda: PP_MONEDA, cupon: !!ped.cupon };
      // Se anota ANTES de crear el servicio: si la función se corta aquí, el pago cobrado queda como pendiente y se reintenta.
      await anotar({ ...base, estado: "pendiente" });
      let e;
      try { e = await entregarPedido(pay, { email: user.email }); } catch (err) { e = { ok: false, error: err.message }; }
      if (e.ok && ped.cupon) await marcarUsado(ped.uid, pay.id);
      await anotar({ id: pay.id, estado: estadoDe(e), error: e.ok ? null : e.error || null, op: e.op || null, intento: true });
      return res.status(200).json({ status: "approved", entregada: !!e.ok, espera: !!e.espera, tipo: tipoDe(ped.ref), op: e.op || null, devuelto: !!e.devuelto, error: e.ok ? undefined : e.error });
    }
    return res.status(400).json({ error: "Acción no válida." });
  } catch (e) {
    console.error("api/paypal:", e.message);
    return res.status(502).json({ error: "No se pudo completar el pago con PayPal. Inténtalo de nuevo o escríbenos por Telegram." });
  }
}
