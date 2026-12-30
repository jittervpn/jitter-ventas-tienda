// /api/admin — panel de administración (jitterxcloud.shop/admin). Solo correos de CDN_PERMITIDOS.
//   GET  /api/admin                    -> resumen del negocio
//   GET  /api/admin?que=servicios      -> todos los servicios CDN de todos los clientes (con correo y tráfico)
//   GET  /api/admin?que=trafico&id=ID  -> diagnóstico: qué devuelve la API del CDN sobre tráfico de ese servicio
//   POST {accion:"precios", ars, usd}  -> cambia los precios
//   POST {accion:"renovar", id}        -> renueva 30 días SIN cobro cualquier servicio
//   GET  ?que=cupones · POST {accion:"cupon_activar", email} | {accion:"cupon_rechazar", id} | {accion:"campana", activa, ars, usd, hasta}
//   GET  ?que=pagos                    -> pagos aprobados y estado de su entrega (entregado/pendiente/devuelto/fallido/revisar)
//   GET  ?que=cliente&email=X          -> todo sobre un cliente: prefijo, servicios, cupón y pagos
//   POST {accion:"pago_entregar", id}  -> reintenta (o fuerza, si está en «revisar») la entrega de un pago
//   POST {accion:"mp_entregar", id}   -> consulta ese pago en Mercado Pago y crea/renueva su CDN (idempotente)
//   POST {accion:"cliente_crear", email, origen, ruta} -> crea SIN cobro un CDN en la cuenta de un cliente
//   GET  ?que=vps                      -> venta de VPS: conexión, precios, servidores de Truobox y pedidos
//   POST {accion:"vps_config"|"vps_stock"|"vps_quitar"|"vps_regalar"|"vps_devolver", …}
//   GET  ?que=script                   -> planes de keys del script, estado del bot y keys vendidas
//   POST {accion:"script_planes", planes:[{id,dias,ars,usd,activo}]} · {accion:"script_regalar", email, dias}
// Las pruebas de 1 hora y crear sin cobro siguen en /api/cdn (ya restringidas al admin).
// Cada sección nueva del admin se añade aquí para no gastar funciones del plan (máximo 12).
import { cors } from "../lib/cors.js";
import { limit } from "../lib/ratelimit.js";
import { requireUser } from "../lib/auth.js";
import { esAdmin } from "../lib/admin.js";
import crypto from "node:crypto";
import { cdn, CAMPOS, servicios as listaCdn, mapService, mensaje, estadoHttp, operacionId, prefijo, esMio, rutaDe, limpiarSlug, SLUG_RE, origenValido } from "../lib/cdn.js";
import { uidDeEmail } from "../lib/auth.js";
import { lista as listaPagos, pagosDe, pago as pagoPorId, anotar } from "../lib/pagos.js";
import { reintentar, entregar } from "../lib/entrega.js";
import { mpPago, mpPagosDe, vistaMp } from "../lib/mp.js";
import { PLAN_VPS, adminVps, guardarVps, ponerStock, quitarStock, regalarVps, cancelarEspera, pedidosVps, textoPedido } from "../lib/vps.js";
import { devolver } from "../lib/cdnventa.js";
import { ppDevolver } from "../lib/paypal.js";
import { cargarScript, guardarPlanes, probarBot, todasLasKeys, keysDe, entregarScript } from "../lib/script.js";
import { enviarKeyScript } from "../lib/correo.js";
import { registro, mapPrueba, esDePruebas } from "../lib/pruebas.js";
import { contadorCdn } from "../lib/contador.js";
import { traficoDe, diagnostico } from "../lib/trafico.js";
import { directorio } from "../lib/clientes.js";
import { ppActivo } from "../lib/paypal.js";
import { listaAdmin, activar, rechazar, guardarCampana, cuponDe } from "../lib/cupones.js";
import { enviarCupon } from "../lib/correo.js";
import { MONEDA, cargarPrecios, guardarPrecios, precioCdn, precioUsd } from "../lib/precios.js";

const seguro = async (fn) => { try { return await fn(); } catch (e) { return { error: e.message }; } };
const ID_RE = /^[\w.-]{3,80}$/;
const EMAIL_RE = /^[^\s@"<>(),;:\\]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i;
/** Pagos con el correo del cliente (si lo sabemos) y sin datos internos. */
function pagosVista(l, dir, peds) {
  return [...l].reverse().map((p) => {
    const pf = p.uid ? prefijo(p.uid) : null;
    const [, plan, tipo, a, b] = String(p.ref || "").split(":");
    return { id: p.id, metodo: p.metodo, estado: p.estado, monto: p.monto, moneda: p.moneda, cupon: !!p.cupon, error: p.error || null, creado: p.creado, actualizado: p.actualizado, intentos: p.intentos || 0, manual: !!p.manual,
      email: (pf && dir && dir[pf] && dir[pf].email) || p.email || null, prefijo: pf, tipo: plan === PLAN_VPS ? "vps" : undefined, pedido: plan === PLAN_VPS ? textoPedido(p.ref, peds) : plan === "scr" ? "Key del script · " + a + " días" : tipo === "r" ? "Renovación de " + a : tipo === "n" ? "Nuevo: /" + pf + b + " → " + a : "—" };
  });
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (limit(req, { max: 60, windowMs: 60000 })) return res.status(429).json({ error: "Demasiadas peticiones. Espera un minuto." });
  const u = await requireUser(req, res); if (!u) return;
  if (!esAdmin(u)) return res.status(403).json({ error: "No tienes acceso al panel de administración." });
  const q = req.query || {};
  try {
    if (req.method === "POST") {
      let b = {};
      try { b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; } catch { return res.status(400).json({ error: "Datos inválidos." }); }
      if (b.accion === "precios") {
        const c = await guardarPrecios({ ars: b.ars, usd: b.usd }, u.email);
        console.log("admin: precios cambiados por", u.email, "->", c.ars, MONEDA, "/", c.usd, "USD");
        return res.status(200).json({ ok: true, precios: { ars: c.ars, usd: c.usd, moneda: MONEDA, actualizado: c.actualizado } });
      }
      if (b.accion === "renovar") {
        const id = String(b.id || "");
        if (!ID_RE.test(id)) return res.status(400).json({ error: "Servicio inválido." });
        const j = await cdn("POST", "/v1/services/" + encodeURIComponent(id) + "/renew", {}, { "idempotency-key": "adm-" + id + "-" + Math.floor(Date.now() / 120000) });
        console.log("admin: renovación sin cobro de", id, "por", u.email);
        return res.status(200).json({ ok: true, op: operacionId(j) || null });
      }
      if (b.accion === "cupon_activar") {
        const r = await activar(b.email, u.email);
        if (r.ya) return res.status(200).json({ ok: true, ya: true });
        let avisado = false;
        try { await enviarCupon(r.cupon.email, { ...r.cupon, moneda: MONEDA }); avisado = true; } catch (e) { console.error("admin: no se pudo avisar del cupón", e.message); }
        console.log("admin: cupón activado para", r.cupon.email, "por", u.email);
        return res.status(200).json({ ok: true, avisado });
      }
      if (b.accion === "cupon_rechazar") return res.status(200).json(await rechazar(b.id));
      if (b.accion === "campana") {
        await cargarPrecios({ forzar: true });
        if (Number(b.ars) >= precioCdn() || Number(b.usd) >= precioUsd())
          return res.status(400).json({ error: `El precio con cupón tiene que ser menor que el normal (${MONEDA} ${precioCdn().toLocaleString("es-AR")} y USD ${precioUsd().toFixed(2)}). Revisa la sección Precios.` });
        return res.status(200).json({ ok: true, ...(await guardarCampana(b)) });
      }
      if (b.accion === "pago_entregar") {
        const p = await pagoPorId(String(b.id || ""));
        if (!p) return res.status(404).json({ error: "No encontramos ese pago." });
        const r = await reintentar(p, { forzar: true });
        console.log("admin: entrega manual del pago", p.id, "por", u.email, "->", r.ok ? "ok" : r.error);
        return res.status(r.ok ? 200 : 502).json(r.ok ? { ok: true, op: r.op || null } : { error: r.error || "La API del CDN no pudo crear el servicio." });
      }
      if (b.accion === "mp_entregar") {
        const id = String(b.id || "");
        if (!/^\d{4,20}$/.test(id)) return res.status(400).json({ error: "Número de operación inválido." });
        const pay = await mpPago(id);
        if (pay.status !== "approved") return res.status(400).json({ error: "Ese pago no está aprobado en Mercado Pago (estado: " + pay.status + ")." });
        if ((pay.transaction_amount_refunded || 0) > 0) return res.status(400).json({ error: "Ese pago ya fue devuelto (total o parcialmente)." });
        let r = await entregar(pay);
        if (r.revisar) { const rec = await pagoPorId("mp-" + id); r = await reintentar(rec, { forzar: true }); }
        console.log("admin: entrega del pago MP", id, "por", u.email, "->", r.ok ? "ok" : r.error);
        return res.status(r.ok ? 200 : 502).json(r.ok ? { ok: true, op: r.op || null } : { error: r.error || "No se pudo crear el servicio.", devuelto: !!r.devuelto });
      }
      if (b.accion === "vps_config") { const c = await guardarVps(b, u.email); console.log("admin: configuración de VPS guardada por", u.email); return res.status(200).json({ ok: true, config: c }); }
      if (b.accion === "vps_stock") { const r = await ponerStock(String(b.id || ""), String(b.plan || "")); console.log("admin: VPS a la venta", b.id, b.plan, "por", u.email); return res.status(200).json({ ok: true, ...r }); }
      if (b.accion === "vps_quitar") { await quitarStock(b.id); return res.status(200).json({ ok: true }); }
      if (b.accion === "vps_regalar") {
        const email = String(b.email || "").trim().toLowerCase();
        if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Correo inválido." });
        await regalarVps(uidDeEmail(email), email, String(b.plan || "")); console.log("admin: VPS sin cobro para", email, "por", u.email);
        return res.status(200).json({ ok: true });
      }
      if (b.accion === "vps_devolver") {
        await cancelarEspera(b.id, async (orden) => {
          const p = await pagoPorId(orden); if (!p) return false;
          return p.metodo === "paypal" ? !!p.capId && ppDevolver(p.capId, "VPS sin entregar") : devolver({ id: p.mpId || orden.replace(/^mp-/, ""), status: "approved" }, "VPS sin entregar");
        });
        console.log("admin: pedido de VPS", b.id, "devuelto por", u.email);
        return res.status(200).json({ ok: true });
      }
      if (b.accion === "script_planes") {
        const c = await guardarPlanes(b.planes, u.email);
        console.log("admin: planes del script cambiados por", u.email);
        return res.status(200).json({ ok: true, planes: c.planes });
      }
      if (b.accion === "script_regalar") {
        const email = String(b.email || "").trim().toLowerCase(), dias = Math.round(Number(b.dias));
        if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Correo inválido." });
        if (!(dias >= 1 && dias <= 3650)) return res.status(400).json({ error: "Días inválidos (1 a 3650)." });
        const uid = uidDeEmail(email);
        const r = await entregarScript({ id: "adm-" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex"), external_reference: `${uid}:scr:regalo:${dias}` }, { email, regalo: true });
        if (!r.ok) return res.status(502).json({ error: r.error });
        let avisado = false;
        if (b.avisar !== false) { try { await enviarKeyScript(email, { key: r.key, dias }); avisado = true; } catch (e) { console.error("admin: correo de key", e.message); } }
        console.log("admin: key de", dias, "días regalada a", email, "por", u.email);
        return res.status(200).json({ ok: true, key: r.key, avisado });
      }
      if (b.accion === "cliente_crear") {
        const email = String(b.email || "").trim().toLowerCase();
        if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Correo inválido." });
        const uid = uidDeEmail(email), slug = limpiarSlug(uid, b.ruta), origen = origenValido(b.origen);
        if (!SLUG_RE.test(slug)) return res.status(400).json({ error: mensaje("INVALID_PATH") });
        if (!origen) return res.status(400).json({ error: "El origen debe ser un dominio válido o una IPv4 pública." });
        const path = rutaDe(uid, slug);
        const todos = (await listaCdn({ ttl: 5000 }));
        if (todos.some((s) => s.path === path)) return res.status(409).json({ error: "Ese cliente ya tiene un servicio con esa ruta." });
        const idem = crypto.createHash("sha256").update("adm|" + uid + "|" + origen + "|" + path).digest("hex").slice(0, 40);
        const j = await cdn("POST", "/v1/services", CAMPOS.crear(origen, path), { "idempotency-key": idem });
        console.log("admin: CDN sin cobro para", email, path, "por", u.email);
        if (b.pago) await anotar({ id: String(b.pago), estado: "entregado", error: null, manual: true });
        return res.status(200).json({ ok: true, path, op: operacionId(j) || null });
      }
      return res.status(400).json({ error: "Acción no válida." });
    }
    if (req.method !== "GET") return res.status(405).json({ error: "Método no permitido" });

    if (q.que === "pagos") {
      const [l, dir, peds] = await Promise.all([listaPagos(), seguro(directorio), pedidosVps().catch(() => [])]);
      return res.status(200).json({ pagos: pagosVista(l, dir, peds) });
    }
    if (q.que === "cliente") {
      const email = String(q.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Correo inválido." });
      const uid = uidDeEmail(email), pf = prefijo(uid);
      const [sv, l, dir, cup, mp] = await Promise.all([seguro(async () => (await listaCdn({ ttl: 5000 }))), pagosDe(uid), seguro(directorio), seguro(() => cuponDe(uid)), seguro(() => mpPagosDe(uid))]);
      return res.status(200).json({
        email, prefijo: pf, registrado: !!(dir && dir[pf]), visto: dir && dir[pf] ? dir[pf].visto : null,
        servicios: Array.isArray(sv) ? sv.filter((s) => esMio(uid, s)) : { error: sv.error },
        cupon: cup && !cup.error ? cup.cupon : null,
        pagos: pagosVista(l, dir, await pedidosVps(uid).catch(() => [])),
        keys: (await keysDe(uid).catch(() => [])).map((k) => ({ key: k.key, dias: k.dias, creado: k.creado, regalo: !!k.regalo })),
        mp: Array.isArray(mp) ? mp.map((p) => { const v = vistaMp(p); const rec = l.find((x) => x.id === "mp-" + v.id);
          if (v.pedido && v.pedido.tipo === "nuevo") v.pedido.path = "/" + pf + v.pedido.ruta;
          const existe = v.pedido && (v.pedido.tipo === "script" || v.pedido.tipo === "vps" ? (rec && ["entregado", "espera"].includes(rec.estado)) : Array.isArray(sv) && (v.pedido.tipo === "nuevo" ? sv.some((s) => s.path === v.pedido.path) : sv.some((s) => String(s.id) === v.pedido.servicio)));
          return { ...v, registro: rec ? rec.estado : null, existe: !!existe }; }) : { error: mp.error },
      });
    }
    if (q.que === "vps") return res.status(200).json(await adminVps());
    if (q.que === "script") {
      const [c, bot, ks] = await Promise.all([cargarScript({ forzar: true }), probarBot(), todasLasKeys()]);
      return res.status(200).json({ planes: c.planes, actualizado: c.actualizado, por: c.por, moneda: MONEDA, paypal: ppActivo(), bot,
        keys: ks.slice(0, 200).map((k) => ({ key: k.key, email: k.email, dias: k.dias, creado: k.creado, regalo: !!k.regalo, orden: k.orden })) });
    }
    if (q.que === "cupones") { await cargarPrecios({ forzar: true }); return res.status(200).json({ ...(await listaAdmin()), moneda: MONEDA, normal: { ars: precioCdn(), usd: precioUsd() } }); }
    if (q.que === "precios") {
      const c = await cargarPrecios({ forzar: true });
      const cup = await listaAdmin().catch(() => null);
      return res.status(200).json({ ars: c.ars, usd: c.usd, moneda: MONEDA, paypal: ppActivo(), actualizado: c.actualizado, por: c.por, campana: cup ? cup.campana : null });
    }
    if (q.que === "trafico") {
      if (!ID_RE.test(String(q.id || ""))) return res.status(400).json({ error: "Servicio inválido." });
      const crudo = await seguro(() => cdn("GET", "/v1/services/" + encodeURIComponent(q.id)));
      return res.status(200).json({ servicio: JSON.stringify(crudo).slice(0, 3000), enServicio: mapService(crudo).trafico, endpoints: await diagnostico(q.id) });
    }
    if (q.que === "servicios") {
      const [lista, dir] = await Promise.all([listaCdn({ ttl: 5000 }), seguro(directorio)]);
      const sv = lista.filter((s) => !esDePruebas(s));
      await Promise.all(sv.map(async (s) => { s.trafico = await traficoDe(s.id, s.trafico).catch(() => null); }));
      return res.status(200).json({
        servicios: sv.map((s) => { const p = (String(s.path).match(/^\/(c[0-9a-f]{6})/) || [])[1]; return { ...s, prefijo: p || null, email: (p && dir && dir[p] && dir[p].email) || null }; })
          .sort((a, b) => (a.expira || 0) - (b.expira || 0)),
      });
    }

    // resumen
    await cargarPrecios();
    const [saldo, servicios, pruebas, contador, cup] = await Promise.all([
      seguro(() => cdn("GET", "/v1/balance")),
      seguro(async () => (await listaCdn({ ttl: 5000 }))),
      seguro(async () => (await registro({ accion: "lista" })).pruebas.map(mapPrueba)),
      seguro(() => contadorCdn()),
      seguro(() => listaAdmin()),
    ]);
    const sv = Array.isArray(servicios) ? servicios.filter((s) => !esDePruebas(s)) : [];
    const ahora = Date.now(), en7 = ahora + 7 * 864e5;
    const pr = Array.isArray(pruebas) ? pruebas : [];
    const bytes = sv.reduce((t, s) => t + (s.trafico?.bytes || 0), 0);
    return res.status(200).json({
      admin: { email: u.email },
      saldo,
      cdn: {
        servicios: sv.length,
        clientes: contador?.clientes ?? null,
        activos: contador?.activos ?? null,
        vencenPronto: sv.filter((s) => s.expira && s.expira > ahora && s.expira < en7).length,
        trafico: sv.some((s) => s.trafico) ? bytes : null,
        error: servicios?.error,
      },
      pruebas: { activas: pr.filter((p) => p.estado === "activa" && p.vence > ahora).length, pendientes: pr.filter((p) => p.estado === "pendiente").length, total: pr.length, error: pruebas?.error },
      precios: { tarjeta: precioCdn(), moneda: MONEDA, paypal: ppActivo() ? precioUsd() : null },
      cupones: cup && cup.cupones ? { pendientes: cup.cupones.filter((k) => k.estado === "pendiente").length, activos: cup.cupones.filter((k) => k.estado === "activo").length, usados: cup.cupones.filter((k) => k.estado === "usado").length } : null,
    });
  } catch (e) {
    const c = e.codigo;
    if (e.status && e.status < 500 && !c) return res.status(e.status).json({ error: e.message });
    console.error("api/admin:", c || "", e.message);
    return res.status(c ? estadoHttp(c) : 502).json({ error: c ? mensaje(c) + " (" + e.message + ")" : "No se pudo completar. " + e.message });
  }
}
