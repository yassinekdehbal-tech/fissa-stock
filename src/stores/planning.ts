import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { supabase } from '@/lib/supabase'
import type { InterventionRow, InterventionPartRow } from '@/lib/supabase'
import type { Intervention, InterventionPart, InterventionStatus, LaborLine, PaymentMethod } from '@/types'
import { useStockStore } from './stock'
import { useCashStore } from './cash'

function rowToPart(r: InterventionPartRow): InterventionPart {
  return {
    id: r.id,
    pieceId: r.piece_id ?? '',
    ref: r.ref ?? '',
    name: r.name ?? '',
    qty: r.qty,
    prixUnitaire: Number(r.prix_unitaire),
    qtyReserved: r.qty_reserved ?? 0,
    qtyUsed: r.qty_used ?? 0,
    supplierId: r.supplier_id ?? '',
    orderedAt: r.ordered_at ?? '',
  }
}

function rowToLabor(v: unknown): LaborLine[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object')
    .map((l) => ({ label: String(l.label ?? ''), qty: Number(l.qty ?? 1) || 0, prix: Number(l.prix ?? 0) || 0 }))
}

function rowToInterv(r: InterventionRow, parts: InterventionPartRow[]): Intervention {
  return {
    _id: r.id,
    clientName: r.client_name ?? '',
    clientPhone: r.client_phone ?? '',
    clientEmail: r.client_email ?? '',
    vehicleMake: r.vehicle_make ?? '',
    vehicleModel: r.vehicle_model ?? '',
    vehiclePlate: r.vehicle_plate ?? '',
    description: r.description ?? '',
    notes: r.notes ?? '',
    status: r.status,
    parts: parts.map(rowToPart),
    estimatedTotal: Number(r.estimated_total),
    dateScheduled: r.date_scheduled ?? '',
    dateCreated: r.date_created,
    dateUpdated: r.updated_at,
    dateDone: r.date_done ?? undefined,
    quoteNumber: r.quote_number ?? '',
    labor: rowToLabor(r.labor),
    paidTotal: Number(r.paid_total ?? 0),
    acceptedAt: r.accepted_at ?? '',
    cancelledAt: r.cancelled_at ?? '',
    cancelReason: r.cancel_reason ?? '',
    invoiceId: r.invoice_id ?? '',
  }
}

function intervToRow(i: Partial<Intervention>): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  if (i.clientName !== undefined) row.client_name = i.clientName
  if (i.clientPhone !== undefined) row.client_phone = i.clientPhone
  if (i.clientEmail !== undefined) row.client_email = i.clientEmail
  if (i.vehicleMake !== undefined) row.vehicle_make = i.vehicleMake
  if (i.vehicleModel !== undefined) row.vehicle_model = i.vehicleModel
  if (i.vehiclePlate !== undefined) row.vehicle_plate = i.vehiclePlate
  if (i.description !== undefined) row.description = i.description
  if (i.notes !== undefined) row.notes = i.notes
  if (i.status !== undefined) row.status = i.status
  if (i.dateScheduled !== undefined) row.date_scheduled = i.dateScheduled || null
  if (i.dateDone !== undefined) row.date_done = i.dateDone || null
  if (i.labor !== undefined) row.labor = i.labor.map((l) => ({ label: l.label.trim(), qty: l.qty, prix: l.prix }))
  return row
}

/** Ce que le stock ne couvre pas encore sur une ligne : à commander ou à recevoir. */
export function partMissing(p: InterventionPart): number {
  return Math.max(0, p.qty - p.qtyReserved - p.qtyUsed)
}
/** Un chantier accepté et pas encore terminé : ses pièces sont réservées ou attendues. */
export function isOpenJob(i: Intervention): boolean {
  return i.status === 'todo' || i.status === 'in_progress'
}
export function laborTotal(lines: LaborLine[] | undefined): number {
  return (lines ?? []).reduce((a, l) => a + (l.qty || 0) * (l.prix || 0), 0)
}
export function partsTotal(parts: InterventionPart[]): number {
  return parts.reduce((a, p) => a + p.qty * p.prixUnitaire, 0)
}

/** Ligne de la liste « à commander » : ce qui manque à un chantier accepté. */
export interface ToOrderItem {
  intervention: Intervention
  part: InterventionPart
  missing: number
}

/** Messages de la base (sans accents) rendus lisibles. */
function translate(e: unknown): Error {
  const m = (e as { message?: string })?.message || String(e)
  const rules: [RegExp, string | ((x: RegExpMatchArray) => string)][] = [
    [/remboursement reserve a un responsable/, 'Remboursement réservé à un responsable ou à l’administrateur'],
    [/not authorized|permission denied/, 'Action réservée à l’atelier : administrateur, magasinier ou responsable'],
    [/deja sur ce chantier : (.+)/, (x) => `Pièce déjà sur ce chantier : ${x[1]}`],
    [/piece non reservee/, 'Cette pièce n’est pas réservée : réservez-la ou réceptionnez-la d’abord'],
    [/superieur au reste a payer/, 'Montant supérieur au reste à payer'],
    [/superieur a ce qui a ete encaisse/, 'Remboursement supérieur à ce qui a été encaissé'],
    [/aucun encaissement possible/, 'Chantier annulé : aucun encaissement possible'],
    [/mode de paiement obligatoire/, 'Choisissez le mode de paiement'],
    [/montant invalide|acompte invalide/, 'Montant invalide'],
    [/devis vide/, 'Devis vide : ajoutez une pièce ou de la main d’œuvre'],
    [/deja accepte ou annule/, 'Ce devis est déjà accepté ou annulé'],
    [/a commander ou a recevoir/, 'Il reste des pièces à commander ou à recevoir : retirez-les ou réceptionnez-les avant de terminer'],
    [/deja ete utilisees/, 'Des pièces ont déjà été posées : annulez leur pose avant d’annuler le chantier'],
    [/deja utilisee/, 'Pièce déjà posée : annulez d’abord sa pose'],
    [/inferieure a ce qui est deja utilise/, 'Quantité inférieure à ce qui est déjà posé'],
    [/utilisee insuffisante/, 'Aucune pose à annuler sur cette ligne'],
    [/termine ou deja annule/, 'Chantier terminé ou déjà annulé'],
    [/termine ou annule/, 'Chantier terminé ou annulé : les pièces ne se modifient plus'],
    [/n'est pas en cours/, 'Ce chantier n’est pas en cours'],
    [/seul un chantier annule/, 'Seul un chantier annulé se rouvre'],
    [/motif obligatoire/, 'Indiquez le motif'],
    [/reserve aux actions du chantier/, 'Ce changement d’état passe par les actions du chantier'],
    [/un paiement est enregistre/, 'Suppression impossible : un paiement est enregistré sur ce chantier'],
    [/une facture est emise/, 'Suppression impossible : une facture est émise pour ce chantier'],
    [/reservees ou utilisees/, 'Suppression impossible : des pièces sont réservées ou posées'],
    [/ne se modifie plus/, 'Chantier facturé ou annulé : la main d’œuvre ne se modifie plus'],
    [/main d'oeuvre invalide/, 'Ligne de main d’œuvre invalide : libellé, quantité et prix sont attendus'],
    [/doit etre accepte/, 'Le devis doit d’abord être accepté'],
    [/piece du stock/, 'Pièce du stock : réceptionnez-la sur sa fiche, puis réservez-la'],
    [/quantite recue invalide/, 'Quantité reçue invalide'],
    [/prix d'achat invalide/, "Prix d'achat invalide"],
    [/quantite invalide/, 'Quantité invalide'],
    [/prix invalide/, 'Prix invalide'],
    [/designation obligatoire/, 'Désignation obligatoire pour une pièce hors stock'],
    [/fournisseur introuvable/, 'Fournisseur introuvable'],
    [/commence par un devis/, 'Un chantier commence par un devis'],
    [/pas de facture/, 'Pas de facture pour un devis non accepté ou un chantier annulé'],
    [/introuvable/, 'Chantier ou ligne introuvable : rechargez la page'],
  ]
  for (const [re, out] of rules) {
    const x = m.match(re)
    if (x) return new Error(typeof out === 'string' ? out : out(x))
  }
  return new Error(m || 'Erreur inconnue')
}

/**
 * Store atelier — Supabase.
 * Un chantier commence par un devis. Tant qu'il est en préparation, il ne
 * bloque aucune pièce ; accepté, il réserve ce que le stock couvre (la pièce
 * quitte le vendable, reste sur l'étagère) et le reste part dans la liste
 * « à commander ». La pose sort la pièce de l'étagère. Toutes ces écritures
 * passent par les RPC `intervention_*` ; seules les informations du chantier
 * et la main d'œuvre s'écrivent directement.
 */
export const usePlanningStore = defineStore('planning', () => {
  const interventions = ref<Intervention[]>([])
  const loading = ref(true)
  let channel: ReturnType<typeof supabase.channel> | null = null

  const time = (s: string | undefined) => (s ? new Date(s).getTime() : 0)
  function byScheduled(a: Intervention, b: Intervention) {
    return (time(a.dateScheduled) || Infinity) - (time(b.dateScheduled) || Infinity)
  }
  function byUpdated(a: Intervention, b: Intervention) {
    return time(a.dateUpdated) - time(b.dateUpdated)
  }
  function byDoneDesc(a: Intervention, b: Intervention) {
    return time(b.dateDone || b.dateUpdated) - time(a.dateDone || a.dateUpdated)
  }
  const only = (s: InterventionStatus) => interventions.value.filter((i) => i.status === s)

  const quotes = computed(() => only('devis').sort((a, b) => time(b.dateCreated) - time(a.dateCreated)))
  const todo = computed(() => only('todo').sort(byScheduled))
  const inProgress = computed(() => only('in_progress').sort(byUpdated))
  const done = computed(() => only('done').sort(byDoneDesc))
  const cancelled = computed(() => only('annule').sort((a, b) => time(b.cancelledAt) - time(a.cancelledAt)))

  /** Pièces manquantes des chantiers acceptés, les plus anciens d'abord. */
  const toOrder = computed<ToOrderItem[]>(() =>
    interventions.value
      .filter(isOpenJob)
      .sort((a, b) => time(a.acceptedAt || a.dateCreated) - time(b.acceptedAt || b.dateCreated))
      .flatMap((intervention) =>
        intervention.parts
          .filter((part) => partMissing(part) > 0)
          .map((part) => ({ intervention, part, missing: partMissing(part) })),
      ),
  )

  /** Chantiers qui tiennent une pièce du stock en réservation. */
  function reservedFor(pieceId: string | undefined) {
    if (!pieceId) return []
    return interventions.value
      .filter(isOpenJob)
      .flatMap((intervention) => intervention.parts.filter((p) => p.pieceId === pieceId && p.qtyReserved > 0).map((part) => ({ intervention, part })))
  }

  async function fetchAll() {
    const [{ data: iv }, { data: pr }] = await Promise.all([
      supabase.from('interventions').select('*'),
      supabase.from('intervention_parts').select('*').order('created_at'),
    ])
    const partsByIv: Record<string, InterventionPartRow[]> = {}
    ;((pr as InterventionPartRow[]) ?? []).forEach((p) => {
      ;(partsByIv[p.intervention_id] ||= []).push(p)
    })
    interventions.value = ((iv as InterventionRow[]) ?? []).map((r) => rowToInterv(r, partsByIv[r.id] ?? []))
    loading.value = false
  }

  function listen() {
    void fetchAll()
    channel?.unsubscribe()
    channel = supabase
      .channel('interventions-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'interventions' }, () => void fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'intervention_parts' }, () => void fetchAll())
      .subscribe()
  }

  /** Après une écriture qui touche le stock ou la caisse. */
  async function refreshAround() {
    await Promise.all([fetchAll(), useStockStore().fetchAll(), useCashStore().fetchAll()])
  }

  function byId(id: string | undefined) {
    return interventions.value.find((i) => i._id === id)
  }

  /** Crée un devis en préparation ; renvoie son identifiant. */
  async function addIntervention(intervention: Partial<Intervention>): Promise<string> {
    const { data, error } = await supabase
      .from('interventions')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .insert({ ...intervToRow(intervention), status: 'devis' } as any)
      .select('id')
      .single()
    if (error) throw translate(error)
    await fetchAll()
    return (data as { id: string }).id
  }

  async function updateIntervention(id: string, patch: Partial<Intervention>) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await supabase.from('interventions').update(intervToRow(patch) as any).eq('id', id)
    if (error) throw translate(error)
    await fetchAll()
  }

  /** Allers-retours « à faire / en cours » et réouverture d'un chantier terminé. */
  async function moveStatus(id: string, status: 'todo' | 'in_progress') {
    await updateIntervention(id, { status })
  }

  /** Ajoute une pièce du stock (`pieceId`) ou une pièce hors stock (désignation libre). */
  async function addPart(
    interventionId: string,
    part: { pieceId?: string; qty: number; prix?: number; ref?: string; name?: string; supplierId?: string },
  ) {
    const { error } = await supabase.rpc('intervention_part_add', {
      p_intervention: interventionId,
      p_piece: part.pieceId || null,
      p_qty: part.qty,
      p_prix: part.prix ?? null,
      p_ref: part.ref ?? '',
      p_name: part.name ?? '',
      p_supplier: part.supplierId || null,
    })
    if (error) throw translate(error)
    await refreshAround()
  }

  async function setPartQty(partId: string, qty: number) {
    const { error } = await supabase.rpc('intervention_part_set_qty', { p_part: partId, p_qty: qty })
    if (error) throw translate(error)
    await refreshAround()
  }

  async function setPartPrice(partId: string, prix: number) {
    const { error } = await supabase.rpc('intervention_part_set_price', { p_part: partId, p_prix: prix })
    if (error) throw translate(error)
    await fetchAll()
  }

  /** Retire la ligne ; sa réservation éventuelle est levée. */
  async function removePart(partId: string) {
    const { error } = await supabase.rpc('intervention_part_remove', { p_part: partId })
    if (error) throw translate(error)
    await refreshAround()
  }

  /** Pose (`delta` > 0) ou annulation d'une pose saisie par erreur (`delta` < 0). */
  async function usePart(partId: string, delta: number) {
    const { error } = await supabase.rpc('intervention_part_use', { p_part: partId, p_delta: delta })
    if (error) throw translate(error)
    await refreshAround()
  }

  /**
   * Pièce hors stock arrivée : elle est tenue pour le chantier. Son prix
   * d'achat HT, facultatif, sert au calcul de la marge du chantier.
   */
  async function receivePart(partId: string, qty: number, unitCost: number | null = null) {
    const args = unitCost === null ? { p_part: partId, p_qty: qty } : { p_part: partId, p_qty: qty, p_unit_cost: unitCost }
    const { error } = await supabase.rpc('intervention_part_receive', args)
    if (error) throw translate(error)
    await fetchAll()
  }

  async function orderPart(partId: string, ordered: boolean) {
    const { error } = await supabase.rpc('intervention_part_order', { p_part: partId, p_ordered: ordered })
    if (error) throw translate(error)
    await fetchAll()
  }

  /** Réserve ce que le stock couvre désormais ; renvoie la quantité réservée. */
  async function reserve(interventionId: string): Promise<number> {
    const { data, error } = await supabase.rpc('intervention_reserve', { p_intervention: interventionId })
    if (error) throw translate(error)
    await refreshAround()
    return Number(data ?? 0)
  }

  /** Le client accepte le devis ; acompte facultatif. */
  async function accept(id: string, deposit: number, payment: PaymentMethod | null): Promise<{ number: string; reserved: number; missing: number }> {
    const { data, error } = await supabase.rpc('intervention_accept', {
      p_intervention: id,
      p_deposit: deposit > 0 ? deposit : 0,
      p_payment: deposit > 0 ? payment : null,
    })
    if (error) throw translate(error)
    await refreshAround()
    const r = (data ?? {}) as { number?: string; reserved?: number; missing?: number }
    return { number: r.number ?? '', reserved: Number(r.reserved ?? 0), missing: Number(r.missing ?? 0) }
  }

  /** Encaissement (montant positif) ou remboursement (négatif, responsable). */
  async function pay(id: string, amount: number, payment: PaymentMethod, note = '') {
    const { error } = await supabase.rpc('intervention_pay', { p_intervention: id, p_amount: amount, p_payment: payment, p_note: note })
    if (error) throw translate(error)
    await refreshAround()
  }

  /** Fin du chantier ; les pièces encore réservées sont posées ou remises en vente. */
  async function close(id: string, unused: 'use' | 'release') {
    const { error } = await supabase.rpc('intervention_close', { p_intervention: id, p_unused: unused })
    if (error) throw translate(error)
    await refreshAround()
  }

  async function cancel(id: string, reason: string) {
    const { error } = await supabase.rpc('intervention_cancel', { p_intervention: id, p_reason: reason })
    if (error) throw translate(error)
    await refreshAround()
  }

  async function reopen(id: string) {
    const { error } = await supabase.rpc('intervention_reopen', { p_intervention: id })
    if (error) throw translate(error)
    await fetchAll()
  }

  async function deleteIntervention(id: string) {
    const { error } = await supabase.from('interventions').delete().eq('id', id)
    if (error) throw translate(error)
    await fetchAll()
  }

  function getClientHistory(clientPhone: string): Intervention[] {
    return interventions.value.filter((i) => i.clientPhone === clientPhone && i.status === 'done').sort(byDoneDesc)
  }

  function dispose() {
    channel?.unsubscribe()
    channel = null
  }

  return {
    interventions,
    loading,
    quotes,
    todo,
    inProgress,
    done,
    cancelled,
    toOrder,
    reservedFor,
    byId,
    listen,
    fetchAll,
    addIntervention,
    updateIntervention,
    moveStatus,
    addPart,
    setPartQty,
    setPartPrice,
    removePart,
    usePart,
    receivePart,
    orderPart,
    reserve,
    accept,
    pay,
    close,
    cancel,
    reopen,
    deleteIntervention,
    getClientHistory,
    dispose,
  }
})
