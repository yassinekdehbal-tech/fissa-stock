<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useCustomerReturnsStore, effectiveOutcome } from '@/stores/customerReturns'
import { useSuppliersStore } from '@/stores/suppliers'
import { useStockStore } from '@/stores/stock'
import { useUsersStore } from '@/stores/users'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { formatPrice, formatRef } from '@/utils/format'
import AppIcon from '@/components/ui/AppIcon.vue'
import CustomerReturnModal from '@/components/returns/CustomerReturnModal.vue'
import type { CustomerReturn, CustomerReturnLine, CustomerReturnOutcome, ReturnableSale } from '@/types'
import {
  CUSTOMER_RETURN_KIND_LABELS, CUSTOMER_RETURN_REASON_LABELS, CUSTOMER_RETURN_OUTCOME_LABELS,
} from '@/types'

/**
 * Retours client et garantie : on part du ticket de vente, on reprend la
 * pièce, on rembourse au plus ce qui a été payé. Les pièces mises de côté
 * attendent ici la décision d'un magasinier ou d'un responsable.
 */
const returns = useCustomerReturnsStore()
const suppliers = useSuppliersStore()
const stock = useStockStore()
const users = useUsersStore()
const auth = useAuthStore()
const route = useRoute()
const { toast } = useToast()

const canHandle = computed(() => auth.isAdmin || auth.hasPerm('vendeur') || auth.hasPerm('responsable'))
const canSort = computed(() => auth.isAdmin || auth.hasPerm('magasinier') || auth.hasPerm('responsable'))
const canOverride = computed(() => auth.isAdmin || auth.hasPerm('responsable'))
const seesSupplierReturns = computed(() => canSort.value || auth.hasPerm('livreur'))

const PAYMENT_LABELS: Record<string, string> = { especes: 'espèces', carte: 'carte', virement: 'virement', cheque: 'chèque' }

function day(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''
}
function userName(id: string | null) {
  return users.users.find((u) => u._id === id)?.name || ''
}
function pieces(r: CustomerReturn) {
  return r.lines.reduce((a, l) => a + l.qty, 0)
}

// ---- Retrouver le ticket
const query = ref('')
const searching = ref(false)
const searched = ref(false)
const sales = ref<ReturnableSale[]>([])
const picked = ref<ReturnableSale | null>(null)
const modalOpen = ref(false)

async function search() {
  searching.value = true
  try {
    sales.value = await returns.searchSales(query.value)
    searched.value = true
  } catch (e) {
    toast('Recherche impossible : ' + (e instanceof Error ? e.message : String(e)), true)
  } finally {
    searching.value = false
  }
}
function left(s: ReturnableSale) {
  return s.items.reduce((a, it) => a + Math.max(0, it.qtySold - it.qtyReturned), 0)
}
function pick(s: ReturnableSale) {
  if (!left(s)) { toast('Toutes les pièces de ce ticket ont déjà été reprises', true); return }
  picked.value = s
  modalOpen.value = true
}
async function afterReturn(id: string) {
  opened.value = id
  tab.value = 'all'
  // Les quantités déjà reprises ont changé : la liste des tickets est relue.
  if (searched.value) await search()
}

onMounted(() => {
  if (returns.loading) returns.listen()
  // Arrivée depuis un ticket (historique, caisse) : la recherche est lancée d'office.
  const q = typeof route.query.ticket === 'string' ? route.query.ticket : ''
  if (q && canHandle.value) { query.value = q; void search() }
})

// ---- Pièces mises de côté
const pending = ref<{ lineId: string; outcome: Exclude<CustomerReturnOutcome, 'controle'>; supplierId: string } | null>(null)
const resolving = ref(false)

function ask(l: CustomerReturnLine, outcome: Exclude<CustomerReturnOutcome, 'controle'>) {
  const piece = stock.pieces.find((p) => p._id === l.pieceId)
  pending.value = { lineId: l.id, outcome, supplierId: suppliers.byName(piece?.supplier)?.id ?? '' }
}
async function confirmResolve() {
  const p = pending.value
  if (!p || resolving.value) return
  if (p.outcome === 'fournisseur' && !p.supplierId) { toast('Choisissez le fournisseur du renvoi', true); return }
  resolving.value = true
  try {
    await returns.resolve(p.lineId, p.outcome, p.outcome === 'fournisseur' ? p.supplierId : undefined)
    toast(p.outcome === 'restock' ? 'Pièce remise en vente' : p.outcome === 'fournisseur' ? 'Pièce ajoutée au bon de retour du fournisseur' : 'Pièce passée au rebut')
    pending.value = null
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    resolving.value = false
  }
}

// ---- Liste des retours
type Tab = 'all' | 'commercial' | 'garantie' | 'annule'
const tab = ref<Tab>('all')
const filter = ref('')
const opened = ref('')
const TABS: { key: Tab; label: string }[] = [
  { key: 'all', label: 'Tous' },
  { key: 'commercial', label: 'Commerciaux' },
  { key: 'garantie', label: 'Garanties' },
  { key: 'annule', label: 'Annulés' },
]
function inTab(r: CustomerReturn, t: Tab) {
  if (t === 'annule') return r.status === 'annule'
  if (t === 'all') return true
  return r.status === 'valide' && r.kind === t
}
const list = computed(() => {
  const q = filter.value.toLowerCase().trim()
  return returns.returns
    .filter((r) => inTab(r, tab.value))
    .filter((r) => !q || [r.number, r.saleNumber, r.client, ...r.lines.flatMap((l) => [l.ref, l.name])].some((v) => (v || '').toLowerCase().includes(q)))
    .slice(0, 100)
})

function monthKey(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}`
}
const thisMonth = computed(() => returns.valid.filter((r) => monthKey(r.createdAt) === monthKey(new Date().toISOString())))
const refundedThisMonth = computed(() => thisMonth.value.reduce((a, r) => a + r.refundAmount, 0))

function outcomeBadge(l: CustomerReturnLine) {
  const o = effectiveOutcome(l)
  return o === 'restock' ? 'badge-green' : o === 'controle' ? 'badge-orange' : o === 'fournisseur' ? 'badge-blue' : 'badge-gray'
}

// ---- Annulation d'un retour saisi par erreur
const cancelId = ref('')
const cancelReason = ref('')
const cancelling = ref(false)
function askCancel(r: CustomerReturn) {
  cancelId.value = r.id
  cancelReason.value = ''
}
async function confirmCancel() {
  if (!cancelReason.value.trim()) { toast("Indiquez le motif de l'annulation", true); return }
  cancelling.value = true
  try {
    await returns.cancel(cancelId.value, cancelReason.value.trim())
    toast('Retour annulé : stock et caisse rétablis')
    cancelId.value = ''
    // Les pièces redeviennent reprenables : la liste des tickets est relue.
    if (searched.value) await search()
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    cancelling.value = false
  }
}
</script>

<template>
  <div class="max-w-[960px] mx-auto space-y-4">
    <div class="hidden lg:block">
      <h1 class="page-title">Retours client</h1>
      <p class="page-subtitle">Reprise d'une pièce vendue au comptoir, remboursement et garantie</p>
    </div>

    <!-- Indicateurs -->
    <div class="grid grid-cols-3 gap-2">
      <div class="card p-3">
        <div class="text-[11px] text-gray-500">À trier</div>
        <div class="text-xl font-bold" :class="returns.awaitingControl.length ? 'text-orange-600' : 'text-gray-900'">{{ returns.awaitingControl.length }} <span class="text-[12px] font-medium text-gray-500">pièce{{ returns.awaitingControl.length > 1 ? 's' : '' }}</span></div>
        <div class="text-[11px] text-gray-500">mises de côté</div>
      </div>
      <div class="card p-3">
        <div class="text-[11px] text-gray-500">Retours ce mois</div>
        <div class="text-xl font-bold text-gray-900">{{ thisMonth.length }}</div>
        <div class="text-[11px] text-gray-500">dont {{ thisMonth.filter((r) => r.kind === 'garantie').length }} en garantie</div>
      </div>
      <div class="card p-3">
        <div class="text-[11px] text-gray-500">Remboursé ce mois</div>
        <div class="text-xl font-bold text-gray-900">{{ formatPrice(refundedThisMonth) }}</div>
        <div class="text-[11px] text-gray-500">sorti de la caisse</div>
      </div>
    </div>

    <!-- Reprendre une pièce : on part du ticket -->
    <div v-if="canHandle" class="card p-4 space-y-3">
      <div>
        <div class="card-title mb-0">Reprendre une pièce</div>
        <p class="text-[12px] text-gray-500">Retrouvez la vente par le numéro du ticket, le nom du client ou la référence de la pièce.</p>
      </div>
      <form class="flex flex-col sm:flex-row gap-2" @submit.prevent="search">
        <div class="relative flex-1">
          <AppIcon name="search" class="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input v-model="query" type="search" class="input pl-9" placeholder="T-2026-00012, nom du client ou référence" aria-label="Ticket, client ou référence">
        </div>
        <button type="submit" class="btn btn-primary whitespace-nowrap" :disabled="searching">{{ searching ? 'Recherche…' : query.trim() ? 'Chercher' : 'Derniers tickets' }}</button>
      </form>
      <div v-if="searched && !sales.length" class="text-[12px] text-gray-500">Aucun ticket ne correspond. Une vente en ligne (eBay, boutique) ne se reprend pas ici.</div>
      <div v-if="sales.length" class="border border-gray-200 rounded-lg divide-y divide-gray-100">
        <button v-for="s in sales" :key="s.id" type="button" class="w-full flex items-center gap-3 p-3 text-left hover:bg-gray-50" :class="left(s) ? '' : 'opacity-60'" @click="pick(s)">
          <span class="min-w-0 flex-1">
            <span class="flex flex-wrap items-center gap-1.5">
              <span class="badge-ref">{{ s.number || 'Sans numéro' }}</span>
              <span class="text-[12px] text-gray-500">{{ day(s.createdAt) }}</span>
              <span v-if="!left(s)" class="badge badge-gray">Entièrement repris</span>
              <span v-else-if="s.refunded || s.items.some((it) => it.qtyReturned)" class="badge badge-amber">Retour partiel</span>
            </span>
            <span class="block text-[13px] text-gray-900 truncate mt-0.5">{{ s.items.map((it) => (it.qtySold > 1 ? it.qtySold + ' × ' : '') + formatRef(it.ref) + ' ' + it.name).join(' · ') || 'Ticket sans pièce' }}</span>
            <span v-if="s.client" class="block text-[11px] text-gray-500 truncate">{{ s.client }}</span>
          </span>
          <span class="text-[14px] font-bold text-gray-900 shrink-0">{{ formatPrice(s.total) }}</span>
          <AppIcon name="chevron-right" class="w-4 h-4 text-gray-400 shrink-0" />
        </button>
      </div>
    </div>

    <!-- Pièces mises de côté -->
    <div v-if="returns.awaitingControl.length" class="card p-4 border-orange-200">
      <div class="card-title">Pièces à trier</div>
      <p v-if="!canSort" class="text-[12px] text-gray-500 -mt-2 mb-2">Un magasinier ou un responsable décide du sort de ces pièces.</p>
      <div class="divide-y divide-gray-100">
        <div v-for="{ ret, line } in returns.awaitingControl" :key="line.id" class="py-3 first:pt-0 last:pb-0">
          <div class="flex items-start gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="badge-ref">{{ formatRef(line.ref) }}</span>
                <span class="badge" :class="ret.kind === 'garantie' ? 'badge-violet' : 'badge-gray'">{{ CUSTOMER_RETURN_KIND_LABELS[ret.kind] }}</span>
                <span class="text-[11px] text-gray-500 font-mono">{{ ret.number }}</span>
              </div>
              <div class="text-[13px] font-semibold text-gray-900 truncate mt-0.5">{{ line.qty > 1 ? line.qty + ' × ' : '' }}{{ line.name || 'Pièce' }}</div>
              <div class="text-[11px] text-gray-500">Reprise le {{ day(ret.createdAt) }} · {{ CUSTOMER_RETURN_REASON_LABELS[line.reason] }}<template v-if="line.reasonNote"> : {{ line.reasonNote }}</template></div>
            </div>
          </div>
          <template v-if="canSort">
            <div v-if="pending?.lineId !== line.id" class="flex flex-wrap gap-1.5 mt-2">
              <button class="btn btn-sm btn-secondary" :disabled="!line.pieceId" @click="ask(line, 'restock')"><AppIcon name="check" class="w-3.5 h-3.5" /> Remettre en vente</button>
              <button class="btn btn-sm btn-secondary" :disabled="!line.pieceId" @click="ask(line, 'fournisseur')"><AppIcon name="truck" class="w-3.5 h-3.5" /> Renvoyer au fournisseur</button>
              <button class="btn btn-sm btn-secondary" @click="ask(line, 'rebut')"><AppIcon name="trash" class="w-3.5 h-3.5" /> Rebut</button>
              <span v-if="!line.pieceId" class="text-[11px] text-gray-500 self-center">Pièce supprimée du stock : seul le rebut est possible.</span>
            </div>
            <div v-else class="mt-2 rounded-lg bg-gray-50 border border-gray-200 p-2.5 space-y-2">
              <div class="text-[12px] text-gray-800">
                <template v-if="pending.outcome === 'restock'">La pièce revient dans le stock vendable ({{ line.qty }} en plus).</template>
                <template v-else-if="pending.outcome === 'fournisseur'">La pièce rejoint le bon de retour en préparation du fournisseur.</template>
                <template v-else>La pièce ne revient pas en stock. Ce choix est définitif.</template>
              </div>
              <select v-if="pending.outcome === 'fournisseur'" v-model="pending.supplierId" class="input" aria-label="Fournisseur du renvoi">
                <option value="">Choisir le fournisseur…</option>
                <option v-for="s in suppliers.active" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
              <div class="flex gap-1.5">
                <button class="btn btn-sm btn-primary" :disabled="resolving" @click="confirmResolve">{{ resolving ? 'Enregistrement…' : 'Confirmer : ' + CUSTOMER_RETURN_OUTCOME_LABELS[pending.outcome].toLowerCase() }}</button>
                <button class="btn btn-sm btn-secondary" :disabled="resolving" @click="pending = null">Annuler</button>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- Historique des retours -->
    <div class="space-y-2">
      <div class="flex gap-1 overflow-x-auto scrollbar-hide">
        <button v-for="t in TABS" :key="t.key" class="btn btn-sm whitespace-nowrap" :class="tab === t.key ? 'btn-primary' : 'btn-secondary'" @click="tab = t.key">
          {{ t.label }} <span class="opacity-70">({{ returns.returns.filter((r) => inTab(r, t.key)).length }})</span>
        </button>
      </div>
      <input v-model="filter" type="search" class="input" placeholder="N° de retour, ticket, client, référence…" aria-label="Filtrer les retours">
    </div>

    <div v-if="returns.loading" class="text-center py-12 text-gray-500 text-sm">Chargement…</div>
    <div v-else-if="!list.length" class="card text-center py-12 text-gray-500 text-sm">
      <AppIcon name="undo" class="w-8 h-8 mx-auto text-gray-300 mb-2" />
      Aucun retour client ici.
    </div>

    <div v-else class="space-y-2">
      <div v-for="r in list" :key="r.id" class="card" :class="r.status === 'annule' ? 'opacity-70' : ''">
        <button type="button" class="w-full p-3 lg:p-4 flex items-start gap-3 text-left" :aria-expanded="opened === r.id" @click="opened = opened === r.id ? '' : r.id">
          <span class="min-w-0 flex-1">
            <span class="flex flex-wrap items-center gap-1.5">
              <span class="badge-ref">{{ r.number }}</span>
              <span class="badge" :class="r.kind === 'garantie' ? 'badge-violet' : 'badge-gray'">{{ CUSTOMER_RETURN_KIND_LABELS[r.kind] }}</span>
              <span v-if="r.status === 'annule'" class="badge badge-red">Annulé</span>
              <span v-if="r.overrideReason" class="badge badge-amber">Dérogation</span>
              <span v-if="r.status === 'valide' && r.lines.some((l) => l.outcome === 'controle' && !l.resolvedOutcome)" class="badge badge-orange">À trier</span>
            </span>
            <span class="block text-[13px] text-gray-900 truncate mt-1">{{ r.lines.map((l) => (l.qty > 1 ? l.qty + ' × ' : '') + formatRef(l.ref) + ' ' + l.name).join(' · ') }}</span>
            <span class="block text-[11px] text-gray-500 mt-0.5">{{ day(r.createdAt) }} · ticket {{ r.saleNumber || 'supprimé' }}<template v-if="r.client"> · {{ r.client }}</template> · {{ pieces(r) }} pièce{{ pieces(r) > 1 ? 's' : '' }}</span>
          </span>
          <span class="text-right shrink-0">
            <span class="block text-[14px] font-bold" :class="r.status === 'annule' ? 'text-gray-400 line-through' : 'text-gray-900'">{{ formatPrice(r.refundAmount) }}</span>
            <span class="block text-[11px] text-gray-500">{{ r.refundAmount > 0 ? 'rendu en ' + (PAYMENT_LABELS[r.refundPayment || ''] || 'caisse') : 'sans remboursement' }}</span>
          </span>
          <AppIcon :name="opened === r.id ? 'chevron-up' : 'chevron-down'" class="w-4 h-4 text-gray-400 shrink-0 mt-1" />
        </button>

        <div v-if="opened === r.id" class="border-t border-gray-100 p-3 lg:p-4 space-y-3">
          <div class="divide-y divide-gray-100">
            <div v-for="l in r.lines" :key="l.id" class="py-2 first:pt-0 last:pb-0 flex items-start gap-3">
              <div class="min-w-0 flex-1">
                <div class="text-[13px] text-gray-900"><span class="font-mono font-semibold">{{ formatRef(l.ref) }}</span> {{ l.name }} <span class="text-gray-500">× {{ l.qty }}</span></div>
                <div class="text-[11px] text-gray-500">{{ CUSTOMER_RETURN_REASON_LABELS[l.reason] }}<template v-if="l.reasonNote"> : {{ l.reasonNote }}</template> · {{ formatPrice(l.unitPrice) }} payés l'unité</div>
              </div>
              <div class="text-right shrink-0">
                <span class="badge" :class="outcomeBadge(l)">{{ CUSTOMER_RETURN_OUTCOME_LABELS[effectiveOutcome(l)] }}</span>
                <div v-if="l.outcome === 'controle' && l.resolvedOutcome" class="text-[10px] text-gray-500 mt-0.5">après contrôle, le {{ day(l.resolvedAt) }}</div>
                <router-link v-if="l.supplierReturnId && seesSupplierReturns" :to="`/retours-fournisseur/${l.supplierReturnId}`" class="block text-[11px] text-blue-600 hover:underline mt-0.5">Voir le bon fournisseur</router-link>
              </div>
            </div>
          </div>

          <div class="text-[12px] text-gray-600 space-y-0.5">
            <div>Saisi par {{ userName(r.createdBy) || 'un compte supprimé' }} le {{ day(r.createdAt) }} · maximum remboursable {{ formatPrice(r.refundMax) }}</div>
            <div v-if="r.overrideReason"><strong class="text-amber-700">Dérogation</strong> de {{ userName(r.overrideBy) || 'un responsable' }} : {{ r.overrideReason }}</div>
            <div v-if="r.notes">Note : {{ r.notes }}</div>
            <div v-if="r.status === 'annule'" class="text-red-700">Annulé le {{ day(r.cancelledAt) }} : {{ r.cancelReason }}</div>
          </div>

          <p v-if="canOverride && r.status === 'valide' && r.lines.some((l) => effectiveOutcome(l) === 'fournisseur')" class="text-[11px] text-gray-500">Ce retour ne s'annule plus : une pièce est partie sur un bon de retour fournisseur.</p>
          <template v-else-if="canOverride && r.status === 'valide'">
            <button v-if="cancelId !== r.id" class="btn btn-sm btn-secondary text-red-600" @click="askCancel(r)"><AppIcon name="x" class="w-3.5 h-3.5" /> Annuler ce retour</button>
            <div v-else class="rounded-lg bg-red-50 border border-red-200 p-2.5 space-y-2">
              <div class="text-[12px] text-red-800 leading-snug">Annulation d'un retour saisi par erreur : les pièces remises en vente ressortent du stock et le remboursement est contre-passé en caisse.</div>
              <input v-model="cancelReason" class="input" maxlength="200" placeholder="Motif de l'annulation (obligatoire)">
              <div class="flex gap-1.5">
                <button class="btn btn-sm btn-danger" :disabled="cancelling" @click="confirmCancel">{{ cancelling ? 'Annulation…' : "Confirmer l'annulation" }}</button>
                <button class="btn btn-sm btn-secondary" :disabled="cancelling" @click="cancelId = ''">Garder le retour</button>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>

    <CustomerReturnModal :open="modalOpen" :sale="picked" @close="modalOpen = false" @done="afterReturn" />
  </div>
</template>
