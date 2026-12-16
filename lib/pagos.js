// Registro de pagos y entregas del CDN (pagos.json).
// Sirve para dos cosas:
//  1) Que el admin vea en /admin → Pagos cada pago aprobado y si el CDN se entregó, quedó pendiente o falló.
//  2) Reintentar solo las entregas pendientes (p. ej. la API del CDN no respondió justo después de cobrar):
//     se reintenta cuando el cliente abre su panel y desde /admin. Así ningún pago cobrado se queda sin servicio.
import { leer, actualizar } from "./kv.js";

const DOC = "pagos.json";
const MAX = 400;

/** Estado de una entrega a partir del resultado de entregarCdn(). */
export function estadoDe(r) {
  if (!r) return "pendiente";
  if (r.ok) return "entregado";
  if (r.devuelto) return "devuelto";
  if (r.ignorado) return "fallido";
  return "pendiente";
}

/** Crea o actualiza el registro de un pago (por id). Nunca lanza: el registro no puede romper un cobro. */
export async function anotar(p) {
  try {
    const ahora = Date.now();
    await actualizar(DOC, (act) => {
      const lista = Array.isArray(act?.lista) ? act.lista : [];
      const i = lista.findIndex((x) => x.id === p.id);
      const prev = i >= 0 ? lista[i] : { creado: ahora, intentos: 0 };
      // un pago ya entregado no vuelve a «pendiente» por un reintento que llega tarde
      const estado = prev.estado === "entregado" && p.estado !== "entregado" ? prev.estado : p.estado;
      const nuevo = { ...prev, ...p, estado, intentos: (prev.intentos || 0) + (p.intento ? 1 : 0), actualizado: ahora };
      delete nuevo.intento;
      const sig = i >= 0 ? lista.map((x, j) => (j === i ? nuevo : x)) : [...lista, nuevo];
      return { data: { lista: sig.slice(-MAX) } };
    });
  } catch (e) { console.error("pagos: no se pudo anotar", p.id, e.message); }
}

export async function lista() {
  const r = await leer(DOC);
  return Array.isArray(r?.data?.lista) ? r.data.lista : [];
}

/** Entregas pendientes de un cliente (o de todos si no se pasa uid). */
export async function pendientes(uid) {
  return (await lista()).filter((p) => p.estado === "pendiente" && (!uid || p.uid === uid) && (p.intentos || 0) < 50);
}
