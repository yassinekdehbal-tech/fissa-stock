<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick } from 'vue'
import { usePlanningStore, partMissing, isOpenJob, laborTotal, partsTotal } from '@/stores/planning'
import { useStockStore } from '@/stores/stock'
import { useSuppliersStore } from '@/stores/suppliers'
import { useAuthStore } from '@/stores/auth'
import { useMarginsStore } from '@/stores/margins'
import { summarize, formatRate, TVA } from '@/utils/margin'
import { useToast } from '@/composables/useToast'
import { supabase } from '@/lib/supabase'
import { sanitize } from '@/utils/security'
import { formatPrice, formatRef } from '@/utils/format'
import { printWorkshopDoc } from '@/utils/workshopPrint'
import BaseModal from '@/components/ui/BaseModal.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import { INTERVENTION_STATUS_LABELS, PAYMENT_METHOD_LABELS } from '@/types'
import type { InterventionPart, LaborLine, PaymentMethod, Piece } from '@/types'

/**
 * Fiche d'un chantier : son devis (pièces, main d'œuvre, paiements), ses
 * informations et l'historique du client. Les actions suivent l'état :
 * devis → accepter ou refuser ; chantier → poser, encaisser, terminer.
 */
const props = defineProps<{
  open: boolean
  interventionId: string
  /** Panneau à ouvrir d'entrée (bouton « Terminer » d'une carte). */
  startPanel?: Panel
}>()
const emit = defineEmits<{ close: [] }>()

type Panel = '' | 'accept' | 'cancel' | 'pay' | 'close' | 'delete'

const planning = usePlanningStore()
const stock = useStockStore()
const suppliers = useSuppliersStore()
const auth = useAuthStore()
const margins = useMarginsStore()
const { toast } = useToast()

const iv = computed(() => planning.byId(props.interventionId))
const canOverride = computed(() => auth.isAdmin || auth.hasPerm('responsable'))
/** Les lignes se modifient tant que le chantier n'est ni terminé ni annulé. */
const editable = computed(() => !!iv.value && ['devis', 'todo', 'in_progress'].includes(iv.value.status))
const accepted = computed(() => !!iv.value && isOpenJob(iv.value))
const laborEditable = computed(() => !!iv.value && iv.value.status !== 'annule' && !iv.value.invoiceId)

const tab = ref<'devis' | 'info' | 'history'>('devis')
const panel = ref<Panel>('')
const busy = ref(false)
/** Le panneau ouvert est amené à l'écran : il s'affiche sous le devis, parfois hors de vue. */
const panelBox = ref<HTMLElement | null>(null)
watch(panel, async (p) => {
  if (!p) return
  await nextTick()
  panelBox.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
})

const PAYMENTS = Object.entries(PAYMENT_METHOD_LABELS) as [PaymentMethod, string][]
const STATUS_BADGE: Record<string, string> = {
  devis: 'badge-violet', todo: 'badge-amber', in_progress: 'badge-blue', done: 'badge-green', annule: 'badge-gray',
}

function amount(v: string | number): number {
  const n = Number(String(v).replace(',', '.').trim())
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN
}
function day(iso: string | undefined) {
  return iso ? new Date(iso).toLocaleDateString('fr-FR') : '—'
}

/** Lance une action ; affiche l'erreur de la base en clair. */
async function run(fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  try {
    await fn()
    if (done) toast(done)
    if (margins.canSee) void margins.load(true)
    return true
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
    return false
  } finally {
    busy.value = false
  }
}

// ---- Informations du chantier
const form = reactive({ clientName: '', clientPhone: '', clientEmail: '', vehicleMake: '', vehicleModel: '', vehiclePlate: '', description: '', notes: '', dateScheduled: '' })
function loadForm() {
  const i = iv.value
  if (!i) return
  Object.assign(form, {
    clientName: i.clientName, clientPhone: i.clientPhone, clientEmail: i.clientEmail,
    vehicleMake: i.vehicleMake, vehicleModel: i.vehicleModel, vehiclePlate: i.vehiclePlate,
    description: i.description, notes: i.notes, dateScheduled: i.dateScheduled ? i.dateScheduled.slice(0, 10) : '',
  })
}
async function saveInfo() {
  if (!iv.value?._id) return
  if (!form.clientName.trim()) { toast('Le nom du client est obligatoire', true); return }
  await run(() => planning.updateIntervention(iv.value!._id!, {
    clientName: sanitize(form.clientName.trim()),
    clientPhone: sanitize(form.clientPhone.trim()),
    clientEmail: sanitize(form.clientEmail.trim()),
    vehicleMake: sanitize(form.vehicleMake.trim()),
    vehicleModel: sanitize(form.vehicleModel.trim()),
    vehiclePlate: sanitize(form.vehiclePlate.trim().toUpperCase()),
    description: sanitize(form.description.trim()),
    notes: sanitize(form.notes.trim()),
    dateScheduled: form.dateScheduled,
  }), 'Informations enregistrées')
}

// ---- Pièces du devis
const partSearch = ref('')
const free = reactive({ open: false, name: '', ref: '', supplierId: '', qty: 1, prix: '' })

function pieceOf(part: InterventionPart): Piece | undefined {
  return part.pieceId ? stock.pieces.find((p) => p._id === part.pieceId) : undefined
}
function supplierName(part: InterventionPart): string {
  if (part.pieceId) return pieceOf(part)?.supplier || ''
  return suppliers.items.find((s) => s.id === part.supplierId)?.name || ''
}

const searchResults = computed<Piece[]>(() => {
  const q = partSearch.value.toLowerCase().trim()
  if (!q) return []
  const used = new Set((iv.value?.parts ?? []).map((p) => p.pieceId))
  return stock.activePieces
    .filter((p) => !used.has(p._id!) && [p.ref, p.name, p.vehicle, p.oem, p.supplierRef].some((v) => (v || '').toLowerCase().includes(q)))
    .slice(0, 8)
})

async function addStockPiece(piece: Piece) {
  if (!iv.value?._id) return
  const msg = !accepted.value ? 'Pièce ajoutée au devis' : piece.qty > 0 ? 'Pièce ajoutée et réservée' : 'Pièce ajoutée : elle est à commander'
  if (await run(() => planning.addPart(iv.value!._id!, { pieceId: piece._id!, qty: 1 }), msg)) partSearch.value = ''
}

async function addFree() {
  if (!iv.value?._id) return
  const prix = amount(free.prix || '0')
  if (!free.name.trim()) { toast('Indiquez la désignation de la pièce', true); return }
  if (!Number.isFinite(prix) || prix < 0) { toast('Prix invalide', true); return }
  if (!Number.isInteger(free.qty) || free.qty < 1) { toast('Quantité invalide', true); return }
  const ok = await run(() => planning.addPart(iv.value!._id!, {
    qty: free.qty, prix, name: sanitize(free.name.trim()), ref: sanitize(free.ref.trim()), supplierId: free.supplierId,
  }), accepted.value ? 'Pièce ajoutée : elle est à commander' : 'Pièce hors stock ajoutée au devis')
  if (ok) Object.assign(free, { open: false, name: '', ref: '', supplierId: '', qty: 1, prix: '' })
}

function setQty(part: InterventionPart, qty: number) {
  if (!part.id || qty < 1 || qty === part.qty) return
  void run(() => planning.setPartQty(part.id!, qty))
}
function setPrice(part: InterventionPart, ev: Event) {
  const input = ev.target as HTMLInputElement
  const prix = amount(input.value)
  if (!part.id || !Number.isFinite(prix) || prix < 0) { input.value = String(part.prixUnitaire); toast('Prix invalide', true); return }
  if (prix === part.prixUnitaire) return
  void run(() => planning.setPartPrice(part.id!, prix))
}
function removePart(part: InterventionPart) {
  if (!part.id) return
  void run(() => planning.removePart(part.id!), part.qtyReserved > 0 ? 'Pièce retirée : sa réservation est levée' : 'Pièce retirée')
}
function usePart(part: InterventionPart, delta: number) {
  if (!part.id) return
  void run(() => planning.usePart(part.id!, delta), delta > 0 ? 'Pièce posée' : 'Pose annulée : la pièce reste réservée')
}
/** Ligne hors stock en cours de réception : son prix d'achat est demandé, sans être obligatoire. */
const receivingId = ref('')
const receiveCost = ref('')
function receive(part: InterventionPart) {
  if (!part.id) return
  receivingId.value = part.id
  receiveCost.value = ''
}
async function confirmReceive(part: InterventionPart) {
  if (!part.id) return
  const raw = receiveCost.value.trim()
  const cost = raw ? amount(raw) : null
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) { toast("Prix d'achat invalide", true); return }
  const ok = await run(() => planning.receivePart(part.id!, partMissing(part), cost), 'Pièce reçue : elle est tenue pour ce chantier')
  if (ok) receivingId.value = ''
}

// ---- Marge du chantier (administrateur et responsable)
const marginOfJob = computed(() => {
  if (!margins.canSee || !iv.value?._id) return null
  const s = summarize(margins.forIntervention(iv.value._id))
  return { ...s, laborHT: laborTotal(iv.value.labor) / TVA }
})
function toggleOrdered(part: InterventionPart) {
  if (!part.id) return
  void run(() => planning.orderPart(part.id!, !part.orderedAt), part.orderedAt ? 'Coche « commandée » retirée' : 'Pièce notée comme commandée')
}
async function reserveNow() {
  if (!iv.value?._id) return
  let n = 0
  if (await run(async () => { n = await planning.reserve(iv.value!._id!) })) {
    toast(n ? `${n} pièce${n > 1 ? 's' : ''} réservée${n > 1 ? 's' : ''}` : 'Rien à réserver : le stock ne couvre pas encore le manquant', !n)
  }
}
/** Le stock couvre-t-il au moins une partie du manquant de cette ligne ? */
function canReserve(part: InterventionPart): boolean {
  return partMissing(part) > 0 && (pieceOf(part)?.qty ?? 0) > 0
}

// ---- Main d'œuvre
const labor = ref<LaborLine[]>([])
const savedLabor = computed(() => JSON.stringify(iv.value?.labor ?? []))
const laborDirty = computed(() => JSON.stringify(labor.value) !== savedLabor.value)
function loadLabor() {
  labor.value = JSON.parse(savedLabor.value) as LaborLine[]
}
function addLabor() {
  labor.value.push({ label: '', qty: 1, prix: 0 })
}
async function saveLabor() {
  if (!iv.value?._id) return
  const lines = labor.value.map((l) => ({ label: sanitize(l.label.trim()), qty: Number(l.qty), prix: Number(l.prix) }))
  if (lines.some((l) => !l.label || !(l.qty > 0) || !(l.prix >= 0))) {
    toast('Main d’œuvre : chaque ligne demande un libellé, une quantité et un prix', true)
    return
  }
  if (await run(() => planning.updateIntervention(iv.value!._id!, { labor: lines }), 'Main d’œuvre enregistrée')) loadLabor()
}

// ---- Totaux
const sumParts = computed(() => partsTotal(iv.value?.parts ?? []))
const sumLabor = computed(() => laborTotal(iv.value?.labor))
const total = computed(() => iv.value?.estimatedTotal ?? 0)
const paid = computed(() => iv.value?.paidTotal ?? 0)
const due = computed(() => Math.round((total.value - paid.value) * 100) / 100)
const missingCount = computed(() => (iv.value?.parts ?? []).reduce((a, p) => a + partMissing(p), 0))
const reservedCount = computed(() => (iv.value?.parts ?? []).reduce((a, p) => a + p.qtyReserved, 0))

// ---- Accepter le devis
const deposit = ref('')
const payment = ref<PaymentMethod>('especes')
/** Ce que l'acceptation réservera, d'après le stock du moment. */
const acceptPreview = computed(() => {
  let reserved = 0
  let missing = 0
  for (const p of iv.value?.parts ?? []) {
    const r = p.pieceId ? Math.min(p.qty, Math.max(0, pieceOf(p)?.qty ?? 0)) : 0
    reserved += r
    missing += p.qty - r
  }
  return { reserved, missing }
})
async function confirmAccept() {
  if (!iv.value?._id) return
  if (laborDirty.value) { toast('Enregistrez d’abord la main d’œuvre', true); return }
  const d = deposit.value.trim() ? amount(deposit.value) : 0
  if (!Number.isFinite(d) || d < 0) { toast('Acompte invalide', true); return }
  let res = { reserved: 0, missing: 0 }
  if (await run(async () => { res = await planning.accept(iv.value!._id!, d, payment.value) })) {
    panel.value = ''
    deposit.value = ''
    const s = (n: number) => (n > 1 ? 's' : '')
    toast(`Devis accepté : ${res.reserved} pièce${s(res.reserved)} réservée${s(res.reserved)}` + (res.missing ? `, ${res.missing} à commander` : '') + (d > 0 ? `, acompte de ${formatPrice(d)} encaissé` : ''))
  }
}

// ---- Refuser ou annuler
const cancelReason = ref('')
async function confirmCancel() {
  if (!iv.value?._id) return
  if (!cancelReason.value.trim()) { toast('Indiquez le motif', true); return }
  const wasQuote = iv.value.status === 'devis'
  if (await run(() => planning.cancel(iv.value!._id!, sanitize(cancelReason.value.trim())), wasQuote ? 'Devis refusé' : 'Chantier annulé : les pièces réservées sont de nouveau en vente')) {
    panel.value = ''
    cancelReason.value = ''
  }
}

// ---- Encaisser ou rembourser
const payAmount = ref('')
const payRefund = ref(false)
function openPay(refund = false) {
  payRefund.value = refund || iv.value?.status === 'annule'
  payAmount.value = payRefund.value ? (paid.value > 0 ? String(paid.value) : '') : due.value > 0 ? String(due.value) : ''
  panel.value = 'pay'
}
async function confirmPay() {
  if (!iv.value?._id) return
  const a = amount(payAmount.value)
  if (!Number.isFinite(a) || a <= 0) { toast('Montant invalide', true); return }
  const refund = payRefund.value
  if (await run(() => planning.pay(iv.value!._id!, refund ? -a : a, payment.value), refund ? `${formatPrice(a)} remboursés, inscrits en caisse` : `${formatPrice(a)} encaissés, inscrits en caisse`)) panel.value = ''
}

// ---- Terminer
const unused = ref<'use' | 'release'>('use')
async function confirmClose() {
  if (!iv.value?._id) return
  if (await run(() => planning.close(iv.value!._id!, unused.value), 'Chantier terminé')) panel.value = ''
}

// ---- États, suppression, documents
function move(status: 'todo' | 'in_progress', msg: string) {
  if (!iv.value?._id) return
  void run(() => planning.moveStatus(iv.value!._id!, status), msg)
}
function reopenQuote() {
  if (!iv.value?._id) return
  void run(() => planning.reopen(iv.value!._id!), 'Chantier rouvert : c’est de nouveau un devis')
}
const deletable = computed(() => !!iv.value && auth.isAdmin && (iv.value.status === 'devis' || iv.value.status === 'annule') && !paid.value && !iv.value.invoiceId)
async function confirmDelete() {
  if (!iv.value?._id) return
  const id = iv.value._id
  if (await run(() => planning.deleteIntervention(id), 'Devis supprimé')) emit('close')
}

function printQuote() {
  const i = iv.value
  if (!i) return
  if (laborDirty.value) { toast('Enregistrez d’abord la main d’œuvre', true); return }
  if (!printWorkshopDoc({ kind: 'devis', number: i.quoteNumber || 'Devis', date: i.dateCreated, intervention: i, totalTtc: total.value, paid: paid.value })) {
    toast('Fenêtre bloquée : autorisez les fenêtres surgissantes pour ce site', true)
  }
}

async function printInvoice() {
  const i = iv.value
  if (!i?._id) return
  // La facture est créée en base avec un numéro continu ; le même appel la
  // renvoie si elle existe déjà (réimpression, pas de doublon).
  const { data, error } = await supabase.rpc('create_invoice_for_intervention', { p_intervention: i._id })
  if (error) { toast('Facture impossible : ' + error.message, true); return }
  const inv = data as unknown as { number: string; date_issued: string; total_ttc: number; existing: boolean }
  if (inv.existing) toast('Facture déjà émise : réimpression de ' + inv.number)
  await planning.fetchAll()
  if (!printWorkshopDoc({ kind: 'facture', number: inv.number, date: inv.date_issued, intervention: planning.byId(i._id) ?? i, totalTtc: Number(inv.total_ttc), paid: paid.value })) {
    toast('Fenêtre bloquée : autorisez les fenêtres surgissantes pour ce site', true)
  }
}

// ---- Historique du client
const clientHistory = computed(() => {
  const i = iv.value
  if (!i?.clientPhone) return []
  return planning.getClientHistory(i.clientPhone).filter((h) => h._id !== i._id)
})

watch(
  () => [props.open, props.interventionId] as const,
  ([open]) => {
    if (!open) return
    tab.value = 'devis'
    panel.value = props.startPanel ?? ''
    partSearch.value = ''
    free.open = false
    cancelReason.value = ''
    deposit.value = ''
    unused.value = 'use'
    receivingId.value = ''
    loadForm()
    loadLabor()
    void margins.load(true)
  },
  { immediate: true },
)
// La main d'œuvre enregistrée ailleurs (autre poste) remplace la copie locale intacte.
watch(savedLabor, (now, before) => {
  if (JSON.stringify(labor.value) === before) labor.value = JSON.parse(now) as LaborLine[]
})
</script>

<template>
  <BaseModal :title="iv ? `${iv.clientName || 'Client'} — ${iv.vehiclePlate || 'sans plaque'}` : 'Chantier'" :open="open" max-width="780px" @close="emit('close')">
    <div v-if="!iv" class="text-center py-10 text-gray-500 text-sm">Ce chantier n'existe plus.</div>
    <template v-else>
      <!-- En-tête : état, numéro, argent -->
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <span class="badge" :class="STATUS_BADGE[iv.status]">{{ INTERVENTION_STATUS_LABELS[iv.status] }}</span>
        <span v-if="iv.quoteNumber" class="badge-ref">{{ iv.quoteNumber }}</span>
        <span v-if="accepted && missingCount" class="badge badge-orange">{{ missingCount }} à commander</span>
        <span class="ml-auto text-[13px] text-gray-500">Total <strong class="text-gray-900">{{ formatPrice(total) }}</strong><template v-if="paid"> · versé {{ formatPrice(paid) }}</template></span>
      </div>
      <div v-if="iv.status === 'annule'" class="rounded-lg bg-gray-50 border border-gray-200 p-2.5 text-[12px] text-gray-700 mb-3">
        Annulé le {{ day(iv.cancelledAt) }} : {{ iv.cancelReason || 'sans motif' }}
        <span v-if="paid > 0" class="block text-orange-700 font-semibold mt-1">{{ formatPrice(paid) }} d'acompte restent à rembourser au client.</span>
      </div>

      <!-- Onglets -->
      <div class="flex gap-1 mb-4 border-b border-gray-200">
        <button v-for="t in ([{ key: 'devis', label: 'Devis' }, { key: 'info', label: 'Informations' }, { key: 'history', label: 'Historique client' }] as const)" :key="t.key"
          class="text-xs px-3 py-2 -mb-px border-b-2 transition-colors cursor-pointer bg-transparent"
          :class="tab === t.key ? 'border-brand text-amber-600 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-900'"
          @click="tab = t.key">{{ t.label }}</button>
      </div>

      <!-- ============ Devis ============ -->
      <div v-if="tab === 'devis'" class="space-y-4">
        <p v-if="iv.status === 'devis'" class="text-[12px] text-gray-500">Devis en préparation : aucune pièce n'est bloquée. Elles seront réservées quand le client aura accepté.</p>

        <!-- Ajout d'une pièce -->
        <div v-if="editable" class="space-y-2">
          <div class="relative">
            <AppIcon name="search" class="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <input v-model="partSearch" type="search" class="input pl-9" placeholder="Ajouter une pièce du stock : référence, désignation, véhicule…" aria-label="Chercher une pièce du stock">
            <div v-if="partSearch.trim()" class="absolute left-0 right-0 top-full mt-1 card shadow-xl z-10 max-h-60 overflow-y-auto">
              <button v-for="p in searchResults" :key="p._id" type="button" class="w-full text-left px-3 py-2 hover:bg-gray-50 flex items-center gap-2 border-b border-gray-100 last:border-b-0" :disabled="busy" @click="addStockPiece(p)">
                <span class="badge-ref shrink-0">{{ formatRef(p.ref) }}</span>
                <span class="text-gray-900 text-xs truncate flex-1">{{ p.name }}</span>
                <span class="badge shrink-0" :class="p.qty > 0 ? 'badge-green' : 'badge-orange'">{{ p.qty > 0 ? 'Stock : ' + p.qty : 'À commander' }}</span>
                <span class="text-[11px] text-gray-900 font-semibold shrink-0">{{ formatPrice(p.price) }}</span>
              </button>
              <div v-if="!searchResults.length" class="p-3 text-gray-500 text-xs text-center">Aucune pièce du stock ne correspond. Ajoutez-la comme pièce hors stock.</div>
            </div>
          </div>
          <button v-if="!free.open" type="button" class="btn btn-sm btn-secondary" @click="free.open = true"><AppIcon name="plus" class="w-3.5 h-3.5" /> Pièce hors stock, à commander</button>
          <form v-else class="rounded-lg bg-gray-50 border border-gray-200 p-3 space-y-2" @submit.prevent="addFree">
            <div class="text-[12px] font-semibold text-gray-700">Pièce hors stock, commandée pour ce chantier</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input v-model="free.name" class="input" maxlength="120" placeholder="Désignation *" aria-label="Désignation">
              <input v-model="free.ref" class="input" maxlength="60" placeholder="Référence fournisseur" aria-label="Référence fournisseur">
              <select v-model="free.supplierId" class="input" aria-label="Fournisseur">
                <option value="">Fournisseur…</option>
                <option v-for="s in suppliers.active" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
              <div class="flex gap-2">
                <input v-model.number="free.qty" type="number" min="1" step="1" class="input w-20" aria-label="Quantité">
                <input v-model="free.prix" inputmode="decimal" class="input flex-1" placeholder="Prix TTC l'unité" aria-label="Prix TTC l'unité">
              </div>
            </div>
            <div class="flex gap-1.5">
              <button type="submit" class="btn btn-sm btn-primary" :disabled="busy">Ajouter au devis</button>
              <button type="button" class="btn btn-sm btn-secondary" @click="free.open = false">Fermer</button>
            </div>
          </form>
        </div>

        <!-- Lignes de pièces -->
        <div>
          <div class="text-[12px] font-semibold text-gray-700 mb-1.5">Pièces</div>
          <div v-if="!iv.parts.length" class="text-center py-5 text-gray-500 text-xs border border-dashed border-gray-200 rounded-lg">Aucune pièce sur ce devis.</div>
          <div v-else class="border border-gray-200 rounded-lg divide-y divide-gray-100">
            <div v-for="part in iv.parts" :key="part.id" class="p-2.5 space-y-1.5">
              <!-- Sur téléphone : la désignation sur une ligne, quantité et prix dessous -->
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <div class="flex items-center gap-2 min-w-0 basis-full sm:basis-0 sm:flex-1">
                  <span v-if="part.ref" class="badge-ref shrink-0">{{ part.pieceId ? formatRef(part.ref) : part.ref }}</span>
                  <span v-else class="badge badge-gray shrink-0">Hors stock</span>
                  <span class="text-gray-900 text-[13px] truncate flex-1">{{ part.name }}</span>
                </div>
                <template v-if="editable">
                  <div class="flex items-center gap-1 shrink-0">
                    <button type="button" class="icon-btn" :disabled="busy || part.qty <= Math.max(1, part.qtyUsed)" aria-label="Moins" @click="setQty(part, part.qty - 1)"><AppIcon name="minus" class="w-3.5 h-3.5" /></button>
                    <span class="text-[13px] font-semibold text-gray-900 w-6 text-center">{{ part.qty }}</span>
                    <button type="button" class="icon-btn" :disabled="busy" aria-label="Plus" @click="setQty(part, part.qty + 1)"><AppIcon name="plus" class="w-3.5 h-3.5" /></button>
                  </div>
                  <input :value="part.prixUnitaire" inputmode="decimal" class="input !w-16 sm:!w-20 !py-1 text-right text-[12px]" aria-label="Prix TTC l'unité" :disabled="busy" @change="setPrice(part, $event)">
                </template>
                <span v-else class="text-[12px] text-gray-500 shrink-0">{{ part.qty }} × {{ formatPrice(part.prixUnitaire) }}</span>
                <span class="text-[13px] font-semibold text-gray-900 shrink-0 min-w-[68px] text-right ml-auto sm:ml-0">{{ formatPrice(part.qty * part.prixUnitaire) }}</span>
                <button v-if="editable" type="button" class="icon-btn text-red-600" :disabled="busy || part.qtyUsed > 0" :title="part.qtyUsed > 0 ? 'Pièce posée : annulez d’abord sa pose' : 'Retirer du devis'" aria-label="Retirer" @click="removePart(part)"><AppIcon name="x" class="w-3.5 h-3.5" /></button>
              </div>

              <!-- Devis en préparation : ce que le stock couvrira -->
              <div v-if="iv.status === 'devis'" class="text-[11px]" :class="part.pieceId && (pieceOf(part)?.qty ?? 0) >= part.qty ? 'text-gray-500' : 'text-orange-700'">
                <template v-if="!part.pieceId">Hors stock : à commander{{ supplierName(part) ? ' chez ' + supplierName(part) : '' }} à l'acceptation.</template>
                <template v-else-if="(pieceOf(part)?.qty ?? 0) >= part.qty">En stock : {{ pieceOf(part)?.qty }}.</template>
                <template v-else>En stock : {{ pieceOf(part)?.qty ?? 0 }}. Le reste sera à commander à l'acceptation.</template>
              </div>

              <!-- Chantier accepté : où en est la pièce -->
              <div v-else class="flex flex-wrap items-center gap-1.5">
                <span v-if="part.qtyUsed" class="badge badge-green">{{ part.qtyUsed }} posée{{ part.qtyUsed > 1 ? 's' : '' }}</span>
                <span v-if="part.qtyReserved" class="badge badge-blue">{{ part.qtyReserved }} réservée{{ part.qtyReserved > 1 ? 's' : '' }}</span>
                <span v-if="partMissing(part)" class="badge" :class="part.orderedAt ? 'badge-violet' : 'badge-orange'">{{ partMissing(part) }} {{ part.orderedAt ? 'commandée' + (partMissing(part) > 1 ? 's' : '') + ' le ' + day(part.orderedAt) : 'à commander' }}</span>
                <template v-if="accepted">
                  <button v-if="part.qtyReserved" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="usePart(part, 1)"><AppIcon name="wrench" class="w-3.5 h-3.5" /> Poser{{ part.qtyReserved > 1 ? ' 1' : '' }}</button>
                  <button v-if="part.qtyReserved > 1" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="usePart(part, part.qtyReserved)">Tout poser</button>
                  <button v-if="canReserve(part)" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="reserveNow"><AppIcon name="lock" class="w-3.5 h-3.5" /> Réserver le stock arrivé</button>
                  <button v-if="partMissing(part) && !part.pieceId" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="receive(part)"><AppIcon name="package" class="w-3.5 h-3.5" /> Reçue</button>
                  <button v-if="partMissing(part)" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="toggleOrdered(part)">{{ part.orderedAt ? 'Pas encore commandée' : 'Commandée' }}</button>
                  <button v-if="part.qtyUsed" type="button" class="text-[11px] text-gray-500 underline hover:text-gray-900" :disabled="busy" @click="usePart(part, -1)">Annuler une pose</button>
                </template>
              </div>

              <!-- Réception d'une pièce commandée : son prix d'achat sert à la marge du chantier -->
              <div v-if="receivingId === part.id && partMissing(part)" class="flex flex-wrap items-end gap-2 rounded-lg bg-amber-50 border border-amber-200 p-2">
                <label class="block">
                  <span class="text-[11px] text-gray-600 block mb-0.5">Prix d'achat HT l'unité (facultatif)</span>
                  <input v-model="receiveCost" inputmode="decimal" class="input !w-32" placeholder="0,00" @keydown.enter.prevent="confirmReceive(part)">
                </label>
                <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="confirmReceive(part)">Valider la réception</button>
                <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="receivingId = ''">Annuler</button>
              </div>
            </div>
          </div>
        </div>

        <!-- Main d'œuvre -->
        <div>
          <div class="text-[12px] font-semibold text-gray-700 mb-1.5">Main d'œuvre</div>
          <div v-if="!labor.length && !laborEditable" class="text-[12px] text-gray-500">Aucune main d'œuvre.</div>
          <div v-else class="space-y-1.5">
            <div v-for="(l, idx) in labor" :key="idx" class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <input v-model="l.label" class="input min-w-0 basis-full sm:basis-0 sm:flex-1" maxlength="120" placeholder="Libellé : pose, diagnostic…" aria-label="Libellé de la main d'œuvre" :disabled="!laborEditable">
              <input v-model.number="l.qty" type="number" min="0.25" step="0.25" class="input !w-16 sm:!w-20 text-right" title="Heures ou forfaits" aria-label="Heures ou forfaits" :disabled="!laborEditable">
              <input v-model.number="l.prix" type="number" min="0" step="0.01" class="input !w-20 sm:!w-24 text-right" title="Prix TTC l'unité" aria-label="Prix TTC l'unité" :disabled="!laborEditable">
              <span class="text-[13px] font-semibold text-gray-900 shrink-0 min-w-[68px] text-right ml-auto sm:ml-0">{{ formatPrice((Number(l.qty) || 0) * (Number(l.prix) || 0)) }}</span>
              <button v-if="laborEditable" type="button" class="icon-btn text-red-600" aria-label="Retirer la ligne" @click="labor.splice(idx, 1)"><AppIcon name="x" class="w-3.5 h-3.5" /></button>
            </div>
            <div v-if="laborEditable" class="flex flex-wrap items-center gap-1.5">
              <button type="button" class="btn btn-sm btn-secondary" @click="addLabor"><AppIcon name="plus" class="w-3.5 h-3.5" /> Ligne de main d'œuvre</button>
              <template v-if="laborDirty">
                <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="saveLabor">Enregistrer la main d'œuvre</button>
                <button type="button" class="btn btn-sm btn-secondary" @click="loadLabor">Annuler</button>
                <span class="text-[11px] text-orange-700">Modifications non enregistrées</span>
              </template>
            </div>
          </div>
        </div>

        <!-- Totaux -->
        <dl class="rounded-lg bg-gray-50 border border-gray-200 p-3 grid grid-cols-[1fr_auto] gap-y-1 text-[13px]">
          <dt class="text-gray-500">Pièces</dt><dd class="text-right text-gray-900">{{ formatPrice(sumParts) }}</dd>
          <dt class="text-gray-500">Main d'œuvre</dt><dd class="text-right text-gray-900">{{ formatPrice(sumLabor) }}</dd>
          <dt class="font-bold text-gray-900 border-t border-gray-200 pt-1.5 mt-0.5">Total TTC</dt><dd class="text-right font-bold text-gray-900 border-t border-gray-200 pt-1.5 mt-0.5">{{ formatPrice(total) }}</dd>
          <template v-if="paid || accepted || iv.status === 'done'">
            <dt class="text-gray-500">Déjà versé</dt><dd class="text-right text-gray-900">{{ formatPrice(paid) }}</dd>
            <dt class="font-semibold" :class="due > 0 ? 'text-orange-700' : 'text-green-700'">Reste à payer</dt><dd class="text-right font-semibold" :class="due > 0 ? 'text-orange-700' : 'text-green-700'">{{ formatPrice(Math.max(due, 0)) }}</dd>
          </template>
        </dl>

        <!-- Marge : administrateur et responsable seulement -->
        <dl v-if="marginOfJob && iv.status !== 'devis'" class="rounded-lg border border-gray-200 p-3 grid grid-cols-[1fr_auto] gap-y-1 text-[12px]">
          <dt class="col-span-2 text-[11px] font-semibold text-gray-500 uppercase tracking-wide mb-0.5">Marge du chantier (non visible par l'équipe)</dt>
          <template v-if="marginOfJob.revenueHT > 0.005 || marginOfJob.unknownLines">
            <dt class="text-gray-500">Pièces posées, vendues HT</dt><dd class="text-right text-gray-900">{{ formatPrice(marginOfJob.revenueHT) }}</dd>
            <dt class="text-gray-500">Coût d'achat HT</dt><dd class="text-right text-gray-900">{{ formatPrice(marginOfJob.cost) }}</dd>
            <dt class="font-semibold" :class="marginOfJob.margin < 0 ? 'text-red-700' : 'text-green-700'">Marge sur les pièces</dt>
            <dd class="text-right font-semibold" :class="marginOfJob.margin < 0 ? 'text-red-700' : 'text-green-700'">{{ formatPrice(marginOfJob.margin) }} ({{ formatRate(marginOfJob.rate) }})</dd>
            <template v-if="marginOfJob.unknownRevenueHT > 0.005">
              <dt class="text-orange-700">Pièces au coût inconnu, hors marge</dt><dd class="text-right text-orange-700">{{ formatPrice(marginOfJob.unknownRevenueHT) }}</dd>
            </template>
          </template>
          <dt v-else class="col-span-2 text-gray-500">Aucune pièce posée pour l'instant.</dt>
          <dt class="text-gray-500">Main d'œuvre HT</dt><dd class="text-right text-gray-900">{{ formatPrice(marginOfJob.laborHT) }}</dd>
        </dl>

        <!-- Panneaux d'action -->
        <div v-if="panel" ref="panelBox" class="space-y-4">
        <div v-if="panel === 'accept'" class="rounded-lg bg-amber-50 border border-amber-200 p-3 space-y-2.5">
          <div class="text-[13px] font-semibold text-gray-900">Le client accepte le devis</div>
          <p class="text-[12px] text-gray-700 leading-snug">
            {{ acceptPreview.reserved }} pièce{{ acceptPreview.reserved > 1 ? 's seront réservées' : ' sera réservée' }} : plus vendable{{ acceptPreview.reserved > 1 ? 's' : '' }} au comptoir ni en ligne, mais toujours sur l'étagère.
            <template v-if="acceptPreview.missing"> {{ acceptPreview.missing }} pièce{{ acceptPreview.missing > 1 ? 's partiront' : ' partira' }} dans la liste « à commander ».</template>
          </p>
          <div class="flex flex-wrap items-end gap-2">
            <label class="block">
              <span class="text-[11px] text-gray-500 block mb-0.5">Acompte (facultatif)</span>
              <input v-model="deposit" inputmode="decimal" class="input !w-32" placeholder="0,00">
            </label>
            <div v-if="deposit.trim()" class="flex flex-wrap gap-1">
              <button v-for="[k, l] in PAYMENTS" :key="k" type="button" class="btn btn-sm" :class="payment === k ? 'btn-primary' : 'btn-secondary'" @click="payment = k">{{ l }}</button>
            </div>
          </div>
          <div class="flex gap-1.5">
            <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="confirmAccept">{{ busy ? 'Enregistrement…' : 'Confirmer l’acceptation' }}</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="panel = ''">Pas maintenant</button>
          </div>
        </div>

        <div v-if="panel === 'cancel'" class="rounded-lg bg-red-50 border border-red-200 p-3 space-y-2">
          <div class="text-[13px] font-semibold text-red-800">{{ iv.status === 'devis' ? 'Le client refuse le devis' : 'Annuler ce chantier' }}</div>
          <p v-if="iv.status !== 'devis'" class="text-[12px] text-red-800 leading-snug">Les pièces réservées redeviennent vendables.<template v-if="paid > 0"> L'acompte de {{ formatPrice(paid) }} restera à rembourser.</template></p>
          <input v-model="cancelReason" class="input" maxlength="200" placeholder="Motif (obligatoire)">
          <div class="flex gap-1.5">
            <button type="button" class="btn btn-sm btn-danger" :disabled="busy" @click="confirmCancel">{{ iv.status === 'devis' ? 'Confirmer le refus' : 'Confirmer l’annulation' }}</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="panel = ''">Garder</button>
          </div>
        </div>

        <div v-if="panel === 'pay'" class="rounded-lg bg-gray-50 border border-gray-200 p-3 space-y-2.5">
          <div class="text-[13px] font-semibold text-gray-900">{{ payRefund ? 'Rembourser le client' : iv.status === 'done' ? 'Encaisser le règlement' : 'Encaisser un acompte' }}</div>
          <div class="flex flex-wrap items-end gap-2">
            <label class="block">
              <span class="text-[11px] text-gray-500 block mb-0.5">Montant</span>
              <input v-model="payAmount" inputmode="decimal" class="input !w-32" placeholder="0,00">
            </label>
            <div class="flex flex-wrap gap-1">
              <button v-for="[k, l] in PAYMENTS" :key="k" type="button" class="btn btn-sm" :class="payment === k ? 'btn-primary' : 'btn-secondary'" @click="payment = k">{{ l }}</button>
            </div>
          </div>
          <label v-if="canOverride && paid > 0 && iv.status !== 'annule'" class="flex items-center gap-2 text-[12px] text-gray-700">
            <input v-model="payRefund" type="checkbox"> C'est un remboursement (sortie de caisse)
          </label>
          <p class="text-[11px] text-gray-500">{{ payRefund ? 'Le remboursement est écrit dans la caisse du jour, en négatif.' : 'L’encaissement est écrit dans la caisse du jour.' }}</p>
          <div class="flex gap-1.5">
            <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="confirmPay">{{ payRefund ? 'Rembourser' : 'Encaisser' }}</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="panel = ''">Fermer</button>
          </div>
        </div>

        <div v-if="panel === 'close'" class="rounded-lg bg-green-50 border border-green-200 p-3 space-y-2.5">
          <div class="text-[13px] font-semibold text-gray-900">Terminer le chantier</div>
          <p v-if="missingCount" class="text-[12px] text-orange-700 leading-snug">Il reste {{ missingCount }} pièce{{ missingCount > 1 ? 's' : '' }} à commander ou à recevoir. Retirez ces lignes ou réceptionnez les pièces avant de terminer.</p>
          <template v-else>
            <div v-if="reservedCount" class="space-y-1.5">
              <p class="text-[12px] text-gray-700">{{ reservedCount }} pièce{{ reservedCount > 1 ? 's réservées ne sont pas notées' : ' réservée n’est pas notée' }} comme posée{{ reservedCount > 1 ? 's' : '' }}.</p>
              <label class="flex items-center gap-2 text-[12px] text-gray-800"><input v-model="unused" type="radio" value="use"> {{ reservedCount > 1 ? 'Elles ont été posées : les sortir du stock' : 'Elle a été posée : la sortir du stock' }}</label>
              <label class="flex items-center gap-2 text-[12px] text-gray-800"><input v-model="unused" type="radio" value="release"> {{ reservedCount > 1 ? 'Elles n’ont pas servi : les remettre en vente et les retirer du chantier' : 'Elle n’a pas servi : la remettre en vente et la retirer du chantier' }}</label>
            </div>
            <p v-else class="text-[12px] text-gray-700">Toutes les pièces sont posées.</p>
            <p v-if="due > 0" class="text-[12px] text-gray-500">Il restera {{ formatPrice(due) }} à encaisser.</p>
          </template>
          <div class="flex gap-1.5">
            <button type="button" class="btn btn-sm btn-primary" :disabled="busy || missingCount > 0" @click="confirmClose">Confirmer la fin du chantier</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="panel = ''">Pas encore</button>
          </div>
        </div>

        <div v-if="panel === 'delete'" class="rounded-lg bg-red-50 border border-red-200 p-3 space-y-2">
          <div class="text-[12px] text-red-800">Supprimer ce devis et ses lignes ? Le numéro {{ iv.quoteNumber }} ne sera pas réattribué.</div>
          <div class="flex gap-1.5">
            <button type="button" class="btn btn-sm btn-danger" :disabled="busy" @click="confirmDelete">Supprimer</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="panel = ''">Garder</button>
          </div>
        </div>
        </div>

        <!-- Actions selon l'état -->
        <div class="flex flex-wrap items-center gap-1.5 pt-3 border-t border-gray-200">
          <template v-if="iv.status === 'devis'">
            <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="panel = 'accept'"><AppIcon name="check" class="w-3.5 h-3.5" /> Accepter le devis</button>
            <button type="button" class="btn btn-sm btn-secondary" @click="printQuote"><AppIcon name="printer" class="w-3.5 h-3.5" /> Imprimer le devis</button>
            <button type="button" class="btn btn-sm btn-secondary text-red-600" :disabled="busy" @click="panel = 'cancel'">Refuser</button>
          </template>
          <template v-else-if="accepted">
            <button v-if="iv.status === 'todo'" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="move('in_progress', 'Chantier en cours')">Démarrer</button>
            <button v-else type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="move('todo', 'Chantier remis à faire')">Remettre à faire</button>
            <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="panel = 'close'"><AppIcon name="check-circle" class="w-3.5 h-3.5" /> Terminer</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="openPay()"><AppIcon name="cash" class="w-3.5 h-3.5" /> Encaisser</button>
            <button type="button" class="btn btn-sm btn-secondary" @click="printQuote"><AppIcon name="printer" class="w-3.5 h-3.5" /> Devis</button>
            <button type="button" class="btn btn-sm btn-secondary text-red-600" :disabled="busy" @click="panel = 'cancel'">Annuler le chantier</button>
          </template>
          <template v-else-if="iv.status === 'done'">
            <button type="button" class="btn btn-sm btn-primary" @click="printInvoice"><AppIcon name="file" class="w-3.5 h-3.5" /> Facture</button>
            <button v-if="due > 0" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="openPay()"><AppIcon name="cash" class="w-3.5 h-3.5" /> Encaisser le solde</button>
            <button v-else-if="canOverride && paid > 0" type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="openPay(true)">Rembourser</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="move('in_progress', 'Chantier rouvert')">Rouvrir</button>
          </template>
          <template v-else>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="reopenQuote">Rouvrir en devis</button>
            <button v-if="canOverride && paid > 0" type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="openPay(true)">Rembourser l'acompte</button>
          </template>
          <button v-if="deletable" type="button" class="btn btn-sm btn-secondary text-red-600 ml-auto" :disabled="busy" @click="panel = 'delete'"><AppIcon name="trash" class="w-3.5 h-3.5" /> Supprimer</button>
        </div>
      </div>

      <!-- ============ Informations ============ -->
      <form v-else-if="tab === 'info'" class="space-y-3" @submit.prevent="saveInfo">
        <div class="text-[12px] font-semibold text-gray-700">Client</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Nom</span><input v-model="form.clientName" type="text" class="input"></label>
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Téléphone</span><input v-model="form.clientPhone" type="tel" class="input"></label>
        </div>
        <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">E-mail</span><input v-model="form.clientEmail" type="email" class="input"></label>

        <div class="text-[12px] font-semibold text-gray-700 pt-1">Véhicule</div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Marque</span><input v-model="form.vehicleMake" type="text" class="input"></label>
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Modèle</span><input v-model="form.vehicleModel" type="text" class="input"></label>
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Immatriculation</span><input v-model="form.vehiclePlate" type="text" class="input uppercase"></label>
        </div>

        <div class="text-[12px] font-semibold text-gray-700 pt-1">Travaux</div>
        <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Description (reprise sur le devis)</span><textarea v-model="form.description" rows="3" class="input resize-none" /></label>
        <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Notes internes</span><textarea v-model="form.notes" rows="2" class="input resize-none" /></label>
        <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Date prévue</span><input v-model="form.dateScheduled" type="date" class="input"></label>

        <div class="flex flex-wrap gap-4 text-[11px] text-gray-500 pt-2 border-t border-gray-200">
          <span>Créé le {{ day(iv.dateCreated) }}</span>
          <span v-if="iv.acceptedAt">Accepté le {{ day(iv.acceptedAt) }}</span>
          <span v-if="iv.dateDone">Terminé le {{ day(iv.dateDone) }}</span>
        </div>
        <div class="flex justify-end">
          <button type="submit" class="btn btn-primary" :disabled="busy">{{ busy ? 'Enregistrement…' : 'Enregistrer' }}</button>
        </div>
      </form>

      <!-- ============ Historique client ============ -->
      <div v-else class="space-y-2">
        <div v-if="!iv.clientPhone" class="text-center py-6 text-gray-500 text-xs">Renseignez un numéro de téléphone pour retrouver les chantiers de ce client.</div>
        <div v-else-if="!clientHistory.length" class="text-center py-6 text-gray-500 text-xs">Aucun chantier terminé pour ce client.</div>
        <div v-for="h in clientHistory" :key="h._id" class="bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5">
          <div class="flex items-start justify-between mb-1">
            <span class="text-gray-900 text-xs font-semibold">{{ h.vehicleMake }} {{ h.vehicleModel }} <span class="text-gray-500 font-normal">{{ h.vehiclePlate }}</span></span>
            <span class="badge-ref">{{ h.quoteNumber }}</span>
          </div>
          <div class="text-gray-500 text-xs mb-1">{{ h.description }}</div>
          <div class="flex items-center justify-between text-[11px] text-gray-500">
            <span>Terminé le {{ day(h.dateDone) }}</span>
            <span>{{ h.parts.length }} pièce{{ h.parts.length > 1 ? 's' : '' }} · {{ formatPrice(h.estimatedTotal) }}</span>
          </div>
        </div>
      </div>
    </template>
  </BaseModal>
</template>
