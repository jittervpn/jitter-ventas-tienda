// Cotización del dólar «tarjeta» (la más cara: es lo que se paga al comprar en el exterior con tarjeta argentina).
// Con ella se calcula el precio en pesos de los VPS, que se compran en dólares.
//  - Se consulta como mucho cada 30 minutos y se comparte entre instancias (PostgreSQL).
//  - Si las fuentes fallan se usa la última cotización buena (máximo 5 días). Sin ninguna, no se vende en pesos.
//  - Un salto raro (más de 35 % de golpe) solo se acepta si las dos fuentes coinciden.
import { leer, actualizar } from "./kv.js";

const DOC = "config/dolar.json", CADA = 30 * 60000, MAX_EDAD = 5 * 864e5;
const st = (globalThis.__jxDolar ||= { d: null, visto: 0, pide: null });
const FUENTES = [
  ["dolarapi.com", "https://dolarapi.com/v1/dolares/tarjeta", (j) => j.venta],
  ["criptoya.com", "https://criptoya.com/api/dolar", (j) => j.tarjeta?.price],
];
const cuerdo = (v) => Number.isFinite(v) && v > 300 && v < 200000;

async function consultar([nombre, url, saca]) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 4000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { accept: "application/json" } });
    const v = Number(saca(await r.json()));
    return r.ok && cuerdo(v) ? { valor: v, fuente: nombre } : null;
  } catch { return null; } finally { clearTimeout(t); }
}

async function renovar(previo) {
  const a = await consultar(FUENTES[0]);
  const raro = (x) => previo && Math.abs(x.valor / previo.valor - 1) > 0.35;
  if (a && !raro(a)) return a;
  const b = await consultar(FUENTES[1]);
  if (a && b) return Math.abs(a.valor / b.valor - 1) < 0.05 ? a : null;
  const x = a || b;
  return x && !raro(x) ? x : null;
}

/** {valor, fuente, t} o null si no hay ninguna cotización de confianza. */
export async function dolar() {
  const ahora = Date.now();
  if (st.d && ahora - st.visto < CADA && ahora - st.d.t < MAX_EDAD) return st.d;
  return (st.pide ||= (async () => {
    const doc = (await leer(DOC).catch(() => null))?.data || null;
    let d = doc && cuerdo(doc.valor) && ahora - doc.t < MAX_EDAD ? doc : st.d;
    if (!d || ahora - d.t > CADA) {
      const n = await renovar(d);
      if (n) { d = { ...n, t: ahora }; await actualizar(DOC, () => ({ data: d })).catch(() => {}); }
      else console.error("dolar: ninguna fuente respondió bien; se usa la última cotización guardada");
    }
    st.d = d && ahora - d.t < MAX_EDAD ? d : null; st.visto = ahora;
    return st.d;
  })().finally(() => { st.pide = null; }));
}
