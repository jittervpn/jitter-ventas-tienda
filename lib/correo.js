// Envío del código de acceso por Gmail SMTP (igual que hacía smtp.php en cPanel).
// Variables en Vercel: SMTP_USER (tu Gmail), SMTP_PASS (contraseña de aplicación de Google, 16 letras),
// opcionales SMTP_HOST (smtp.gmail.com), SMTP_PORT (465), MAIL_FROM_NAME (Jitterx Panel Cloud).
import nodemailer from "nodemailer";

let tr = null;
function transporte() {
  const user = (process.env.SMTP_USER || "").trim(), pass = (process.env.SMTP_PASS || "").replace(/\s+/g, "");
  if (!user || !pass) throw new Error("Faltan SMTP_USER / SMTP_PASS en Vercel.");
  const port = Number(process.env.SMTP_PORT || 465);
  return (tr ||= nodemailer.createTransport({
    host: (process.env.SMTP_HOST || "smtp.gmail.com").trim(), port, secure: port === 465,
    auth: { user, pass }, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
  }));
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function enviarCodigo(email, code) {
  const nombre = (process.env.MAIL_FROM_NAME || "Jitterx Panel Cloud").trim();
  const from = (process.env.MAIL_FROM_ADDR || process.env.SMTP_USER || "").trim();
  const texto = `Tu código de acceso a ${nombre} es ${code}.\nVence en 10 minutos y solo funciona una vez.\nSi no lo pediste, ignora este mensaje.`;
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#111318"><div style="background:#111318;padding:32px 16px;font-family:Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:460px;margin:0 auto;background:#1a1d24;border:1px solid #282c37;border-radius:16px;padding:32px;color:#f1f3f7">'
    + `<div style="font-size:18px;font-weight:800;color:#4adeae">${esc(nombre)}</div>`
    + '<h1 style="font-size:22px;margin:22px 0 8px;color:#f1f3f7">Tu código de acceso</h1>'
    + '<p style="margin:0 0 22px;color:#b4bac7;font-size:15px;line-height:1.6">Escribe este código en la web para entrar a tu cuenta:</p>'
    + `<div style="background:#111318;border:1px solid #3a404e;border-radius:12px;padding:18px;text-align:center;font:700 ${code.length > 6 ? 28 : 34}px 'Courier New',monospace;letter-spacing:${code.length > 6 ? 6 : 10}px;color:#4adeae">${esc(code)}</div>`
    + '<p style="margin:22px 0 0;color:#b4bac7;font-size:14px;line-height:1.6">Vence en <b style="color:#f1f3f7">10 minutos</b> y solo funciona una vez.</p>'
    + `<p style="margin:18px 0 0;color:#8d95a5;font-size:12px;line-height:1.6;border-top:1px solid #282c37;padding-top:16px">Pediste este código con ${esc(email)}. Si no fuiste tú, ignora este mensaje: nadie puede entrar sin el código.<br>Nunca te pediremos este código por Telegram ni por ningún otro medio.</p>`
    + "</div></div></body></html>";
  await transporte().sendMail({
    from: { name: nombre, address: from }, replyTo: from, to: email,
    subject: `${code} es tu código de ${nombre}`, text: texto, html,
    headers: { "X-Auto-Response-Suppress": "All", "Auto-Submitted": "auto-generated" },
  });
}

/** Aviso al cliente cuando el admin activa su cupón. */
export async function enviarCupon(email, { ars, usd, hasta, moneda }) {
  const nombre = (process.env.MAIL_FROM_NAME || "Jitterx Panel Cloud").trim();
  const from = (process.env.MAIL_FROM_ADDR || process.env.SMTP_USER || "").trim();
  const precio = "$" + Number(ars).toLocaleString("es-AR") + " " + moneda;
  const fin = new Date(hasta - 3 * 3600000 - 1000).toLocaleDateString("es-AR", { day: "numeric", month: "long", timeZone: "UTC" });
  const texto = `¡Tu cupón de descuento está activo!\n\nTu próximo CDN de 30 días (compra o renovación) cuesta ${precio} con tarjeta o Mercado Pago, o USD ${Number(usd).toFixed(2)} con PayPal.\nVale para un pago hasta el ${fin}.\n\nEntra en https://jitterxcloud.shop/#planes con este correo y paga como siempre: el descuento ya está aplicado.`;
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#111318"><div style="background:#111318;padding:32px 16px;font-family:Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:460px;margin:0 auto;background:#1a1d24;border:1px solid #282c37;border-radius:16px;padding:32px;color:#f1f3f7">'
    + `<div style="font-size:18px;font-weight:800;color:#4adeae">${esc(nombre)}</div>`
    + '<h1 style="font-size:22px;margin:22px 0 8px;color:#f1f3f7">¡Tu cupón está activo! 🎉</h1>'
    + '<p style="margin:0 0 18px;color:#b4bac7;font-size:15px;line-height:1.6">Tu próximo CDN CloudFront de 30 días (compra o renovación) cuesta:</p>'
    + `<div style="background:#111318;border:1px solid #3a404e;border-radius:12px;padding:18px;text-align:center"><div style="font:800 30px Segoe UI,Arial,sans-serif;color:#4adeae">${esc(precio)}</div><div style="color:#b4bac7;font-size:14px;margin-top:4px">o USD ${esc(Number(usd).toFixed(2))} con PayPal</div></div>`
    + `<p style="margin:18px 0 0;color:#b4bac7;font-size:14px;line-height:1.6">Vale para <b style="color:#f1f3f7">un pago</b> hasta el <b style="color:#f1f3f7">${esc(fin)}</b>. Entra con este correo y paga como siempre: el descuento ya está aplicado.</p>`
    + '<p style="margin:22px 0 0;text-align:center"><a href="https://jitterxcloud.shop/#planes" style="display:inline-block;background:#10b981;color:#04231a;text-decoration:none;font-weight:800;padding:12px 22px;border-radius:12px">Usar mi cupón</a></p>'
    + "</div></div></body></html>";
  await transporte().sendMail({ from: { name: nombre, address: from }, replyTo: from, to: email, subject: "Tu cupón de descuento está activo", text: texto, html });
}

/** Key del Jitterx Script recién comprada. */
export async function enviarKeyScript(email, { key, dias }) {
  const nombre = (process.env.MAIL_FROM_NAME || "Jitterx Panel Cloud").trim();
  const from = (process.env.MAIL_FROM_ADDR || process.env.SMTP_USER || "").trim();
  const inst = "wget -qO install.sh https://raw.githubusercontent.com/jittervpn/jitterx-script/main/install.sh && bash install.sh";
  const texto = `¡Gracias por tu compra!\n\nTu key del Jitterx Script (${dias} días):\n${key}\n\nLos ${dias} días empiezan a contar cuando la activas en tu VPS, y la key queda ligada a esa VPS.\n\nInstálalo como root en tu VPS:\n${inst}\n\nO pulsa «Instalar en mi VPS» en el bot: https://t.me/scriptbyjitterx_bot\n\nTambién la tienes en https://jitterxcloud.shop/#script`;
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#111318"><div style="background:#111318;padding:32px 16px;font-family:Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:480px;margin:0 auto;background:#1a1d24;border:1px solid #282c37;border-radius:16px;padding:32px;color:#f1f3f7">'
    + `<div style="font-size:18px;font-weight:800;color:#4adeae">${esc(nombre)}</div>`
    + `<h1 style="font-size:22px;margin:22px 0 8px;color:#f1f3f7">Tu key del Jitterx Script 🔑</h1>`
    + `<p style="margin:0 0 18px;color:#b4bac7;font-size:15px;line-height:1.6">Plan de <b style="color:#f1f3f7">${esc(dias)} días</b>. Empiezan a contar cuando la activas en tu VPS.</p>`
    + `<div style="background:#111318;border:1px solid #3a404e;border-radius:12px;padding:18px;text-align:center;font:700 22px 'Courier New',monospace;letter-spacing:2px;color:#4adeae">${esc(key)}</div>`
    + '<p style="margin:20px 0 8px;color:#b4bac7;font-size:14px">Instálalo como root en tu VPS:</p>'
    + `<div style="background:#111318;border:1px solid #3a404e;border-radius:10px;padding:12px;font:12px 'Courier New',monospace;color:#f1f3f7;word-break:break-all">${esc(inst)}</div>`
    + '<p style="margin:18px 0 0;color:#b4bac7;font-size:14px;line-height:1.6">O pulsa <b style="color:#f1f3f7">«Instalar en mi VPS»</b> en <a href="https://t.me/scriptbyjitterx_bot" style="color:#4adeae">@scriptbyjitterx_bot</a>. La key queda ligada a la VPS donde la actives.</p>'
    + '<p style="margin:22px 0 0;text-align:center"><a href="https://jitterxcloud.shop/#script" style="display:inline-block;background:#10b981;color:#04231a;text-decoration:none;font-weight:800;padding:12px 22px;border-radius:12px">Ver mis keys</a></p>'
    + "</div></div></body></html>";
  await transporte().sendMail({ from: { name: nombre, address: from }, replyTo: from, to: email, subject: `Tu key del Jitterx Script (${dias} días)`, text: texto, html });
}

/** Aviso: un servicio vence pronto. tipo "cdn" (nombre = ruta) o "key" (nombre = key del script). */
export async function enviarAvisoVence(email, { tipo, nombre: item, vence }) {
  const marca = (process.env.MAIL_FROM_NAME || "Jitterx Panel Cloud").trim();
  const from = (process.env.MAIL_FROM_ADDR || process.env.SMTP_USER || "").trim();
  const dias = Math.max(1, Math.ceil((vence - Date.now()) / 864e5));
  const fecha = new Date(vence).toLocaleDateString("es-AR", { day: "numeric", month: "long", timeZone: "America/Argentina/Buenos_Aires" });
  const que = tipo === "key" ? "Tu key del Jitterx Script" : tipo === "vps" ? "Tu VPS" : "Tu CDN CloudFront";
  const ir = tipo === "key" ? "https://jitterxcloud.shop/#script" : tipo === "vps" ? "https://jitterxcloud.shop/#vps" : "https://jitterxcloud.shop/#cdn";
  const accion = tipo === "key" ? "Comprar otra key" : tipo === "vps" ? "Renovar mi VPS" : "Renovar mi CDN";
  const texto = `${que} ${item} vence en ${dias} ${dias === 1 ? "día" : "días"} (el ${fecha}).\n\n${tipo === "key" ? "Compra una key nueva para seguir usando el script." : "Renuévalo para sumar 30 días más y no quedarte sin conexión."}\n\n${ir}\n\nPara dejar de recibir estos avisos, desactívalos en tu perfil: https://jitterxcloud.shop/#perfil`;
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#111318"><div style="background:#111318;padding:32px 16px;font-family:Inter,Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:460px;margin:0 auto;background:#1a1d24;border:1px solid #282c37;border-radius:14px;padding:30px;color:#f1f3f7">'
    + `<div style="font-size:16px;font-weight:700;color:#4adeae">${esc(marca)}</div>`
    + `<h1 style="font-size:21px;margin:20px 0 8px;color:#f1f3f7">${esc(que)} vence en ${dias} ${dias === 1 ? "día" : "días"}</h1>`
    + `<div style="margin:14px 0;padding:14px 16px;background:#111318;border:1px solid #282c37;border-radius:10px;font:600 15px 'Courier New',monospace;color:#f1f3f7;word-break:break-all">${esc(item)}</div>`
    + `<p style="margin:0 0 18px;color:#b4bac7;font-size:15px;line-height:1.6">Vence el <b style="color:#f1f3f7">${esc(fecha)}</b>. ${tipo === "key" ? "Compra una key nueva para seguir usando el script." : "Renuévalo para sumar 30 días más y no quedarte sin conexión."}</p>`
    + `<p style="margin:0;text-align:center"><a href="${ir}" style="display:inline-block;background:#10b981;color:#04231a;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">${accion}</a></p>`
    + '<p style="margin:22px 0 0;color:#8d95a5;font-size:12px;line-height:1.5">Recibes este aviso porque lo tienes activado. Puedes desactivarlo en <a href="https://jitterxcloud.shop/#perfil" style="color:#4adeae">tu perfil</a>.</p>'
    + "</div></div></body></html>";
  await transporte().sendMail({ from: { name: marca, address: from }, replyTo: from, to: email, subject: `${que} vence en ${dias} ${dias === 1 ? "día" : "días"}`, text: texto, html });
}

/** Plantilla común de los avisos nuevos: título, párrafos y un botón. */
async function enviarSimple(email, { asunto, titulo, lineas, boton, url, pie }) {
  const nombre = (process.env.MAIL_FROM_NAME || "Jitterx Panel Cloud").trim();
  const from = (process.env.MAIL_FROM_ADDR || process.env.SMTP_USER || "").trim();
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#111318"><div style="background:#111318;padding:32px 16px;font-family:Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:480px;margin:0 auto;background:#1a1d24;border:1px solid #282c37;border-radius:16px;padding:32px;color:#f1f3f7">'
    + `<div style="font-size:18px;font-weight:800;color:#4adeae">${esc(nombre)}</div><h1 style="font-size:22px;margin:22px 0 14px;color:#f1f3f7">${esc(titulo)}</h1>`
    + lineas.map((l) => `<p style="margin:0 0 12px;color:#b4bac7;font-size:15px;line-height:1.6">${esc(l)}</p>`).join("")
    + `<p style="margin:22px 0 0;text-align:center"><a href="${esc(url)}" style="display:inline-block;background:#10b981;color:#04231a;text-decoration:none;font-weight:800;padding:12px 22px;border-radius:12px">${esc(boton)}</a></p>`
    + (pie ? `<p style="margin:22px 0 0;color:#8d95a5;font-size:12px;line-height:1.5">${esc(pie)}</p>` : "") + "</div></div></body></html>";
  await transporte().sendMail({ from: { name: nombre, address: from }, replyTo: from, to: email, subject: asunto, text: [titulo, "", ...lineas, "", url, ...(pie ? ["", pie] : [])].join("\n"), html });
}
const dia = (t) => new Date(t).toLocaleDateString("es-AR", { day: "numeric", month: "long", timeZone: "America/Argentina/Buenos_Aires" });

/** Avisos de un VPS: "espera" (pagado, sin stock), "listo" (asignado) y "vencido" (apagado). */
export async function enviarVps(email, { tipo, plan, ip, vence, plazo }) {
  const url = "https://jitterxcloud.shop/#vps";
  if (tipo === "espera") return enviarSimple(email, { url, boton: "Ver mi pedido", asunto: `Recibimos tu pago: ${plan}`, titulo: "Estamos preparando tu VPS", lineas: [`Tu pago del ${plan} está aprobado.`, `Lo entregamos en ${plazo} horas como máximo. Te escribiremos apenas esté listo.`, "Los 30 días empiezan a contar cuando te lo entregamos."] });
  if (tipo === "listo") return enviarSimple(email, { url, boton: "Instalar mi VPS", asunto: `Tu ${plan} está listo`, titulo: "Tu VPS está listo", lineas: [`${plan}, IP ${ip || "asignada"}.`, "Falta un paso: elige el sistema y tu contraseña, y lo instalamos en unos minutos.", `Tienes el servicio hasta el ${dia(vence)}.`] });
  return enviarSimple(email, { url, boton: "Renovar mi VPS", asunto: `Tu ${plan} venció`, titulo: "Tu VPS venció y lo apagamos", lineas: [`${plan}, IP ${ip || ""}.`, `Guardamos tus datos hasta el ${dia(vence)}. Si lo renuevas antes, vuelve a encenderse con todo lo que tenías.`, "Después de esa fecha se borra y no se puede recuperar."] });
}
/** Aviso al dueño de la tienda. */
export const enviarAlDueno = (email, asunto, lineas) => enviarSimple(email, { url: "https://jitterxcloud.shop/admin#vps", boton: "Abrir mi panel", asunto, titulo: asunto, lineas });
