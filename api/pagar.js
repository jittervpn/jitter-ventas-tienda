// POST /api/pagar {cdn:{origen,ruta}|{renovar:id} | script:{plan} | vps:{plan}|{renovar:id}, formData, key} -> cobra con el token de tarjeta del Brick y entrega el CDN.
import { randomUUID } from "node:crypto";
import { requireUser } from "../lib/auth.js";
import { limit } from "../lib/ratelimit.js";
import { clean } from "../lib/cf.js";
import { CATALOGO, PLAN_CDN } from "../lib/precios.js";
import { prepararCdn } from "../lib/cdnventa.js";
import { prepararScript } from "../lib/script.js";
import { prepararVps } from "../lib/vps.js";
import { precioPara } from "../lib/cupones.js";
import { mensaje, estadoHttp } from "../lib/cdn.js";
import { entregar, tipoDe } from "../lib/entrega.js";

import { cors } from "../lib/cors.js";
export default async function handler(req, res) {
  if (cors(req, res)) return;
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });
    const over = limit(req, { max: 6, windowMs: 60000 });
    if (over) return res.status(429).json({ error: over });
    const user = await requireUser(req, res);
    if (!user) return;
    // Anti «carding»: una cuenta no puede probar tarjetas sin parar (protege tu cuenta de Mercado Pago de contracargos).
    const overU = limit(req, { max: 8, windowMs: 3600000, key: "pay:" + user.uid });
    if (overU) return res.status(429).json({ error: "Hiciste demasiados intentos de pago. Espera una hora o escríbenos por Telegram." });
    const token = clean(process.env.MP_ACCESS_TOKEN);
    if (!token) return res.status(500).json({ error: "Falta MP_ACCESS_TOKEN en Vercel." });

    let b = {};
    try { b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; }
    catch { return res.status(400).json({ error: "Datos inválidos." }); }

    const fd = b.formData || {};
    if (!fd.token || !fd.payment_method_id) return res.status(400).json({ error: "Datos de tarjeta incompletos." });
    const item = CATALOGO.find((c) => c.id === PLAN_CDN);
    let ped, pr;
    if (b.script || b.vps) {
      ped = b.vps ? await prepararVps(user, b.vps) : await prepararScript(user, b.script);
      if (ped.error) return res.status(ped.status).json({ error: ped.error });
      if (!ped.ars) return res.status(503).json({ error: "Ahora mismo no podemos calcular el precio en pesos. Prueba en unos minutos o paga con PayPal." });
      pr = { ars: ped.ars, cupon: false };
    } else {
      try { ped = await prepararCdn(user, b.cdn); }
      catch (e) { const c = e.codigo || "INTERNAL_ERROR"; return res.status(estadoHttp(c)).json({ error: mensaje(c), codigo: c }); }
      if (ped.error) return res.status(ped.status).json({ error: ped.error, codigo: ped.codigo });
      pr = await precioPara(user.uid); // con cupón activo, el precio con descuento
    }

    const key = /^[\w-]{8,64}$/.test(String(b.key || "")) ? b.key : randomUUID();
    const r = await fetch("https://api.mercadopago.com/v1/payments", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", "X-Idempotency-Key": key },
      body: JSON.stringify({
        transaction_amount: pr.ars, token: fd.token, installments: 1, // el importe lo fija el servidor
        description: ped.descripcion + (pr.cupon ? " (cupón)" : ""),
        payment_method_id: fd.payment_method_id, issuer_id: fd.issuer_id,
        payer: { email: fd.payer?.email || user.email, identification: fd.payer?.identification },
        external_reference: ped.ref,
        notification_url: `https://${req.headers.host}/api/mp-webhook`, binary_mode: true, statement_descriptor: "JITTERX",
      }),
    });
    const pay = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error("MP pagar rechazó", r.status, JSON.stringify(pay).slice(0, 500));
      return res.status(400).json({ error: "Mercado Pago rechazó la operación: " + (pay.message || r.status) });
    }
    if (pay.status === "approved") {
      let e = { ok: false };
      try { e = await entregar(pay); } catch (err) { console.error("MP entrega falló", pay.id, err.message); }
      return res.status(200).json({ status: "approved", entregada: !!e.ok, espera: !!e.espera, tipo: tipoDe(ped.ref), op: e.op || null, devuelto: !!e.devuelto, error: e.ok ? undefined : e.error });
    }
    return res.status(200).json({ status: pay.status, detalle: pay.status_detail });
  } catch (e) {
    console.error("api/pagar error:", e.message);
    return res.status(502).json({ error: "No se pudo procesar el pago. Inténtalo de nuevo o escríbenos por Telegram." });
  }
}
