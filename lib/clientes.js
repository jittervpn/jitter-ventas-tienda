// Directorio de clientes para /admin: prefijo del CDN (/cXXXXXX) -> correo y último acceso (tabla jx_clientes).
// El prefijo sale de un hash del correo y no se puede revertir; por eso se anota al iniciar sesión.
import { q, listo } from "./db.js";
import { prefijo } from "./cdn.js";

export async function recordarCliente(uid, email) {
  await listo();
  const ahora = Date.now();
  // No reescribe en cada login: solo si cambió el correo o pasaron 6 h desde la última visita anotada.
  await q(`INSERT INTO jx_clientes (prefijo, email, alta, visto) VALUES ($1, $2, $3, $3)
           ON CONFLICT (prefijo) DO UPDATE SET email = EXCLUDED.email, visto = EXCLUDED.visto
           WHERE jx_clientes.email <> EXCLUDED.email OR jx_clientes.visto < $3 - 21600000`, [prefijo(uid), email, ahora]);
}

/** { cXXXXXX: {email, alta, visto} } */
export async function directorio() {
  await listo();
  const r = await q(`SELECT prefijo, email, alta, visto FROM jx_clientes`);
  return Object.fromEntries(r.map((c) => [c.prefijo, { email: c.email, alta: Number(c.alta), visto: Number(c.visto) }]));
}

/** Correo de un cliente por su prefijo (o null). */
export async function emailDePrefijo(p) {
  await listo();
  const r = await q(`SELECT email FROM jx_clientes WHERE prefijo = $1`, [p]);
  return r[0]?.email || null;
}
