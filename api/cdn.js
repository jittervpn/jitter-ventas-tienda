// /api/cdn — servicios CDN (CloudFront) para los clientes de la tienda.
//   GET  /api/cdn            -> mis servicios
//   GET  /api/cdn?op=ID      -> estado de una operación (crear/renovar/cambiar origen)
//   POST /api/cdn {accion:'crear',origen,ruta} | {accion:'renovar',id} | {accion:'origen',id,origen}
// La clave del servicio CDN vive solo en Vercel (CDN_API_KEY); el cliente nunca la ve.
import crypto from "node:crypto";
import { cors } from "../lib/cors.js";
import { esAdmin } from "../lib/admin.js";
import { traficoDe } from "../lib/trafico.js";
import { cuponDe, precioPara, reclamar } from "../lib/cupones.js";
import { limit } from "../lib/ratelimit.js";
import { reintentar } from "../lib/entrega.js";
import { keysDe, estadoKeys } from "../lib/script.js";
import { requireUser, cerrarOtras, olvidarCuenta } from "../lib/auth.js";
import { probarCdn } from "../lib/probar.js";
import { PLAN_VPS, misVps, sistemas, instalarVps, energia, pedidosVps, textoPedido } from "../lib/vps.js";
import { leerCuenta, guardarPrefs } from "../lib/cuenta.js";
import { pendientes, pagosDe } from "../lib/pagos.js";
import { q as dbq } from "../lib/db.js";
import { CATALOGO, MONEDA, PLAN_CDN, cargarPrecios } from "../lib/precios.js";
import { registro, mapPrueba, poolEstado, vencerPruebas, miPrueba, esDePruebas, REPOSO, DURACION_MS, NOMBRE_RESERVADO } from "../lib/pruebas.js";
import { cdn, CAMPOS, pick, mensaje, estadoHttp, servicios, olvidarServicios, mapService, operacionId, prefijo, esMio, SLUG_RE, origenValido, MAX_POR_CLIENTE, limpiarSlug, rutaDe } from "../lib/cdn.js";

// Los clientes compran el CDN con Mercado Pago (/api/pagar y /api/checkout). Crear o renovar SIN pagar desde aquí
// solo lo pueden los correos de CDN_PERMITIDOS (separados por comas): pensado para el dueño y para pruebas.
// (CDN_ABIERTO ya no se usa: con la venta activa habría regalado servicios y mostrado tu saldo a todos los clientes)
const puedeCrear = esAdmin;

const fallo = (res, e, admin) => {
  const codigo = e.codigo || "INTERNAL_ERROR";
  console.error("cdn:", codigo, e.message);
  // Al administrador se le muestra la respuesta real de la API para poder diagnosticar.
  return res.status(estadoHttp(codigo)).json({ error: mensaje(codigo), codigo, detalle: admin ? codigo + " · " + e.message : undefined });
};

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const u = await requireUser(req, res); if (!u) return;
  const over = limit(req, { max: req.method === "POST" ? 12 : 60, windowMs: 60000, key: "u:" + u.uid + ":" + req.method }); if (over) return res.status(429).json({ error: over });

  try {
    if (req.method === "GET") {
      const op = req.query && req.query.op;
      if (op) {
        if (!/^[\w.-]{3,80}$/.test(String(op))) return res.status(400).json({ error: "Operación inválida." });
        const j = await cdn("GET", "/v1/operations/" + encodeURIComponent(String(op)));
        const o = j.operation || j;
        const err = pick(o, "error", "error_code");
        const estado = String(pick(o, "status", "state") || "").toLowerCase();
        if (/^(succeeded|success|completed|done|active|ready)$/.test(estado)) await olvidarServicios(); // terminó: que se vea ya
        return res.json({ estado, error: err ? mensaje(String(pick(typeof err === "object" ? err : { code: err }, "code") || err).toUpperCase()) : undefined });
      }
      if (req.query && req.query.que === "cuenta") {
        // Perfil y Pagos: historial de pagos, preferencias, inicios de sesión y desde cuándo es cliente
        const [pg, cta, alta, peds] = await Promise.all([
          pagosDe(u.uid).catch(() => []), leerCuenta(u.uid).catch(() => ({ prefs: { aviso: true }, sesiones: [] })),
          dbq(`SELECT alta FROM jx_clientes WHERE prefijo = $1`, [prefijo(u.uid)]).then((r) => (r[0] ? Number(r[0].alta) : null)).catch(() => null),
          pedidosVps(u.uid).catch(() => []),
        ]);
        const pagos = pg.filter((p) => p.estado !== "revisar").reverse().slice(0, 50).map((p) => {
          const [, plan, tipo, a] = String(p.ref || "").split(":");
          return { id: p.id, metodo: p.metodo, estado: p.estado, monto: p.monto, moneda: p.moneda, cupon: !!p.cupon, creado: p.creado,
            tipo: plan === "scr" ? "script" : plan === PLAN_VPS ? "vps" : "cdn", detalle: plan === PLAN_VPS ? textoPedido(p.ref, peds) : plan === "scr" ? "Key Jitterx Script · " + a + " días" : tipo === "r" ? "Renovación de CDN" : "CDN nuevo" };
        });
        return res.json({ pagos, prefs: cta.prefs, sesiones: cta.sesiones, alta });
      }
      if (req.query && req.query.que === "vps") return res.json({ vps: await misVps(u.uid) });
      if (req.query && req.query.que === "vps_sistemas") {
        try { return res.json({ sistemas: await sistemas(u.uid, String(req.query.id || "")) }); }
        catch (e) { return res.status(e.status || 502).json({ error: e.status ? e.message : "No se pudo leer la lista de sistemas." }); }
      }
      if (req.query && req.query.que === "script") {
        // Mis keys del Jitterx Script (+ reintento de entregas pendientes de este cliente)
        try { for (const p of (await pendientes(u.uid)).slice(0, 3)) await reintentar(p); } catch (e) { console.error("script: reintento", e.message); }
        const ks = await keysDe(u.uid);
        const est = await estadoKeys(ks.map((k) => k.key));
        const pend = (await pendientes(u.uid).catch(() => [])).filter((p) => String(p.ref).split(":")[1] === "scr").length;
        return res.json({ keys: ks.map((k) => ({ key: k.key, dias: k.dias, creado: k.creado, regalo: !!k.regalo, estado: est[k.key] || null })), pendientes: pend });
      }
      await vencerPruebas();
      // ¿Pagó y su servicio quedó sin crear (p. ej. la API del CDN no respondió)? Se reintenta al abrir el panel.
      try { for (const p of (await pendientes(u.uid)).slice(0, 3)) await reintentar(p); } catch (e) { console.error("cdn: reintento de entrega", e.message); }
      // «fresco»: el cliente acaba de cambiar algo suyo
      const todos = await servicios({ ttl: req.query && req.query.fresco === "1" ? 3000 : 20000, tolerar: true });
      const mios = todos.filter((s) => esMio(u.uid, s)).map((s) => (esDePruebas(s) ? { ...s, dePruebas: true } : s));
      await Promise.all(mios.map(async (s) => { s.trafico = await traficoDe(s.id, s.trafico).catch(() => null); }));
      if (req.query && req.query.debug === "1") {
        if (!puedeCrear(u)) return res.status(403).json({ error: "Solo para administradores." });
        const leer = async (p) => { try { return await cdn("GET", p); } catch (e) { return { error: e.message }; } };
        const [servicios, movimientos, saldo] = await Promise.all([leer("/v1/services"), leer("/v1/transactions"), leer("/v1/balance")]);
        return res.json({ servicios, movimientos, saldo });
      }
      await cargarPrecios();
      const precio = (CATALOGO.find((c) => c.id === PLAN_CDN) || {}).precio || 0;
      let saldo; // solo para el administrador: saldo de la cuenta del CDN
      if (puedeCrear(u)) { try { saldo = await cdn("GET", "/v1/balance"); } catch (e) { saldo = { error: e.message }; } }
      let prueba = null, pruebas;
      try { prueba = await miPrueba(u.email, todos); } catch (e) { console.error("pruebas:", e.message); }
      if (puedeCrear(u)) {
        try { const [pool, { pruebas: l = [] }] = await Promise.all([poolEstado(todos), registro({ accion: "lista" })]); pruebas = { pool, lista: l.slice(0, 60).map(mapPrueba), reposo: REPOSO() }; }
        catch (e) { pruebas = { error: "No se pudo leer el registro de pruebas (¿está conectada la base de datos Neon?). " + e.message }; }
      }
      let cupon = null, mio = { ars: precio, usd: null, cupon: false };
      try { [cupon, mio] = await Promise.all([cuponDe(u.uid), precioPara(u.uid)]); } catch (e) { console.error("cupones:", e.message); }
      return res.json({ saldo, services: mios, atrasado: todos.atrasado || undefined, prefijo: prefijo(u.uid), max: puedeCrear(u) ? 99 : MAX_POR_CLIENTE(), precio: mio.ars, precioUsd: mio.usd, conCupon: mio.cupon, precioNormal: precio, cupon, moneda: MONEDA, dias: 30, prueba, pruebas });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });

    let b = {};
    try { b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; } catch { return res.status(400).json({ error: "Datos inválidos." }); }

    // ---------- cupón de descuento: el cliente lo reclama y el admin lo activa en /admin ----------
    if (b.accion === "cupon_reclamar") {
      if (limit(req, { max: 5, windowMs: 3600000, key: "cup:" + u.uid })) return res.status(429).json({ error: "Demasiados intentos. Espera un rato." });
      try { const r = await reclamar(u.uid, u.email); return res.json({ ok: true, ...r }); }
      catch (e) { return res.status(e.status || 502).json({ error: e.status ? e.message : "No se pudo registrar tu pedido. Inténtalo de nuevo." }); }
    }

    // ---------- pruebas de 1 hora ----------
    if (b.accion === "prueba_activar") {
      const origen = origenValido(b.origen);
      if (!origen) return res.status(400).json({ error: "El origen debe ser un dominio válido o una IPv4 pública.", codigo: "INVALID_DOMAIN" });
      const p = await miPrueba(u.email);
      if (!p) return res.status(404).json({ error: "No tienes una prueba disponible. Pídela por Telegram." });
      if (p.estado === "activa") return res.status(409).json({ error: "Tu prueba ya está activa." });
      const libres = (await poolEstado()).filter((s) => !s.ocupadoPor);
      if (!libres.length) return res.status(409).json({ error: "Las pruebas están ocupadas ahora mismo. Inténtalo de nuevo en unos minutos.", codigo: "OCUPADO" });
      for (const s of libres) {
        const vence = Math.floor((Date.now() + DURACION_MS) / 1000);
        try { await registro({ accion: "activar", id: p.id, email: u.email, servicio: String(s.id), origen, vence }); }
        catch (e) { if (e.status === 409) continue; throw e; }
        try {
          const j = await cdn("PATCH", "/v1/services/" + encodeURIComponent(s.id) + "/origin", CAMPOS.origen(origen), { "idempotency-key": `prueba-${p.id}-${vence}` });
          return res.status(202).json({ ok: true, op: operacionId(j) || null, vence: vence * 1000 });
        } catch (e) { await registro({ accion: "liberar", id: p.id }).catch(() => {}); throw e; }
      }
      return res.status(409).json({ error: "Las pruebas están ocupadas ahora mismo. Inténtalo de nuevo en unos minutos.", codigo: "OCUPADO" });
    }
    if (b.accion === "prueba_dar" || b.accion === "prueba_cancelar") {
      if (!puedeCrear(u)) return res.status(403).json({ error: "Solo para administradores." });
      if (b.accion === "prueba_dar") {
        const email = String(b.email || "").trim().toLowerCase();
        if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: "Escribe un correo válido." });
        const j = await registro({ accion: "crear", email });
        return res.json({ ok: true, existia: !!j.existia, prueba: mapPrueba(j.prueba) });
      }
      const { pruebas: l = [] } = await registro({ accion: "lista" });
      const p = l.map(mapPrueba).find((x) => x.id === Number(b.id));
      if (!p) return res.status(404).json({ error: "No existe esa prueba." });
      if (p.estado === "activa") { await cdn("PATCH", "/v1/services/" + encodeURIComponent(p.servicio) + "/origin", CAMPOS.origen(REPOSO()), { "idempotency-key": `reposo-${p.id}-${p.vence}` }); await registro({ accion: "terminar", id: p.id }); }
      else await registro({ accion: "cancelar", id: p.id });
      return res.json({ ok: true });
    }

    if (b.accion === "prefs") {
      try { const prefs = await guardarPrefs(u.uid, b.prefs || {}); olvidarCuenta(u.uid); return res.json({ ok: true, prefs }); }
      catch { return res.status(502).json({ error: "No se pudo guardar. Inténtalo de nuevo." }); }
    }

    // ---------- cerrar la sesión en los demás dispositivos ----------
    if (b.accion === "cerrar_otras") {
      if (limit(req, { max: 5, windowMs: 3600000, key: "cerrar:" + u.uid })) return res.status(429).json({ error: "Demasiados intentos. Espera un rato." });
      try { return res.json({ ok: true, token: await cerrarOtras(u, req.headers["x-jx-device"], req.headers["user-agent"]) }); }
      catch (e) { console.error("cuenta: cerrar otras", e.message); return res.status(502).json({ error: "No se pudo cerrar. Inténtalo de nuevo." }); }
    }

    // ---------- VPS: instalar (borra el disco), encender, apagar y reiniciar ----------
    if (b.accion === "vps_instalar" || b.accion === "vps_energia") {
      const inst = b.accion === "vps_instalar";
      if (limit(req, { max: inst ? 10 : 15, windowMs: inst ? 3600000 : 600000, key: b.accion + ":" + u.uid })) return res.status(429).json({ error: "Demasiados intentos seguidos. Espera un rato." });
      try {
        if (inst) await instalarVps(u.uid, String(b.id || ""), { sistema: b.sistema, clave: b.clave }); else await energia(u.uid, String(b.id || ""), b.que);
        return res.json({ ok: true });
      } catch (e) { if (!e.status) console.error("vps:", b.accion, e.message); return res.status(e.status || 502).json({ error: e.status ? e.message : "No se pudo completar. Inténtalo de nuevo." }); }
    }

    // ---------- probar la conexión de un servicio (pedido WebSocket real, como las apps) ----------
    if (b.accion === "probar") {
      if (limit(req, { max: 20, windowMs: 600000, key: "probar:" + u.uid })) return res.status(429).json({ error: "Probaste muchas veces seguidas. Espera unos minutos." });
      const id = String(b.id || "");
      if (!/^[\w.-]{3,80}$/.test(id)) return res.status(400).json({ error: "Servicio inválido." });
      const s = (await servicios({ tolerar: true })).find((x) => String(x.id) === id);
      if (!s || !esMio(u.uid, s)) return res.status(404).json({ error: "No encontramos ese servicio." });
      return res.json(await probarCdn(s.host, s.path));
    }

    const gratis = b.accion === "crear" || b.accion === "renovar";
    if (gratis && !puedeCrear(u)) return res.status(402).json({ error: "Para crear o renovar un servicio CDN hay que pagarlo.", codigo: "PAGO" });

    if (b.accion === "crear") {
      const slug = limpiarSlug(u.uid, b.ruta);
      const origen = origenValido(b.origen);
      if (!SLUG_RE.test(slug)) return res.status(400).json({ error: mensaje("INVALID_PATH"), codigo: "INVALID_PATH" });
      if (!origen) return res.status(400).json({ error: "El origen debe ser un dominio válido o una IPv4 pública.", codigo: "INVALID_DOMAIN" });
      // (el administrador no tiene tope: puede tener servicios propios y de pruebas)
      const path = rutaDe(u.uid, slug);
      const idem = crypto.createHash("sha256").update(u.uid + "|" + origen + "|" + path).digest("hex").slice(0, 40);
      const j = await cdn("POST", "/v1/services", CAMPOS.crear(origen, path), { "idempotency-key": idem });
      const op = operacionId(j);
      return res.status(202).json({ ok: true, op: op || null, service: op ? undefined : mapService(j), path });
    }

    if (b.accion === "renovar" || b.accion === "origen") {
      const id = String(b.id || "");
      if (!/^[\w.-]{3,80}$/.test(id)) return res.status(400).json({ error: "Servicio inválido." });
      const s = mapService(await cdn("GET", "/v1/services/" + encodeURIComponent(id)));
      if (!esMio(u.uid, s)) return res.status(404).json({ error: "No encontramos ese servicio." });
      let j;
      if (b.accion === "renovar") j = await cdn("POST", "/v1/services/" + encodeURIComponent(id) + "/renew", {}, { "idempotency-key": "adm-" + id + "-" + Math.floor(Date.now() / 120000) });
      else {
        const origen = origenValido(b.origen);
        if (!origen) return res.status(400).json({ error: "El origen debe ser un dominio válido o una IPv4 pública.", codigo: "INVALID_DOMAIN" });
        j = await cdn("PATCH", "/v1/services/" + encodeURIComponent(id) + "/origin", CAMPOS.origen(origen));
      }
      return res.status(202).json({ ok: true, op: operacionId(j) || null });
    }
    return res.status(400).json({ error: "Acción no válida." });
  } catch (e) { return fallo(res, e, puedeCrear(u)); }
}
