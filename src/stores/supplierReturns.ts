import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { supabase } from '@/lib/supabase'
import type { SupplierReturnRow, SupplierReturnLineRow } from '@/lib/supabase'
import type {
  SupplierReturn, SupplierReturnLine, SupplierReturnReason, SupplierReturnStatus, SupplierCreditKind,
} from '@/types'
import { useStockStore } from '@/stores/stock'
import { usePublicationsStore } from '@/stores/publications'
import { useAuthStore } from '@/stores/auth'

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

function rowToLine(r: SupplierReturnLineRow): SupplierReturnLine {
  return {
    id: r.id,
    returnId: r.return_id,
    pieceId: r.piece_id,
    fromStock: r.from_stock,
    ref: r.ref,
    supplierRef: r.supplier_ref ?? '',
    ean: r.ean ?? '',
    name: r.name ?? '',
    qty: r.qty,
    qtyScanned: r.qty_scanned,
    qtyRefused: r.qty_refused,
    refusedOutcome: (r.refused_outcome as SupplierReturnLine['refusedOutcome']) ?? null,
    refusedNote: r.refused_note ?? '',
    unitCost: num(r.unit_cost),
    purchaseDoc: r.purchase_doc ?? '',
    reason: r.reason as SupplierReturnReason,
    reasonNote: r.reason_note ?? '',
    scannedAt: r.scanned_at,
  }
}

function rowToReturn(r: SupplierReturnRow, lines: SupplierReturnLineRow[]): SupplierReturn {
  return {
    id: r.id,
    number: r.number,
    supplierId: r.supplier_id,
    status: r.status as SupplierReturnStatus,
    notes: r.notes ?? '',
    rmaNumber: r.rma_number ?? '',
    createdBy: r.created_by,
    createdAt: r.created_at,
    handedBy: r.handed_by,
    handedAt: r.handed_at,
    receiverName: r.receiver_name ?? '',
    proofPath: r.proof_path ?? '',
    creditKind: (r.credit_kind as SupplierCreditKind | null) ?? null,
    creditNumber: r.credit_number ?? '',
    creditAmount: num(r.credit_amount),
    creditDate: r.credit_date,
    deductedInvoice: r.deducted_invoice ?? '',
    settledAt: r.settled_at,
    lines: lines.map(rowToLine).sort((a, b) => a.ref.localeCompare(b.ref)),
  }
}

/** Quantité réellement acceptée par le fournisseur sur une ligne. */
export function acceptedQty(l: SupplierReturnLine): number {
  return Math.max(0, l.qty - l.qtyRefused)
}

/**
 * Avoir attendu d'un bon : quantités non refusées × prix d'achat HT.
 * `unknown` compte les lignes sans prix d'achat (montant à compléter).
 */
export function expectedCredit(r: SupplierReturn): { amount: number; unknown: number } {
  let amount = 0
  let unknown = 0
  for (const l of r.lines) {
    const q = acceptedQty(l)
    if (!q) continue
    if (l.unitCost === null) unknown++
    else amount += q * l.unitCost
  }
  return { amount: Math.round(amount * 100) / 100, unknown }
}

/** Message d'erreur d'une RPC, remis en français lisible. */
function translate(e: { message?: string }): Error {
  const m = e?.message || 'Erreur inconnue'
  const map: [RegExp, string | ((m: string) => string)][] = [
    [/not authorized/i, "Action non autorisée pour ce compte"],
    [/fournisseur a preciser/i, 'Choisissez le fournisseur du retour'],
    [/stock insuffisant/i, (s) => s.replace(/^.*stock insuffisant/i, 'Stock insuffisant').replace('demande', 'demandé')],
    [/n'est plus en preparation/i, "Ce bon de retour n'est plus en préparation"],
    [/ne figure pas sur ce bon/i, (s) => s.replace(/^.*la reference/i, 'La référence')],
    [/est deja validee/i, (s) => s.replace(/^.*la reference/i, 'La référence').replace('deja validee', 'déjà validée')],
    [/ne sont pas encore validees/i, (s) => s.replace(/^.*?(\d+) piece\(s\).*$/i, '$1 pièce(s) du bon ne sont pas encore validées')],
    [/ce bon de retour est vide/i, 'Ce bon de retour est vide'],
    [/quantite refusee invalide/i, 'Quantité refusée invalide'],
    [/autre nature/i, 'Cette ligne a déjà un refus d’une autre nature'],
    [/apres la remise/i, 'Le refus se saisit après la remise au fournisseur'],
    [/pas en attente d'avoir/i, "Ce bon n'est pas en attente d'avoir"],
    [/montant invalide/i, 'Montant invalide'],
    [/reference vide/i, 'Saisissez ou scannez une référence'],
    [/reference requise/i, 'La référence est requise'],
    [/quantite invalide/i, 'Quantité invalide'],
    [/est clos/i, 'Ce bon de retour est clos'],
  ]
  for (const [re, out] of map) if (re.test(m)) return new Error(typeof out === 'string' ? out : out(m))
  return new Error(m)
}

export interface AddToReturn {
  /** Pièce du stock ; sinon `ref` (+ `name`) pour une pièce jamais référencée. */
  pieceId?: string
  ref?: string
  name?: string
  qty: number
  reason: SupplierReturnReason
  reasonNote?: string
  unitCost?: number | null
  purchaseDoc?: string
  /** Bon en préparation visé ; sinon celui du fournisseur, ou un nouveau. */
  returnId?: string
  supplierId?: string
}

export interface ScanResult { lineId: string; ref: string; name: string; qty: number; qtyScanned: number; linesLeft: number }

/**
 * Retours fournisseur (tables `supplier_returns` / `supplier_return_lines`).
 * Toutes les écritures passent par des RPC atomiques : la base sort la pièce
 * du stock dès la mise en retour, vérifie le scan du livreur, réintègre une
 * pièce refusée et pointe l'avoir.
 */
export const useSupplierReturnsStore = defineStore('supplierReturns', () => {
  const returns = ref<SupplierReturn[]>([])
  const loading = ref(true)
  let channel: ReturnType<typeof supabase.channel> | null = null

  const preparing = computed(() => returns.value.filter((r) => r.status === 'preparation'))
  const awaitingCredit = computed(() => returns.value.filter((r) => r.status === 'remis'))
  const settled = computed(() => returns.value.filter((r) => r.status === 'solde'))

  /** Argent dû par les fournisseurs : avoirs attendus des bons remis. */
  const pendingAmount = computed(() => awaitingCredit.value.reduce((a, r) => a + expectedCredit(r).amount, 0))
  /** Valeur des pièces encore au magasin, en attente de départ. */
  const preparingAmount = computed(() => preparing.value.reduce((a, r) => a + expectedCredit(r).amount, 0))

  function byId(id: string): SupplierReturn | undefined {
    return returns.value.find((r) => r.id === id)
  }

  /** Quantité d'une pièce partie ou en partance chez le fournisseur (hors refus). */
  function pendingQtyFor(pieceId: string): number {
    let n = 0
    for (const r of returns.value) {
      if (r.status !== 'preparation' && r.status !== 'remis') continue
      for (const l of r.lines) if (l.pieceId === pieceId) n += acceptedQty(l)
    }
    return n
  }

  /** Bon en préparation d'un fournisseur (un seul à la fois en pratique). */
  function openFor(supplierId: string): SupplierReturn | undefined {
    return preparing.value.find((r) => r.supplierId === supplierId)
  }

  async function fetchAll() {
    const [{ data: rs, error }, { data: ls }] = await Promise.all([
      supabase.from('supplier_returns').select('*').order('created_at', { ascending: false }),
      supabase.from('supplier_return_lines').select('*').order('created_at'),
    ])
    if (!error && rs) {
      const byReturn: Record<string, SupplierReturnLineRow[]> = {}
      for (const l of (ls as SupplierReturnLineRow[]) ?? []) (byReturn[l.return_id] ||= []).push(l)
      returns.value = (rs as SupplierReturnRow[]).map((r) => rowToReturn(r, byReturn[r.id] ?? []))
    }
    loading.value = false
  }

  function listen() {
    void fetchAll()
    channel?.unsubscribe()
    channel = supabase
      .channel('supplier-returns-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'supplier_returns' }, () => void fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'supplier_return_lines' }, () => void fetchAll())
      .subscribe()
  }

  /**
   * Une pièce dont le stock tombe à zéro ne doit plus être en vente en ligne :
   * retrait des canaux où elle est publiée (anti-survente). Sans effet si la
   * pièce n'est publiée nulle part. Renvoie les canaux en échec.
   */
  async function delistIfOut(pieceId: string, qtyLeft: number | null): Promise<string[]> {
    if (qtyLeft === null || qtyLeft > 0) return []
    const pub = usePublicationsStore()
    const failed: string[] = []
    for (const c of pub.liveChannels(pieceId)) {
      try {
        const r = await pub.delist(pieceId, c.id)
        if (!r.ok) failed.push(c.label)
      } catch {
        failed.push(c.label)
      }
    }
    return failed
  }

  /**
   * Met une pièce en retour fournisseur : elle sort du stock vendable tout de
   * suite. Renvoie le bon concerné et les canaux de vente dont le retrait de
   * l'annonce a échoué (à retirer à la main).
   */
  async function add(input: AddToReturn): Promise<{ returnId: string; number: string; lineId: string; delistFailed: string[] }> {
    const { data, error } = await supabase.rpc('supplier_return_add', {
      p_supplier: input.supplierId ?? null,
      p_return: input.returnId ?? null,
      p_piece: input.pieceId ?? null,
      p_qty: input.qty,
      p_reason: input.reason,
      p_reason_note: input.reasonNote ?? '',
      p_unit_cost: input.unitCost ?? null,
      p_purchase_doc: input.purchaseDoc ?? null,
      p_ref: input.ref ?? null,
      p_name: input.name ?? null,
    })
    if (error) throw translate(error)
    const r = data as { return_id: string; number: string; line_id: string; piece_qty: number | null }
    await Promise.all([fetchAll(), useStockStore().fetchAll()])
    const delistFailed = input.pieceId ? await delistIfOut(input.pieceId, r.piece_qty) : []
    return { returnId: r.return_id, number: r.number, lineId: r.line_id, delistFailed }
  }

  async function removeLine(lineId: string) {
    const { error } = await supabase.rpc('supplier_return_remove_line', { p_line: lineId })
    if (error) throw translate(error)
    await Promise.all([fetchAll(), useStockStore().fetchAll()])
  }

  async function cancel(returnId: string) {
    const { error } = await supabase.rpc('supplier_return_cancel', { p_return: returnId })
    if (error) throw translate(error)
    await Promise.all([fetchAll(), useStockStore().fetchAll()])
  }

  /** Validation d'une pièce du bon par le livreur (référence scannée ou tapée). */
  async function scan(returnId: string, code: string, qty = 1): Promise<ScanResult> {
    const { data, error } = await supabase.rpc('supplier_return_scan', { p_return: returnId, p_code: code, p_qty: qty })
    if (error) throw translate(error)
    await fetchAll()
    const r = data as { line_id: string; ref: string; name: string; qty: number; qty_scanned: number; lines_left: number }
    return { lineId: r.line_id, ref: r.ref, name: r.name, qty: r.qty, qtyScanned: r.qty_scanned, linesLeft: r.lines_left }
  }

  async function handover(returnId: string, info: { receiverName?: string; rma?: string; proofPath?: string } = {}) {
    const { error } = await supabase.rpc('supplier_return_handover', {
      p_return: returnId,
      p_receiver_name: info.receiverName ?? '',
      p_rma: info.rma ?? '',
      p_proof_path: info.proofPath ?? '',
    })
    if (error) throw translate(error)
    await fetchAll()
  }

  /** Complète le bon ; un champ absent reste inchangé. */
  async function update(returnId: string, patch: { notes?: string; rma?: string; receiverName?: string; proofPath?: string }) {
    const { error } = await supabase.rpc('supplier_return_update', {
      p_return: returnId,
      p_notes: patch.notes ?? null,
      p_rma: patch.rma ?? null,
      p_receiver_name: patch.receiverName ?? null,
      p_proof_path: patch.proofPath ?? null,
    })
    if (error) throw translate(error)
    await fetchAll()
  }

  async function refuseLine(lineId: string, qty: number, outcome: 'restock' | 'perte', note = '') {
    const { error } = await supabase.rpc('supplier_return_refuse_line', { p_line: lineId, p_qty: qty, p_outcome: outcome, p_note: note })
    if (error) throw translate(error)
    await Promise.all([fetchAll(), useStockStore().fetchAll()])
  }

  async function settle(returnId: string, s: { kind: SupplierCreditKind; amount: number | null; number?: string; date?: string; invoice?: string; payment?: string | null }) {
    const { error } = await supabase.rpc('supplier_return_settle', {
      p_return: returnId,
      p_kind: s.kind,
      p_amount: s.amount,
      p_number: s.number ?? '',
      p_date: s.date || new Date().toISOString().slice(0, 10),
      p_invoice: s.invoice ?? '',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      p_payment: (s.payment || null) as any,
    })
    if (error) throw translate(error)
    await fetchAll()
  }

  async function reopen(returnId: string) {
    const { error } = await supabase.rpc('supplier_return_reopen', { p_return: returnId })
    if (error) throw translate(error)
    await fetchAll()
  }

  /**
   * Envoie la photo du bon tamponné dans le bucket privé `documents`
   * (dossier de l'organisation, imposé par les policies) et renvoie son chemin.
   */
  async function uploadProof(returnId: string, blob: Blob): Promise<string> {
    const orgId = useAuthStore().profile?.org_id
    if (!orgId) throw new Error('Profil non chargé, réessayez')
    const path = `${orgId}/retours-fournisseur/${returnId}-${Date.now()}.jpg`
    const { error } = await supabase.storage.from('documents').upload(path, blob, { contentType: 'image/jpeg' })
    if (error) throw new Error(error.message)
    return path
  }

  /** Lien temporaire (10 minutes) vers une pièce justificative. */
  async function proofUrl(path: string): Promise<string> {
    const { data, error } = await supabase.storage.from('documents').createSignedUrl(path, 600)
    if (error || !data) throw new Error(error?.message || 'Lien indisponible')
    return data.signedUrl
  }

  function dispose() {
    channel?.unsubscribe()
    channel = null
  }

  return {
    returns, loading, preparing, awaitingCredit, settled, pendingAmount, preparingAmount,
    byId, pendingQtyFor, openFor, fetchAll, listen,
    add, removeLine, cancel, scan, handover, update, refuseLine, settle, reopen,
    uploadProof, proofUrl, dispose,
  }
})
