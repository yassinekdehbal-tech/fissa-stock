<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useStockStore } from '@/stores/stock'
import { useAuthStore } from '@/stores/auth'
import { useCartStore } from '@/stores/cart'
import { useToast } from '@/composables/useToast'
import AppIcon from '@/components/ui/AppIcon.vue'
import BaseModal from '@/components/ui/BaseModal.vue'
import BarcodeLabelModal from '@/components/stock/BarcodeLabelModal.vue'
import HandwrittenRefModal from '@/components/stock/HandwrittenRefModal.vue'
import PieceEditModal from '@/components/stock/PieceEditModal.vue'
import PiecePublishPanel from '@/components/multidiffusion/PiecePublishPanel.vue'
import { useCategoriesStore } from '@/stores/categories'
import { useReceiptsStore, parseCost } from '@/stores/receipts'
import { useSupplierReturnsStore } from '@/stores/supplierReturns'
import { usePlanningStore } from '@/stores/planning'
import { useVehiclesStore } from '@/stores/vehicles'
import ReturnToSupplierModal from '@/components/returns/ReturnToSupplierModal.vue'
import { formatPrice } from '@/utils/format'
import { SOURCE_LABELS } from '@/types'
import type { StockReceipt } from '@/types'

/** Fiche produit : photo, identifiants, stock, prix, actions (sortir / modifier / étiquette). */
const route = useRoute()
const router = useRouter()
const stock = useStockStore()
const cats = useCategoriesStore()
const auth = useAuthStore()
const cart = useCartStore()
const receipts = useReceiptsStore()
const supplierReturns = useSupplierReturnsStore()
const planning = usePlanningStore()
const vehicles = useVehiclesStore()
const { toast } = useToast()

const piece = computed(() => stock.pieces.find(p => p._id === route.params.id))
const canEdit = computed(() => auth.isAdmin || auth.hasPerm('magasinier'))
// Véhicule démonté d'où vient la pièce : visible par l'administrateur et le responsable
watch(() => vehicles.canSee, (can) => { if (can) void vehicles.load() }, { immediate: true })
const donorVehicle = computed(() => {
  const id = piece.value?._id ? vehicles.vehicleOf[piece.value._id] : undefined
  return id ? vehicles.byId(id) : undefined
})
const canSell = computed(() => auth.hasPerm('vendeur'))
const canPublish = computed(() => auth.isAdmin || auth.hasPerm('vendeur'))
/** Prix d'achat et réceptions : réservés à ceux qui gèrent le stock et les comptes. */
const canSeePurchases = computed(() => auth.isAdmin || auth.hasPerm('magasinier') || auth.hasPerm('responsable'))
const canReturn = canSeePurchases

/** Chantiers qui tiennent cette pièce : elle est sur l'étagère mais plus en vente. */
const reservedTitle = computed(() =>
  planning.reservedFor(piece.value?._id).map((r) => `${r.part.qtyReserved} pour ${r.intervention.clientName} (${r.intervention.quoteNumber})`).join(', ') || 'Réservée pour un chantier accepté',
)

const SOURCES = SOURCE_LABELS as Record<string, string>
/** Photo affichée en grand (galerie : la principale par défaut). */
const photoIndex = ref(0)
const gallery = computed(() => piece.value ? (piece.value.photos?.length ? piece.value.photos : piece.value.photo ? [piece.value.photo] : []) : [])
const mainPhoto = computed(() => gallery.value[photoIndex.value] ?? gallery.value[0] ?? '')

const editOpen = ref(false)
const labelOpen = ref(false)
const handwrittenOpen = ref(false)

// Sortie de stock : quantité puis panier
const outOpen = ref(false)
const outQty = ref(1)
const inCart = computed(() => piece.value ? cart.items.find(i => i.piece._id === piece.value!._id) : undefined)
const maxQty = computed(() => piece.value ? Math.max(0, piece.value.qty - (inCart.value?.qty || 0)) : 0)

function openOut() { outQty.value = 1; outOpen.value = true }
function confirmOut() {
  if (!piece.value) return
  if (outQty.value < 1 || outQty.value > maxQty.value) { toast(`Quantité invalide (max ${maxQty.value})`, true); return }
  cart.add(piece.value, outQty.value, piece.value.price || 0)
  outOpen.value = false
  toast(`✓ ${piece.value.ref} ajouté au panier`)
  void router.push('/panier')
}

// --- Achats : réceptions de la pièce, réapprovisionnement ---------------------
const purchases = ref<StockReceipt[]>([])
async function loadPurchases() {
  const pid = piece.value?._id
  if (!pid || !canSeePurchases.value) { purchases.value = []; return }
  try { purchases.value = await receipts.listFor(pid) } catch { purchases.value = [] }
}
watch(() => [piece.value?._id, canSeePurchases.value], () => { void loadPurchases() }, { immediate: true })

const receiveOpen = ref(false)
const receiveQty = ref(1)
const receiveCost = ref<number | ''>('')
const receiveDoc = ref('')
const receiving = ref(false)
function openReceive() {
  receiveQty.value = 1
  // Dernier prix d'achat connu proposé, le n° de BL est propre à chaque livraison
  receiveCost.value = purchases.value[0]?.unitCost ?? ''
  receiveDoc.value = ''
  receiveOpen.value = true
}
async function confirmReceive() {
  if (!piece.value?._id) return
  if (!(receiveQty.value >= 1)) { toast('Quantité invalide', true); return }
  receiving.value = true
  try {
    const total = await receipts.receive(piece.value._id, receiveQty.value, parseCost(receiveCost.value), receiveDoc.value)
    receiveOpen.value = false
    toast(`✓ ${receiveQty.value} reçue${receiveQty.value > 1 ? 's' : ''} : ${total} en stock`)
    await loadPurchases()
  } catch (e) {
    toast('Erreur : ' + (e instanceof Error ? e.message : String(e)), true)
  } finally {
    receiving.value = false
  }
}

// --- Retour fournisseur --------------------------------------------------------
const returnOpen = ref(false)
/** Quantité déjà partie ou en partance chez le fournisseur, et le bon concerné. */
const pendingReturnQty = computed(() => (piece.value?._id ? supplierReturns.pendingQtyFor(piece.value._id) : 0))
const pendingReturn = computed(() => supplierReturns.returns.find((r) => (r.status === 'preparation' || r.status === 'remis') && r.lines.some((l) => l.pieceId === piece.value?._id)))

function etatClass(etat: string) {
  if (etat === 'Très bon état' || etat === 'Neuf') return 'badge-green'
  if (etat === 'Bon état') return 'badge-blue'
  if (etat === 'État moyen') return 'badge-amber'
  return 'badge-gray'
}
</script>

<template>
  <div class="max-w-[760px] mx-auto space-y-3">
    <div v-if="stock.loading && !piece" class="text-center py-16 text-gray-500 text-sm">Chargement…</div>
    <div v-else-if="!piece" class="card text-center py-16 text-gray-500 text-sm">
      Pièce introuvable.
      <div class="mt-3"><router-link to="/stock" class="btn btn-secondary btn-sm">Retour au stock</router-link></div>
    </div>

    <template v-else>
      <!-- En-tête (desktop) -->
      <div class="hidden lg:flex items-center gap-3">
        <router-link to="/stock" class="icon-btn border-gray-200 bg-white w-9 h-9" title="Retour au stock"><AppIcon name="arrow-left" class="w-4 h-4" /></router-link>
        <div class="flex-1 min-w-0">
          <h1 class="page-title">{{ piece.ref }}</h1>
          <p class="page-subtitle">Fiche produit</p>
        </div>
        <button v-if="canEdit" class="btn btn-secondary" @click="labelOpen = true"><AppIcon name="tag" class="w-4 h-4" /> Étiquette</button>
        <button v-if="canEdit" class="btn btn-secondary" @click="handwrittenOpen = true" title="Référence à écrire à la main"><AppIcon name="edit" class="w-4 h-4" /> Réf. à écrire</button>
        <button v-if="canEdit" class="btn btn-primary" @click="editOpen = true"><AppIcon name="edit" class="w-4 h-4" /> Modifier</button>
      </div>

      <!-- Photos -->
      <div class="card overflow-hidden relative">
        <div class="aspect-[4/3] lg:aspect-[16/7] bg-gray-100 flex items-center justify-center text-gray-300">
          <img v-if="mainPhoto" :src="mainPhoto" class="w-full h-full object-cover" :alt="piece.name" @error="($event.target as HTMLImageElement).style.display = 'none'">
          <AppIcon v-else name="image" class="w-12 h-12" />
        </div>
        <div v-if="gallery.length > 1" class="flex gap-1.5 p-2 overflow-x-auto bg-white border-t border-gray-100">
          <button v-for="(url, i) in gallery" :key="url + i" type="button" class="w-14 h-14 thumb shrink-0 border-2" :class="i === photoIndex ? 'border-brand' : 'border-transparent'" @click="photoIndex = i" :aria-label="`Photo ${i + 1}`"><img :src="url" class="w-full h-full object-cover" alt=""></button>
        </div>
        <button v-if="canEdit" class="absolute top-3 right-3 w-9 h-9 rounded-full bg-white/90 shadow text-gray-700 flex items-center justify-center hover:bg-white lg:hidden" @click="editOpen = true" aria-label="Modifier"><AppIcon name="edit" class="w-4 h-4" /></button>
        <button class="absolute bottom-3 right-3 w-9 h-9 rounded-full bg-white/90 shadow text-gray-700 flex items-center justify-center hover:bg-white lg:hidden" @click="labelOpen = true" aria-label="Étiquette"><AppIcon name="tag" class="w-4 h-4" /></button>
      </div>

      <!-- Identité -->
      <div class="card p-4">
        <h2 class="text-lg font-bold text-gray-900 leading-snug">{{ piece.name }}</h2>
        <div class="flex flex-wrap items-center gap-2 mt-2">
          <span v-if="piece.cat" class="badge" :class="[cats.info(piece.cat).bgClass, cats.info(piece.cat).textClass]"><AppIcon name="zap" class="w-3 h-3" /> {{ cats.info(piece.cat).label }}</span>
          <span v-if="piece.subcat" class="badge badge-gray">{{ piece.subcat }}</span>
          <span class="badge" :class="piece.condition === 'neuve' ? 'badge-green' : 'badge-violet'">{{ piece.condition === 'neuve' ? 'Neuve' : 'Occasion' }}</span>
          <span class="badge" :class="piece.qty === 0 ? 'badge-red' : piece.qty <= (piece.threshold ?? 0) ? 'badge-orange' : 'badge-green'">{{ piece.qty === 0 ? (piece.reserved ? 'Plus en vente' : 'Rupture') : `En stock : ${piece.qty}` }}</span>
          <router-link v-if="piece.reserved" to="/planning" class="badge badge-blue hover:underline" :title="reservedTitle"><AppIcon name="wrench" class="w-3 h-3" /> {{ piece.reserved }} réservée{{ piece.reserved > 1 ? 's' : '' }} pour l'atelier</router-link>
          <span v-if="piece.archived" class="badge badge-gray">Archivée</span>
          <span v-if="piece.publishable" class="badge badge-blue">Boutique</span>
          <router-link v-if="pendingReturnQty && pendingReturn" :to="`/retours-fournisseur/${pendingReturn.id}`" class="badge badge-orange hover:underline"><AppIcon name="undo" class="w-3 h-3" /> {{ pendingReturnQty }} en retour fournisseur</router-link>
        </div>
        <div class="text-2xl font-bold text-gray-900 mt-3">{{ formatPrice(piece.price || 0) }}</div>

        <dl class="mt-4 grid grid-cols-[110px_1fr] gap-y-2 gap-x-3 text-[13px]">
          <dt class="text-gray-500">Référence</dt><dd class="font-mono text-gray-900">{{ piece.ref }}</dd>
          <dt class="text-gray-500">N° OEM</dt><dd class="font-mono text-gray-900">{{ piece.oem || '—' }}</dd>
          <template v-if="piece.supplierRef"><dt class="text-gray-500">Réf. fournisseur</dt><dd class="font-mono text-gray-900">{{ piece.supplierRef }}</dd></template>
          <template v-if="piece.ean"><dt class="text-gray-500">Code-barres</dt><dd class="font-mono text-gray-900">{{ piece.ean }}</dd></template>
          <template v-if="piece.altRefs.length"><dt class="text-gray-500">Réf. associées</dt><dd class="flex flex-wrap gap-1"><span v-for="r in piece.altRefs" :key="r" class="badge badge-gray font-mono">{{ r }}<button v-if="canEdit" class="ml-1 text-gray-400 hover:text-red-600" title="Retirer" @click="stock.removeAltRef(piece._id!, r)">×</button></span></dd></template>
          <dt class="text-gray-500">Véhicule</dt><dd class="text-gray-900">{{ piece.vehicle || '—' }}</dd>
          <template v-if="piece.compat"><dt class="text-gray-500">Compatibilités</dt><dd class="text-gray-900">{{ piece.compat }}</dd></template>
          <template v-if="piece.supplier"><dt class="text-gray-500">Fournisseur</dt><dd class="text-gray-900">{{ piece.supplier }}</dd></template>
          <dt class="text-gray-500">Zone</dt><dd class="text-gray-900"><span v-if="piece.zone" class="badge-zone"><AppIcon name="map-pin" class="w-3 h-3" /> {{ piece.zone }}</span><span v-else>—</span></dd>
          <dt class="text-gray-500">État</dt><dd><span class="badge" :class="etatClass(piece.etat)">{{ piece.etat || '—' }}</span></dd>
          <dt class="text-gray-500">Provenance</dt><dd class="text-gray-900">{{ SOURCES[piece.source] || piece.source || '—' }}</dd>
          <template v-if="piece.donor"><dt class="text-gray-500">Donneur</dt><dd class="text-gray-900">{{ piece.donor }}</dd></template>
          <template v-if="donorVehicle"><dt class="text-gray-500">Véhicule démonté</dt><dd><router-link :to="'/vehicules/' + donorVehicle.id" class="text-gray-900 underline">{{ donorVehicle.label }}<template v-if="donorVehicle.plate"> · {{ donorVehicle.plate }}</template></router-link></dd></template>
          <template v-if="piece.threshold"><dt class="text-gray-500">Seuil d'alerte</dt><dd class="text-gray-900">{{ piece.threshold }}</dd></template>
          <dt class="text-gray-500">Ajoutée le</dt><dd class="text-gray-900">{{ piece.added ? new Date(piece.added).toLocaleDateString('fr-FR') : '—' }}</dd>
        </dl>
        <div v-if="piece.notes" class="mt-3 text-[13px] text-gray-700 bg-gray-50 border border-gray-200 rounded-lg p-3">{{ piece.notes }}</div>
      </div>

      <!-- Achats et retour fournisseur -->
      <div v-if="canSeePurchases" class="card p-4">
        <div class="card-title justify-between">
          <span class="inline-flex items-center gap-2"><AppIcon name="truck" class="w-4 h-4 text-gray-400" /> Achats</span>
          <span class="text-[11px] font-normal text-gray-500">Jamais affiché en boutique</span>
        </div>
        <div v-if="!purchases.length" class="text-[13px] text-gray-500">Aucune réception enregistrée : le prix d'achat et le n° de BL sont inconnus.</div>
        <div v-else class="divide-y divide-gray-100">
          <div v-for="r in purchases.slice(0, 4)" :key="r.id" class="flex items-center gap-3 py-2 text-[13px]">
            <span class="text-gray-500 w-[76px] shrink-0">{{ new Date(r.receivedAt).toLocaleDateString('fr-FR') }}</span>
            <span class="flex-1 min-w-0 truncate"><span class="text-gray-900">× {{ r.qty }}</span><template v-if="r.supplierName"> · {{ r.supplierName }}</template><template v-if="r.docRef"> · <span class="font-mono">{{ r.docRef }}</span></template></span>
            <span class="font-semibold text-gray-900 shrink-0">{{ r.unitCost === null ? '—' : formatPrice(r.unitCost) + ' HT' }}</span>
          </div>
        </div>
        <div v-if="!piece.archived" class="flex flex-wrap gap-2 mt-3">
          <button v-if="canEdit" class="btn btn-secondary btn-sm" @click="openReceive"><AppIcon name="plus" class="w-4 h-4" /> Réceptionner</button>
          <button v-if="canReturn" class="btn btn-secondary btn-sm" :disabled="piece.qty < 1" @click="returnOpen = true"><AppIcon name="undo" class="w-4 h-4" /> Retour au fournisseur</button>
        </div>
      </div>

      <!-- Mise en ligne (marketplaces + boutique) -->
      <div v-if="canPublish" class="card p-4">
        <div class="card-title justify-between">
          <span class="inline-flex items-center gap-2"><AppIcon name="broadcast" class="w-4 h-4 text-gray-400" /> Mise en ligne</span>
          <router-link to="/multidiffusion" class="text-[12px] font-medium text-blue-600 hover:underline">Multidiffusion</router-link>
        </div>
        <PiecePublishPanel :piece="piece" />
      </div>

      <!-- Actions -->
      <div class="grid grid-cols-2 gap-2">
        <button v-if="canSell && !piece.archived" class="btn btn-secondary py-3" :disabled="maxQty < 1" @click="openOut"><AppIcon name="scan" class="w-4 h-4" /> Scanner / Sortir</button>
        <router-link v-else to="/stock" class="btn btn-secondary py-3">Retour au stock</router-link>
        <button v-if="canEdit && !piece.archived" class="btn btn-primary py-3" @click="editOpen = true"><AppIcon name="edit" class="w-4 h-4" /> Modifier</button>
        <button v-else class="btn btn-secondary py-3" @click="labelOpen = true"><AppIcon name="tag" class="w-4 h-4" /> Étiquette</button>
        <!-- Marquage (mobile) : les deux options, étiquette ou référence écrite -->
        <template v-if="canEdit && !piece.archived">
          <button class="btn btn-secondary py-3 lg:hidden" @click="labelOpen = true"><AppIcon name="tag" class="w-4 h-4" /> Étiquette</button>
          <button class="btn btn-secondary py-3 lg:hidden" @click="handwrittenOpen = true"><AppIcon name="edit" class="w-4 h-4" /> Réf. à écrire</button>
        </template>
      </div>

      <PieceEditModal :piece="piece" :open="editOpen" @close="editOpen = false" />
      <BarcodeLabelModal :piece="piece" :open="labelOpen" @close="labelOpen = false" />
      <HandwrittenRefModal :piece="piece" :open="handwrittenOpen" @close="handwrittenOpen = false" @print="handwrittenOpen = false; labelOpen = true" />

      <ReturnToSupplierModal :open="returnOpen" :piece="piece" @close="returnOpen = false" />

      <BaseModal title="Réceptionner" :open="receiveOpen" @close="receiveOpen = false" max-width="400px">
        <div class="space-y-3">
          <p class="text-[12px] text-gray-600 leading-snug">Nouvelle livraison de <span class="badge-ref">{{ piece.ref }}</span> : la quantité s'ajoute au stock ({{ piece.qty }} actuellement).</p>
          <div class="flex items-center justify-between">
            <span class="label">Quantité reçue</span>
            <div class="qty-stepper">
              <button @click="receiveQty = Math.max(1, receiveQty - 1)" aria-label="Moins"><AppIcon name="minus" class="w-4 h-4" /></button>
              <span>{{ receiveQty }}</span>
              <button @click="receiveQty = receiveQty + 1" aria-label="Plus"><AppIcon name="plus" class="w-4 h-4" /></button>
            </div>
          </div>
          <div class="flex flex-col gap-1"><label class="label">Prix d'achat unitaire HT (€)</label><input v-model="receiveCost" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" class="input"></div>
          <div class="flex flex-col gap-1"><label class="label">N° de BL ou de facture</label><input v-model="receiveDoc" placeholder="BL-123456" class="input font-mono"></div>
        </div>
        <div class="flex gap-2 mt-5 justify-end">
          <button class="btn btn-secondary" @click="receiveOpen = false">Annuler</button>
          <button class="btn btn-primary" :disabled="receiving" @click="confirmReceive"><AppIcon name="check" class="w-4 h-4" /> {{ receiving ? 'Enregistrement…' : 'Ajouter au stock' }}</button>
        </div>
      </BaseModal>

      <BaseModal title="Sortir du stock" :open="outOpen" @close="outOpen = false" max-width="380px">
        <div class="flex items-center gap-3 mb-4">
          <span class="w-12 h-12 thumb"><img v-if="piece.photo" :src="piece.photo" class="w-full h-full object-cover" alt=""><AppIcon v-else name="package" class="w-4 h-4" /></span>
          <div class="min-w-0"><span class="badge-ref">{{ piece.ref }}</span><div class="text-[13px] font-semibold text-gray-900 truncate">{{ piece.name }}</div><div class="text-[12px] text-gray-500">Disponible : {{ maxQty }}</div></div>
        </div>
        <div class="flex items-center justify-between">
          <span class="label">Quantité à sortir</span>
          <div class="qty-stepper">
            <button @click="outQty = Math.max(1, outQty - 1)" aria-label="Moins"><AppIcon name="minus" class="w-4 h-4" /></button>
            <span>{{ outQty }}</span>
            <button @click="outQty = Math.min(maxQty, outQty + 1)" aria-label="Plus"><AppIcon name="plus" class="w-4 h-4" /></button>
          </div>
        </div>
        <div class="flex gap-2 mt-5 justify-end">
          <button class="btn btn-secondary" @click="outOpen = false">Annuler</button>
          <button class="btn btn-primary" @click="confirmOut"><AppIcon name="cart" class="w-4 h-4" /> Ajouter au panier</button>
        </div>
      </BaseModal>
    </template>
  </div>
</template>
