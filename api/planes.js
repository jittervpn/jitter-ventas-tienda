import { MONEDA, CATALOGO, cargarPrecios } from "../lib/precios.js";
import { vencerPruebas } from "../lib/pruebas.js";
import { contadorCdn } from "../lib/contador.js";
import { campanaPublica } from "../lib/cupones.js";
import { cors } from "../lib/cors.js";
import { limit } from "../lib/ratelimit.js";
import { checkEnv, clean, listActive, getTotal } from "../lib/cf.js";
import { ppActivo, ppClientId, ppPrecio, PP_MONEDA } from "../lib/paypal.js";
import { planesPublicos } from "../lib/script.js";
import { correrAvisos } from "../lib/avisos.js";
import { vpsPublico, diarioVps } from "../lib/vps.js";
import crypto from "node:crypto";

// Contador de subdominios (antes /api/stats; vercel.json reenvía /api/stats aquí con ?que=stats).
async function stats(req, res) {
  res.setHeader("Cache-Control", "s-maxage=10, stale-while-revalidate=30");
  const err = checkEnv();
  if (err) return res.status(500).json({ error: err });
  try {
    const [active, { total }] = await Promise.all([listActive(), getTotal()]);
    return res.status(200).json({ total, active: active.length, max: parseInt(process.env.MAX_USERS || "100", 10), zone: clean(process.env.ZONE_NAME) });
  } catch (e) {
    console.error("api/stats:", e.message);
    return res.status(502).json({ error: "El servicio de subdominios no responde." });
  }
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const over = limit(req, { max: 40, windowMs: 60000 });
  if (over) return res.status(429).json({ error: over });
  if (req.query && req.query.que === "avisos") {
    // Cron diario de Vercel (vercel.json → crons). Vercel manda «Authorization: Bearer <CRON_SECRET>».
    const sec = (process.env.CRON_SECRET || "").trim(), got = String(req.headers.authorization || "");
    const ok = sec && got.length === sec.length + 7 && crypto.timingSafeEqual(Buffer.from(got), Buffer.from("Bearer " + sec));
    if (!ok) return res.status(401).json({ error: "No autorizado" });
    // Los VPS van primero y aparte: un fallo de la API del CDN no puede dejar un VPS vencido encendido
    try { console.log("vps:", JSON.stringify(await diarioVps())); } catch (e) { console.error("vps: tarea diaria", e.message); }
    try { const r = await correrAvisos(); console.log("avisos:", JSON.stringify(r)); return res.status(200).json(r); }
    catch (e) { console.error("avisos: falló", e.message); return res.status(500).json({ error: "falló" }); }
  }
  if (req.query && req.query.que === "stats") return stats(req, res);
  await cargarPrecios();
  await vencerPruebas(); // cada visita (o un cron externo) cierra las pruebas de 1 hora que ya vencieron
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    moneda: MONEDA,
    publicKey: (process.env.MP_PUBLIC_KEY || "").trim(),
    items: CATALOGO.map(({ id, tag, nombre, desc, precio, ir }) => ({ id, tag, nombre, desc, precio, ir })),
    paypal: ppActivo() ? { clientId: ppClientId(), precio: ppPrecio(), moneda: PP_MONEDA } : null,
    cupon: await campanaPublica(), // aviso «Reclama tu cupón» (o null)
    cdn: await contadorCdn(), // { clientes, activos } o null si la API no responde
    script: await planesPublicos().catch(() => []), // planes de keys del Jitterx Script [{id, dias, ars, usd}]
    vps: await vpsPublico().catch((e) => { console.error("vps: planes", e.message); return null; }), // {planes, encargo, plazo} o null si no se venden
  });
}
