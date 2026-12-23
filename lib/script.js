// Venta de keys del Jitterx Script (gestor SSH + BHTTP para VPS).
//  - Planes (días y precio) editables en /admin → Script VPS; se guardan en config/script.json.
//  - Tras un pago aprobado se pide la key al bot (reg.jitterxcloud.dev) con una petición firmada (SCRIPT_SHOP_SECRET).
//  - Las keys vendidas se guardan en la tabla jx_script_keys para mostrarlas en «Mis keys» y en /admin.
// external_reference del pago:  uid:scr:idPlan:dias
import crypto from "node:crypto";
import { leer, actualizar } from "./kv.js";
import { q, listo } from "./db.js";

const DOC = "config/script.json";
export const PLAN_SCRIPT = "scr";
const GRACIA_MS = 7 * 864e5;
const PLAN_ID = /^[a-z0-9]{2,12}$/;
const st = (globalThis.__jxScript ||= { t: 0, cfg: null });

export const PLANES_DEFECTO = [
  { id: "s30", dias: 30, ars: 2000, usd: null, activo: true },
  { id: "s80", dias: 80, ars: 4000, usd: null, activo: true },
  { id: "s365", dias: 365, ars: 7000, usd: null, activo: true },
];

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const limpiarPlan = (p) => ({ id: String(p.id), dias: Math.round(Number(p.dias)), ars: Math.round(Number(p.ars)), usd: num(p.usd) ? Math.round(Number(p.usd) * 100) / 100 : null, activo: p.activo !== false });

export async function cargarScript({ forzar = false } = {}) {
  if (!forzar && st.cfg && Date.now() - st.t < 60000) return st.cfg;
  try {
    const d = (await leer(DOC))?.data || {};
    st.cfg = { planes: Array.isArray(d.planes) && d.planes.length ? d.planes.map(limpiarPlan) : PLANES_DEFECTO.map((p) => ({ ...p })), historial: Array.isArray(d.historial) ? d.historial : [], actualizado: d.actualizado || null, por: d.por || null };
  } catch (e) {
    console.error("script: no se pudo leer la configuración", e.message);
    if (!st.cfg) st.cfg = { planes: PLANES_DEFECTO.map((p) => ({ ...p })), historial: [] };
  }
  st.t = Date.now();
  return st.cfg;
}

/** Planes que se venden ahora (para la web). */
export async function planesPublicos() {
  const c = await cargarScript();
  return c.planes.filter((p) => p.activo).map(({ id, dias, ars, usd }) => ({ id, dias, ars, usd }));
}

export async function guardarPlanes(planes, email) {
  if (!Array.isArray(planes) || !planes.length || planes.length > 8) throw Object.assign(new Error("Pon entre 1 y 8 planes."), { status: 400 });
  const vistos = new Set();
  const l = planes.map((p, i) => {
    const q = limpiarPlan({ ...p, id: p.id && PLAN_ID.test(String(p.id)) ? p.id : "p" + Math.round(Number(p.dias)) + (i ? "x" + i : "") });
    if (!(q.dias >= 1 && q.dias <= 3650)) throw Object.assign(new Error("Los días tienen que estar entre 1 y 3650."), { status: 400 });
    if (!(q.ars >= 100 && q.ars <= 10000000)) throw Object.assign(new Error("El precio en pesos de cada plan tiene que estar entre 100 y 10.000.000."), { status: 400 });
    if (q.usd != null && !(q.usd >= 1 && q.usd <= 1000)) throw Object.assign(new Error("El precio en USD tiene que estar entre 1 y 1000 (o vacío para no aceptar PayPal)."), { status: 400 });
    if (vistos.has(q.id)) q.id = q.id + "x" + i;
    vistos.add(q.id);
    return q;
  });
  await actualizar(DOC, (act) => {
    const prev = Array.isArray(act?.planes) && act.planes.length ? act.planes : PLANES_DEFECTO;
    const historial = [...prev.map((p) => ({ id: p.id, dias: p.dias, ars: p.ars, usd: p.usd, hasta: Date.now() })), ...(act?.historial || [])].filter((h) => h.hasta > Date.now() - 30 * 864e5).slice(0, 60);
    return { data: { planes: l, historial, actualizado: Date.now(), por: email || null } };
  });
  return cargarScript({ forzar: true });
}

/** Valida lo que el cliente quiere comprar. Devuelve {ref, descripcion, ars, usd, dias} o {status, error}. */
export async function prepararScript(u, pedido) {
  if (!u || !u.uid || String(u.uid).includes(":")) return { status: 400, error: "Cuenta inválida." };
  const c = await cargarScript();
  const p = c.planes.find((x) => x.activo && x.id === String(pedido?.plan || ""));
  if (!p) return { status: 400, error: "Ese plan ya no está disponible. Actualiza la página." };
  if (!secreto()) return { status: 503, error: "La venta de keys no está disponible ahora mismo. Escríbenos por Telegram." };
  return { ref: `${u.uid}:${PLAN_SCRIPT}:${p.id}:${p.dias}`, descripcion: `Key Jitterx Script ${p.dias} días`, ars: p.ars, usd: p.usd, dias: p.dias, plan: p.id };
}

/** ¿Este importe corresponde al plan (precio actual o uno de los últimos 7 días con los mismos días)? */
export async function importeScriptValido(planId, dias, monto, moneda) {
  const c = await cargarScript({ forzar: true });
  const campo = moneda === "USD" ? "usd" : "ars";
  const ok = (p) => p && Number(p.dias) === Number(dias) && p[campo] != null && Math.abs(Number(p[campo]) - Number(monto)) <= 0.01;
  return c.planes.some((p) => p.id === planId && ok(p)) || c.historial.some((h) => h.id === planId && h.hasta > Date.now() - GRACIA_MS && ok(h));
}

// ---------- bot de keys ----------
const secreto = () => (process.env.SCRIPT_SHOP_SECRET || "").trim();
const botUrl = () => (process.env.SCRIPT_API_URL || "https://reg.jitterxcloud.dev:8444").trim().replace(/\/+$/, "");

async function bot(path, body) {
  if (!secreto()) throw Object.assign(new Error("Falta SCRIPT_SHOP_SECRET en Vercel"), { codigo: "SIN_SECRETO" });
  const raw = JSON.stringify(body), ts = String(Math.floor(Date.now() / 1000));
  const sign = crypto.createHmac("sha256", secreto()).update(ts + "." + raw).digest("hex");
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  let r;
  try { r = await fetch(botUrl() + path, { method: "POST", body: raw, signal: ctl.signal, headers: { "content-type": "application/json", "X-Jitterx-Ts": ts, "X-Jitterx-Sign": sign } }); }
  catch (e) { throw Object.assign(new Error("El servidor de keys no responde (" + e.message + ")"), { codigo: "BOT_CAIDO" }); }
  finally { clearTimeout(t); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw Object.assign(new Error("Servidor de keys: " + (j.error || "HTTP " + r.status)), { codigo: r.status === 401 ? "FIRMA" : "BOT_ERROR" });
  return j;
}

/** Estado de varias keys en el bot: {KEY: {existe, horas, expira (s), ip}}. Nunca lanza. */
export async function estadoKeys(keys) {
  if (!keys.length || !secreto()) return {};
  try { return (await bot("/api/shop/estado", { keys })).keys || {}; } catch (e) { console.error("script: estado de keys", e.message); return {}; }
}

/** ¿Responde el bot y acepta la firma? (para /admin) */
export async function probarBot() {
  if (!secreto()) return { ok: false, error: "Falta SCRIPT_SHOP_SECRET en Vercel." };
  try { await bot("/api/shop/estado", { keys: [] }); return { ok: true, url: botUrl() }; }
  catch (e) { return { ok: false, url: botUrl(), error: e.message }; }
}

// ---------- keys vendidas ----------
const filaKey = (r) => ({ uid: r.uid, email: r.email, key: r.key, dias: r.dias, plan: r.plan, orden: r.orden, regalo: r.regalo, creado: Number(r.creado) });
export async function keysDe(uid) {
  await listo();
  return (await q(`SELECT * FROM jx_script_keys WHERE uid = $1 ORDER BY creado DESC`, [uid])).map(filaKey);
}
export async function todasLasKeys(limite = 500) {
  await listo();
  return (await q(`SELECT * FROM jx_script_keys ORDER BY creado DESC LIMIT $1`, [limite])).map(filaKey);
}
async function guardarKey(reg) {
  await listo();
  await q(`INSERT INTO jx_script_keys (orden, uid, email, key, dias, plan, regalo, creado) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (orden) DO NOTHING`,
    [reg.orden, reg.uid, reg.email || null, reg.key, reg.dias, reg.plan || null, !!reg.regalo, reg.creado]);
}

/**
 * Entrega la key de un pago aprobado. Idempotente: el bot devuelve la misma key para la misma orden.
 * Devuelve {ok, key} o {ok:false, error} (temporal: se reintenta; nunca se devuelve el dinero por un fallo del bot).
 */
export async function entregarScript(pay, { email = null, regalo = false } = {}) {
  const [uid, , plan, dias] = String(pay.external_reference || "").split(":");
  const d = Number(dias);
  if (!uid || !(d >= 1 && d <= 3650)) return { ok: false, ignorado: true, error: "Pedido de key inválido." };
  const orden = /^\d+$/.test(String(pay.id)) ? "mp-" + pay.id : String(pay.id); // mismo id que en pagos.json
  try {
    const j = await bot("/api/shop/genkey", { orden, dias: d, email: email || "" });
    await guardarKey({ uid, email, key: j.key, dias: d, plan, orden, regalo: !!regalo, creado: Date.now() });
    return { ok: true, key: j.key, tipo: "script", repetida: !!j.repetida };
  } catch (e) {
    console.error("script: no se pudo generar la key del pago", orden, e.codigo || "", e.message);
    return { ok: false, error: e.codigo === "SIN_SECRETO" || e.codigo === "FIRMA" ? "La tienda aún no está conectada al servidor de keys." : "El servidor de keys no respondió. Tu key se generará sola en unos minutos.", tipo: "script" };
  }
}
