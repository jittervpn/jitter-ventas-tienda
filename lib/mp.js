// Consultas a la API de Mercado Pago para /admin (buscar los pagos de un cliente y volver a entregarlos).
const token = () => (process.env.MP_ACCESS_TOKEN || "").trim();

async function mpGet(path) {
  if (!token()) throw Object.assign(new Error("Falta MP_ACCESS_TOKEN en Vercel."), { status: 500 });
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch("https://api.mercadopago.com" + path, { headers: { authorization: "Bearer " + token() }, signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error("Mercado Pago respondió " + r.status + (j.message ? ": " + j.message : "")), { status: 502 });
    return j;
  } finally { clearTimeout(t); }
}

export const mpPago = (id) => mpGet("/v1/payments/" + encodeURIComponent(id));

/** Lo que el admin necesita ver de un pago de MP (sin datos de tarjeta). */
export function vistaMp(p) {
  const [, plan, tipo, a, b] = String(p.external_reference || "").split(":");
  return {
    id: String(p.id), estado: p.status, detalle: p.status_detail, monto: p.transaction_amount, moneda: p.currency_id,
    fecha: Date.parse(p.date_approved || p.date_created) || null, devuelto: p.transaction_amount_refunded || 0,
    pedido: plan === "vps" ? { tipo: "vps" } : plan === "scr" ? { tipo: "script", dias: Number(a) } : tipo === "r" ? { tipo: "renovar", servicio: a } : tipo === "n" ? { tipo: "nuevo", origen: a, ruta: b } : null,
  };
}

/** Pagos de MP de los últimos `dias` cuyo pedido es de ese cliente (external_reference empieza por su uid). */
export async function mpPagosDe(uid, dias = 45) {
  const out = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const j = await mpGet(`/v1/payments/search?sort=date_created&criteria=desc&limit=100&offset=${offset}&range=date_created&begin_date=NOW-${dias}DAYS&end_date=NOW`);
    const res = Array.isArray(j.results) ? j.results : [];
    for (const p of res) if (String(p.external_reference || "").startsWith(uid + ":")) out.push(p);
    if (res.length < 100) break;
  }
  return out;
}
