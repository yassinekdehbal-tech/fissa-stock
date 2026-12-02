<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useStockStore } from '@/stores/stock'
import { useSuppliersStore } from '@/stores/suppliers'
import { usePublicationsStore } from '@/stores/publications'
import { useReceiptsStore, parseCost } from '@/stores/receipts'
import { useSupplierReturnsStore } from '@/stores/supplierReturns'
import { useToast } from '@/composables/useToast'
import { formatRef } from '@/utils/format'
import BaseModal from '@/components/ui/BaseModal.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import type { Piece, SupplierReturnReason } from '@/types'
import { SUPPLIER_RETURN_REASON_LABELS } from '@/types'

/**
 * Mise en retour fournisseur d'une pièce.
 *  - `piece` fourni (fiche produit) : la pièce est imposée ;
 *  - sinon on cherche une pièce du stock, ou on saisit une pièce jamais
 *    référencée (reçue par erreur et renvoyée sans passer par le stock) ;
 *  - `returnId` fourni : la pièce rejoint ce bon en préparation.
 * La pièce sort du stock vendable dès la validation.
 */
const props = defineProps<{ open: boolean; piece?: Piece | null; returnId?: string }>()
const emit = defineEmits<{ close: []; done: [returnId: string] }>()

const stock = useStockStore()
const suppliers = useSuppliersStore()
const pub = usePublicationsStore()
const receipts = useReceiptsStore()
const returns = useSupplierReturnsStore()
const { toast } = useToast()

const REASONS = Object.keys(SUPPLIER_RETURN_REASON_LABELS) as SupplierReturnReason[]

type Mode = 'stock' | 'free'
const mode = ref<Mode>('stock')
const search = ref('')
const picked = ref<Piece | null>(null)
const freeRef = ref('')
const freeName = ref('')
const supplierId = ref('')
const qty = ref(1)
const reason = ref<SupplierReturnReason>('erreur-commande')
const reasonNote = ref('')
const unitCost = ref<number | ''>('')
const purchaseDoc = ref('')
const saving = ref(false)

const targetReturn = computed(() => (props.returnId ? returns.byId(props.returnId) : undefined))
/** Pièce concernée : celle de la fiche produit, sinon celle choisie dans la recherche. */
const current = computed<Piece | null>(() => {
  const base = props.piece ?? picked.value
  // On relit la pièce dans le stock pour avoir sa quantité à jour
  return base ? stock.pieces.find((p) => p._id === base._id) ?? base : null
})
const isFree = computed(() => !props.piece && mode.value === 'free')

/** Fournisseur déduit : celui du bon visé, sinon celui de la fiche pièce. */
const knownSupplier = computed(() => {
  if (targetReturn.value) return suppliers.items.find((s) => s.id === targetReturn.value!.supplierId)
  return current.value ? suppliers.byName(current.value.supplier) : undefined
})
const needsSupplier = computed(() => !knownSupplier.value)
const supplier = computed(() => knownSupplier.value ?? suppliers.items.find((s) => s.id === supplierId.value))
/** Bon en préparation que la pièce va rejoindre (sinon un nouveau bon est créé). */
const openReturn = computed(() => targetReturn.value ?? (supplier.value ? returns.openFor(supplier.value.id) : undefined))

const results = computed(() => {
  const q = search.value.trim()
  if (q.length < 2) return []
  return stock.activePieces.filter((p) => p.qty > 0 && stock.matchesQuery(p, q)).slice(0, 8)
})

const maxQty = computed(() => (isFree.value ? 999 : current.value?.qty ?? 0))
const liveChannels = computed(() => (current.value?._id && qty.value >= maxQty.value ? pub.liveChannels(current.value._id) : []))

function reset() {
  mode.value = 'stock'
  search.value = ''
  picked.value = null
  freeRef.value = ''
  freeName.value = ''
  supplierId.value = ''
  qty.value = 1
  reason.value = 'erreur-commande'
  reasonNote.value = ''
  unitCost.value = ''
  purchaseDoc.value = ''
}
watch(() => props.open, (o) => { if (o) reset() })

// Prix d'achat et BL de la dernière réception, proposés (lecture réservée
// aux comptes qui gèrent le stock : silencieux pour les autres).
let prefillSeq = 0
watch(() => [props.open, current.value?._id] as const, async ([open, id]) => {
  const seq = ++prefillSeq
  unitCost.value = ''
  purchaseDoc.value = ''
  qty.value = 1
  if (!open || !id) return
  try {
    const last = await receipts.lastFor(id)
    if (seq !== prefillSeq || !last) return
    if (last.unitCost !== null) unitCost.value = last.unitCost
    purchaseDoc.value = last.docRef
  } catch { /* pas de droit de lecture sur les achats */ }
}, { immediate: true })

function pick(p: Piece) {
  picked.value = p
  search.value = ''
}

async function submit() {
  if (isFree.value) {
    if (!freeRef.value.trim()) { toast('La référence de la pièce est requise', true); return }
  } else if (!current.value?._id) {
    toast('Choisissez la pièce à retourner', true); return
  }
  if (!supplier.value) { toast('Choisissez le fournisseur du retour', true); return }
  if (qty.value < 1 || qty.value > maxQty.value) { toast(`Quantité invalide (max ${maxQty.value})`, true); return }
  if (reason.value === 'autre' && !reasonNote.value.trim()) { toast('Précisez le motif du retour', true); return }
  saving.value = true
  try {
    const r = await returns.add({
      pieceId: isFree.value ? undefined : current.value!._id,
      ref: isFree.value ? freeRef.value.trim().toUpperCase() : undefined,
      name: isFree.value ? freeName.value.trim() : undefined,
      qty: qty.value,
      reason: reason.value,
      reasonNote: reasonNote.value.trim(),
      unitCost: parseCost(unitCost.value),
      purchaseDoc: purchaseDoc.value.trim(),
      returnId: props.returnId,
      supplierId: supplier.value.id,
    })
    if (r.delistFailed.length) toast(`Mis en retour sur ${r.number}. Annonce à retirer à la main : ${r.delistFailed.join(', ')}`, true)
    else toast(`✓ Mis en retour sur le bon ${r.number}`)
    emit('done', r.returnId)
    emit('close')
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <BaseModal title="Retour au fournisseur" :open="open" max-width="520px" @close="emit('close')">
    <div class="space-y-3">
      <!-- Pièce -->
      <template v-if="!piece">
        <div class="flex rounded-xl bg-gray-100 p-1 text-[12px] font-semibold">
          <button type="button" class="flex-1 py-2 rounded-lg transition-colors" :class="mode === 'stock' ? 'bg-brand text-gray-900' : 'text-gray-500'" @click="mode = 'stock'">Pièce du stock</button>
          <button type="button" class="flex-1 py-2 rounded-lg transition-colors" :class="mode === 'free' ? 'bg-brand text-gray-900' : 'text-gray-500'" @click="mode = 'free'; picked = null">Pièce non référencée</button>
        </div>
        <template v-if="mode === 'stock' && !current">
          <div class="relative">
            <AppIcon name="search" class="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <input v-model="search" type="search" placeholder="Référence, désignation, réf. fournisseur…" class="input pl-9">
          </div>
          <div v-if="results.length" class="border border-gray-200 rounded-lg divide-y divide-gray-100 max-h-64 overflow-y-auto">
            <button v-for="p in results" :key="p._id" type="button" class="w-full flex items-center gap-2 p-2.5 text-left hover:bg-gray-50" @click="pick(p)">
              <span class="badge-ref">{{ formatRef(p.ref) }}</span>
              <span class="flex-1 min-w-0"><span class="block text-[13px] text-gray-900 truncate">{{ p.name }}</span><span class="block text-[11px] text-gray-500 truncate">{{ p.supplier || 'Sans fournisseur' }}<template v-if="p.supplierRef"> · {{ p.supplierRef }}</template></span></span>
              <span class="text-[11px] text-gray-500 shrink-0">{{ p.qty }} en stock</span>
            </button>
          </div>
          <p v-else-if="search.trim().length >= 2" class="text-[12px] text-gray-500">Aucune pièce en stock ne correspond.</p>
        </template>
        <div v-if="mode === 'free'" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="flex flex-col gap-1"><label class="label">Référence <span class="text-red-500">*</span></label><input v-model="freeRef" class="input font-mono uppercase placeholder:normal-case" placeholder="Réf. du fournisseur" autocapitalize="characters"></div>
          <div class="flex flex-col gap-1"><label class="label">Désignation</label><input v-model="freeName" class="input" placeholder="Disque de frein avant"></div>
          <p class="sm:col-span-2 text-[11px] text-gray-500 leading-snug -mt-1">Pour une pièce reçue par erreur et renvoyée sans être entrée en stock : le retour est suivi, sans mouvement de stock.</p>
        </div>
      </template>

      <div v-if="current && !isFree" class="flex items-center gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
        <span class="w-12 h-12 thumb bg-white"><img v-if="current.photo" :src="current.photo" class="w-full h-full object-cover" alt=""><AppIcon v-else name="package" class="w-4 h-4" /></span>
        <div class="min-w-0 flex-1">
          <span class="badge-ref">{{ formatRef(current.ref) }}</span>
          <div class="text-[13px] font-semibold text-gray-900 truncate">{{ current.name }}</div>
          <div class="text-[11px] text-gray-500 truncate">{{ current.qty }} en stock<template v-if="current.supplierRef"> · réf. fournisseur {{ current.supplierRef }}</template></div>
        </div>
        <button v-if="!piece" type="button" class="icon-btn" title="Changer de pièce" @click="picked = null"><AppIcon name="x" class="w-4 h-4" /></button>
      </div>

      <template v-if="current || isFree">
        <!-- Fournisseur -->
        <div v-if="needsSupplier" class="flex flex-col gap-1">
          <label class="label">Fournisseur <span class="text-red-500">*</span></label>
          <select v-model="supplierId" class="input">
            <option value="">Choisir…</option>
            <option v-for="s in suppliers.active" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
          <span v-if="current && current.supplier" class="text-[11px] text-gray-500">« {{ current.supplier }} » n'est pas dans la liste des fournisseurs.</span>
        </div>
        <div v-else class="text-[13px] text-gray-700">Fournisseur : <strong class="text-gray-900">{{ supplier?.name }}</strong></div>

        <div class="grid grid-cols-2 gap-3">
          <div class="flex flex-col gap-1">
            <label class="label">Quantité à retourner</label>
            <div class="qty-stepper self-start">
              <button type="button" :disabled="qty <= 1" @click="qty = Math.max(1, qty - 1)" aria-label="Moins"><AppIcon name="minus" class="w-4 h-4" /></button>
              <span>{{ qty }}</span>
              <button type="button" :disabled="qty >= maxQty" @click="qty = Math.min(maxQty, qty + 1)" aria-label="Plus"><AppIcon name="plus" class="w-4 h-4" /></button>
            </div>
          </div>
          <div class="flex flex-col gap-1">
            <label class="label">Motif <span class="text-red-500">*</span></label>
            <select v-model="reason" class="input"><option v-for="r in REASONS" :key="r" :value="r">{{ SUPPLIER_RETURN_REASON_LABELS[r] }}</option></select>
          </div>
        </div>
        <div class="flex flex-col gap-1">
          <label class="label">Précision <span v-if="reason === 'autre'" class="text-red-500">*</span></label>
          <input v-model="reasonNote" class="input" placeholder="Ex. : commandé pour une 308 phase 1, reçu phase 2">
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="flex flex-col gap-1"><label class="label">Prix d'achat unitaire HT (€)</label><input v-model="unitCost" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" class="input"></div>
          <div class="flex flex-col gap-1"><label class="label">N° de BL ou de facture d'achat</label><input v-model="purchaseDoc" class="input font-mono" placeholder="BL-123456"></div>
        </div>
        <p class="text-[11px] text-gray-500 leading-snug -mt-1">Le prix d'achat donne l'avoir attendu ; le n° de BL ou de facture permet de pointer avec le fournisseur.</p>

        <div class="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-[12px] text-gray-700 leading-snug space-y-1">
          <div v-if="!isFree"><strong>La pièce sort du stock vendable tout de suite.</strong> Elle reste au magasin jusqu'au passage du livreur, qui validera sa remise en scannant sa référence.</div>
          <div v-if="openReturn">Elle rejoint le bon en préparation <span class="font-mono font-semibold">{{ openReturn.number }}</span>.</div>
          <div v-else-if="supplier">Un nouveau bon de retour sera créé pour {{ supplier.name }}.</div>
          <div v-if="liveChannels.length" class="text-orange-700">Le stock tombe à zéro : l'annonce sera retirée de {{ liveChannels.map((c) => c.label).join(', ') }}.</div>
        </div>
      </template>
    </div>

    <div class="flex gap-2 mt-4 justify-end">
      <button class="btn btn-secondary" @click="emit('close')">Annuler</button>
      <button class="btn btn-primary" :disabled="saving || (!current && !isFree)" @click="submit"><AppIcon name="undo" class="w-4 h-4" /> {{ saving ? 'Enregistrement…' : 'Mettre en retour' }}</button>
    </div>
  </BaseModal>
</template>
