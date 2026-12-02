import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { supabase } from '@/lib/supabase'
import type { CustomerReturnRow, CustomerReturnLineRow } from '@/lib/supabase'
import type {
  CustomerReturn, CustomerReturnLine, CustomerReturnKind, CustomerReturnReason, CustomerReturnOutcome,
  ReturnableSale, ReturnableItem,
} from '@/types'
import { useStockStore } from '@/stores/stock'
import { useCashStore } from '@/stores/cash'
import { useSupplierReturnsStore } from '@/stores/supplierReturns'

const round2 = (n: number) => Math.round(n * 100) / 100

function rowToLine(r: CustomerReturnLineRow): CustomerReturnLine {
  return {
    id: r.id,
    returnId: r.return_id,
    saleItemId: r.sale_item_id,
    pieceId: r.piece_id,
    ref: r.ref,
    name: r.name,
    qty: r.qty,
    unitPrice: Number(r.unit_price),
    reason: r.reason as CustomerReturnReason,
    reasonNote: r.reason_note ?? '',
    outcome: r.outcome as CustomerReturnOutcome,
    resolvedOutcome: (r.resolved_outcome as CustomerReturnLine['resolvedOutcome']) ?? null,
    resolvedAt: r.resolved_at,
    supplierReturnId: r.supplier_return_id,
  }
}

function rowToReturn(r: CustomerReturnRow, lines: CustomerReturnLineRow[]): CustomerReturn {
  return {
    id: r.id,
    number: r.number,
    saleId: r.sale_id,
    saleNumber: r.sale_number ?? '',
    kind: r.kind as CustomerReturnKind,
    status: r.status as CustomerReturn['status'],
    client: r.client ?? '',
    notes: r.notes ?? '',
    refundMax: Number(r.refund_max),
    refundAmount: Number(r.refund_amount),
    refundPayment: r.refund_payment,
    overrideBy: r.override_by,
    overrideReason: r.override_reason ?? '',
    createdBy: r.created_by,
    createdAt: r.created_at,
    cancelledAt: r.cancelled_at,
    cancelReason: r.cancel_reason ?? '',
    lines: lines.map(rowToLine).sort((a, b) => a.ref.localeCompare(b.ref)),
  }
}

/** Ce que la pièce est réellement devenue : la décision du contrôle si elle a eu lieu. */
export function effectiveOutcome(l: CustomerReturnLine): CustomerReturnOutcome {
  return l.outcome === 'controle' && l.resolvedOutcome ? l.resolvedOutcome : l.outcome
}

/** Message d'erreur d'une RPC, remis en français lisible. */
function translate(e: { message?: string }): Error {
  const m = e?.message || 'Erreur inconnue'
  const map: [RegExp, string | ((m: string) => string)][] = [
    [/not authorized/i, 'Action non autorisée pour ce compte'],
    [/aucune piece a reprendre/i, 'Cochez au moins une pièce à reprendre'],
    [/ticket introuvable/i, 'Ticket introuvable'],
    [/ligne absente de ce ticket/i, 'Cette pièce ne figure pas sur ce ticket'],
    [/quantite trop elevee pour/i, (s) => s.replace(/^.*quantite trop elevee pour (\S+) \(vendu (\d+), deja revenu (\d+)\).*$/i, 'Quantité trop élevée pour $1 : $2 vendue(s), $3 déjà revenue(s)')],
    [/quantite invalide/i, 'Quantité invalide'],
    [/renvoi au fournisseur : a decider/i, 'Le renvoi au fournisseur se décide par un magasinier ou un responsable : choisissez « Mise de côté pour contrôle »'],
    [/retour bloque pour la categorie/i, (s) => s.replace(/^.*retour bloque pour la categorie (.+?) : .*$/i, 'Retour commercial bloqué pour la catégorie « $1 » : un responsable doit déroger')],
    [/motif de la derogation requis/i, 'Indiquez le motif de la dérogation'],
    [/remboursement invalide/i, (s) => s.replace(/^.*remboursement invalide \(maximum ([\d.]+)\).*$/i, 'Remboursement invalide : maximum $1 €')],
    [/mode de remboursement requis/i, 'Choisissez le mode de remboursement'],
    [/supprimee du stock/i, (s) => s.replace(/^.*piece (\S+) supprimee du stock.*$/i, 'La pièce $1 a été supprimée du stock : choisissez « Rebut »')],
    [/fournisseur a preciser/i, 'Choisissez le fournisseur du renvoi'],
    [/pas en attente de controle/i, "Cette pièce n'est plus en attente de contrôle"],
    [/motif de l'annulation requis/i, "Indiquez le motif de l'annulation"],
    [/ce retour est (deja )?annule/i, 'Ce retour est déjà annulé'],
    [/est sur un bon de retour fournisseur/i, (s) => s.replace(/^.*annulation impossible : (\S+) est sur.*$/i, 'Annulation impossible : $1 est sur un bon de retour fournisseur')],
    [/a deja ete revendue ou sortie du stock/i, (s) => s.replace(/^.*annulation impossible : (\S+) a deja.*$/i, 'Annulation impossible : $1 a déjà été revendue ou sortie du stock')],
  ]
  for (const [re, out] of map) if (re.test(m)) return new Error(typeof out === 'string' ? out : out(m))
  return new Error(m)
}

export interface CustomerReturnLineInput {
  saleItemId: string
  qty: number
  reason: CustomerReturnReason
  reasonNote?: string
  outcome: CustomerReturnOutcome
  /** Fournisseur du renvoi, quand la pièce repart tout de suite. */
  supplierId?: string
}

export interface CustomerReturnInput {
  saleId: string
  kind: CustomerReturnKind
  lines: CustomerReturnLineInput[]
  /** Montant rendu ; absent = valeur des pièces reprises. 0 = rien à rendre. */
  refund?: number | null
  payment?: string | null
  notes?: string
  overrideReason?: string
}

interface SaleRow {
  id: string
  number: string | null
  created_at: string
  client: string | null
  payment: string | null
  discount: number | null
  total: number
  sale_items: { id: string; piece_id: string | null; ref: string | null; name: string | null; qty: number; prix_unitaire: number }[]
}
const SALE_COLUMNS = 'id, number, created_at, client, payment, discount, total, sale_items(id, piece_id, ref, name, qty, prix_unitaire)'

/**
 * Retours client et garantie (tables `customer_returns` / `customer_return_lines`).
 * Toutes les écritures passent par des RPC atomiques : la base plafonne les
 * quantités et le remboursement au ticket d'origine, remet la pièce en stock
 * ou la met de côté, écrit le remboursement en caisse et contrôle les droits.
 */
export const useCustomerReturnsStore = defineStore('customerReturns', () => {
  const returns = ref<CustomerReturn[]>([])
  const loading = ref(true)
  let channel: ReturnType<typeof supabase.channel> | null = null

  const valid = computed(() => returns.value.filter((r) => r.status === 'valide'))

  /** Pièces mises de côté dont le sort n'est pas encore décidé. */
  const awaitingControl = computed(() =>
    valid.value.flatMap((r) => r.lines.filter((l) => l.outcome === 'controle' && !l.resolvedOutcome).map((l) => ({ ret: r, line: l }))),
  )

  function byId(id: string): CustomerReturn | undefined {
    return returns.value.find((r) => r.id === id)
  }

  /** Quantité déjà reprise sur une ligne de ticket, retours annulés exclus. */
  function returnedQty(saleItemId: string): number {
    let n = 0
    for (const r of valid.value) for (const l of r.lines) if (l.saleItemId === saleItemId) n += l.qty
    return n
  }

  function toReturnable(s: SaleRow): ReturnableSale {
    const stock = useStockStore()
    const discount = Number(s.discount ?? 0)
    const items: ReturnableItem[] = (s.sale_items ?? []).map((it) => ({
      saleItemId: it.id,
      pieceId: it.piece_id,
      ref: it.ref ?? '',
      name: it.name ?? '',
      cat: stock.pieces.find((p) => p._id === it.piece_id)?.cat ?? '',
      qtySold: it.qty,
      qtyReturned: returnedQty(it.id),
      unitPrice: round2(Number(it.prix_unitaire) * (1 - discount / 100)),
    }))
    return {
      id: s.id,
      number: s.number ?? '',
      createdAt: s.created_at,
      client: s.client ?? '',
      payment: s.payment,
      discount,
      total: Number(s.total),
      refunded: round2(valid.value.filter((r) => r.saleId === s.id).reduce((a, r) => a + r.refundAmount, 0)),
      items: items.sort((a, b) => a.ref.localeCompare(b.ref)),
    }
  }

  /**
   * Retrouve des tickets : par numéro (T-2026-00012 ou seulement 12), par nom
   * de client, ou par la référence d'une pièce vendue (client sans ticket).
   * Sans texte : les derniers tickets.
   */
  async function searchSales(query: string): Promise<ReturnableSale[]> {
    await fetchAll()
    // Seuls lettres, chiffres, espaces et tirets : le texte entre dans un filtre.
    const q = query.trim().replace(/[^\p{L}\p{N} -]/gu, '').slice(0, 40)
    if (!q) {
      const { data, error } = await supabase.from('sales').select(SALE_COLUMNS).order('created_at', { ascending: false }).limit(8)
      if (error) throw new Error(error.message)
      return ((data as unknown as SaleRow[]) ?? []).map(toReturnable)
    }
    const [{ data: direct, error }, { data: byRef }] = await Promise.all([
      supabase.from('sales').select(SALE_COLUMNS).or(`number.ilike."%${q}%",client.ilike."%${q}%"`).order('created_at', { ascending: false }).limit(10),
      supabase.from('sale_items').select('sale_id').ilike('ref', `%${q.replace(/ /g, '')}%`).limit(30),
    ])
    if (error) throw new Error(error.message)
    const found = new Map<string, SaleRow>()
    for (const s of (direct as unknown as SaleRow[]) ?? []) found.set(s.id, s)
    const more = [...new Set(((byRef as { sale_id: string }[]) ?? []).map((r) => r.sale_id))].filter((id) => !found.has(id)).slice(0, 10)
    if (more.length) {
      const { data } = await supabase.from('sales').select(SALE_COLUMNS).in('id', more)
      for (const s of (data as unknown as SaleRow[]) ?? []) found.set(s.id, s)
    }
    return [...found.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 12).map(toReturnable)
  }

  async function fetchAll() {
    const [{ data: rs, error }, { data: ls }] = await Promise.all([
      supabase.from('customer_returns').select('*').order('created_at', { ascending: false }),
      supabase.from('customer_return_lines').select('*').order('created_at'),
    ])
    if (!error && rs) {
      const byReturn: Record<string, CustomerReturnLineRow[]> = {}
      for (const l of (ls as CustomerReturnLineRow[]) ?? []) (byReturn[l.return_id] ||= []).push(l)
      returns.value = (rs as CustomerReturnRow[]).map((r) => rowToReturn(r, byReturn[r.id] ?? []))
    }
    loading.value = false
  }

  function listen() {
    void fetchAll()
    channel?.unsubscribe()
    channel = supabase
      .channel('customer-returns-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customer_returns' }, () => void fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customer_return_lines' }, () => void fetchAll())
      .subscribe()
  }

  /** Le stock, la caisse et les bons fournisseur bougent avec un retour : on les relit. */
  async function refreshAround() {
    await Promise.all([fetchAll(), useStockStore().fetchAll(), useCashStore().fetchAll(), useSupplierReturnsStore().fetchAll()])
  }

  /** Enregistre le retour d'un client sur un ticket. */
  async function create(input: CustomerReturnInput): Promise<{ id: string; number: string; refund: number; refundMax: number }> {
    const { data, error } = await supabase.rpc('customer_return_create', {
      p_sale: input.saleId,
      p_kind: input.kind,
      p_lines: input.lines.map((l) => ({
        sale_item_id: l.saleItemId,
        qty: l.qty,
        reason: l.reason,
        reason_note: l.reasonNote ?? '',
        outcome: l.outcome,
        supplier_id: l.supplierId ?? '',
      })),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      p_refund: (input.refund ?? null) as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      p_payment: (input.payment || null) as any,
      p_notes: input.notes ?? '',
      p_override_reason: input.overrideReason ?? '',
    })
    if (error) throw translate(error)
    await refreshAround()
    const r = data as { id: string; number: string; refund: number; refund_max: number }
    return { id: r.id, number: r.number, refund: Number(r.refund), refundMax: Number(r.refund_max) }
  }

  /** Décide du sort d'une pièce mise de côté pour contrôle. */
  async function resolve(lineId: string, outcome: Exclude<CustomerReturnOutcome, 'controle'>, supplierId?: string) {
    const { error } = await supabase.rpc('customer_return_resolve', {
      p_line: lineId,
      p_outcome: outcome,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      p_supplier: (supplierId || null) as any,
    })
    if (error) throw translate(error)
    await refreshAround()
  }

  /** Annule un retour saisi par erreur : le stock et la caisse reviennent en arrière. */
  async function cancel(returnId: string, reason: string) {
    const { error } = await supabase.rpc('customer_return_cancel', { p_return: returnId, p_reason: reason })
    if (error) throw translate(error)
    await refreshAround()
  }

  function dispose() {
    channel?.unsubscribe()
    channel = null
  }

  return {
    returns, loading, valid, awaitingControl,
    byId, returnedQty, searchSales, fetchAll, listen, create, resolve, cancel, dispose,
  }
})
