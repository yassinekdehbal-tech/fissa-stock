<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useSupplierReturnsStore, expectedCredit } from '@/stores/supplierReturns'
import { useSuppliersStore } from '@/stores/suppliers'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { formatPrice } from '@/utils/format'
import { exportSupplierReturns } from '@/utils/supplierReturnDocs'
import AppIcon from '@/components/ui/AppIcon.vue'
import ReturnToSupplierModal from '@/components/returns/ReturnToSupplierModal.vue'
import type { SupplierReturn, SupplierReturnStatus } from '@/types'
import { SUPPLIER_RETURN_STATUS_LABELS } from '@/types'

/**
 * Retours fournisseur : ce qui attend le livreur, ce que les fournisseurs
 * nous doivent encore (avoirs en attente), et l'historique mensuel à pointer
 * avec leurs factures.
 */
const returns = useSupplierReturnsStore()
const suppliers = useSuppliersStore()
const auth = useAuthStore()
const router = useRouter()
const { toast } = useToast()

onMounted(() => { if (returns.loading) returns.listen() })

const canPrepare = computed(() => auth.isAdmin || auth.hasPerm('magasinier') || auth.hasPerm('responsable'))
/** Un compte livreur seul ne voit pas les montants. */
const seesAmounts = computed(() => canPrepare.value)

type Tab = SupplierReturnStatus | 'all'
// Le livreur arrive sur ce qu'il doit emporter ; les autres aussi, par défaut.
const tab = ref<Tab>('preparation')
const supplierFilter = ref('')
const month = ref('')
const search = ref('')
const addOpen = ref(false)

const TABS: { key: Tab; label: string }[] = [
  { key: 'preparation', label: 'À retourner' },
  { key: 'remis', label: 'Avoirs en attente' },
  { key: 'solde', label: 'Soldés' },
  { key: 'annule', label: 'Annulés' },
  { key: 'all', label: 'Tous' },
]
const STATUS_BADGE: Record<SupplierReturnStatus, string> = {
  preparation: 'badge-orange', remis: 'badge-blue', solde: 'badge-green', annule: 'badge-gray',
}

function supplierName(id: string) {
  return suppliers.items.find((s) => s.id === id)?.name || 'Fournisseur supprimé'
}
function countFor(t: Tab) {
  return t === 'all' ? returns.returns.length : returns.returns.filter((r) => r.status === t).length
}
/** Date qui situe le bon dans un mois : la remise si elle a eu lieu, sinon la création. */
function refDate(r: SupplierReturn) {
  return r.handedAt || r.createdAt
}
function monthKey(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
function day(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'
}
function daysSince(iso: string | null) {
  return iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : 0
}
function pieces(r: SupplierReturn) {
  return r.lines.reduce((a, l) => a + l.qty, 0)
}
function scanned(r: SupplierReturn) {
  return r.lines.reduce((a, l) => a + l.qtyScanned, 0)
}

const list = computed(() => {
  const q = search.value.toLowerCase().trim()
  return returns.returns
    .filter((r) => tab.value === 'all' || r.status === tab.value)
    .filter((r) => !supplierFilter.value || r.supplierId === supplierFilter.value)
    .filter((r) => !month.value || monthKey(refDate(r)) === month.value)
    .filter((r) => !q || [r.number, r.rmaNumber, r.creditNumber, r.deductedInvoice, supplierName(r.supplierId), ...r.lines.flatMap((l) => [l.ref, l.supplierRef, l.name, l.purchaseDoc])]
      .some((v) => (v || '').toLowerCase().includes(q)))
})

const listExpected = computed(() => list.value.reduce((a, r) => a + expectedCredit(r).amount, 0))
const listReceived = computed(() => list.value.reduce((a, r) => a + (r.creditAmount ?? 0), 0))

/** Ce que chaque fournisseur nous doit : bons remis dont l'avoir n'est pas arrivé. */
const owedBySupplier = computed(() => {
  const map = new Map<string, { id: string; name: string; count: number; amount: number; unknown: number; oldest: string | null }>()
  for (const r of returns.awaitingCredit) {
    const e = expectedCredit(r)
    const row = map.get(r.supplierId) ?? { id: r.supplierId, name: supplierName(r.supplierId), count: 0, amount: 0, unknown: 0, oldest: null }
    row.count++
    row.amount += e.amount
    row.unknown += e.unknown
    if (r.handedAt && (!row.oldest || r.handedAt < row.oldest)) row.oldest = r.handedAt
    map.set(r.supplierId, row)
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount)
})

/** Avoirs reçus pendant le mois en cours. */
const settledThisMonth = computed(() => {
  const k = monthKey(new Date().toISOString())
  return returns.settled.filter((r) => r.settledAt && monthKey(r.settledAt) === k).reduce((a, r) => a + (r.creditAmount ?? 0), 0)
})

function showSupplier(id: string) {
  tab.value = 'remis'
  supplierFilter.value = id
}

const exporting = ref(false)
async function exportList() {
  if (!list.value.length) { toast('Aucun retour à exporter', true); return }
  exporting.value = true
  try {
    const parts = ['retours-fournisseur']
    if (supplierFilter.value) parts.push(supplierName(supplierFilter.value).replace(/[^\p{L}\p{N}]+/gu, '-'))
    parts.push(month.value || new Date().toISOString().slice(0, 10))
    await exportSupplierReturns(list.value, supplierName, parts.join('_') + '.xlsx')
  } catch (e) {
    toast('Export impossible : ' + (e instanceof Error ? e.message : String(e)), true)
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <div class="max-w-[960px] mx-auto space-y-4">
    <div class="flex items-center justify-between gap-3">
      <div class="hidden lg:block">
        <h1 class="page-title">Retours fournisseur</h1>
        <p class="page-subtitle">Pièces renvoyées, remises validées par le livreur, avoirs à recevoir</p>
      </div>
      <button v-if="canPrepare" class="btn btn-primary ml-auto" @click="addOpen = true"><AppIcon name="undo" class="w-4 h-4" /> Nouveau retour</button>
    </div>

    <!-- Indicateurs -->
    <div class="grid gap-2" :class="seesAmounts ? 'grid-cols-3' : 'grid-cols-2'">
      <button class="card p-3 text-left hover:border-gray-300" @click="tab = 'preparation'; supplierFilter = ''">
        <div class="text-[11px] text-gray-500">À retourner</div>
        <div class="text-xl font-bold" :class="returns.preparing.length ? 'text-orange-600' : 'text-gray-900'">{{ returns.preparing.length }} <span class="text-[12px] font-medium text-gray-500">bon{{ returns.preparing.length > 1 ? 's' : '' }}</span></div>
        <div v-if="seesAmounts" class="text-[11px] text-gray-500">{{ formatPrice(returns.preparingAmount) }} encore au magasin</div>
      </button>
      <button class="card p-3 text-left hover:border-gray-300" @click="tab = 'remis'; supplierFilter = ''">
        <div class="text-[11px] text-gray-500">Avoirs en attente</div>
        <div v-if="seesAmounts" class="text-xl font-bold" :class="returns.pendingAmount ? 'text-blue-600' : 'text-gray-900'">{{ formatPrice(returns.pendingAmount) }}</div>
        <div v-else class="text-xl font-bold text-gray-900">{{ returns.awaitingCredit.length }}</div>
        <div class="text-[11px] text-gray-500">{{ returns.awaitingCredit.length }} bon{{ returns.awaitingCredit.length > 1 ? 's' : '' }} remis</div>
      </button>
      <button v-if="seesAmounts" class="card p-3 text-left hover:border-gray-300" @click="tab = 'solde'; supplierFilter = ''">
        <div class="text-[11px] text-gray-500">Reçu ce mois</div>
        <div class="text-xl font-bold text-green-600">{{ formatPrice(settledThisMonth) }}</div>
        <div class="text-[11px] text-gray-500">avoirs et remboursements</div>
      </button>
    </div>

    <!-- Ce que les fournisseurs nous doivent -->
    <div v-if="seesAmounts && owedBySupplier.length" class="card p-4">
      <div class="card-title">Ce que les fournisseurs nous doivent</div>
      <div class="divide-y divide-gray-100">
        <button v-for="s in owedBySupplier" :key="s.id" class="w-full flex items-center gap-3 py-2 text-left hover:bg-gray-50" @click="showSupplier(s.id)">
          <span class="flex-1 min-w-0">
            <span class="block text-[13px] font-semibold text-gray-900 truncate">{{ s.name }}</span>
            <span class="block text-[11px] text-gray-500">{{ s.count }} bon{{ s.count > 1 ? 's' : '' }} remis<template v-if="s.oldest"> · le plus ancien il y a {{ daysSince(s.oldest) }} j</template><template v-if="s.unknown"> · {{ s.unknown }} ligne{{ s.unknown > 1 ? 's' : '' }} sans prix d'achat</template></span>
          </span>
          <span class="text-[14px] font-bold" :class="daysSince(s.oldest) > 30 ? 'text-red-600' : 'text-blue-600'">{{ formatPrice(s.amount) }}</span>
          <AppIcon name="chevron-right" class="w-4 h-4 text-gray-400" />
        </button>
      </div>
    </div>

    <!-- Filtres -->
    <div class="space-y-2">
      <div class="flex gap-1 overflow-x-auto scrollbar-hide">
        <button v-for="t in TABS" :key="t.key" class="btn btn-sm whitespace-nowrap" :class="tab === t.key ? 'btn-primary' : 'btn-secondary'" @click="tab = t.key">
          {{ t.label }} <span class="opacity-70">({{ countFor(t.key) }})</span>
        </button>
      </div>
      <div class="flex flex-col sm:flex-row gap-2">
        <select v-model="supplierFilter" class="input sm:w-48" aria-label="Fournisseur">
          <option value="">Tous les fournisseurs</option>
          <option v-for="s in suppliers.items" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
        <input v-model="month" type="month" class="input sm:w-44" aria-label="Mois" title="Mois de la remise (ou de la création)">
        <input v-model="search" type="search" placeholder="N° de bon, référence, BL, avoir…" class="input flex-1">
        <button v-if="seesAmounts" class="btn btn-secondary" :disabled="exporting" @click="exportList" title="Exporter la liste affichée pour la pointer avec le relevé du fournisseur"><AppIcon name="download" class="w-4 h-4" /> Excel</button>
      </div>
      <div v-if="seesAmounts && list.length && (month || supplierFilter)" class="text-[12px] text-gray-600">
        {{ list.length }} bon{{ list.length > 1 ? 's' : '' }} · avoir attendu <strong class="text-gray-900">{{ formatPrice(listExpected) }}</strong> · reçu <strong class="text-gray-900">{{ formatPrice(listReceived) }}</strong>
      </div>
    </div>

    <div v-if="returns.loading" class="text-center py-12 text-gray-500 text-sm">Chargement…</div>
    <div v-else-if="!list.length" class="card text-center py-12 text-gray-500 text-sm">
      <AppIcon name="undo" class="w-8 h-8 mx-auto text-gray-300 mb-2" />
      Aucun bon de retour ici.
      <div v-if="canPrepare" class="text-[12px] text-gray-400 mt-1">Un retour se lance depuis la fiche d'une pièce ou avec « Nouveau retour ».</div>
    </div>

    <!-- Bons -->
    <div v-else class="space-y-2">
      <router-link v-for="r in list" :key="r.id" :to="`/retours-fournisseur/${r.id}`" class="card p-3 lg:p-4 flex items-start gap-3 hover:border-gray-300" :class="r.status === 'preparation' ? 'border-l-4 border-l-orange-400' : r.status === 'remis' ? 'border-l-4 border-l-blue-400' : ''">
        <span class="w-11 h-11 shrink-0 rounded-lg bg-gray-100 text-gray-600 flex items-center justify-center"><AppIcon :name="r.status === 'remis' ? 'truck' : r.status === 'solde' ? 'check-circle' : 'undo'" class="w-5 h-5" /></span>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="badge-ref">{{ r.number }}</span>
            <span class="badge" :class="STATUS_BADGE[r.status]">{{ SUPPLIER_RETURN_STATUS_LABELS[r.status] }}</span>
            <span v-if="r.status === 'preparation' && r.lines.length" class="badge" :class="scanned(r) === pieces(r) ? 'badge-green' : 'badge-gray'">{{ scanned(r) }}/{{ pieces(r) }} validée{{ pieces(r) > 1 ? 's' : '' }}</span>
            <span v-if="r.status === 'remis' && daysSince(r.handedAt) > 30" class="badge badge-red">{{ daysSince(r.handedAt) }} j sans avoir</span>
          </div>
          <div class="text-[14px] font-semibold text-gray-900 truncate mt-1">{{ supplierName(r.supplierId) }}</div>
          <div class="text-[12px] text-gray-500 mt-0.5">
            <template v-if="r.handedAt">Remis le {{ day(r.handedAt) }}</template><template v-else>Créé le {{ day(r.createdAt) }}</template>
            · {{ r.lines.length }} référence{{ r.lines.length > 1 ? 's' : '' }}, {{ pieces(r) }} pièce{{ pieces(r) > 1 ? 's' : '' }}
          </div>
          <div class="text-[12px] text-gray-500 truncate mt-0.5">{{ r.lines.slice(0, 3).map((l) => l.ref + ' ' + l.name).join(' · ') }}<template v-if="r.lines.length > 3"> …</template></div>
        </div>
        <div v-if="seesAmounts" class="text-right shrink-0">
          <template v-if="r.status === 'solde'">
            <div class="text-[14px] font-bold text-green-600">{{ formatPrice(r.creditAmount ?? 0) }}</div>
            <div class="text-[11px] text-gray-500">{{ r.creditKind === 'remboursement' ? 'remboursé' : r.creditKind === 'aucun' ? 'sans avoir' : r.creditNumber || 'avoir' }}</div>
          </template>
          <template v-else-if="r.status !== 'annule'">
            <div class="text-[14px] font-bold text-gray-900">{{ formatPrice(expectedCredit(r).amount) }}</div>
            <div class="text-[11px] text-gray-500">attendu{{ expectedCredit(r).unknown ? ' (incomplet)' : '' }}</div>
          </template>
        </div>
        <AppIcon name="chevron-right" class="w-4 h-4 text-gray-400 shrink-0 mt-1" />
      </router-link>
    </div>

    <ReturnToSupplierModal :open="addOpen" @close="addOpen = false" @done="(id) => router.push(`/retours-fournisseur/${id}`)" />
  </div>
</template>
