// Datos de la cuenta del cliente que no son servicios: preferencias de avisos e inicios de sesión recientes.
// Documento cuenta/<uid> en PostgreSQL (jx_kv).
import { leer, actualizar } from "./kv.js";

const DOC = (uid) => "cuenta/" + uid;
export const PREFS_DEFECTO = { aviso: true }; // aviso por correo 3 días antes de que venza un servicio

/** "Chrome · Android" a partir del User-Agent (solo navegador y sistema, nada que identifique a la persona). */
export function dispositivo(ua) {
  ua = String(ua || "");
  const nav = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  const so = /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "otro sistema";
  return nav + " · " + so;
}

export async function leerCuenta(uid) {
  const d = (await leer(DOC(uid)))?.data || {};
  return { prefs: { ...PREFS_DEFECTO, ...(d.prefs || {}) }, sesiones: Array.isArray(d.sesiones) ? d.sesiones : [], corte: Number(d.corte) || 0 };
}

export async function guardarPrefs(uid, p) {
  const limpio = {};
  if (typeof p?.aviso === "boolean") limpio.aviso = p.aviso;
  // Nombre que ve el cliente en su panel: letras de cualquier idioma, números y . ' - (vacío = usar el del correo)
  if (typeof p?.nombre === "string") limpio.nombre = p.nombre.normalize("NFC").replace(/[^\p{L}\p{M}\p{N} .'’-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24);
  return actualizar(DOC(uid), (act) => {
    const prefs = { ...PREFS_DEFECTO, ...(act?.prefs || {}), ...limpio };
    return { data: { ...(act || {}), prefs }, resultado: prefs };
  });
}

/** Anota un inicio de sesión (últimos 8). dev = id de dispositivo que manda la web, para no repetir el mismo. */
export async function anotarSesion(uid, ua, dev) {
  const t = Date.now(), nombre = dispositivo(ua), id = String(dev || "").slice(0, 64) || nombre;
  await actualizar(DOC(uid), (act) => {
    const prev = (Array.isArray(act?.sesiones) ? act.sesiones : []).filter((x) => x.id !== id);
    return { data: { ...(act || {}), sesiones: [{ id, nombre, t }, ...prev].slice(0, 8) } };
  });
}

/** Desde ahora solo valen los tokens emitidos a partir de «corte» (segundos). Deja en la lista solo este dispositivo. */
export async function cortarSesiones(uid, corte, dev, ua) {
  const id = String(dev || "").slice(0, 64);
  await actualizar(DOC(uid), (act) => {
    const este = (Array.isArray(act?.sesiones) ? act.sesiones : []).find((x) => x.id === id) || { id, nombre: dispositivo(ua), t: Date.now() };
    return { data: { ...(act || {}), corte, sesiones: [este] } };
  });
}
