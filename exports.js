/* exports.js — EPUB / searchable PDF / DOCX / TXT builders.
   Runs in browser (globals JSZip, PDFLib) and Node (require) so the same code
   that ships is the code that was tested. See TESTS.md for verification. */
"use strict";
(function (root, factory) {
  if (typeof module !== "undefined") module.exports = factory(require("jszip"), require("pdf-lib"));
  else root.BookExports = factory(root.JSZip, root.PDFLib);
})(typeof self !== "undefined" ? self : this, function (JSZip, PDFLib) {

  const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
                            .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  // pages: [{index, paras:[{type:'heading'|'body', text}]}]
  function pagesToChapters(pages) {
    const chapters = [];
    let cur = null;
    for (const pg of pages) {
      for (const p of pg.paras) {
        if (p.type === "heading" || !cur) {
          cur = { title: p.type === "heading" ? p.text : "Beginning", paras: [] };
          chapters.push(cur);
        }
        cur.paras.push(p);
      }
    }
    return chapters.length ? chapters : [{ title: "Book", paras: [] }];
  }

  const FONT_STACKS = {
    serif: "'Iowan Old Style','Palatino Linotype','Book Antiqua',Georgia,serif",
    sans: "'Helvetica Neue',Arial,'Segoe UI',sans-serif"
  };

  /* ---------------- EPUB (reflowable) ---------------- */
  async function buildEpub(book, pages) {
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
    zip.file("META-INF/container.xml",
`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
 <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
    const chapters = pagesToChapters(pages);
    const stack = FONT_STACKS[book.fontFamily === "sans" ? "sans" : "serif"];
    zip.file("OEBPS/style.css",
`body{font-family:${stack};font-weight:${book.fontWeight === "light" ? 300 : 400};line-height:1.5;margin:1em;}
h2{font-size:1.35em;margin:1.4em 0 .6em;}
p{margin:0 0 .1em;text-indent:1.2em;}
p.first{text-indent:0;}`);
    const manifest = [], spine = [], navLis = [];
    chapters.forEach((ch, i) => {
      const id = `c${i + 1}`, file = `${id}.xhtml`;
      manifest.push(`<item id="${id}" href="${file}" media-type="application/xhtml+xml"/>`);
      spine.push(`<itemref idref="${id}"/>`);
      navLis.push(`<li><a href="${file}">${esc(ch.title)}</a></li>`);
      let bodyHtml = "", first = true;
      for (const p of ch.paras) {
        if (p.type === "heading") { bodyHtml += `<h2>${esc(p.text)}</h2>`; first = true; }
        else { bodyHtml += `<p${first ? ' class="first"' : ""}>${esc(p.text)}</p>`; first = false; }
      }
      zip.file(`OEBPS/${file}`,
`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>
<title>${esc(ch.title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>${bodyHtml}</body></html>`);
    });
    zip.file("OEBPS/nav.xhtml",
`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
<body><nav epub:type="toc"><h1>Contents</h1><ol>${navLis.join("")}</ol></nav></body></html>`);
    const uid = "urn:uuid:" + (book.uuid || "00000000-0000-4000-8000-000000000001");
    zip.file("OEBPS/content.opf",
`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:identifier id="uid">${uid}</dc:identifier>
  <dc:title>${esc(book.title)}</dc:title>
  <dc:language>en</dc:language>
  <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z/, "Z")}</meta>
 </metadata>
 <manifest>
  <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  <item id="css" href="style.css" media-type="text/css"/>
  ${manifest.join("\n  ")}
 </manifest>
 <spine>${spine.join("")}</spine>
</package>`);
    return zip.generateAsync ? zip.generateAsync({ type: typeof window === "undefined" ? "nodebuffer" : "blob", mimeType: "application/epub+zip" }) : null;
  }

  /* ------------- searchable PDF (image + invisible text layer) ------------- */
  // pages: [{imageBytes(Uint8Array jpg), imgW, imgH, words:[{text,bbox:{x0,y0,x1,y1}}]}]
  async function buildSearchablePdf(book, pages) {
    const { PDFDocument, StandardFonts } = PDFLib;
    const doc = await PDFDocument.create();
    doc.setTitle(book.title);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const pg of pages) {
      const img = await doc.embedJpg(pg.imageBytes);
      const pageW = 595, pageH = pageW * (pg.imgH / pg.imgW); // A4-ish width
      const page = doc.addPage([pageW, pageH]);
      page.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
      const sx = pageW / pg.imgW, sy = pageH / pg.imgH;
      for (const w of pg.words) {
        if (!w.text || !w.bbox) continue;
        const bh = (w.bbox.y1 - w.bbox.y0) * sy;
        const size = Math.max(4, bh * 0.85);
        page.drawText(w.text, {
          x: w.bbox.x0 * sx,
          y: pageH - w.bbox.y1 * sy + bh * 0.15,
          size, font, opacity: 0   // invisible but extractable/searchable
        });
      }
    }
    return doc.save(); // Uint8Array
  }

  /* ---------------- DOCX (minimal OOXML) ---------------- */
  async function buildDocx(book, pages) {
    const zip = new JSZip();
    zip.file("[Content_Types].xml",
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="xml" ContentType="application/xml"/>
 <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
 <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`);
    zip.file("_rels/.rels",
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
    zip.file("word/_rels/document.xml.rels",
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
    const fontName = book.fontFamily === "sans" ? "Arial" : "Georgia";
    zip.file("word/styles.xml",
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
 <w:style w:type="paragraph" w:styleId="Heading1">
  <w:name w:val="heading 1"/>
  <w:rPr><w:b/><w:sz w:val="32"/><w:rFonts w:ascii="${fontName}" w:hAnsi="${fontName}"/></w:rPr>
 </w:style>
 <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
  <w:name w:val="Normal"/>
  <w:rPr><w:rFonts w:ascii="${fontName}" w:hAnsi="${fontName}"/><w:sz w:val="22"/></w:rPr>
 </w:style>
</w:styles>`);
    let body = "";
    for (const pg of pages) for (const p of pg.paras) {
      if (p.type === "heading")
        body += `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${esc(p.text)}</w:t></w:r></w:p>`;
      else
        body += `<w:p><w:r><w:t xml:space="preserve">${esc(p.text)}</w:t></w:r></w:p>`;
    }
    zip.file("word/document.xml",
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
 <w:body>${body}<w:sectPr/></w:body>
</w:document>`);
    return zip.generateAsync({ type: typeof window === "undefined" ? "nodebuffer" : "blob",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  }

  /* ---------------- plain text ---------------- */
  function buildTxt(book, pages) {
    let out = book.title + "\n\n";
    for (const pg of pages) for (const p of pg.paras)
      out += (p.type === "heading" ? "\n\n" + p.text.toUpperCase() + "\n\n" : p.text + "\n\n");
    return out;
  }

  return { buildEpub, buildSearchablePdf, buildDocx, buildTxt, pagesToChapters };
});
