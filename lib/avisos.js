// Avisos por correo antes de que venza un servicio. Lo corre una vez al día el cron de Vercel (/api/planes?que=avisos).
//  - CDN: cada servicio que vence en los próximos 3 días.
//  - VPS: cada VPS que vence en los próximos 3 días.
//  - Script: cada key activa que vence en los próximos 3 días.
// Respeta la preferencia del cliente (Perfil → Avisos) y nunca avisa dos veces por el mismo vencimiento.
import { servicios } from "./cdn.js";
import { directorio } from "./clientes.js";
import { uidDeEmail } from "./auth.js";
import { leerCuenta } from "./cuenta.js";
import { todasLasKeys, estadoKeys } from "./script.js";
import { leer, actualizar } from "./kv.js";
import { porVencer, nombrePlan } from "./vps.js";
import { enviarAvisoVence } from "./correo.js";

const DOC = "avisos/enviados.json";
const VENTANA = 3 * 864e5;

export async function correrAvisos({ ahora = Date.now(), enviar = enviarAvisoVence } = {}) {
  const ya = (await leer(DOC))?.data || {};
  const pendientes = [];
  const dir = await directorio();
  // CDN
  const svs = await servicios({ tolerar: true }).catch((e) => { console.error("avisos: el CDN no respondió", e.message); return []; });
  for (const s of svs) {
    const vence = Date.parse(s.expires_at || s.expira || "") || Number(s.expira) || 0;
    const pref = (String(s.path || "").match(/^\/(c[0-9a-f]{6})/) || [])[1];
    if (!vence || !pref || vence <= ahora || vence - ahora > VENTANA) continue;
    const email = dir[pref]?.email; if (!email) continue;
    pendientes.push({ clave: "cdn:" + (s.id || s.path) + ":" + vence, email, tipo: "cdn", nombre: s.path, vence });
  }
  // VPS
  for (const v of await porVencer(ahora, VENTANA)) pendientes.push({ clave: "vps:" + v.id + ":" + v.vence, email: v.email, tipo: "vps", nombre: nombrePlan(v.plan) + " · " + (v.ip || ""), vence: v.vence });
  // Keys del script
  const ks = await todasLasKeys(1000);
  for (let i = 0; i < ks.length; i += 50) {
    const lote = ks.slice(i, i + 50), est = await estadoKeys(lote.map((k) => k.key));
    for (const k of lote) {
      const e = est[k.key]; const vence = e && e.expira ? e.expira * 1000 : 0;
      if (!vence || !k.email || vence <= ahora || vence - ahora > VENTANA) continue;
      pendientes.push({ clave: "key:" + k.key + ":" + vence, email: k.email, tipo: "key", nombre: k.key, vence });
    }
  }
  let enviados = 0, omitidos = 0, fallos = 0;
  const hechos = {};
  for (const p of pendientes) {
    if (ya[p.clave]) { omitidos++; continue; }
    const cta = await leerCuenta(uidDeEmail(p.email)).catch(() => ({ prefs: { aviso: true } }));
    if (cta.prefs.aviso === false) { omitidos++; hechos[p.clave] = ahora; continue; }
    try { await enviar(p.email, p); enviados++; hechos[p.clave] = ahora; }
    catch (e) { fallos++; console.error("avisos: no se pudo enviar", p.tipo, p.nombre, e.message); }
  }
  if (Object.keys(hechos).length) await actualizar(DOC, (act) => {
    const d = { ...(act || {}), ...hechos };
    for (const [k, t] of Object.entries(d)) if (t < ahora - 40 * 864e5) delete d[k]; // limpia lo viejo
    return { data: d };
  });
  return { revisados: pendientes.length, enviados, omitidos, fallos };
}
