// Devuelve el usuario si el token de sesión es válido. Si trae un token que se rechaza, añade "reason" (diagnóstico).
import { currentUser, motivoRechazo, olvidarCuenta, verificarToken } from "../../lib/auth.js";

import { cors } from "../../lib/cors.js";
export default async function handler(req, res) {
  if (cors(req, res)) return;
  const h = req.headers.authorization || "";
  olvidarCuenta(h.slice(7)); // al abrir la web se lee la cuenta de nuevo (nombre y sesiones cerradas)
  const u = await currentUser(req);
  let reason;
  if (!u && h.startsWith("Bearer ")) {
    let firmado = null; try { firmado = verificarToken(h.slice(7)); } catch { /* falta SESSION_SECRET: lo explica motivoRechazo */ }
    reason = firmado ? "cerrada" : motivoRechazo(h.slice(7)); // token bueno pero rechazado = se cerró desde otro dispositivo
  }
  res.status(200).json({
    user: u ? { uid: u.uid, email: u.email, nombre: u.nombre, verificado: !!u.verificado } : null,
    ...(reason ? { reason } : {}),
  });
}
