// Prueba real de un CDN: hace el mismo pedido que las apps (HTTP Custom, NetMod…) al host CDN por el puerto 80
// con Upgrade: websocket, y mira si responde «101 Switching Protocols».
import http from "node:http";
import crypto from "node:crypto";

const HOST_RE = /^[a-z0-9.-]+\.cloudfront\.net$/i;

export function probarCdn(host, path, opts) {
  if (!HOST_RE.test(String(host || "")) || !/^\/[\w-]{1,60}$/.test(String(path || ""))) return Promise.resolve({ ok: false, codigo: "DATOS", mensaje: "El servicio todavía no tiene host CDN." });
  return pedir(host, 80, path, opts);
}

/** El pedido en sí (separado para poder probarlo contra un servidor local). */
export function pedir(host, port, path, { timeout = 9000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let listo = false;
    const fin = (r) => { if (listo) return; listo = true; try { req.destroy(); } catch {} resolve({ ...r, ms: Date.now() - t0 }); };
    const req = http.request({ host, port, path, method: "GET", timeout, headers: {
      Host: host, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"), "User-Agent": "JitterxCloud-Probar/1.0" } });
    req.on("upgrade", (res, socket) => { socket.destroy(); fin({ ok: true, status: res.statusCode, mensaje: "Responde 101 Switching Protocols: tu servidor acepta la conexión." }); });
    req.on("response", (res) => {
      res.resume();
      const st = res.statusCode;
      const m = st === 502 || st === 504 ? "CloudFront no llega a tu servidor (" + st + "). Revisa que el origen esté encendido y acepte WebSocket en el puerto 80."
        : st === 403 ? "CloudFront rechazó la conexión (403). Si acabas de crear o cambiar el origen, espera unos minutos."
        : st === 404 ? "Tu servidor respondió 404: no reconoce la ruta. Revisa la configuración de WebSocket en tu VPS."
        : "Respondió " + st + " en lugar de 101. Revisa que tu servidor acepte WebSocket en el puerto 80.";
      fin({ ok: false, status: st, mensaje: m });
    });
    req.on("timeout", () => fin({ ok: false, codigo: "TIEMPO", mensaje: "No hubo respuesta a tiempo. Puede que el servicio aún se esté desplegando." }));
    req.on("error", (e) => fin({ ok: false, codigo: "RED", mensaje: "No se pudo conectar con el CDN (" + (e.code || e.message) + ")." }));
    req.end();
  });
}
