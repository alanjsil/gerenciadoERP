/* Gerador de .xlsx minimo, feito no navegador, sem bibliotecas (zip "store" + XML).
 * Uso: XlsxSimples.montar([{ nome, cab: [..], larg: [..], linhas: [[..], ..] }, ..]) -> Blob
 * Celula: texto | numero | { d: "YYYY-MM-DD" } (data). Primeira linha congelada, com filtro. */
window.XlsxSimples = (function () {
  "use strict";
  var COR_CABECALHO = "FF2563EB"; // mesmo azul de destaque (--accent) do Gerenciador
  var enc = new TextEncoder();
  var CRC_T = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(b) {
    var c = 0xffffffff;
    for (var i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function zipStore(files) {
    var partes = [];
    var central = [];
    var off = 0;
    var agora = new Date();
    var dt = ((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate();
    var tm = (agora.getHours() << 11) | (agora.getMinutes() << 5) | (agora.getSeconds() >> 1);
    files.forEach(function (f) {
      var nome = enc.encode(f.name);
      var crc = crc32(f.data);
      var n = f.data.length;
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, !0);
      lh.setUint16(4, 20, !0);
      lh.setUint16(6, 0x0800, !0);
      lh.setUint16(8, 0, !0);
      lh.setUint16(10, tm, !0);
      lh.setUint16(12, dt, !0);
      lh.setUint32(14, crc, !0);
      lh.setUint32(18, n, !0);
      lh.setUint32(22, n, !0);
      lh.setUint16(26, nome.length, !0);
      lh.setUint16(28, 0, !0);
      partes.push(new Uint8Array(lh.buffer), nome, f.data);
      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, !0);
      ch.setUint16(4, 20, !0);
      ch.setUint16(6, 20, !0);
      ch.setUint16(8, 0x0800, !0);
      ch.setUint16(10, 0, !0);
      ch.setUint16(12, tm, !0);
      ch.setUint16(14, dt, !0);
      ch.setUint32(16, crc, !0);
      ch.setUint32(20, n, !0);
      ch.setUint32(24, n, !0);
      ch.setUint16(28, nome.length, !0);
      ch.setUint32(42, off, !0);
      central.push(new Uint8Array(ch.buffer), nome);
      off += 30 + nome.length + n;
    });
    var cdTam = central.reduce(function (s, p) {
      return s + p.length;
    }, 0);
    var fim = new DataView(new ArrayBuffer(22));
    fim.setUint32(0, 0x06054b50, !0);
    fim.setUint16(8, files.length, !0);
    fim.setUint16(10, files.length, !0);
    fim.setUint32(12, cdTam, !0);
    fim.setUint32(16, off, !0);
    return new Blob(partes.concat(central, [new Uint8Array(fim.buffer)]), {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  }
  function xe(s) {
    return String(s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function colL(i) {
    var s = "";
    i++;
    while (i > 0) {
      var m = (i - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      i = Math.floor((i - 1) / 26);
    }
    return s;
  }
  function serial(iso) {
    return (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000;
  }
  function xmlSheet(cab, linhas, larg) {
    var ncol = cab.length;
    var x =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
      larg
        .map(function (w, i) {
          return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
        })
        .join("") +
      "</cols><sheetData>";
    x +=
      '<row r="1">' +
      cab
        .map(function (c, i) {
          return '<c r="' + colL(i) + '1" t="inlineStr" s="1"><is><t>' + xe(c) + "</t></is></c>";
        })
        .join("") +
      "</row>";
    linhas.forEach(function (l, ri) {
      var r = ri + 2;
      x += '<row r="' + r + '">';
      l.forEach(function (v, ci) {
        if (v == null || v === "") return;
        var ref = colL(ci) + r;
        if (typeof v === "number") x += '<c r="' + ref + '"><v>' + v + "</v></c>";
        else if (typeof v === "object" && v.d) x += '<c r="' + ref + '" s="2"><v>' + serial(v.d) + "</v></c>";
        else x += '<c r="' + ref + '" t="inlineStr" s="3"><is><t xml:space="preserve">' + xe(v) + "</t></is></c>";
      });
      x += "</row>";
    });
    return x + '</sheetData><autoFilter ref="A1:' + colL(ncol - 1) + Math.max(linhas.length + 1, 2) + '"/></worksheet>';
  }
  function montar(abas) {
    var A = abas.map(function (a, i) {
      return {
        nome: a.nome,
        cab: a.cab,
        larg: a.larg,
        linhas: a.linhas,
        n: i + 1,
      };
    });
    var cab = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    var arq = [
      {
        name: "[Content_Types].xml",
        x:
          cab +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
          A.map(function (a) {
            return '<Override PartName="/xl/worksheets/sheet' + a.n + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
          }).join("") +
          "</Types>",
      },
      {
        name: "_rels/.rels",
        x:
          cab +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      },
      {
        name: "xl/workbook.xml",
        x:
          cab +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
          A.map(function (a) {
            return '<sheet name="' + xe(a.nome.slice(0, 31)) + '" sheetId="' + a.n + '" r:id="rId' + a.n + '"/>';
          }).join("") +
          "</sheets></workbook>",
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        x:
          cab +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          A.map(function (a) {
            return '<Relationship Id="rId' + a.n + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + a.n + '.xml"/>';
          }).join("") +
          '<Relationship Id="rId' +
          (A.length + 1) +
          '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      },
      {
        name: "xl/styles.xml",
        x:
          cab +
          '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="' +
          COR_CABECALHO +
          '"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" horizontal="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>',
      },
    ];
    A.forEach(function (a) {
      arq.push({
        name: "xl/worksheets/sheet" + a.n + ".xml",
        x: xmlSheet(a.cab, a.linhas, a.larg),
      });
    });
    return zipStore(
      arq.map(function (f) {
        return { name: f.name, data: enc.encode(f.x) };
      }),
    );
  }
  return { montar: montar };
})();
