// Venta de VPS. Los servidores están en la cuenta de Truobox del dueño (TRUOBOX_API_KEY en Vercel).
//  - La API de Truobox administra VPS, pero NO permite comprarlos. El dueño los contrata en truobox.com y los pone a la
//    venta en /admin → VPS. Solo se entrega (y se borra) un VPS que él haya marcado: los suyos propios no se tocan.
//  - Al aprobarse un pago se asigna un VPS libre de ese plan. Si no hay, el pedido queda «en espera» y se entrega solo
//    en cuanto el dueño añada uno.
//  - El cliente elige sistema y contraseña de root al instalar. La contraseña va directa a Truobox: no se guarda.
//  - Vencido: se apaga, se conservan los datos 3 días y después vuelve al stock (la siguiente instalación borra el disco).
// external_reference del pago:  uid:vps:idPedido   (el plan y el importe quedan fijados en jx_vps_pedidos)
import crypto from "node:crypto";
import { leer, actualizar } from "./kv.js";
import { q, listo } from "./db.js";
import { dolar } from "./dolar.js";
import { MONEDA } from "./precios.js";
import { permitidos } from "./admin.js";
import { anotar } from "./pagos.js";
import { enviarVps, enviarAlDueno } from "./correo.js";

export const PLAN_VPS = "vps";
const DOC = "config/vps.json";
const DIAS = 30, MES = DIAS * 864e5, GRACIA = 3 * 864e5, MAX_POR_CLIENTE = 5;
const err = (status, error, codigo) => Object.assign(new Error(error), { status, codigo });

// Datos de cada plan. «truobox» es el nombre del producto allí; «costo» es su precio de lista por mes (se cambia en /admin).
export const PLANES = [
  { id: "s4", ram: 4, cpu: 2, dedicado: false, disco: 60, truobox: "VPS Pro S", costo: 9.95 },
  { id: "m8", ram: 8, cpu: 4, dedicado: false, disco: 120, truobox: "VPS Pro M", costo: 12.95 },
  { id: "d8", ram: 8, cpu: 2, dedicado: true, disco: 120, truobox: "VPS Dedi S", costo: 14.95 },
  { id: "l16", ram: 16, cpu: 6, dedicado: false, disco: 240, truobox: "VPS Pro L", costo: 24.95 },
];
const plan = (id) => PLANES.find((p) => p.id === id) || null;
export const nombrePlan = (id) => { const p = plan(id); return p ? `VPS ${p.ram} GB${p.dedicado ? " dedicado" : ""}` : "VPS"; };

// ---------- configuración y precios ----------
const st = (globalThis.__jxVps ||= { t: 0, cfg: null, vivo: new Map() });
const limpiaCfg = (d = {}) => ({
  abierto: d.abierto === true, encargo: d.encargo !== false,
  plazo: Number(d.plazo) >= 1 && Number(d.plazo) <= 168 ? Math.round(Number(d.plazo)) : 24,
  ganancia: Number(d.ganancia) >= 5 && Number(d.ganancia) <= 400 ? Number(d.ganancia) : 45,
  planes: Object.fromEntries(PLANES.map((p) => { const x = d.planes?.[p.id] || {}; return [p.id, { costo: Number(x.costo) > 0 ? Number(x.costo) : p.costo, activo: x.activo !== false }]; })),
  actualizado: d.actualizado || null, por: d.por || null,
});
export async function cargarVps({ forzar = false } = {}) {
  if (!forzar && st.cfg && Date.now() - st.t < 30000) return st.cfg;
  try { st.cfg = limpiaCfg((await leer(DOC))?.data || {}); }
  catch (e) { console.error("vps: no se pudo leer la configuración", e.message); if (!st.cfg) return limpiaCfg(); }
  st.t = Date.now(); return st.cfg;
}
export async function guardarVps(b, email) {
  const g = Number(b.ganancia), pz = Number(b.plazo);
  if (!(g >= 5 && g <= 400)) throw err(400, "La ganancia tiene que estar entre 5 y 400 %.");
  if (!(pz >= 1 && pz <= 168)) throw err(400, "El plazo de entrega tiene que estar entre 1 y 168 horas.");
  for (const p of PLANES) { const c = Number(b.planes?.[p.id]?.costo); if (!(c >= 1 && c <= 2000)) throw err(400, `Revisa el costo de ${nombrePlan(p.id)}: tiene que estar entre 1 y 2000 dólares.`); }
  const c = limpiaCfg({ ...b, actualizado: Date.now(), por: email });
  if (c.abierto && !llave()) throw err(400, "Falta TRUOBOX_API_KEY en Vercel: sin ella no se puede entregar ningún VPS.");
  await actualizar(DOC, () => ({ data: c })); st.t = 0;
  return cargarVps({ forzar: true });
}

// Lo que se cobra cubre el costo, la ganancia y la comisión del medio de pago (Mercado Pago ~7,6 % con IVA; PayPal ~5,4 % + USD 0,30).
const COMISION = { mp: 0.08, pp: 0.06, ppFijo: 0.3 };
export function precioDe(costo, ganancia, cotiza) {
  const neto = costo * (1 + ganancia / 100);
  return {
    usd: Math.ceil(((neto + COMISION.ppFijo) / (1 - COMISION.pp)) * 2 - 1e-9) / 2,                               // múltiplos de USD 0,50
    ars: cotiza && MONEDA === "ARS" ? Math.ceil((neto * cotiza) / (1 - COMISION.mp) / 500 - 1e-9) * 500 : null, // múltiplos de $500
  };
}

/** Lo que ve la web: planes a la venta con su precio, o null si la venta está cerrada. */
export async function vpsPublico() {
  const c = await cargarVps();
  if (!c.abierto || !llave()) return null;
  await listo();
  const [d, libres] = await Promise.all([dolar(), q(`SELECT plan, count(*)::int AS n FROM jx_vps_stock WHERE estado = 'libre' GROUP BY plan`)]);
  const planes = PLANES.filter((p) => c.planes[p.id].activo).map(({ id, ram, cpu, dedicado, disco }) => ({
    id, ram, cpu, dedicado, disco, ...precioDe(c.planes[id].costo, c.ganancia, d?.valor), stock: libres.some((l) => l.plan === id && l.n > 0),
  }));
  return planes.length ? { planes, encargo: c.encargo, plazo: c.plazo } : null;
}

// ---------- API de Truobox ----------
const llave = () => (process.env.TRUOBOX_API_KEY || "").trim();
const base = () => (process.env.TRUOBOX_API_URL || "https://api.truobox.com").trim().replace(/\/+$/, "");
export async function tb(method, path, body, idem) {
  if (!llave()) throw err(503, "Falta TRUOBOX_API_KEY en Vercel.", "SIN_LLAVE");
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000);
  let r, j;
  try {
    r = await fetch(base() + "/v1" + path, { method, signal: ctl.signal, body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: "Bearer " + llave(), ...(body ? { "content-type": "application/json" } : {}), ...(method !== "GET" ? { "idempotency-key": idem || crypto.randomUUID() } : {}) } });
    j = await r.json().catch(() => ({}));
  } catch (e) { throw err(502, "Truobox no responde (" + (e.name === "AbortError" ? "tardó demasiado" : e.message) + ").", "CAIDO"); }
  finally { clearTimeout(t); }
  if (!r.ok) {
    const e = j.error || {};
    throw err(502, `Truobox ${r.status}: ${String(e.message || e.code || "error").slice(0, 200)}`, r.status === 401 ? "LLAVE" : r.status === 403 ? "PERMISO" : r.status === 404 ? "NO_EXISTE" : r.status === 429 ? "LIMITE" : "TRUOBOX");
  }
  return j;
}
const SVC = /^svc_[\w-]{1,40}$/;
async function todos(path) {
  const out = []; let c = null;
  for (let i = 0; i < 10; i++) { const j = await tb("GET", path + "?limit=100" + (c ? "&cursor=" + encodeURIComponent(c) : "")); out.push(...(j.data || [])); c = j.has_more ? j.next_cursor : null; if (!c) break; }
  return out;
}

// ---------- pedidos ----------
const filaV = (r) => ({ ...r, vence: r.vence == null ? null : Number(r.vence), creado: Number(r.creado), datos: r.datos || {} });
const vpsPorId = async (id) => { const r = await q(`SELECT * FROM jx_vps WHERE id = $1`, [String(id)]); return r.length ? filaV(r[0]) : null; };
export const pedidosVps = async (uid) => { await listo(); return q(`SELECT id, tipo, plan FROM jx_vps_pedidos ${uid ? "WHERE uid = $1" : ""} ORDER BY creado DESC LIMIT 1000`, uid ? [uid] : []); };
export const textoPedido = (ref, peds) => { const p = (peds || []).find((x) => x.id === String(ref).split(":")[2]); return p ? (p.tipo === "renovar" ? "Renovación " : "") + nombrePlan(p.plan) : "VPS"; };

/** Valida la compra y fija su precio. Devuelve {ref, descripcion, ars, usd} o {status, error}. */
export async function prepararVps(u, pedido) {
  if (!u || !u.uid || String(u.uid).includes(":")) return { status: 400, error: "Cuenta inválida." };
  await listo();
  const c = await cargarVps({ forzar: true });
  if (!llave()) return { status: 503, error: "La venta de VPS no está disponible ahora mismo." };
  let pl, vps = null;
  if (pedido?.renovar) {
    const v = await vpsPorId(pedido.renovar);
    if (!v || v.uid !== u.uid || ["terminado", "cancelado", "espera"].includes(v.estado)) return { status: 404, error: "No encontramos ese VPS en tu cuenta, o ya se liberó." };
    pl = plan(v.plan); vps = v.id;
  } else {
    pl = plan(String(pedido?.plan || ""));
    if (!c.abierto || !pl || !c.planes[pl.id].activo) return { status: 400, error: "Ese plan ya no está disponible. Actualiza la página." };
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM jx_vps WHERE uid = $1 AND estado NOT IN ('terminado', 'cancelado')`, [u.uid]);
    if (n >= MAX_POR_CLIENTE) return { status: 409, error: `Ya tienes el máximo de VPS (${MAX_POR_CLIENTE}). Escríbenos por Telegram si necesitas más.` };
    if (!c.encargo && !(await q(`SELECT 1 FROM jx_vps_stock WHERE plan = $1 AND estado = 'libre' LIMIT 1`, [pl.id])).length) return { status: 409, error: "Ese VPS se agotó. Prueba con otro plan o vuelve más tarde." };
  }
  const p = precioDe(c.planes[pl.id].costo, c.ganancia, (await dolar())?.valor);
  const id = crypto.randomBytes(9).toString("hex");
  await q(`INSERT INTO jx_vps_pedidos (id, uid, email, tipo, plan, vps, ars, usd, creado) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, u.uid, u.email || null, vps ? "renovar" : "nuevo", pl.id, vps, p.ars, p.usd, Date.now()]);
  return { ref: `${u.uid}:${PLAN_VPS}:${id}`, descripcion: (vps ? "Renovación " : "") + nombrePlan(pl.id) + ", 30 días", ars: p.ars, usd: p.usd };
}

/** ¿El importe cobrado es el que se fijó en ese pedido? */
export async function importeVpsValido(ref, monto, moneda) {
  await listo();
  const [uid, , id] = String(ref).split(":");
  const r = await q(`SELECT ars, usd FROM jx_vps_pedidos WHERE id = $1 AND uid = $2`, [String(id), uid]);
  const v = r.length ? r[0][moneda === "USD" ? "usd" : "ars"] : null;
  return v != null && Math.abs(Number(v) - Number(monto)) <= 0.01;
}

/** Entrega un pago aprobado. Idempotente: el mismo pago no crea ni suma dos veces. */
export async function entregarVps(pay) {
  await listo();
  const [uid, , id] = String(pay.external_reference || "").split(":");
  const orden = /^\d+$/.test(String(pay.id)) ? "mp-" + pay.id : String(pay.id);
  const r = await q(`UPDATE jx_vps_pedidos SET orden = $3 WHERE id = $1 AND uid = $2 AND (orden IS NULL OR orden = $3) RETURNING *`, [String(id), uid, orden]);
  if (!r.length) return { ok: false, tipo: "vps", ignorado: true, revisar: true, error: "Ese pedido no existe o ya se pagó con otro pago. Revisa si hay que devolver este." };
  const p = r[0];
  if (p.tipo === "renovar") return sumarMes(p);
  const n = await q(`INSERT INTO jx_vps (id, uid, email, plan, estado, orden, creado) VALUES ($1,$2,$3,$4,'espera',$5,$6) ON CONFLICT (id) DO NOTHING RETURNING id`, [p.id, p.uid, p.email, p.plan, orden, Date.now()]);
  return asignar(p.id, { nuevo: n.length > 0 });
}

/** Da un VPS libre a un pedido en espera. Todo en una consulta: dos compras a la vez nunca reciben el mismo. */
async function asignar(id, { nuevo = false } = {}) {
  const r = await q(`
    WITH yo AS (SELECT id, plan FROM jx_vps WHERE id = $1 AND estado = 'espera' FOR UPDATE),
    libre AS (SELECT s.servicio FROM jx_vps_stock s, yo WHERE s.plan = yo.plan AND s.estado = 'libre' ORDER BY s.agregado LIMIT 1 FOR UPDATE OF s SKIP LOCKED),
    toma AS (UPDATE jx_vps_stock s SET estado = 'usado' FROM libre WHERE s.servicio = libre.servicio RETURNING s.servicio, s.ip)
    UPDATE jx_vps v SET servicio = toma.servicio, ip = toma.ip, estado = 'asignado', vence = $2 FROM toma WHERE v.id = $1 RETURNING v.*`, [id, Date.now() + MES]);
  const v = r.length ? filaV(r[0]) : await vpsPorId(id);
  if (!v) return { ok: false, tipo: "vps", error: "No se pudo registrar el pedido." };
  if (r.length) {
    if (v.orden) await anotar({ id: v.orden, estado: "entregado", error: null });
    if (v.email) await enviarVps(v.email, { tipo: "listo", plan: nombrePlan(v.plan), ip: v.ip, vence: v.vence }).catch((e) => console.error("vps: correo de entrega", e.message));
    console.log("vps:", v.id, "asignado a", v.servicio);
  } else if (nuevo && v.estado === "espera") {
    const c = await cargarVps(), p = plan(v.plan);
    if (v.email) await enviarVps(v.email, { tipo: "espera", plan: nombrePlan(v.plan), plazo: c.plazo }).catch((e) => console.error("vps: correo de espera", e.message));
    await alDueno("Vendiste un VPS y no tienes stock", [`Pagaron un ${nombrePlan(v.plan)} (${v.email || "sin correo"}).`, `1. Compra un ${p.truobox} en truobox.com.`, "2. Entra a tu panel de administrador, sección VPS, y ponlo a la venta. Se entrega solo a este cliente.", `Le prometiste la entrega en ${c.plazo} horas.`]);
  }
  return { ok: true, tipo: "vps", espera: v.estado === "espera", vps: v.id };
}
export async function repartir() {
  const r = await q(`SELECT id FROM jx_vps WHERE estado = 'espera' ORDER BY creado LIMIT 50`);
  let n = 0; for (const x of r) if (!(await asignar(x.id)).espera) n++;
  return n;
}
const alDueno = async (asunto, lineas) => { for (const e of permitidos().slice(0, 3)) await enviarAlDueno(e, asunto, lineas).catch((x) => console.error("vps: correo al dueño", x.message)); };

async function sumarMes(p) {
  const r = await q(`
    WITH v0 AS (SELECT id, estado FROM jx_vps WHERE id = $2 AND estado <> 'terminado' FOR UPDATE),
    ped AS (UPDATE jx_vps_pedidos SET aplicado = true FROM v0 WHERE jx_vps_pedidos.id = $1 AND NOT aplicado RETURNING vps)
    UPDATE jx_vps v SET vence = GREATEST(v.vence, $3::bigint) + $4::bigint, estado = CASE WHEN v.estado = 'vencido' THEN (CASE WHEN v.sistema IS NULL THEN 'asignado' ELSE 'activo' END) ELSE v.estado END
    FROM ped, v0 WHERE v.id = ped.vps RETURNING v.*, v0.estado AS antes`, [p.id, p.vps, Date.now(), MES]);
  if (!r.length) {
    const ya = await q(`SELECT aplicado FROM jx_vps_pedidos WHERE id = $1`, [p.id]);
    return ya[0]?.aplicado ? { ok: true, tipo: "vps", vps: p.vps } : { ok: false, tipo: "vps", ignorado: true, revisar: true, error: "Pagó la renovación, pero su VPS ya se había liberado. Hay que devolverle el dinero o darle otro." };
  }
  if (r[0].antes === "vencido" && r[0].sistema) await tb("POST", `/vps/${r[0].servicio}/power`, { action: "start" }).catch((e) => console.error("vps: no se pudo encender al renovar", r[0].id, e.message));
  return { ok: true, tipo: "vps", vps: p.vps };
}

// ---------- lo que hace el cliente ----------
async function mio(uid, id, estados) {
  await listo();
  const v = await vpsPorId(id);
  if (!v || v.uid !== uid || !v.servicio || ["terminado", "cancelado"].includes(v.estado)) throw err(404, "No encontramos ese VPS en tu cuenta.");
  if (v.vence && v.vence <= Date.now()) throw err(409, "Tu VPS venció. Renuévalo para volver a usarlo.");
  if (!estados.includes(v.estado)) throw err(409, v.estado === "instalando" ? "Tu VPS se está instalando. Espera a que termine." : "Primero instala un sistema en tu VPS.");
  return v;
}
const paraCliente = (e, que) => { if (e.status && e.status < 500) throw e; console.error("vps:", que, e.codigo || "", e.message); throw err(502, "El proveedor de servidores no respondió. Prueba de nuevo en un minuto."); };

export async function sistemas(uid, id) {
  const v = await mio(uid, id, ["asignado", "activo"]);
  try { return (await todos(`/vps/${v.servicio}/templates`)).map((t) => ({ id: String(t.id), nombre: String(t.name || t.id) })); }
  catch (e) { return paraCliente(e, "sistemas"); }
}

export const claveValida = (c) => typeof c === "string" && /^[\x21-\x7e]{10,64}$/.test(c) && /[a-z]/i.test(c) && /\d/.test(c);
/** Instala (o reinstala) el sistema. BORRA el disco. */
export async function instalarVps(uid, id, { sistema, clave }) {
  if (!claveValida(clave)) throw err(400, "La contraseña necesita entre 10 y 64 caracteres, con letras y números, sin espacios ni acentos.");
  const v = await mio(uid, id, ["asignado", "activo"]);
  const t = (await sistemas(uid, id)).find((x) => x.id === String(sistema));
  if (!t) throw err(400, "Ese sistema no está disponible para tu VPS. Elige otro.");
  // Se reserva antes de llamar: dos toques seguidos no lanzan dos instalaciones
  const r = await q(`UPDATE jx_vps SET estado = 'instalando', op = NULL, sistema = $3, datos = datos || $4::jsonb WHERE id = $1 AND estado = $2 RETURNING id`, [v.id, v.estado, t.nombre, JSON.stringify({ desde: Date.now(), error: null })]);
  if (!r.length) throw err(409, "Tu VPS ya se está instalando.");
  const pide = (idem) => tb("POST", `/vps/${v.servicio}/reinstall`, { template: t.id, root_password: clave }, idem), idem = "jx-inst-" + crypto.randomUUID();
  try {
    // Si se corta sin respuesta, se repite con la misma clave de idempotencia: Truobox no instala dos veces
    const o = await pide(idem).catch((e) => { if (e.codigo === "CAIDO") return pide(idem); throw e; });
    await q(`UPDATE jx_vps SET op = $2 WHERE id = $1`, [v.id, o.id || null]);
  } catch (e) {
    const x = e.codigo === "CAIDO" ? await tb("GET", `/vps/${v.servicio}`).catch(() => null) : null;
    if (!x?.reinstalling) { await q(`UPDATE jx_vps SET estado = $2, sistema = $3 WHERE id = $1 AND estado = 'instalando'`, [v.id, v.estado, v.sistema]); return paraCliente(e, "instalar"); }
  }
  st.vivo.delete(v.servicio);
}

export async function energia(uid, id, accion) {
  if (!["start", "shutdown", "reboot"].includes(accion)) throw err(400, "Acción inválida.");
  const v = await mio(uid, id, ["activo"]);
  try { await tb("POST", `/vps/${v.servicio}/power`, { action: accion }); } catch (e) { return paraCliente(e, "energía"); }
  st.vivo.delete(v.servicio);
}

async function vivo(servicio) {
  const c = st.vivo.get(servicio); if (c && Date.now() - c.t < 8000) return c.v;
  const v = await tb("GET", `/vps/${servicio}`).catch((e) => { console.error("vps: estado de", servicio, e.message); return null; });
  if (st.vivo.size > 500) st.vivo.clear();
  if (v) st.vivo.set(servicio, { t: Date.now(), v });
  return v;
}
/** ¿Terminó la instalación? */
async function refrescar(v) {
  const van = Date.now() - (v.datos.desde || 0); let fin = null, error = null;
  if (v.op) {
    try { const o = await tb("GET", `/operations/${encodeURIComponent(v.op)}`); if (o.status === "succeeded") fin = "activo"; else if (o.status === "failed") { fin = "asignado"; error = "La instalación falló. Vuelve a intentarlo o elige otro sistema."; } }
    catch (e) { if (e.codigo !== "PERMISO") return v; v.op = null; } // la clave no tiene operations:read: se mira el propio VPS
  }
  if (!fin && !v.op && van > 90000) { const x = await tb("GET", `/vps/${v.servicio}`).catch(() => null); if (x && !x.reinstalling && x.state === "running") fin = "activo"; }
  if (!fin && van > 45 * 60000) { fin = "asignado"; error = "La instalación tardó demasiado. Vuelve a intentarlo."; }
  if (!fin) return v;
  await q(`UPDATE jx_vps SET estado = $2, op = NULL, sistema = CASE WHEN $2 = 'activo' THEN sistema ELSE NULL END, datos = datos || $3::jsonb WHERE id = $1 AND estado = 'instalando'`, [v.id, fin, JSON.stringify({ error })]);
  return vpsPorId(v.id);
}

export async function misVps(uid) {
  await listo();
  let l = (await q(`SELECT * FROM jx_vps WHERE uid = $1 AND estado NOT IN ('terminado', 'cancelado') ORDER BY creado DESC LIMIT 20`, [uid])).map(filaV);
  if (!l.length) return [];
  if (l.some((v) => v.vence && v.vence <= Date.now() && v.estado !== "vencido")) { await vencer({ uid }); l = (await q(`SELECT * FROM jx_vps WHERE uid = $1 AND estado NOT IN ('terminado', 'cancelado') ORDER BY creado DESC LIMIT 20`, [uid])).map(filaV); }
  const c = await cargarVps(), d = await dolar();
  return Promise.all(l.map(async (v0) => {
    const v = v0.estado === "instalando" ? await refrescar(v0) : v0, p = plan(v.plan) || {};
    const x = v.estado === "activo" ? await vivo(v.servicio) : null;
    const uso = (a) => (a && a.total_bytes ? { usado: a.used_bytes, total: a.total_bytes } : null);
    return {
      id: v.id, plan: v.plan, ram: p.ram, cpu: p.cpu, dedicado: p.dedicado, disco: p.disco, ip: v.ip, sistema: v.sistema, estado: v.estado, vence: v.vence, creado: v.creado,
      desde: v.estado === "instalando" ? v.datos.desde : undefined, error: v.datos.error || undefined, plazo: v.estado === "espera" ? c.plazo : undefined, borrado: v.estado === "vencido" ? v.vence + GRACIA : undefined,
      ...precioDe((c.planes[v.plan] || {}).costo || 0, c.ganancia, d?.valor),
      vivo: x ? { estado: x.status === "suspended" ? "suspendido" : x.state, activo: x.uptime_seconds, cpu: x.cpu?.usage_percent ?? null, ram: uso(x.memory), disco: uso(x.disk) } : null,
    };
  }));
}

// ---------- vencimientos ----------
/** Apaga los vencidos y, tras los días de gracia, los devuelve al stock. */
export async function vencer({ uid = null, ahora = Date.now() } = {}) {
  await listo();
  const de = uid ? " AND uid = $2" : "", par = uid ? [ahora, uid] : [ahora];
  const nuevos = (await q(`UPDATE jx_vps SET estado = 'vencido' WHERE estado IN ('asignado', 'activo', 'instalando') AND vence <= $1::bigint${de} RETURNING *`, par)).map(filaV);
  for (const v of nuevos) {
    await tb("POST", `/vps/${v.servicio}/power`, { action: "shutdown" }).catch((e) => console.error("vps: no se pudo apagar", v.id, e.message));
    if (v.email) await enviarVps(v.email, { tipo: "vencido", plan: nombrePlan(v.plan), ip: v.ip, vence: v.vence + GRACIA }).catch(() => {});
  }
  const fuera = (await q(`UPDATE jx_vps SET estado = 'terminado' WHERE estado = 'vencido' AND vence <= $1::bigint - ${GRACIA}${de} RETURNING *`, par)).map(filaV);
  for (const v of fuera) await q(`UPDATE jx_vps_stock SET estado = 'libre', agregado = $2 WHERE servicio = $1 AND estado = 'usado'`, [v.servicio, ahora]);
  return { vencidos: nuevos.length, liberados: fuera };
}
export const porVencer = async (ahora, ventana) => { await listo(); return (await q(`SELECT * FROM jx_vps WHERE estado IN ('asignado', 'activo') AND vence > $1 AND vence <= $2 AND email IS NOT NULL`, [ahora, ahora + ventana])).map(filaV); };

/** Tarea diaria: vence, reparte y avisa al dueño de lo que le puede costar dinero. */
export async function diarioVps({ ahora = Date.now() } = {}) {
  if (!llave()) return null;
  await listo();
  const { vencidos, liberados } = await vencer({ ahora });
  await sincronizar().catch((e) => console.error("vps: sincronizar", e.message));
  const repartidos = await repartir();
  await q(`DELETE FROM jx_vps_pedidos WHERE orden IS NULL AND creado < $1`, [ahora - 60 * 864e5]);
  const l = [];
  for (const v of liberados) l.push(`${v.ip || v.servicio} (${nombrePlan(v.plan)}) quedó libre: ${v.email || "el cliente"} no renovó. Ya está otra vez a la venta.`);
  const espera = await q(`SELECT plan, email FROM jx_vps WHERE estado = 'espera' ORDER BY creado`);
  for (const v of espera) l.push(`${v.email || "Un cliente"} sigue esperando su ${nombrePlan(v.plan)}. Compra un ${plan(v.plan)?.truobox} o devuélvele el dinero.`);
  const sv = await todos("/services").catch(() => []), libres = new Set((await q(`SELECT servicio FROM jx_vps_stock WHERE estado = 'libre'`)).map((x) => x.servicio));
  for (const s of sv) { const t = Date.parse(s.next_due_date || ""); if (libres.has(s.id) && t && t > ahora && t - ahora < 9 * 864e5) l.push(`${s.primary_ip || s.id} está sin vender y Truobox te lo cobra el ${new Date(t).toLocaleDateString("es-AR", { timeZone: "UTC" })}. Si no lo quieres pagar, cancélalo allí con 7 días de anticipación.`); }
  if (l.length) await alDueno("Tus VPS: hay algo para revisar", l);
  return { vencidos, liberados: liberados.length, repartidos, avisos: l.length };
}

// ---------- administración ----------
/** Quita del stock lo que ya no está activo en Truobox y actualiza las IP. */
async function sincronizar(lista) {
  const sv = lista || (await todos("/services"));
  const vivos = new Map(sv.filter((s) => s.family === "vps" && s.status === "active").map((s) => [s.id, s]));
  for (const x of await q(`SELECT servicio, ip, estado FROM jx_vps_stock WHERE estado IN ('libre', 'usado')`)) {
    const s = vivos.get(x.servicio);
    if (!s && x.estado === "libre") await q(`UPDATE jx_vps_stock SET estado = 'retirado' WHERE servicio = $1 AND estado = 'libre'`, [x.servicio]);
    else if (s && s.primary_ip && s.primary_ip !== x.ip) { await q(`UPDATE jx_vps_stock SET ip = $2 WHERE servicio = $1`, [x.servicio, s.primary_ip]); await q(`UPDATE jx_vps SET ip = $2 WHERE servicio = $1 AND estado NOT IN ('terminado', 'cancelado')`, [x.servicio, s.primary_ip]); }
  }
}
export async function adminVps() {
  await listo();
  const c = await cargarVps({ forzar: true }), d = await dolar();
  let sv = [], conexion = { ok: true };
  try { sv = (await todos("/services")).filter((s) => s.family === "vps" && !["terminated", "cancelled"].includes(s.status)); await sincronizar(sv); }
  catch (e) { conexion = { ok: false, error: e.codigo === "LLAVE" ? "Truobox rechazó la clave: puede estar borrada o mal copiada." : e.message }; }
  const [stock, vps] = await Promise.all([q(`SELECT * FROM jx_vps_stock`), q(`SELECT * FROM jx_vps WHERE estado NOT IN ('terminado', 'cancelado') ORDER BY creado DESC LIMIT 300`)]);
  return {
    conexion, config: c, dolar: d, moneda: MONEDA,
    planes: PLANES.map((p) => ({ ...p, nombre: nombrePlan(p.id), ...c.planes[p.id], ...precioDe(c.planes[p.id].costo, c.ganancia, d?.valor), libres: stock.filter((s) => s.plan === p.id && s.estado === "libre").length })),
    servicios: sv.map((s) => { const x = stock.find((y) => y.servicio === s.id && y.estado !== "retirado"), v = vps.find((y) => y.servicio === s.id);
      return { id: s.id, producto: s.name, etiqueta: s.label, ip: s.primary_ip, estado: s.status, cobro: s.next_due_date, plan: x?.plan || PLANES.find((p) => String(s.name || "").toLowerCase().includes(p.truobox.toLowerCase()))?.id || null, stock: x?.estado || null, cliente: v?.email || null }; }),
    pedidos: vps.map(filaV).map((v) => ({ id: v.id, email: v.email, plan: nombrePlan(v.plan), estado: v.estado, ip: v.ip, sistema: v.sistema, vence: v.vence, creado: v.creado, pago: v.orden })),
  };
}
/** Pone un VPS de Truobox a la venta. Si hay clientes esperando ese plan, se entrega en el acto. */
export async function ponerStock(servicio, planId) {
  if (!SVC.test(String(servicio)) || !plan(planId)) throw err(400, "Datos inválidos.");
  await listo();
  const s = (await todos("/services")).find((x) => x.id === servicio);
  if (!s || s.family !== "vps" || s.status !== "active") throw err(400, "Ese VPS no está activo en tu cuenta de Truobox.");
  const r = await q(`INSERT INTO jx_vps_stock (servicio, plan, ip, estado, agregado) VALUES ($1,$2,$3,'libre',$4)
    ON CONFLICT (servicio) DO UPDATE SET plan = EXCLUDED.plan, ip = EXCLUDED.ip, estado = 'libre', agregado = EXCLUDED.agregado WHERE jx_vps_stock.estado <> 'usado' RETURNING servicio`, [servicio, planId, s.primary_ip || null, Date.now()]);
  if (!r.length) throw err(409, "Ese VPS lo está usando un cliente.");
  return { entregados: await repartir() };
}
export async function quitarStock(servicio) {
  await listo();
  const r = await q(`UPDATE jx_vps_stock SET estado = 'retirado' WHERE servicio = $1 AND estado = 'libre' RETURNING servicio`, [String(servicio)]);
  if (!r.length) throw err(409, "Ese VPS ya no está libre.");
}
/** Entrega un VPS sin cobro (para probar o compensar a un cliente). Necesita stock. */
export async function regalarVps(uid, email, planId) {
  if (!plan(planId)) throw err(400, "Plan inválido.");
  await listo();
  const id = crypto.randomBytes(9).toString("hex");
  await q(`INSERT INTO jx_vps (id, uid, email, plan, estado, creado) VALUES ($1,$2,$3,$4,'espera',$5)`, [id, uid, email, planId, Date.now()]);
  const r = await asignar(id);
  if (r.espera) { await q(`DELETE FROM jx_vps WHERE id = $1 AND estado = 'espera'`, [id]); throw err(409, "No hay ningún VPS libre de ese plan. Pon uno a la venta primero."); }
}
/** Cancela un pedido sin entregar. «devolver» recibe el id del pago y devuelve true si se devolvió el dinero. */
export async function cancelarEspera(id, devolver) {
  await listo();
  const r = await q(`UPDATE jx_vps SET estado = 'cancelado' WHERE id = $1 AND estado = 'espera' RETURNING orden`, [String(id)]);
  if (!r.length) throw err(409, "Ese pedido ya no está en espera.");
  const ok = r[0].orden ? await devolver(r[0].orden).catch(() => false) : true;
  if (!ok) { await q(`UPDATE jx_vps SET estado = 'espera' WHERE id = $1 AND estado = 'cancelado'`, [String(id)]); throw err(502, "No se pudo devolver el dinero. El pedido sigue en espera: prueba de nuevo o devuélvelo desde Mercado Pago o PayPal."); }
  if (r[0].orden) await anotar({ id: r[0].orden, estado: "devuelto", error: null });
}
