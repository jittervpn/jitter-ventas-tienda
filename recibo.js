// Comprobante de pago en PDF, hecho en el navegador del cliente (no se envía nada a ningún sitio).
// PDF mínimo escrito a mano: una hoja A4 con las fuentes estándar Helvetica, sin librerías.
(() => {
  // Texto → WinAnsi. Lo que esa codificación no tiene (emojis, otros alfabetos) sale como «?».
  const EXTRA = { "€": 128, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151, "\u202f": 32, "\u00a0": 32 };
  const ansi = (t) => [...String(t)].map((c) => { const n = EXTRA[c] || c.codePointAt(0); return String.fromCharCode(n >= 32 && n <= 255 ? n : 63); }).join("");
  const txt = (t) => "(" + ansi(t).replace(/[\\()]/g, "\\$&") + ")";
  const corta = (t, n) => { t = String(t); return t.length > n ? t.slice(0, n - 3) + "..." : t; };

  /** {titulo, estado, monto, montoTitulo, filas:[[nombre, valor]], pie:[líneas], marca, web} → Blob */
  window.jxRecibo = (d) => {
    const o = []; // instrucciones de dibujo; en PDF el origen (0,0) está abajo a la izquierda
    const pon = (x, y, tam, t, { negrita = false, color = "0.10 0.11 0.14" } = {}) => o.push(`BT /F${negrita ? 2 : 1} ${tam} Tf ${color} rg ${x} ${y} Td ${txt(t)} Tj ET`);
    o.push("0.067 0.075 0.094 rg 0 742 595 100 re f", "0.063 0.725 0.506 rg 0 738 595 4 re f");
    pon(48, 796, 20, d.marca, { negrita: true, color: "1 1 1" });
    pon(48, 774, 11, d.web, { color: "0.72 0.75 0.80" });
    pon(48, 690, 22, d.titulo, { negrita: true });
    pon(48, 668, 11, d.estado, { color: "0.02 0.47 0.33", negrita: true });
    o.push("0.945 0.965 0.957 rg 48 588 499 62 re f");
    pon(64, 626, 10, d.montoTitulo, { color: "0.36 0.39 0.45" });
    pon(64, 601, 20, d.monto, { negrita: true });
    let y = 552;
    for (const [k, v] of d.filas) {
      pon(48, y, 10, k, { color: "0.36 0.39 0.45" });
      pon(200, y, 11, corta(v, 58), { negrita: true });
      o.push(`0.88 0.89 0.91 RG 0.6 w 48 ${y - 12} m 547 ${y - 12} l S`);
      y -= 32;
    }
    y -= 6; for (const l of d.pie) { pon(48, y, 9.5, l, { color: "0.36 0.39 0.45" }); y -= 15; }

    const dibujo = o.join("\n"), partes = ["%PDF-1.4\n"], pos = [];
    const fuente = (n) => `<< /Type /Font /Subtype /Type1 /BaseFont /${n} /Encoding /WinAnsiEncoding >>`;
    ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
      `<< /Length ${dibujo.length} >>\nstream\n${dibujo}\nendstream`, fuente("Helvetica"), fuente("Helvetica-Bold"),
      `<< /Title ${txt(d.titulo)} /Author ${txt(d.marca)} >>`,
    ].forEach((x, i) => { pos.push(partes.join("").length); partes.push(`${i + 1} 0 obj\n${x}\nendobj\n`); });
    const xref = partes.join("").length;
    partes.push(`xref\n0 ${pos.length + 1}\n0000000000 65535 f \n` + pos.map((p) => String(p).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${pos.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob([Uint8Array.from(partes.join(""), (c) => c.charCodeAt(0))], { type: "application/pdf" });
  };
})();
