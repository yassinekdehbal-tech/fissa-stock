import { supabase } from '@/lib/supabase'
import type { Supplier, SupplierReturn } from '@/types'
import { SUPPLIER_RETURN_REASON_LABELS, SUPPLIER_RETURN_STATUS_LABELS } from '@/types'
import { acceptedQty, expectedCredit } from '@/stores/supplierReturns'

/** Texte libre → HTML sûr (le bon s'écrit dans une fenêtre d'impression). */
function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}
const money = (n: number | null) => (n === null ? '—' : n.toFixed(2) + ' €')
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '—')

interface OrgHeader { name: string; legal_name: string; address: string; siret: string; phone: string; email: string }

async function fetchOrg(): Promise<OrgHeader | null> {
  // `organizations` n'est pas dans les types générés : lecture non typée (RLS : sa propre organisation).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase as any).from('organizations').select('name, legal_name, address, siret, phone, email').limit(1).maybeSingle()
  return (data as OrgHeader | null) ?? null
}

/**
 * Bon de retour imprimable : il accompagne les pièces chez le fournisseur,
 * qui le tamponne ou le signe à la réception. Sans prix si `withPrices` est
 * faux (exemplaire remis au comptoir du fournisseur).
 * Renvoie faux si la fenêtre d'impression est bloquée par le navigateur.
 */
export async function printSupplierReturn(ret: SupplierReturn, supplier: Supplier | undefined, withPrices: boolean): Promise<boolean> {
  // Fenêtre ouverte tout de suite (dans le geste de l'utilisateur), remplie ensuite.
  const win = window.open('', '_blank', 'width=820,height=920')
  if (!win) return false
  const org = await fetchOrg()
  const credit = expectedCredit(ret)
  const totalQty = ret.lines.reduce((a, l) => a + l.qty, 0)

  const rows = ret.lines.map((l) => `
    <tr>
      <td class="mono b">${esc(l.ref)}</td>
      <td class="mono">${esc(l.supplierRef || '—')}</td>
      <td>${esc(l.name)}<div class="sub">${esc(SUPPLIER_RETURN_REASON_LABELS[l.reason] || l.reason)}${l.reasonNote ? ' · ' + esc(l.reasonNote) : ''}</div></td>
      <td class="mono">${esc(l.purchaseDoc || '—')}</td>
      <td class="c b">${l.qty}</td>
      ${withPrices ? `<td class="r mono">${money(l.unitCost)}</td><td class="r mono">${l.unitCost === null ? '—' : money(l.unitCost * l.qty)}</td>` : ''}
    </tr>`).join('')

  win.document.write(`<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Bon de retour ${esc(ret.number)}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:'Segoe UI',system-ui,sans-serif;font-size:13px;color:#1a1a1a;padding:36px;max-width:820px;margin:0 auto}
.header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;padding-bottom:16px;border-bottom:3px solid #f2b705}
.brand{font-size:20px;font-weight:800}
.small{font-size:11px;color:#555;line-height:1.55;margin-top:4px}
.doc{text-align:right}
.doc-title{font-size:11px;text-transform:uppercase;letter-spacing:2px;color:#666}
.doc-num{font-size:20px;font-weight:800;font-family:'Courier New',monospace}
.parties{display:flex;gap:24px;margin-bottom:20px}
.party{flex:1;border:1px solid #e0e0e0;border-radius:6px;padding:12px}
.party-title{font-size:10px;text-transform:uppercase;letter-spacing:2px;color:#888;font-weight:700;margin-bottom:6px}
.party-name{font-size:15px;font-weight:700}
table{width:100%;border-collapse:collapse;margin-bottom:16px}
thead th{background:#0f1623;color:#fff;padding:8px 10px;font-size:10px;text-transform:uppercase;letter-spacing:1px;text-align:left}
tbody td{padding:8px 10px;border-bottom:1px solid #e8e8e8;font-size:12px;vertical-align:top}
.mono{font-family:'Courier New',monospace}.b{font-weight:700}.c{text-align:center}.r{text-align:right}
.sub{font-size:10.5px;color:#666;margin-top:2px}
.totals{display:flex;justify-content:flex-end;gap:28px;font-size:13px;margin-bottom:22px}
.totals strong{font-size:15px}
.notes{background:#f8f8f8;border:1px solid #e0e0e0;border-radius:6px;padding:10px 12px;margin-bottom:22px;font-size:12px;color:#444}
.sign{display:flex;gap:24px;margin-top:8px}
.sign-box{flex:1;border:1px dashed #999;border-radius:6px;padding:10px 12px;min-height:120px}
.sign-title{font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:#666;font-weight:700;margin-bottom:6px}
.line{margin-top:10px;font-size:11px;color:#555}
.footer{margin-top:28px;padding-top:12px;border-top:1px solid #ddd;text-align:center;font-size:10px;color:#999}
.print-btn{display:block;margin:24px auto 0;background:#f2b705;color:#000;border:none;font-size:13px;font-weight:700;padding:10px 30px;border-radius:6px;cursor:pointer}
@media print{body{padding:18px}button{display:none!important}}
</style></head><body>
<div class="header">
  <div>
    <div class="brand">${esc(org?.name || 'FISSA PIÈCE AUTO')}</div>
    <div class="small">${[org?.legal_name && org.legal_name !== org.name ? esc(org.legal_name) : '', esc(org?.address), org?.phone ? 'Tél. ' + esc(org.phone) : '', org?.siret ? 'SIRET ' + esc(org.siret) : ''].filter(Boolean).join('<br>')}</div>
  </div>
  <div class="doc">
    <div class="doc-title">Bon de retour fournisseur</div>
    <div class="doc-num">${esc(ret.number)}</div>
    <div class="small">Établi le ${day(ret.createdAt)}${ret.handedAt ? '<br>Remis le ' + day(ret.handedAt) : ''}</div>
  </div>
</div>

<div class="parties">
  <div class="party">
    <div class="party-title">Fournisseur</div>
    <div class="party-name">${esc(supplier?.name || '—')}</div>
    <div class="small">${supplier?.phone ? 'Tél. ' + esc(supplier.phone) : ''}</div>
  </div>
  <div class="party">
    <div class="party-title">Références du retour</div>
    <div class="small" style="margin-top:0">N° d'accord de retour : <strong>${esc(ret.rmaNumber || '……………………')}</strong><br>
    État : ${esc(SUPPLIER_RETURN_STATUS_LABELS[ret.status])}<br>
    ${ret.lines.length} référence${ret.lines.length > 1 ? 's' : ''} · ${totalQty} pièce${totalQty > 1 ? 's' : ''}</div>
  </div>
</div>

<table>
  <thead><tr>
    <th>Réf. interne</th><th>Réf. fournisseur</th><th>Désignation / motif</th><th>BL ou facture</th><th class="c">Qté</th>
    ${withPrices ? '<th class="r">PU HT</th><th class="r">Total HT</th>' : ''}
  </tr></thead>
  <tbody>${rows || `<tr><td colspan="${withPrices ? 7 : 5}" class="c">Aucune pièce</td></tr>`}</tbody>
</table>

${withPrices ? `<div class="totals"><span>Avoir attendu HT : <strong>${money(credit.amount)}</strong>${credit.unknown ? ` <span class="sub">(${credit.unknown} ligne${credit.unknown > 1 ? 's' : ''} sans prix d'achat)</span>` : ''}</span></div>` : ''}
${ret.notes ? `<div class="notes">${esc(ret.notes)}</div>` : ''}

<div class="sign">
  <div class="sign-box">
    <div class="sign-title">Remis par (livreur)</div>
    <div class="line">Nom : ……………………………………</div>
    <div class="line">Date : ……… / ……… / ………………</div>
    <div class="line">Signature :</div>
  </div>
  <div class="sign-box">
    <div class="sign-title">Reçu par le fournisseur</div>
    <div class="line">Nom : ${esc(ret.receiverName) || '……………………………………'}</div>
    <div class="line">Date : ……… / ……… / ………………</div>
    <div class="line">Tampon et signature :</div>
  </div>
</div>

<div class="footer">Les pièces ci-dessus sont retournées pour avoir ou remboursement. Merci de rappeler le n° ${esc(ret.number)} sur l'avoir.</div>
<button class="print-btn" onclick="window.print()">Imprimer</button>
</body></html>`)
  win.document.close()
  return true
}

/**
 * Export Excel des retours (une ligne par pièce) : l'état à rapprocher du
 * relevé ou des factures du fournisseur. `supplierName(id)` donne le nom.
 */
export async function exportSupplierReturns(list: SupplierReturn[], supplierName: (id: string) => string, filename: string) {
  const XLSX = await import('xlsx')
  const CREDIT: Record<string, string> = { avoir: 'Avoir', remboursement: 'Remboursement', aucun: 'Clos sans avoir' }
  const rows: Record<string, string | number>[] = []
  for (const r of list) {
    const exp = expectedCredit(r)
    for (const l of r.lines) {
      const ok = acceptedQty(l)
      rows.push({
        'Bon de retour': r.number,
        Fournisseur: supplierName(r.supplierId),
        État: SUPPLIER_RETURN_STATUS_LABELS[r.status],
        'Créé le': day(r.createdAt),
        'Remis le': day(r.handedAt),
        'Reçu par': r.receiverName,
        "N° d'accord": r.rmaNumber,
        'Réf. interne': l.ref,
        'Réf. fournisseur': l.supplierRef,
        Désignation: l.name,
        Motif: SUPPLIER_RETURN_REASON_LABELS[l.reason] || l.reason,
        'BL / facture achat': l.purchaseDoc,
        'Qté retournée': l.qty,
        'Qté refusée': l.qtyRefused,
        'Qté acceptée': ok,
        'PU achat HT': l.unitCost ?? '',
        'Avoir attendu HT (ligne)': l.unitCost === null ? '' : Math.round(ok * l.unitCost * 100) / 100,
        'Avoir attendu HT (bon)': exp.amount,
        'Type de solde': r.creditKind ? CREDIT[r.creditKind] : '',
        "N° d'avoir": r.creditNumber,
        "Date de l'avoir": r.creditDate ? day(r.creditDate) : '',
        'Montant reçu (bon)': r.creditAmount ?? '',
        'Facture où il est déduit': r.deductedInvoice,
      })
    }
  }
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Retours fournisseur')
  XLSX.writeFile(wb, filename)
}
