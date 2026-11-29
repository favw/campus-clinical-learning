import type { CompletedInterview, Tier } from './hooks/useProgress'

// PDF certificate: bright, playful campus-poster style. jsPDF and the QR library load only on download.
// Every certificate gets a random unique ID; the QR code carries it with the achievement details.

type RGB = [number, number, number]
const SKY: RGB = [43, 166, 242]
const SKY_LIGHT: RGB = [92, 190, 248]
const INK: RGB = [15, 30, 60]
const MUTED: RGB = [90, 102, 125]
const WHITE: RGB = [255, 255, 255]
const LIME: RGB = [163, 217, 38]
const ORANGE: RGB = [255, 140, 40]
const MAGENTA: RGB = [236, 64, 160]
const YELLOW: RGB = [255, 214, 52]
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB

/** Random, unique certificate id like CT-7Q2M-K9XD */
function certificateId() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const s = [...bytes].map((b) => abc[b % abc.length]).join('')
  return `CT-${s.slice(0, 4)}-${s.slice(4)}`
}

export async function downloadCertificate(name: string, list: CompletedInterview[], tier: Tier) {
  const [{ jsPDF }, QRCode] = await Promise.all([import('jspdf'), import('qrcode')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const W = 297
  const H = 210
  const id = certificateId()
  const issued = new Date()
  const student = name || 'Student'

  // ---------- background: sky blue with soft wave lines ----------
  doc.setFillColor(...SKY).rect(0, 0, W, H, 'F')
  doc.setDrawColor(...SKY_LIGHT).setLineWidth(0.6)
  for (let row = 0; row < 14; row++) {
    const y0 = 8 + row * 15
    for (let x = -10; x < W; x += 24) {
      doc.lines([[6, -2.5, 12, 2.5, 18, 0]], x + (row % 2) * 12, y0) // little wave
    }
  }

  // ---------- playful shapes (sticky notes, dots), top right ----------
  const note = (x: number, y: number, s: number, deg: number, c: RGB) => {
    const a = (deg * Math.PI) / 180
    const pts = [[0, 0], [s, 0], [s, s], [0, s]].map(([px, py]) => [x + px * Math.cos(a) - py * Math.sin(a), y + px * Math.sin(a) + py * Math.cos(a)])
    doc.setFillColor(...c)
    const deltas = pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]])
    doc.lines(deltas, pts[0][0], pts[0][1], [1, 1], 'F', true) // one filled shape, no seam
  }
  note(238, 14, 16, 14, YELLOW)
  note(268, 40, 10, -18, MAGENTA)
  note(214, 44, 8, 30, LIME)
  doc.setFillColor(...ORANGE).circle(276, 22, 5, 'F')
  doc.setFillColor(...LIME).circle(252, 62, 3, 'F')

  // ---------- badge seal ----------
  const bx = 246
  const by = 92
  doc.setFillColor(...WHITE).circle(bx, by, 25, 'F')
  doc.setFillColor(...hex(tier.color)).circle(bx, by, 21, 'F')
  doc.setDrawColor(...WHITE).setLineWidth(0.8).circle(bx, by, 17.5, 'S')
  doc.setFont('helvetica', 'bold').setTextColor(...WHITE)
  doc.setFontSize(15).text(tier.name.toUpperCase(), bx, by - 1, { align: 'center' })
  doc.setFontSize(9).text(`+${tier.points} POINTS`, bx, by + 6, { align: 'center' })
  note(bx + 13, by + 16, 7, 20, YELLOW)

  // ---------- headline ----------
  doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...WHITE)
  doc.text('PatientSim', 18, 22)
  doc.setFont('helvetica', 'normal').setFontSize(8.5).text('VIRTUAL PATIENT INTERVIEW PRACTICE', 18, 27)

  doc.setFont('helvetica', 'bold').setFontSize(46).setTextColor(...WHITE)
  doc.text('CERTIFICATE', 16, 56)
  doc.text('OF ACHIEVEMENT', 16, 74)

  doc.setFont('helvetica', 'normal').setFontSize(12).text('This certifies that', 18, 89)
  doc.setFont('helvetica', 'bold').setFontSize(28).text(student, 18, 102)
  doc.setFillColor(...LIME).rect(18, 105, Math.min(150, doc.getTextWidth(student)), 2.2, 'F') // marker underline
  doc.setFont('helvetica', 'normal').setFontSize(11.5)
  doc.text(`completed ${list.length} history-taking interviews with virtual patients, each with a`, 18, 116)
  doc.text(`written clinical reasoning, and earned +${tier.points} exam bonus points (${tier.name} level).`, 18, 122)

  // ---------- white card: interviews + QR ----------
  const cx = 14
  const cy = 132
  const cw = W - 28
  const ch = 66
  doc.setFillColor(...WHITE).roundedRect(cx, cy, cw, ch, 5, 5, 'F')

  doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(...INK).text('Interviews', cx + 8, cy + 10)
  const cols = [cx + 8, cx + 18, cx + 48, cx + 108, cx + 150]
  let y = cy + 18
  doc.setFontSize(8).setTextColor(...MUTED)
  ;['#', 'Date', 'Patient', 'Questions', 'Facts uncovered'].forEach((h, i) => doc.text(h, cols[i], y))
  doc.setDrawColor(225, 230, 240).setLineWidth(0.3).line(cx + 8, y + 2, cx + 190, y + 2)
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...INK)
  const rows = list.slice(list.length > 6 ? -5 : -6) // the latest interviews; leave a line for the rest
  rows.forEach((c, i) => {
    y += 6
    const n = list.length - rows.length + i + 1
    ;[String(n), new Date(c.date).toLocaleDateString(), c.patient_name, String(c.questions), String(c.facts_uncovered)].forEach((v, j) => doc.text(v, cols[j], y))
  })
  if (list.length > rows.length) doc.setTextColor(...MUTED).text(`+ ${list.length - rows.length} earlier interviews`, cols[2], y + 6)

  // QR code with the unique id and the achievement
  const payload = [
    'PatientSim certificate',
    `ID: ${id}`,
    `Name: ${student}`,
    `Level: ${tier.name} (+${tier.points} exam bonus points)`,
    `Interviews: ${list.length}`,
    `Issued: ${issued.toISOString().slice(0, 10)}`,
  ].join('\n')
  const qr = await QRCode.toDataURL(payload, { margin: 0, width: 400, errorCorrectionLevel: 'M', color: { dark: '#0F1E3C', light: '#FFFFFF' } })
  const q = 44
  const qx = cx + cw - q - 12
  const qy = cy + 6
  doc.addImage(qr, 'PNG', qx, qy, q, q)
  doc.setFont('helvetica', 'bold').setFontSize(9).setTextColor(...INK).text(id, qx + q / 2, qy + q + 6, { align: 'center' })
  doc.setFont('helvetica', 'normal').setFontSize(7).setTextColor(...MUTED).text('Scan to verify this certificate', qx + q / 2, qy + q + 10, { align: 'center' })

  doc.setFontSize(7.5).text(`Issued ${issued.toLocaleDateString()}  ·  Exam bonus subject to confirmation by the course lecturer`, cx + 8, cy + ch - 6)

  doc.save(`PatientSim-certificate-${student.replace(/\s+/g, '-')}.pdf`)
}
