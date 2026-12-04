import type { Intervention } from '@/types'

/** Devis ou facture d'un chantier, ouvert dans une fenêtre à imprimer. */
export interface WorkshopDoc {
  kind: 'devis' | 'facture'
  number: string
  /** Date d'émission (ISO). */
  date: string
  intervention: Intervention
  totalTtc: number
  /** Déjà versé par le client (acomptes, règlements). */
  paid: number
}

function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}
const eur = (n: number) => n.toFixed(2).replace('.', ',') + ' €'
const day = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '—')
const qtyStr = (n: number) => String(n).replace('.', ',')

/** Ouvre le document ; renvoie `false` si la fenêtre a été bloquée par le navigateur. */
export function printWorkshopDoc(doc: WorkshopDoc): boolean {
  const win = window.open('', '_blank', 'width=800,height=900')
  if (!win) return false

  const i = doc.intervention
  const isQuote = doc.kind === 'devis'
  const title = isQuote ? 'Devis' : 'Facture'
  const totalHt = Math.round((doc.totalTtc / 1.2) * 100) / 100
  const totalTva = Math.round((doc.totalTtc - totalHt) * 100) / 100
  const due = Math.round((doc.totalTtc - doc.paid) * 100) / 100

  const rows = [
    ...i.parts.map((p) => `<tr>
      <td class="ref">${esc(p.ref)}</td>
      <td>${esc(p.name)}</td>
      <td class="num">${p.qty}</td>
      <td class="num">${eur(p.prixUnitaire)}</td>
      <td class="num">${eur(p.qty * p.prixUnitaire)}</td>
    </tr>`),
    ...(i.labor ?? []).map((l) => `<tr>
      <td class="ref">M.O.</td>
      <td>${esc(l.label)}</td>
      <td class="num">${qtyStr(l.qty)}</td>
      <td class="num">${eur(l.prix)}</td>
      <td class="num">${eur(l.qty * l.prix)}</td>
    </tr>`),
  ]

  win.document.write(`<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>${title} ${esc(doc.number)}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:'Segoe UI',system-ui,sans-serif;font-size:13px;color:#1a1a1a;padding:40px;max-width:800px;margin:0 auto}
.header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:28px;padding-bottom:18px;border-bottom:3px solid #e6a817}
.brand{font-size:22px;font-weight:800;color:#1a1a1a}
.brand-sub{font-size:10px;color:#666;margin-top:2px;text-transform:uppercase;letter-spacing:2px}
.doc{text-align:right}
.doc-kind{font-size:11px;text-transform:uppercase;letter-spacing:2px;color:#666}
.doc-num{font-size:18px;font-weight:700}
.doc-date{font-size:12px;color:#666;margin-top:4px}
.parties{display:flex;justify-content:space-between;margin-bottom:22px;gap:40px}
.label{font-size:10px;text-transform:uppercase;letter-spacing:2px;color:#8a6408;font-weight:700;margin-bottom:6px}
.name{font-size:15px;font-weight:700;margin-bottom:4px}
.detail{font-size:12px;color:#555;line-height:1.6}
.box{background:#f8f8f8;border:1px solid #e0e0e0;border-radius:6px;padding:12px;margin-bottom:18px}
.plate{display:inline-block;background:#e6a817;color:#000;font-weight:800;font-family:'Courier New',monospace;padding:2px 10px;border-radius:4px;margin-left:8px}
table{width:100%;border-collapse:collapse;margin-bottom:16px}
thead th{background:#161b22;color:#fff;padding:9px 12px;font-size:11px;text-transform:uppercase;letter-spacing:1px;text-align:left}
tbody td{padding:9px 12px;border-bottom:1px solid #e8e8e8;font-size:12px}
.ref{font-family:'Courier New',monospace;font-weight:700;font-size:11px;white-space:nowrap}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
th.num{text-align:right}
.totals{margin-left:auto;width:300px}
.totals td{padding:5px 12px;font-size:12px;border:none}
.totals .grand td{border-top:2px solid #161b22;font-size:15px;font-weight:800;padding-top:10px}
.totals .due td{font-weight:700}
.empty{padding:18px;text-align:center;color:#999;font-style:italic}
.sign{display:flex;gap:24px;margin-top:26px}
.sign div{flex:1;border:1px solid #ccc;border-radius:6px;height:90px;padding:8px;font-size:11px;color:#666}
.footer{margin-top:30px;padding-top:14px;border-top:1px solid #ddd;text-align:center;font-size:10px;color:#888;line-height:1.6}
@media print{body{padding:20px}button{display:none!important}}
.print-btn{display:block;margin:26px auto 0;background:#e6a817;color:#000;border:none;font-size:13px;font-weight:700;padding:10px 30px;border-radius:6px;cursor:pointer}
</style></head><body>
<div class="header">
  <div>
    <div class="brand">FISSA PIÈCE AUTO</div>
    <div class="brand-sub">Pièces et mécanique automobile</div>
  </div>
  <div class="doc">
    <div class="doc-kind">${title}</div>
    <div class="doc-num">${esc(doc.number)}</div>
    <div class="doc-date">Date : ${day(doc.date)}</div>
  </div>
</div>

<div class="parties">
  <div>
    <div class="label">Client</div>
    <div class="name">${esc(i.clientName)}</div>
    <div class="detail">${[i.clientPhone, i.clientEmail].filter(Boolean).map(esc).join('<br>')}</div>
  </div>
  <div style="text-align:right">
    <div class="label">Intervention</div>
    <div class="detail">
      ${i.dateScheduled ? 'Prévue le : ' + day(i.dateScheduled) + '<br>' : ''}
      ${!isQuote && i.dateDone ? 'Terminée le : ' + day(i.dateDone) : ''}
    </div>
  </div>
</div>

<div class="box">
  <div class="label">Véhicule</div>
  ${esc(i.vehicleMake)} ${esc(i.vehicleModel)} <span class="plate">${esc(i.vehiclePlate)}</span>
</div>

${i.description ? `<div class="box"><div class="label">Travaux</div><div class="detail">${esc(i.description)}</div></div>` : ''}

<table>
  <thead><tr><th>Réf.</th><th>Désignation</th><th class="num">Qté</th><th class="num">Prix unit. TTC</th><th class="num">Total TTC</th></tr></thead>
  <tbody>${rows.length ? rows.join('') : `<tr><td colspan="5" class="empty">Aucune ligne</td></tr>`}</tbody>
</table>

<table class="totals">
  <tr><td>Total HT</td><td class="num">${eur(totalHt)}</td></tr>
  <tr><td>TVA 20 %</td><td class="num">${eur(totalTva)}</td></tr>
  <tr class="grand"><td>Total TTC</td><td class="num">${eur(doc.totalTtc)}</td></tr>
  ${doc.paid > 0 ? `<tr><td>Déjà versé</td><td class="num">${eur(doc.paid)}</td></tr><tr class="due"><td>Reste à payer</td><td class="num">${eur(due)}</td></tr>` : ''}
</table>

${isQuote ? `<div class="sign">
  <div>Date et signature du client, précédées de « Bon pour accord »</div>
  <div>FISSA PIÈCE AUTO</div>
</div>` : ''}

<div class="footer">
  FISSA PIÈCE AUTO — ${title} ${esc(doc.number)} — ${isQuote ? 'établi' : 'émise'} le ${day(doc.date)}<br>
  ${isQuote
    ? 'Devis valable 30 jours. Les pièces sont réservées à l’acceptation du devis ; une pièce à commander peut allonger le délai.'
    : 'TVA au taux normal de 20 % incluse. Paiement à réception — pénalités de retard : 3 × le taux d’intérêt légal ; indemnité forfaitaire de recouvrement : 40 € (art. L441-10 C. com.).<br>Pièces d’occasion : garantie légale de conformité de 12 mois (art. L217-3 s. C. conso.).'}
</div>

<button class="print-btn" onclick="window.print()">Imprimer / PDF</button>
</body></html>`)
  win.document.close()
  return true
}
