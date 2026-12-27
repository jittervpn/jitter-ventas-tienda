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
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#0a0f1c"><div style="background:#0a0f1c;padding:32px 16px;font-family:Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:460px;margin:0 auto;background:#111a2e;border:1px solid #1f2c49;border-radius:16px;padding:32px;color:#eef2fb">'
    + `<div style="font-size:18px;font-weight:800;color:#22d3ee">${esc(nombre)}</div>`
    + '<h1 style="font-size:22px;margin:22px 0 8px;color:#eef2fb">Tu código de acceso</h1>'
    + '<p style="margin:0 0 22px;color:#aab6d3;font-size:15px;line-height:1.6">Escribe este código en la web para entrar a tu cuenta:</p>'
    + `<div style="background:#0e1526;border:1px solid #2b3a5e;border-radius:12px;padding:18px;text-align:center;font:700 ${code.length > 6 ? 28 : 34}px 'Courier New',monospace;letter-spacing:${code.length > 6 ? 6 : 10}px;color:#22d3ee">${esc(code)}</div>`
    + '<p style="margin:22px 0 0;color:#aab6d3;font-size:14px;line-height:1.6">Vence en <b style="color:#eef2fb">10 minutos</b> y solo funciona una vez.</p>'
    + `<p style="margin:18px 0 0;color:#6b7a9c;font-size:12px;line-height:1.6;border-top:1px solid #1f2c49;padding-top:16px">Pediste este código con ${esc(email)}. Si no fuiste tú, ignora este mensaje: nadie puede entrar sin el código.<br>Nunca te pediremos este código por Telegram ni por ningún otro medio.</p>`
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
  const texto = `¡Tu cupón de descuento está activo!\n\nTu próximo CDN de 30 días (compra o renovación) cuesta ${precio} con tarjeta o Mercado Pago, o USD ${Number(usd).toFixed(2)} con PayPal.\nVale para un pago hasta el ${fin}.\n\nEntra en https://jitterxcloud.shop/#cdn con este correo y paga como siempre: el descuento ya está aplicado.`;
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#0a0f1c"><div style="background:#0a0f1c;padding:32px 16px;font-family:Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:460px;margin:0 auto;background:#111a2e;border:1px solid #1f2c49;border-radius:16px;padding:32px;color:#eef2fb">'
    + `<div style="font-size:18px;font-weight:800;color:#22d3ee">${esc(nombre)}</div>`
    + '<h1 style="font-size:22px;margin:22px 0 8px;color:#eef2fb">¡Tu cupón está activo! 🎉</h1>'
    + '<p style="margin:0 0 18px;color:#aab6d3;font-size:15px;line-height:1.6">Tu próximo CDN CloudFront de 30 días (compra o renovación) cuesta:</p>'
    + `<div style="background:#0e1526;border:1px solid #2b3a5e;border-radius:12px;padding:18px;text-align:center"><div style="font:800 30px Segoe UI,Arial,sans-serif;color:#22d3ee">${esc(precio)}</div><div style="color:#aab6d3;font-size:14px;margin-top:4px">o USD ${esc(Number(usd).toFixed(2))} con PayPal</div></div>`
    + `<p style="margin:18px 0 0;color:#aab6d3;font-size:14px;line-height:1.6">Vale para <b style="color:#eef2fb">un pago</b> hasta el <b style="color:#eef2fb">${esc(fin)}</b>. Entra con este correo y paga como siempre: el descuento ya está aplicado.</p>`
    + '<p style="margin:22px 0 0;text-align:center"><a href="https://jitterxcloud.shop/#cdn" style="display:inline-block;background:#6c7bff;color:#fff;text-decoration:none;font-weight:800;padding:12px 22px;border-radius:12px">Usar mi cupón</a></p>'
    + "</div></div></body></html>";
  await transporte().sendMail({ from: { name: nombre, address: from }, replyTo: from, to: email, subject: "Tu cupón de descuento está activo", text: texto, html });
}

/** Key del Jitterx Script recién comprada. */
export async function enviarKeyScript(email, { key, dias }) {
  const nombre = (process.env.MAIL_FROM_NAME || "Jitterx Panel Cloud").trim();
  const from = (process.env.MAIL_FROM_ADDR || process.env.SMTP_USER || "").trim();
  const inst = "wget -qO install.sh https://raw.githubusercontent.com/jittervpn/jitterx-script/main/install.sh && bash install.sh";
  const texto = `¡Gracias por tu compra!\n\nTu key del Jitterx Script (${dias} días):\n${key}\n\nLos ${dias} días empiezan a contar cuando la activas en tu VPS, y la key queda ligada a esa VPS.\n\nInstálalo como root en tu VPS:\n${inst}\n\nO pulsa «Instalar en mi VPS» en el bot: https://t.me/scriptbyjitterx_bot\n\nTambién la tienes en https://jitterxcloud.shop/#script`;
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#0a0f1c"><div style="background:#0a0f1c;padding:32px 16px;font-family:Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:480px;margin:0 auto;background:#111a2e;border:1px solid #1f2c49;border-radius:16px;padding:32px;color:#eef2fb">'
    + `<div style="font-size:18px;font-weight:800;color:#22d3ee">${esc(nombre)}</div>`
    + `<h1 style="font-size:22px;margin:22px 0 8px;color:#eef2fb">Tu key del Jitterx Script 🔑</h1>`
    + `<p style="margin:0 0 18px;color:#aab6d3;font-size:15px;line-height:1.6">Plan de <b style="color:#eef2fb">${esc(dias)} días</b>. Empiezan a contar cuando la activas en tu VPS.</p>`
    + `<div style="background:#0e1526;border:1px solid #2b3a5e;border-radius:12px;padding:18px;text-align:center;font:700 22px 'Courier New',monospace;letter-spacing:2px;color:#22d3ee">${esc(key)}</div>`
    + '<p style="margin:20px 0 8px;color:#aab6d3;font-size:14px">Instálalo como root en tu VPS:</p>'
    + `<div style="background:#0e1526;border:1px solid #2b3a5e;border-radius:10px;padding:12px;font:12px 'Courier New',monospace;color:#eef2fb;word-break:break-all">${esc(inst)}</div>`
    + '<p style="margin:18px 0 0;color:#aab6d3;font-size:14px;line-height:1.6">O pulsa <b style="color:#eef2fb">«Instalar en mi VPS»</b> en <a href="https://t.me/scriptbyjitterx_bot" style="color:#22d3ee">@scriptbyjitterx_bot</a>. La key queda ligada a la VPS donde la actives.</p>'
    + '<p style="margin:22px 0 0;text-align:center"><a href="https://jitterxcloud.shop/#script" style="display:inline-block;background:#6c7bff;color:#fff;text-decoration:none;font-weight:800;padding:12px 22px;border-radius:12px">Ver mis keys</a></p>'
    + "</div></div></body></html>";
  await transporte().sendMail({ from: { name: nombre, address: from }, replyTo: from, to: email, subject: `Tu key del Jitterx Script (${dias} días)`, text: texto, html });
}

/** Aviso: un servicio vence pronto. tipo "cdn" (nombre = ruta) o "key" (nombre = key del script). */
export async function enviarAvisoVence(email, { tipo, nombre: item, vence }) {
  const marca = (process.env.MAIL_FROM_NAME || "Jitterx Panel Cloud").trim();
  const from = (process.env.MAIL_FROM_ADDR || process.env.SMTP_USER || "").trim();
  const dias = Math.max(1, Math.ceil((vence - Date.now()) / 864e5));
  const fecha = new Date(vence).toLocaleDateString("es-AR", { day: "numeric", month: "long", timeZone: "America/Argentina/Buenos_Aires" });
  const que = tipo === "key" ? "Tu key del Jitterx Script" : "Tu CDN CloudFront";
  const ir = tipo === "key" ? "https://jitterxcloud.shop/#script" : "https://jitterxcloud.shop/#cdn";
  const accion = tipo === "key" ? "Comprar otra key" : "Renovar mi CDN";
  const texto = `${que} ${item} vence en ${dias} ${dias === 1 ? "día" : "días"} (el ${fecha}).\n\n${tipo === "key" ? "Compra una key nueva para seguir usando el script." : "Renuévalo para sumar 30 días más y no quedarte sin conexión."}\n\n${ir}\n\nPara dejar de recibir estos avisos, desactívalos en tu perfil: https://jitterxcloud.shop/#perfil`;
  const html = '<!doctype html><html lang="es"><body style="margin:0;background:#0a0c11"><div style="background:#0a0c11;padding:32px 16px;font-family:Inter,Segoe UI,Arial,sans-serif">'
    + '<div style="max-width:460px;margin:0 auto;background:#11141b;border:1px solid #1f2430;border-radius:14px;padding:30px;color:#e8ebf2">'
    + `<div style="font-size:16px;font-weight:700;color:#9db4ff">${esc(marca)}</div>`
    + `<h1 style="font-size:21px;margin:20px 0 8px;color:#e8ebf2">${esc(que)} vence en ${dias} ${dias === 1 ? "día" : "días"}</h1>`
    + `<div style="margin:14px 0;padding:14px 16px;background:#0e1117;border:1px solid #1f2430;border-radius:10px;font:600 15px 'Courier New',monospace;color:#e8ebf2;word-break:break-all">${esc(item)}</div>`
    + `<p style="margin:0 0 18px;color:#a1a9ba;font-size:15px;line-height:1.6">Vence el <b style="color:#e8ebf2">${esc(fecha)}</b>. ${tipo === "key" ? "Compra una key nueva para seguir usando el script." : "Renuévalo para sumar 30 días más y no quedarte sin conexión."}</p>`
    + `<p style="margin:0;text-align:center"><a href="${ir}" style="display:inline-block;background:#4f7cff;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">${accion}</a></p>`
    + '<p style="margin:22px 0 0;color:#6f7890;font-size:12px;line-height:1.5">Recibes este aviso porque lo tienes activado. Puedes desactivarlo en <a href="https://jitterxcloud.shop/#perfil" style="color:#9db4ff">tu perfil</a>.</p>'
    + "</div></div></body></html>";
  await transporte().sendMail({ from: { name: marca, address: from }, replyTo: from, to: email, subject: `${que} vence en ${dias} ${dias === 1 ? "día" : "días"}`, text: texto, html });
}
