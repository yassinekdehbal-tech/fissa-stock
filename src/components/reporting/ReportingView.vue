<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useHistoryStore } from '@/stores/history'
import { useStockStore } from '@/stores/stock'
import { useMarginsStore } from '@/stores/margins'
import { useVehiclesStore } from '@/stores/vehicles'
import { useCategoriesStore } from '@/stores/categories'
import StatCard from '@/components/ui/StatCard.vue'
import { formatPrice } from '@/utils/format'
import { summarize, groupMargins, lineFigures, formatRate } from '@/utils/margin'
import type { MarginGroup, MarginLine } from '@/utils/margin'

const history = useHistoryStore()
const stock = useStockStore()
const margins = useMarginsStore()
const vehicles = useVehiclesStore()
const categories = useCategoriesStore()

// ---- Marges (administrateur et responsable)
watch(
  () => [margins.canSee, history.entries.length] as const,
  ([can]) => { if (can) { void margins.load(true); void vehicles.load() } },
  { immediate: true },
)
const PERIODS = [
  { days: 30, label: '30 jours' },
  { days: 90, label: '90 jours' },
  { days: 365, label: '12 mois' },
  { days: 0, label: 'Tout' },
]
const period = ref(30)
const marginLines = computed<MarginLine[]>(() => {
  if (!period.value) return margins.lines
  const since = Date.now() - period.value * 86400000
  return margins.lines.filter((l) => new Date(l.soldAt).getTime() >= since)
})
const marginTotal = computed(() => summarize(marginLines.value))
/** Part du coût inconnu qui vient de pièces rattachées à un véhicule démonté : leur résultat se lit par véhicule. */
const vehicleRevenueHT = computed(() =>
  marginLines.value
    .filter((l) => l.unitCost === null && l.pieceId !== null && vehicles.vehicleOf[l.pieceId])
    .reduce((a, l) => a + lineFigures(l).revenueHT, 0),
)
const unknownShare = computed(() =>
  marginTotal.value.revenueHT > 0.005 ? Math.round((marginTotal.value.unknownRevenueHT / marginTotal.value.revenueHT) * 100) : 0,
)
const byRevenue = (a: MarginGroup, b: MarginGroup) => b.revenueHT - a.revenueHT
const byCategory = computed(() => groupMargins(marginLines.value, (l) => (l.cat ? categories.label(l.cat) : 'Sans catégorie')).sort(byRevenue))
const bySupplier = computed(() => groupMargins(marginLines.value, (l) => l.supplier.trim() || 'Sans fournisseur').sort(byRevenue))
const byCondition = computed(() =>
  groupMargins(marginLines.value, (l) => (l.condition === 'neuve' ? 'Neuf' : l.condition === 'occasion' ? 'Occasion' : 'Hors stock')).sort(byRevenue),
)
const KIND_LABELS: Record<string, string> = { comptoir: 'Ticket', chantier: 'Chantier', marketplace: 'Vente en ligne' }
/** Un ticket, un chantier ou une vente en ligne, du plus récent au plus ancien. */
const docs = computed(() =>
  groupMargins(marginLines.value, (l) => l.kind + '|' + (l.kind === 'marketplace' ? l.id : l.doc || l.id))
    .map((g) => ({
      ...g,
      kind: g.lines[0].kind,
      doc: g.lines[0].doc,
      ts: Math.max(...g.lines.map((l) => new Date(l.soldAt).getTime())),
    }))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 40),
)
const openDoc = ref('')
function day(ts: number) {
  return new Date(ts).toLocaleDateString('fr-FR')
}

const stats = computed(() => {
  const now = Date.now()
  const month = now - 30 * 86400000
  const prevMonth = now - 60 * 86400000
  const sales = history.sales

  const caMonth = sales.filter(s => s.ts >= month).reduce((a, s) => a + (s.prixVente || 0) * (s.qty || 0), 0)
  const caPrev = sales.filter(s => s.ts >= prevMonth && s.ts < month).reduce((a, s) => a + (s.prixVente || 0) * (s.qty || 0), 0)
  const trend = caPrev > 0 ? Math.round((caMonth - caPrev) / caPrev * 100) : null
  const qteMonth = sales.filter(s => s.ts >= month).reduce((a, s) => a + (s.qty || 0), 0)

  return { caMonth, caPrev, trend, qteMonth }
})

const topPieces = computed(() => {
  const map: Record<string, { ref: string; name: string; qty: number; ca: number }> = {}
  history.sales.forEach(v => {
    if (!map[v.ref]) map[v.ref] = { ref: v.ref, name: v.name, qty: 0, ca: 0 }
    map[v.ref].qty += v.qty || 0
    map[v.ref].ca += (v.prixVente || 0) * (v.qty || 0)
  })
  return Object.values(map).sort((a, b) => b.qty - a.qty).slice(0, 10)
})

const months = computed(() => {
  const sales = history.sales
  return Array.from({ length: 6 }, (_, i) => {
    const d = new Date()
    d.setMonth(d.getMonth() - 5 + i)
    const ca = sales.filter(x => {
      const xd = new Date(x.ts)
      return xd.getMonth() === d.getMonth() && xd.getFullYear() === d.getFullYear()
    }).reduce((a, x) => a + (x.prixVente || 0) * (x.qty || 0), 0)
    return { label: d.toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' }), ca }
  })
})

const chartMax = computed(() => Math.max(...months.value.map(m => m.ca), 1))
</script>

<template>
  <div>
    <div class="grid grid-cols-2 md:grid-cols-4 gap-2.5 mb-4">
      <StatCard :value="formatPrice(stats.caMonth)" label="CA ce mois" color="text-green-600" />
      <StatCard :value="stats.qteMonth" label="Pièces vendues (30j)" color="text-blue-600" />
      <StatCard :value="formatPrice(stats.caPrev)" label="CA mois précédent" color="text-orange-600" />
      <StatCard v-if="stats.trend !== null" :value="`${stats.trend >= 0 ? '+' : ''}${stats.trend}%`" label="Tendance" :color="stats.trend >= 0 ? 'text-green-600' : 'text-red-600'" />
    </div>

    <!-- Marges : coût figé à la vente -->
    <div v-if="margins.canSee" class="mb-4">
      <div class="flex flex-wrap items-center gap-2 mb-2">
        <div class="card-title !mb-0">Marges</div>
        <div class="flex flex-wrap gap-1">
          <button v-for="p in PERIODS" :key="p.days" type="button" class="chip" :class="{ 'chip-on': period === p.days }" @click="period = p.days">{{ p.label }}</button>
        </div>
        <span class="text-[11px] text-gray-500">Hors taxes, au coût figé le jour de la vente. Visible par l'administrateur et le responsable.</span>
      </div>
      <div v-if="margins.error" class="card p-4 text-[12px] text-red-700">Marges indisponibles : {{ margins.error }}</div>
      <template v-else>
        <div class="grid grid-cols-2 md:grid-cols-4 gap-2.5 mb-3">
          <StatCard :value="formatPrice(marginTotal.revenueHT)" label="CA pièces HT" color="text-blue-600" />
          <StatCard :value="formatPrice(marginTotal.margin)" label="Marge connue" :color="marginTotal.margin < 0 ? 'text-red-600' : 'text-green-600'" />
          <StatCard :value="formatRate(marginTotal.rate)" label="Taux de marge" color="text-green-600" />
          <StatCard :value="unknownShare + ' %'" label="CA au coût inconnu" :color="unknownShare > 0 ? 'text-orange-600' : 'text-gray-500'" />
        </div>
        <p v-if="marginTotal.unknownRevenueHT > 0.005" class="text-[12px] text-orange-700 mb-3">
          {{ formatPrice(marginTotal.unknownRevenueHT) }} HT de ventes n'ont pas de prix d'achat connu : elles ne sont pas comptées dans la marge.
          <template v-if="vehicleRevenueHT > 0.005">
            Dont {{ formatPrice(vehicleRevenueHT) }} de pièces issues de véhicules démontés : leur résultat se lit
            <router-link to="/vehicules" class="underline font-semibold">véhicule par véhicule</router-link>.
          </template>
          <template v-else-if="vehicles.canSee">
            Pour les pièces d'occasion issues d'un démontage, le suivi se fait
            <router-link to="/vehicules" class="underline font-semibold">par véhicule</router-link>.
          </template>
        </p>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-3.5 mb-3.5">
          <div v-for="block in [{ title: 'Par catégorie', rows: byCategory }, { title: 'Par fournisseur', rows: bySupplier }, { title: 'Neuf et occasion', rows: byCondition }]" :key="block.title" class="card p-4">
            <div class="card-title">{{ block.title }}</div>
            <div v-if="!block.rows.length" class="text-gray-500 text-xs py-2">Aucune vente sur la période</div>
            <div v-for="g in block.rows" :key="g.key" class="flex items-baseline gap-2 py-1.5 border-b border-gray-100 text-xs last:border-0">
              <span class="flex-1 min-w-0 truncate font-semibold text-gray-900">{{ g.key }}</span>
              <span class="text-gray-500 shrink-0">{{ formatPrice(g.revenueHT) }}</span>
              <span v-if="g.rate !== null" class="shrink-0 font-semibold w-[92px] text-right" :class="g.margin < 0 ? 'text-red-600' : 'text-green-600'">{{ formatPrice(g.margin) }} · {{ formatRate(g.rate) }}</span>
              <span v-else class="shrink-0 w-[92px] text-right text-orange-700">coût inconnu</span>
            </div>
          </div>
        </div>

        <div class="card p-4 mb-3.5">
          <div class="card-title">Par ticket et par chantier</div>
          <div v-if="!docs.length" class="text-gray-500 text-xs py-2">Aucune vente sur la période</div>
          <div v-for="d in docs" :key="d.key" class="border-b border-gray-100 last:border-0">
            <button type="button" class="w-full flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 text-xs text-left" @click="openDoc = openDoc === d.key ? '' : d.key">
              <span class="text-[10px] text-gray-500 w-[68px] shrink-0">{{ day(d.ts) }}</span>
              <span class="badge badge-gray shrink-0">{{ KIND_LABELS[d.kind] }}</span>
              <span class="font-mono font-semibold text-gray-900 mr-auto max-w-full truncate">{{ d.doc || d.lines[0].name }}</span>
              <span class="text-gray-500 shrink-0">{{ formatPrice(d.revenueHT) }} HT</span>
              <span v-if="d.rate !== null" class="shrink-0 font-semibold" :class="d.margin < 0 ? 'text-red-600' : 'text-green-600'">marge {{ formatPrice(d.margin) }} · {{ formatRate(d.rate) }}</span>
              <span v-if="d.unknownLines" class="badge badge-orange shrink-0">{{ d.unknownLines }} au coût inconnu</span>
            </button>
            <div v-if="openDoc === d.key" class="pb-2 pl-2 sm:pl-[76px] space-y-1">
              <div v-for="l in d.lines" :key="l.id" class="flex flex-wrap items-baseline gap-x-2 text-[11px] text-gray-600">
                <span class="text-amber-600 font-bold shrink-0">{{ l.ref }}</span>
                <span class="flex-1 min-w-[140px]">{{ l.name }} × {{ l.qty }}</span>
                <span class="shrink-0">vendu {{ formatPrice(lineFigures(l).revenueHT) }} HT</span>
                <span v-if="l.unitCost !== null" class="shrink-0">acheté {{ formatPrice(l.unitCost) }} l'unité{{ l.costSource === 'reconstitue' ? ' (reconstitué)' : '' }}</span>
                <span v-else class="shrink-0 text-orange-700">coût inconnu</span>
                <span v-if="l.refund > 0" class="shrink-0 text-teal-700">remboursé {{ formatPrice(l.refund) }} TTC</span>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
      <!-- Top pièces -->
      <div class="card p-5">
        <div class="card-title">Top 10 pièces vendues</div>
        <div v-if="!topPieces.length" class="text-gray-500 text-xs py-3">Aucune vente</div>
        <div v-for="(p, i) in topPieces" :key="p.ref" class="flex items-center gap-2 py-1.5 border-b border-gray-200 text-xs">
          <span class="font-bold text-sm text-amber-600 min-w-[22px]">#{{ i + 1 }}</span>
          <div class="flex-1">
            <div class="font-semibold">{{ p.name }}</div>
            <div class="text-[10px] text-amber-600">{{ p.ref }}</div>
          </div>
          <span class="text-gray-500 text-[11px]">{{ p.qty }} vendu(s)</span>
          <span class="text-green-600 font-semibold ml-2">{{ p.ca.toFixed(2) }} €</span>
        </div>
      </div>

      <!-- Graphique mois -->
      <div class="card p-5">
        <div class="card-title">CA mois sur mois</div>
        <div class="flex items-end gap-1 h-20">
          <div v-for="(m, i) in months" :key="m.label" class="flex-1 flex flex-col items-center gap-0.5">
            <span class="text-[8px] text-amber-600">{{ m.ca > 0 ? m.ca.toFixed(0) + '€' : '' }}</span>
            <div
              class="w-full rounded-t min-h-[2px]"
              :class="i === months.length - 1 ? 'bg-green-500' : 'bg-brand'"
              :style="{ height: Math.max((m.ca / chartMax) * 65, 2) + 'px' }"
            ></div>
            <span class="text-[9px] text-gray-500">{{ m.label }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
