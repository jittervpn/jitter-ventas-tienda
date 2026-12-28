// Login por código al correo (antes auth/request-code.php y auth/verify-code.php en cPanel).
//   POST {accion:"pedir",   email}       -> envía un código de 6 dígitos (vence en 10 min)
//   POST {accion:"verificar", email, code} -> devuelve {token, user}. 5 intentos por código; un solo uso.
// Los códigos se guardan solo como HMAC (nunca en claro) en el almacén (lib/kv.js).
// Si el almacén no responde (p. ej. Blob suspendido por cuota), el login sigue funcionando con un «reto» firmado
// que viaja al navegador: {email, vence} + HMAC(código). Sin el código no sirve, y los intentos se limitan en memoria.
import crypto from "node:crypto";
import { cors } from "../../lib/cors.js";
import { limit, clientIp } from "../../lib/ratelimit.js";
import { esDescartable, uidDeEmail, crearToken } from "../../lib/auth.js";
import { actualizar } from "../../lib/kv.js";
import { enviarCodigo } from "../../lib/correo.js";
import { recordarCliente } from "../../lib/clientes.js";
import { anotarSesion, leerCuenta } from "../../lib/cuenta.js";

const EMAIL_RE = /^[^\s@"<>(),;:\\]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i;
// Código largo para el camino SIN almacén: allí los intentos solo se pueden contar en memoria y cada
// instancia nueva de la función empieza de cero, así que el código tiene que aguantar por sí solo.
// 10 letras del alfabeto de Crockford = 50 bits: adivinarlo no es viable ni sin contador.
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const codigoLargo = () => Array.from(crypto.randomBytes(10), (b) => B32[b & 31]).join("");
/** Deja el código como lo guardamos: mayúsculas, sin separadores y sin las confusiones típicas. */
const normaliza = (s) => String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0").replace(/U/g, "V");
const CODE_RE = /^(\d{6}|[0-9A-HJKMNP-TV-Z]{10})$/;
const VENCE_S = 600, MAX_INTENTOS = 5, MAX_FALLOS_DIA = 15; // tope de códigos incorrectos por correo y por hora (frena adivinar sin bloquear días enteros)
const MAX_DIA = () => parseInt(process.env.MAX_CODES_DAY || "400", 10);
const secreto = () => (process.env.SESSION_SECRET || "").trim();
const hashCodigo = (email, code) => crypto.createHmac("sha256", secreto()).update(email + ":" + code).digest("hex");
const doc = (email) => "codigos/" + crypto.createHash("sha256").update("jx:" + email).digest("hex").slice(0, 40) + ".json";
const fallo = (status, error) => Object.assign(new Error(error), { status, publico: true });

// ---------- reto firmado (respaldo sin almacén) ----------
const b64 = (s) => Buffer.from(s).toString("base64url");
const firmaReto = (payload, code) => crypto.createHmac("sha256", secreto()).update("reto|" + payload + "|" + code).digest("base64url");
function crearReto(email, code, vence) { const p = b64(JSON.stringify({ e: email, x: vence, n: crypto.randomBytes(6).toString("hex") })); return p + "." + firmaReto(p, code); }
const retos = (globalThis.__jxRetos ||= new Map()); // intentos y usos por reto (por instancia)
function verificarReto(reto, email, code, now) {
  const [p, f] = String(reto || "").split(".");
  if (!p || !f || p.length > 400) throw fallo(400, "El código venció o no existe. Pide uno nuevo.");
  let d; try { d = JSON.parse(Buffer.from(p, "base64url").toString()); } catch { throw fallo(400, "El código venció o no existe. Pide uno nuevo."); }
  if (d.e !== email || !(d.x > now)) throw fallo(400, "El código venció o no existe. Pide uno nuevo.");
  const st = retos.get(p) || { n: 0, usado: false };
  if (st.usado) throw fallo(400, "El código venció o no existe. Pide uno nuevo.");
  if (st.n >= MAX_INTENTOS) throw fallo(429, "Demasiados intentos. Pide un código nuevo.");
  const a = Buffer.from(f), b = Buffer.from(firmaReto(p, code));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    st.n++; retos.set(p, st);
    const quedan = MAX_INTENTOS - st.n;
    throw fallo(400, quedan > 0 ? `Código incorrecto. Te quedan ${quedan} intentos.` : "Código incorrecto. Pide un código nuevo.");
  }
  st.usado = true; retos.set(p, st);
  if (retos.size > 5000) for (const k of retos.keys()) { retos.delete(k); if (retos.size < 4000) break; }
}

async function pedir(req, email) {
  if (limit(req, { max: 10, windowMs: 3600000, key: "ip:" + clientIp(req) })) throw fallo(429, "Demasiadas solicitudes desde tu red. Inténtalo más tarde.");
  if (limit(req, { max: MAX_DIA(), windowMs: 86400000, key: "dia" })) throw fallo(429, "Hoy se alcanzó el límite de códigos. Inténtalo mañana o escríbenos por Telegram.");
  const now = Math.floor(Date.now() / 1000);
  let code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  let reto = null, sinAlmacen = false;
  try { await actualizar(doc(email), (act) => {
    const envios = (act?.envios || []).filter((t) => now - t < 3600);
    if (envios.length && now - envios[envios.length - 1] < 60) throw fallo(429, "Espera un minuto antes de pedir otro código.");
    if (envios.length >= 6) throw fallo(429, "Ya pediste varios códigos para este correo. Espera una hora.");
    return { data: { h: hashCodigo(email, code), vence: now + VENCE_S, intentos: 0, envios: [...envios, now], dia: act?.dia, fallosHoy: act?.fallosHoy } };
  }); } catch (e) {
    if (!e.almacen) throw e;
    console.error("auth: almacén no disponible, se usa el reto firmado:", e.message);
    if (limit(req, { max: 4, windowMs: 3600000, key: "pe:" + email })) throw fallo(429, "Ya pediste varios códigos para este correo. Espera una hora.");
    sinAlmacen = true;
    code = codigoLargo(); // sin almacén no hay contador fiable: el código tiene que ser imposible de adivinar
    reto = crearReto(email, code, now + VENCE_S);
  }
  try { await enviarCodigo(email, code); }
  catch (e) {
    console.error("auth: no se pudo enviar el correo:", e.message);
    if (!sinAlmacen) await actualizar(doc(email), (act) => ({ data: act ? { ...act, h: null } : undefined })).catch(() => {});
    throw fallo(502, "No se pudo enviar el correo. Inténtalo de nuevo en un momento.");
  }
  return { ok: true, expira: VENCE_S, largo: code.length, ...(reto ? { reto } : {}) };
}

async function verificar(req, email, code, reto) {
  if (limit(req, { max: 20, windowMs: 60000, key: "v:" + clientIp(req) })) throw fallo(429, "Demasiados intentos. Espera un minuto.");
  const now = Math.floor(Date.now() / 1000);
  let r;
  try { r = await actualizar(doc(email), (act) => {
    const dia = Math.floor(now / 3600), fallosHoy = act && act.dia === dia ? act.fallosHoy || 0 : 0;
    if (fallosHoy >= MAX_FALLOS_DIA) throw fallo(429, "Demasiados códigos incorrectos para este correo. Espera una hora y pide uno nuevo.");
    // Sin documento = el código se pidió mientras el almacén no respondía: ese es el único caso que
    // puede caer al reto firmado. Si el documento existe pero ya se usó, venció o agotó los intentos,
    // el código está muerto y NO se acepta por el otro camino (si no, los 5 intentos no servirían de nada).
    if (!act) throw Object.assign(fallo(400, "El código venció o no existe. Pide uno nuevo."), { sinDoc: true });
    if (!act.h || act.vence < now) throw fallo(400, "El código venció o no existe. Pide uno nuevo.");
    if (act.intentos >= MAX_INTENTOS) return { data: { ...act, h: null }, resultado: { error: fallo(429, "Demasiados intentos. Pide un código nuevo.") } };
    const a = Buffer.from(act.h, "hex"), b = Buffer.from(hashCodigo(email, code), "hex");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      const quedan = MAX_INTENTOS - 1 - act.intentos;
      return { data: { ...act, intentos: act.intentos + 1, dia, fallosHoy: fallosHoy + 1 }, resultado: { error: fallo(400, quedan > 0 ? `Código incorrecto. Te quedan ${quedan} intentos.` : "Código incorrecto. Pide un código nuevo.") } };
    }
    return { data: { ...act, h: null, intentos: 0 }, resultado: { ok: true } }; // un solo uso
  }); } catch (e) {
    // almacén caído, o el código se pidió mientras estaba caído: se comprueba el reto firmado
    const sinDoc = e.sinDoc === true;
    if (!(e.almacen || sinDoc)) throw e;
    if (!reto) throw e.almacen ? fallo(400, "Pide un código nuevo y vuelve a intentarlo.") : e;
    if (limit(req, { max: MAX_FALLOS_DIA, windowMs: 3600000, key: "vr:" + email })) throw fallo(429, "Demasiados códigos incorrectos para este correo. Espera una hora y pide uno nuevo.");
    verificarReto(reto, email, code, now);
    r = { ok: true };
  }
  if (r.error) throw r.error;
  const uid = uidDeEmail(email);
  try { await recordarCliente(uid, email); } catch (e) { console.error("auth: no se pudo anotar el cliente", e.message); } // para ver correos en /admin
  try { await anotarSesion(uid, req.headers["user-agent"], req.headers["x-jx-device"]); } catch (e) { console.error("auth: no se pudo anotar la sesión", e.message); }
  let nombre = null; try { nombre = (await leerCuenta(uid)).prefs.nombre || null; } catch { /* se verá el del correo */ }
  return { ok: true, token: crearToken(uid, email), user: { uid, email, nombre, verificado: true } };
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });
  if (secreto().length < 32) return res.status(500).json({ error: "Falta SESSION_SECRET en Vercel." });
  let b = {};
  try { b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; } catch { return res.status(400).json({ error: "Datos inválidos." }); }
  const email = String(b.email || "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return res.status(400).json({ error: "El correo no tiene un formato válido." });
  if (esDescartable(email)) return res.status(400).json({ error: "Los correos temporales no están permitidos. Usa tu correo personal." });
  try {
    if (b.accion === "pedir") return res.status(200).json(await pedir(req, email));
    if (b.accion === "verificar") {
      const code = normaliza(b.code);
      if (!CODE_RE.test(code)) return res.status(400).json({ error: "Escribe el código tal como te llegó al correo." });
      return res.status(200).json(await verificar(req, email, code, b.reto));
    }
    return res.status(400).json({ error: "Acción no válida." });
  } catch (e) {
    if (e.publico) return res.status(e.status).json({ error: e.message });
    console.error("auth/codigo:", e.message);
    return res.status(502).json({ error: "No se pudo completar. Inténtalo de nuevo en un momento." });
  }
}
