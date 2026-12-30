/* Shared document generation & analysis engine (CommonJS).
   Used by Next.js API routes and the local Python agent service. */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs/promises')
const path = require('node:path')

const DEFAULT_THEME = {
  primary: '0F766E',
  accent: '14B8A6',
  light: 'F1F7F6',
  text: '1F2937',
  muted: '6B7280',
}

function normalizeHex(value, fallback) {
  if (typeof value !== 'string') return fallback
  const clean = value.trim().replace(/^#/, '')
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : fallback
}

function getTheme(spec) {
  const t = spec && spec.theme && typeof spec.theme === 'object' ? spec.theme : {}
  return {
    primary: normalizeHex(t.primary, DEFAULT_THEME.primary),
    accent: normalizeHex(t.accent, DEFAULT_THEME.accent),
    light: normalizeHex(t.light, DEFAULT_THEME.light),
    text: normalizeHex(t.text, DEFAULT_THEME.text),
    muted: normalizeHex(t.muted, DEFAULT_THEME.muted),
  }
}

function safeText(value, max = 30000) {
  return String(value == null ? '' : value).slice(0, max)
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
}

/** Convert markdown-ish text into a structured document spec. */
function markdownToSpec(content, options = {}) {
  const text = safeText(content, 120000).replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const sections = []
  let current = null
  let paragraph = []
  let list = []
  let table = null
  let code = []
  let inCode = false

  const flushParagraph = () => {
    if (paragraph.length) {
      current.body = [current.body, paragraph.join(' ').trim()].filter(Boolean).join('\n\n')
      paragraph = []
    }
  }
  const flushList = () => {
    if (list.length) {
      current.bullets = [...(current.bullets || []), ...list]
      list = []
    }
  }
  const flushTable = () => {
    if (table && table.rows.length) {
      current.table = table
      table = null
    }
  }
  const flushCode = () => {
    if (code.length) {
      current.code = code.join('\n')
      code = []
    }
  }
  const flushAll = () => { flushParagraph(); flushList(); flushTable(); flushCode() }

  for (const raw of lines) {
    const line = raw.trimEnd()
    if (/^\s*```/.test(line)) {
      if (inCode) { inCode = false; flushCode() } else { flushAll(); inCode = true }
      continue
    }
    if (inCode) { code.push(raw); continue }

    const heading = line.match(/^\s*(#{1,4})\s+(.+)$/)
    if (heading) {
      flushAll()
      current = { heading: heading[2].trim(), level: heading[1].length <= 2 ? 1 : 2 }
      sections.push(current)
      continue
    }
    if (!current) current = { heading: options.title || 'Document', level: 0 }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushParagraph(); flushList()
      const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue
      if (!table) table = { headers: cells, rows: [] }
      else if (cells.length === table.headers.length) table.rows.push(cells)
      continue
    }
    flushTable()
    const bullet = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/)
    if (bullet) {
      flushParagraph()
      list.push(bullet[1].trim())
      continue
    }
    flushList()
    if (line.trim()) paragraph.push(line.trim())
    else flushParagraph()
  }
  flushAll()
  if (sections.length === 0 || (sections.length === 1 && !sections[0].body && !sections[0].bullets && !sections[0].table)) {
    sections.unshift({ heading: options.title || 'Document', level: 0, body: text })
  }
  return {
    format: options.format || 'pdf',
    title: options.title || sections.find((s) => s.heading)?.heading || 'Document',
    subtitle: options.subtitle || '',
    author: options.author || 'Bag-v2',
    theme: options.theme || {},
    sections,
  }
}

function normalizeSpec(input, fallbackTitle = 'Document') {
  const spec = input && typeof input === 'object' ? input : {}
  if ((!spec.sections || !spec.sections.length) && !spec.slides && !spec.sheets) {
    return markdownToSpec(safeText(spec.content || '', 120000), {
      title: spec.title || fallbackTitle,
      subtitle: spec.subtitle,
      author: spec.author,
      format: spec.format,
      theme: spec.theme,
    })
  }
  return {
    format: spec.format || 'pdf',
    title: safeText(spec.title || fallbackTitle, 200),
    subtitle: safeText(spec.subtitle, 300),
    author: safeText(spec.author || 'Bag-v2', 120),
    theme: spec.theme || {},
    sections: Array.isArray(spec.sections) ? spec.sections.slice(0, 80) : [],
    slides: Array.isArray(spec.slides) ? spec.slides.slice(0, 80) : [],
    sheets: Array.isArray(spec.sheets) ? spec.sheets.slice(0, 30) : [],
  }
}

function formatFromPath(outputPath) {
  const ext = path.extname(String(outputPath || '')).toLowerCase().replace(/^\./, '')
  return ['pdf', 'docx', 'pptx', 'xlsx'].includes(ext) ? ext : null
}

/* ───────────────────────── PDF ───────────────────────── */

async function generatePdf(spec, outputPath) {
  const [{ jsPDF }, autoTableModule] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])
  const autoTable = autoTableModule.default || autoTableModule
  const theme = getTheme(spec)
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' })
  const pageW = pdf.internal.pageSize.getWidth()
  const pageH = pdf.internal.pageSize.getHeight()
  const margin = 48
  const contentW = pageW - margin * 2
  let y = 0

  const newPageIfNeeded = (needed = 60) => {
    if (y + needed > pageH - 56) { pdf.addPage(); y = margin }
  }

  // Cover band
  pdf.setFillColor(theme.primary)
  pdf.rect(0, 0, pageW, 154, 'F')
  pdf.setFillColor(theme.accent)
  pdf.rect(0, 154, pageW, 4, 'F')
  pdf.setTextColor(255, 255, 255)
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(22)
  const titleLines = pdf.splitTextToSize(spec.title, contentW)
  pdf.text(titleLines.slice(0, 3), margin, 68)
  if (spec.subtitle) {
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(11)
    pdf.text(pdf.splitTextToSize(spec.subtitle, contentW).slice(0, 2), margin, 68 + titleLines.slice(0, 3).length * 26 + 6)
  }
  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(9)
  pdf.setTextColor(220, 235, 232)
  pdf.text(`${spec.author}  •  ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`, margin, 134)
  y = 190

  for (const section of spec.sections) {
    if (!section) continue
    const level = Number(section.level) || 1
    if (section.heading && level > 0) {
      newPageIfNeeded(64)
      if (level === 1) {
        pdf.setFillColor(theme.accent)
        pdf.rect(margin, y - 13, 4, 20, 'F')
        pdf.setFont('helvetica', 'bold')
        pdf.setFontSize(15)
        pdf.setTextColor(theme.primary)
        y += 4
      } else {
        pdf.setFont('helvetica', 'bold')
        pdf.setFontSize(12)
        pdf.setTextColor(theme.text)
      }
      pdf.text(pdf.splitTextToSize(safeText(section.heading, 300), contentW - 12), margin + (level === 1 ? 14 : 0), y)
      const lines = pdf.splitTextToSize(safeText(section.heading, 300), contentW - 12).length
      y += lines * (level === 1 ? 20 : 17) + 12
    }

    if (section.body) {
      pdf.setFont('helvetica', 'normal')
      pdf.setFontSize(10.5)
      pdf.setTextColor(theme.text)
      for (const para of safeText(section.body).split(/\n{2,}/)) {
        const lines = pdf.splitTextToSize(para, contentW)
        for (const line of lines) {
          newPageIfNeeded(18)
          pdf.text(line, margin, y)
          y += 15
        }
        y += 7
      }
    }

    if (Array.isArray(section.bullets) && section.bullets.length) {
      pdf.setFont('helvetica', 'normal')
      pdf.setFontSize(10.5)
      pdf.setTextColor(theme.text)
      for (const bullet of section.bullets.slice(0, 60)) {
        const lines = pdf.splitTextToSize('•  ' + safeText(bullet, 1000), contentW - 10)
        for (const line of lines) {
          newPageIfNeeded(18)
          pdf.text(line, margin + 10, y)
          y += 15
        }
        y += 3
      }
      y += 6
    }

    if (section.code) {
      newPageIfNeeded(40)
      pdf.setFillColor('F3F4F6')
      pdf.setFont('courier', 'normal')
      pdf.setFontSize(9)
      pdf.setTextColor(theme.text)
      const lines = pdf.splitTextToSize(safeText(section.code, 4000), contentW - 20)
      const height = lines.length * 12 + 16
      newPageIfNeeded(height)
      pdf.rect(margin, y - 10, contentW, height, 'F')
      pdf.text(lines, margin + 10, y + 2)
      y += height + 10
    }

    if (section.table && Array.isArray(section.table.headers)) {
      newPageIfNeeded(50)
      autoTable(pdf, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [section.table.headers.map((h) => safeText(h, 120))],
        body: (section.table.rows || []).slice(0, 200).map((row) =>
          (Array.isArray(row) ? row : []).map((c) => safeText(c, 300)),
        ),
        theme: 'grid',
        styles: { fontSize: 9, cellPadding: 6, textColor: theme.text, lineColor: 'D8DEE5', lineWidth: 0.5 },
        headStyles: { fillColor: theme.primary, textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: theme.light },
        didDrawPage: (data) => { y = data.cursor.y },
      })
      y = pdf.lastAutoTable.finalY + 16
    }
  }

  // Footer on all pages
  const total = pdf.internal.getNumberOfPages()
  for (let p = 1; p <= total; p++) {
    pdf.setPage(p)
    pdf.setDrawColor('D8DEE5')
    pdf.line(margin, pageH - 40, pageW - margin, pageH - 40)
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(8)
    pdf.setTextColor(theme.muted)
    pdf.text(spec.title.slice(0, 80), margin, pageH - 26)
    pdf.text(`Page ${p} of ${total}`, pageW - margin, pageH - 26, { align: 'right' })
  }

  await fs.writeFile(outputPath, Buffer.from(pdf.output('arraybuffer')))
  return { format: 'pdf', pages: total }
}

/* ───────────────────────── DOCX ───────────────────────── */

async function generateDocx(spec, outputPath) {
  const docx = await import('docx')
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell,
    WidthType, AlignmentType, BorderStyle, ShadingType, Footer, PageNumber } = docx
  const theme = getTheme(spec)
  const children = []

  children.push(new Paragraph({
    children: [new TextRun({ text: spec.title, bold: true, size: 44, color: theme.primary, font: 'Calibri' })],
    spacing: { after: spec.subtitle ? 100 : 240 },
  }))
  if (spec.subtitle) {
    children.push(new Paragraph({
      children: [new TextRun({ text: spec.subtitle, size: 24, color: theme.muted, font: 'Calibri' })],
      spacing: { after: 180 },
    }))
  }
  children.push(new Paragraph({
    children: [new TextRun({
      text: `${spec.author}  •  ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`,
      size: 18, color: theme.muted,
    })],
    spacing: { after: 320 },
    border: { bottom: { color: theme.accent, space: 8, style: BorderStyle.SINGLE, size: 12 } },
  }))

  for (const section of spec.sections) {
    if (!section) continue
    const level = Number(section.level) || 1
    if (section.heading && level > 0) {
      children.push(new Paragraph({
        heading: level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2,
        spacing: { before: level === 1 ? 320 : 220, after: 120 },
        children: [new TextRun({ text: section.heading, bold: true, color: theme.primary, size: level === 1 ? 30 : 25 })],
      }))
    }
    if (section.body) {
      for (const para of safeText(section.body).split(/\n{2,}/)) {
        children.push(new Paragraph({
          children: [new TextRun({ text: para, size: 21, color: theme.text })],
          spacing: { after: 140 },
        }))
      }
    }
    if (Array.isArray(section.bullets)) {
      for (const bullet of section.bullets.slice(0, 200)) {
        children.push(new Paragraph({
          bullet: { level: 0 },
          children: [new TextRun({ text: safeText(bullet, 1000), size: 21, color: theme.text })],
          spacing: { after: 70 },
        }))
      }
    }
    if (section.code) {
      for (const line of safeText(section.code, 6000).split('\n')) {
        children.push(new Paragraph({
          shading: { type: ShadingType.CLEAR, fill: 'F3F4F6' },
          children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 17, color: theme.text })],
          spacing: { after: 0 },
        }))
      }
    }
    if (section.table && Array.isArray(section.table.headers) && section.table.headers.length) {
      const cols = section.table.headers.length
      const mkCell = (text, isHeader) => new TableCell({
        shading: isHeader ? { type: ShadingType.CLEAR, fill: theme.primary } : undefined,
        margins: { top: 80, bottom: 80, left: 110, right: 110 },
        children: [new Paragraph({
          children: [new TextRun({ text: safeText(text, 300), bold: isHeader, size: 18, color: isHeader ? 'FFFFFF' : theme.text })],
        })],
      })
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({ tableHeader: true, children: section.table.headers.map((h) => mkCell(h, true)) }),
          ...(section.table.rows || []).slice(0, 200).map((row) =>
            new TableRow({ children: Array.from({ length: cols }, (_, i) => mkCell((row || [])[i] ?? '', false)) }),
          ),
        ],
      }))
      children.push(new Paragraph({ spacing: { after: 140 } }))
    }
  }

  const doc = new Document({
    creator: spec.author,
    title: spec.title,
    description: spec.subtitle || '',
    sections: [{
      properties: {},
      footers: {
        default: new Footer({ children: [new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: [new TextRun({ text: `${spec.title.slice(0, 60)}  •  Page `, size: 16, color: theme.muted }),
            new TextRun({ children: [PageNumber.CURRENT], size: 16, color: theme.muted })],
        })] }),
      },
      children,
    }],
  })
  await fs.writeFile(outputPath, await Packer.toBuffer(doc))
  return { format: 'docx', sections: spec.sections.length }
}

/* ───────────────────────── PPTX ───────────────────────── */

async function generatePptx(spec, outputPath) {
  const PptxGenJS = (await import('pptxgenjs')).default
  const pptx = new PptxGenJS()
  const theme = getTheme(spec)
  pptx.layout = 'LAYOUT_WIDE'
  pptx.author = spec.author
  pptx.title = spec.title
  pptx.subject = spec.subtitle || ''
  pptx.defineSlideMaster({
    title: 'BAG_CONTENT',
    background: { color: 'FFFFFF' },
    objects: [
      { rect: { x: 0, y: 0, w: 13.333, h: 0.12, fill: { color: theme.primary } } },
      { text: { text: spec.title.slice(0, 60), options: {
        x: 0.55, y: 7.08, w: 10.5, h: 0.25, fontSize: 8, color: theme.muted, fontFace: 'Arial',
      } } },
    ],
    slideNumber: { x: 12.2, y: 7.05, color: theme.muted, fontSize: 9 },
  })

  // Title slide
  const cover = pptx.addSlide()
  cover.background = { color: theme.primary }
  cover.addShape(pptx.ShapeType.rect, { x: 0, y: 5.9, w: 13.333, h: 0.1, fill: { color: theme.accent } })
  cover.addText(spec.title, { x: 0.8, y: 2.1, w: 11.7, h: 1.4, fontSize: 40, bold: true, color: 'FFFFFF', fontFace: 'Arial', valign: 'mid' })
  if (spec.subtitle) cover.addText(spec.subtitle, { x: 0.8, y: 3.55, w: 11.2, h: 0.8, fontSize: 18, color: 'D6EFEA', fontFace: 'Arial' })
  cover.addText(`${spec.author}  •  ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`,
    { x: 0.8, y: 6.3, w: 11, h: 0.4, fontSize: 11, color: 'BFE3DC', fontFace: 'Arial' })

  const rawSlides = spec.slides && spec.slides.length
    ? spec.slides
    : spec.sections.map((section) => ({
        title: section.heading,
        bullets: section.bullets,
        body: section.body,
        table: section.table,
      }))

  for (const item of rawSlides.slice(0, 80)) {
    const slide = pptx.addSlide({ masterName: 'BAG_CONTENT' })
    const title = safeText(item.title || item.heading || 'Slide', 160)
    slide.addText(title, { x: 0.55, y: 0.45, w: 12.2, h: 0.65, fontSize: 26, bold: true, color: theme.primary, fontFace: 'Arial' })
    if (item.subtitle) {
      slide.addText(safeText(item.subtitle, 300), { x: 0.55, y: 1.1, w: 12.2, h: 0.4, fontSize: 13, color: theme.muted, fontFace: 'Arial' })
    }
    let y = item.subtitle ? 1.65 : 1.35
    const bullets = Array.isArray(item.bullets) ? item.bullets : []
    const body = item.body ? safeText(item.body, 3000).split(/\n+/).filter(Boolean) : []
    const lines = [...bullets.map((b) => safeText(b, 400)), ...body].slice(0, 9)
    if (lines.length) {
      slide.addText(lines.map((text) => ({ text, options: { bullet: { code: '2022' }, breakLine: true } })), {
        x: 0.65, y, w: 12.0, h: Math.min(4.6, lines.length * 0.52 + 0.4),
        fontSize: 16, color: theme.text, fontFace: 'Arial', paraSpaceAfterPt: 10, valign: 'top',
      })
      y += Math.min(3.2, lines.length * 0.42)
    }
    if (item.table && Array.isArray(item.table.headers) && item.table.headers.length) {
      const head = item.table.headers.map((h) => ({ text: safeText(h, 80), options: { bold: true, color: 'FFFFFF', fill: { color: theme.primary } } }))
      const bodyRows = (item.table.rows || []).slice(0, 12).map((row) =>
        (Array.isArray(row) ? row : []).map((c) => safeText(c, 160)),
      )
      slide.addTable([head, ...bodyRows], {
        x: 0.65, y: Math.max(y, 2.4), w: 12.0, fontSize: 11, fontFace: 'Arial',
        border: { type: 'solid', color: 'D8DEE5', pt: 0.5 },
        fill: { color: 'FFFFFF' }, color: theme.text,
        rowH: 0.38, autoPage: false,
      })
    }
    if (item.notes) slide.addNotes(safeText(item.notes, 2000))
  }

  await pptx.writeFile({ fileName: outputPath })
  return { format: 'pptx', slides: rawSlides.length + 1 }
}

/* ───────────────────────── XLSX ───────────────────────── */

async function generateXlsx(spec, outputPath) {
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  workbook.creator = spec.author
  workbook.title = spec.title
  workbook.subject = spec.subtitle || ''
  workbook.created = new Date()
  const theme = getTheme(spec)
  const rawSheets = spec.sheets && spec.sheets.length
    ? spec.sheets
    : spec.sections.map((section) => ({
        name: section.heading || 'Sheet',
        columns: (section.table?.headers || ['Item', 'Details']),
        rows: section.table?.rows || [],
        notes: section.body || '',
      }))

  for (const def of rawSheets.slice(0, 30)) {
    const sheetName = safeText(def.name || 'Sheet', 28).replace(/[\\/?*[\]:]/g, '_') || 'Sheet'
    const ws = workbook.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] })
    const headers = Array.isArray(def.columns)
      ? def.columns.map((c) => (typeof c === 'string' ? c : c.header || c.name || 'Column'))
      : ['Item', 'Value']
    const rows = Array.isArray(def.rows) ? def.rows.slice(0, 2000) : []

    ws.columns = headers.map((header, i) => ({
      header: safeText(header, 120),
      key: `col${i}`,
      width: Math.min(48, Math.max(14, safeText(header).length + 4,
        ...rows.slice(0, 40).map((r) => safeText((r || [])[i]).length + 2))),
    }))

    const headerRow = ws.getRow(1)
    headerRow.height = 28
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + theme.primary } }
      cell.alignment = { vertical: 'middle', horizontal: 'left' }
      cell.border = { bottom: { style: 'thin', color: { argb: 'FF' + theme.accent } } }
    })

    rows.forEach((row, rIndex) => {
      const values = Array.isArray(row) ? row : Object.values(row || {})
      const excelRow = ws.addRow(headers.map((_, i) => {
        const value = values[i]
        if (typeof value === 'string' && value.trim().startsWith('=')) {
          return { formula: value.trim().slice(1) }
        }
        return value ?? null
      }))
      excelRow.eachCell((cell) => {
        cell.font = { size: 10, color: { argb: 'FF' + theme.text } }
        cell.alignment = { vertical: 'top', wrapText: false }
        if (rIndex % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + theme.light } }
        }
        if (typeof cell.value === 'number') {
          cell.numFmt = '#,##0.##'
          cell.alignment = { vertical: 'top', horizontal: 'right' }
        }
      })
    })

    if (rows.length > 0) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: headers.length } }
    if (def.notes) {
      ws.addRow([])
      const noteRow = ws.addRow([safeText(def.notes, 2000)])
      noteRow.getCell(1).font = { italic: true, size: 9, color: { argb: 'FF' + theme.muted } }
    }
    if (def.totalsRow && Array.isArray(def.totalsRow)) {
      const tr = ws.addRow(def.totalsRow.map((v) => typeof v === 'string' && v.startsWith('=') ? { formula: v.slice(1) } : v))
      tr.font = { bold: true, color: { argb: 'FF' + theme.primary } }
      tr.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6F2F0' } } })
    }
  }
  if (workbook.worksheets.length === 0) workbook.addWorksheet('Sheet1')
  await workbook.xlsx.writeFile(outputPath)
  return { format: 'xlsx', sheets: workbook.worksheets.length }
}

async function generateDocument(spec, outputPath) {
  const format = formatFromPath(outputPath) || spec?.format
  if (!format) throw new Error('Output path must end with .pdf, .docx, .pptx or .xlsx')
  const normalized = normalizeSpec(spec, path.basename(outputPath, path.extname(outputPath)))
  await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true })
  if (format === 'pdf') return generatePdf(normalized, outputPath)
  if (format === 'docx') return generateDocx(normalized, outputPath)
  if (format === 'pptx') return generatePptx(normalized, outputPath)
  if (format === 'xlsx') return generateXlsx(normalized, outputPath)
  throw new Error('Unsupported document format')
}

/* ───────────────────────── ANALYSIS ───────────────────────── */

async function analyzePptx(buffer) {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(buffer)
  const slideFiles = Object.keys(zip.files)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/slide(\d+)/)[1]) - Number(b.match(/slide(\d+)/)[1]))
  const parts = []
  for (const [i, file] of slideFiles.slice(0, 80).entries()) {
    const xml = await zip.files[file].async('string')
    const texts = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => decodeEntities(m[1]))
    parts.push(`Slide ${i + 1}: ${texts.join(' | ').slice(0, 3000)}`)
  }
  return { slides: slideFiles.length, text: parts.join('\n\n') || '(no text found in slides)' }
}

async function analyzeXlsx(buffer) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  const parts = []
  try {
    const JSZip = (await import('jszip')).default
    const zip = await JSZip.loadAsync(buffer)
    const core = await zip.files['docProps/core.xml']?.async('string')
    const title = core && core.match(/<dc:title>([\s\S]*?)<\/dc:title>/)
    if (title && decodeEntities(title[1])) parts.push(`Title: ${decodeEntities(title[1])}`)
  } catch {
    // Title metadata is optional.
  }
  for (const ws of wb.worksheets.slice(0, 15)) {
    const lines = []
    const limit = Math.min(ws.rowCount, 80)
    for (let r = 1; r <= limit; r++) {
      const row = ws.getRow(r)
      const cells = []
      for (let c = 1; c <= Math.min(row.cellCount, 30); c++) {
        const cell = row.getCell(c)
        const val = cell.value
        if (val == null) cells.push('')
        else if (typeof val === 'object' && 'formula' in val) cells.push(`=${val.formula}`)
        else if (typeof val === 'object' && 'text' in val) cells.push(val.text)
        else if (val instanceof Date) cells.push(val.toISOString().slice(0, 10))
        else cells.push(String(val))
      }
      if (cells.some(Boolean)) lines.push(cells.join(' | '))
    }
    parts.push(`Sheet "${ws.name}" (${ws.rowCount} rows, ${ws.columnCount} columns):\n${lines.join('\n')}`)
  }
  return { sheets: wb.worksheets.length, text: parts.join('\n\n') || '(empty workbook)' }
}

async function analyzeDocx(buffer) {
  const mammoth = await import('mammoth')
  const [raw, html] = await Promise.all([
    mammoth.extractRawText({ buffer }),
    mammoth.convertToHtml({ buffer }),
  ])
  const htmlText = String(html.value || '')
    .replace(/<\/(tr|p|h[1-6]|li)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
  const plain = String(raw.value || '').trim()
  const structured = decodeEntities(htmlText).trim()
  const text = structured && plain && structured.replace(/\s+/g, ' ').includes(plain.replace(/\s+/g, ' ').slice(0, 120))
    ? structured
    : [plain, structured].filter(Boolean).join('\n\n')
  return { text: text.slice(0, 60000) || '(no text found in document)' }
}

async function analyzePdf(buffer) {
  const { extractText, getDocumentProxy } = await import('unpdf')
  const doc = await getDocumentProxy(new Uint8Array(buffer))
  const result = await extractText(doc, { mergePages: true })
  return {
    pages: result.totalPages || 0,
    text: String(result.text || '').trim().slice(0, 60000) || '(no selectable text found in PDF)',
  }
}

function analyzeCsv(buffer) {
  const text = buffer.toString('utf8')
  const lines = text.split(/\r?\n/).slice(0, 100)
  const delim = (lines[0] || '').includes('\t') ? '\t' : ','
  return { rows: lines.length, text: lines.map((l) => l.split(delim).join(' | ')).join('\n').slice(0, 30000) }
}

function imageInfo(buffer, ext) {
  let width = null; let height = null
  if (ext === 'png' && buffer.length >= 24) {
    width = buffer.readUInt32BE(16); height = buffer.readUInt32BE(20)
  } else if ((ext === 'jpg' || ext === 'jpeg') && buffer.length > 4) {
    let i = 2
    while (i < buffer.length - 9) {
      if (buffer[i] !== 0xFF) { i++; continue }
      const marker = buffer[i + 1]
      if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
        height = buffer.readUInt16BE(i + 5); width = buffer.readUInt16BE(i + 7); break
      }
      i += 2 + buffer.readUInt16BE(i + 2)
    }
  }
  const dims = width && height ? `${width} × ${height} px` : 'dimensions unavailable'
  return { text: `Image (${ext.toUpperCase()}, ${dims}, ${buffer.length} bytes). Binary image content is not OCR-extracted here; ask a vision-capable model to interpret it if needed.` }
}

async function analyzeFile(filePath, displayName) {
  const resolved = path.resolve(filePath)
  const buffer = await fs.readFile(resolved)
  const name = displayName || path.basename(resolved)
  const ext = path.extname(name).toLowerCase().replace(/^\./, '')
  const base = { name, format: ext || 'txt', size: buffer.length }
  let result
  if (ext === 'pdf') result = await analyzePdf(buffer)
  else if (ext === 'docx') result = await analyzeDocx(buffer)
  else if (ext === 'xlsx' || ext === 'xlsm') result = await analyzeXlsx(buffer)
  else if (ext === 'pptx') result = await analyzePptx(buffer)
  else if (ext === 'csv' || ext === 'tsv') result = analyzeCsv(buffer)
  else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) result = imageInfo(buffer, ext)
  else result = { text: buffer.toString('utf8').slice(0, 60000) }
  return { ...base, ...result }
}

module.exports = { generateDocument, analyzeFile, markdownToSpec, normalizeSpec, getTheme }
