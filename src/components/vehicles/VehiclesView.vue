<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useStockStore } from '@/stores/stock'
import { useMarginsStore } from '@/stores/margins'
import { useVehiclesStore } from '@/stores/vehicles'
import { vehicleFigures } from '@/utils/vehicle'
import type { VehiclePiece } from '@/utils/vehicle'
import { formatPrice } from '@/utils/format'
import AppIcon from '@/components/ui/AppIcon.vue'
import StatCard from '@/components/ui/StatCard.vue'
import VehicleFormModal from '@/components/vehicles/VehicleFormModal.vue'

/**
 * Véhicules démontés : ce que chaque véhicule a coûté et ce que ses pièces
 * ont déjà rapporté. Réservé à l'administrateur et au responsable.
 */
const router = useRouter()
const stock = useStockStore()
const margins = useMarginsStore()
const vehicles = useVehiclesStore()

const formOpen = ref(false)
const showClosed = ref(false)

watch(() => vehicles.canSee, (can) => { if (can) { void vehicles.load(true); void margins.load(true) } }, { immediate: true })

const pieceById = computed(() => {
  const map: Record<string, VehiclePiece> = {}
  for (const p of stock.pieces) if (p._id) map[p._id] = { id: p._id, qty: p.qty, price: p.price, archived: p.archived }
  return map
})

const rows = computed(() =>
  vehicles.items.map((v) => {
    const pieces = (vehicles.piecesOf[v.id] ?? []).map((id) => pieceById.value[id]).filter(Boolean)
    return { vehicle: v, figures: vehicleFigures(v, pieces, margins.lines) }
  }),
)
const openRows = computed(() => rows.value.filter((r) => !r.vehicle.closedAt))
const closedRows = computed(() => rows.value.filter((r) => r.vehicle.closedAt))
const shown = computed(() => (showClosed.value ? rows.value : openRows.value))

const totals = computed(() => {
  const t = { cost: 0, recovered: 0, result: 0, stockValueHT: 0 }
  for (const r of rows.value) {
    t.cost += r.figures.cost
    t.recovered += r.figures.recovered
    t.result += r.figures.result
    t.stockValueHT += r.figures.stockValueHT
  }
  return t
})

/** Pièces d'occasion actives qui ne sont rattachées à aucun véhicule. */
const unattached = computed(() => stock.activePieces.filter((p) => p.condition === 'occasion' && p._id && !vehicles.vehicleOf[p._id]).length)

function percent(progress: number | null): number {
  return progress === null ? 0 : Math.min(100, Math.max(0, Math.round(progress * 100)))
}
function day(iso: string): string {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? '' : new Date(t).toLocaleDateString('fr-FR')
}
</script>

<template>
  <div class="max-w-[980px] mx-auto space-y-3">
    <div class="flex items-center gap-3">
      <div class="flex-1 min-w-0">
        <h1 class="page-title hidden lg:block">Véhicules démontés</h1>
        <p class="page-subtitle hidden sm:block">Ce que chaque véhicule a coûté et ce que ses pièces ont rapporté</p>
      </div>
      <button v-if="vehicles.canSee" type="button" class="btn btn-primary whitespace-nowrap" @click="formOpen = true">
        <AppIcon name="plus" class="w-4 h-4" /> Nouveau véhicule
      </button>
    </div>

    <div v-if="!vehicles.canSee" class="card text-center py-12 text-gray-500 text-sm">
      Le suivi des véhicules démontés est réservé à l'administrateur et au responsable.
    </div>
    <div v-else-if="vehicles.error" class="card p-4 text-[13px] text-red-700">Lecture impossible : {{ vehicles.error }}</div>
    <div v-else-if="!vehicles.loaded" class="card text-center py-12 text-gray-500 text-sm">Chargement…</div>

    <template v-else>
      <div v-if="!rows.length" class="card p-6 text-center text-sm text-gray-600 space-y-2">
        <div class="font-semibold text-gray-900">Aucun véhicule pour l'instant</div>
        <p class="max-w-[520px] mx-auto leading-snug">
          Créez la fiche d'un véhicule acheté pour être démonté, avec son prix d'achat, puis rattachez-lui ses pièces d'occasion.
          L'écran montre ensuite ce qu'il reste à récupérer, ou le bénéfice, au fil des ventes.
        </p>
      </div>

      <template v-else>
        <div class="grid grid-cols-2 md:grid-cols-4 gap-2.5">
          <StatCard :value="formatPrice(totals.cost)" label="Coût des véhicules" tone="gray" />
          <StatCard :value="formatPrice(totals.recovered)" label="Déjà récupéré HT" tone="blue" />
          <StatCard :value="formatPrice(Math.abs(totals.result))" :label="totals.result < 0 ? 'Reste à récupérer' : 'Bénéfice'" :tone="totals.result < 0 ? 'orange' : 'green'" />
          <StatCard :value="formatPrice(totals.stockValueHT)" label="Stock restant HT" tone="amber" />
        </div>

        <p v-if="closedRows.length" class="text-[11px] text-gray-500 -mt-1">Totaux de tous les véhicules, clos compris.</p>

        <router-link
          v-for="r in shown" :key="r.vehicle.id" :to="'/vehicules/' + r.vehicle.id"
          class="card p-4 block hover:border-gray-300 transition-colors"
        >
          <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span class="text-[15px] font-semibold text-gray-900">{{ r.vehicle.label }}</span>
            <span v-if="r.vehicle.plate" class="badge badge-gray font-mono">{{ r.vehicle.plate }}</span>
            <span v-if="r.vehicle.closedAt" class="badge badge-gray">Clos</span>
            <span class="text-[11px] text-gray-500 mr-auto">acheté le {{ day(r.vehicle.purchaseDate) }}<template v-if="r.vehicle.seller"> à {{ r.vehicle.seller }}</template></span>
            <span v-if="r.figures.cost <= 0" class="badge badge-orange">Prix d'achat à renseigner</span>
            <span v-else-if="r.figures.result < 0" class="text-[13px] font-semibold text-orange-700">reste {{ formatPrice(-r.figures.result) }} à récupérer</span>
            <span v-else class="text-[13px] font-semibold text-green-700">bénéfice {{ formatPrice(r.figures.result) }}</span>
          </div>
          <div class="mt-2.5 h-2 rounded-full bg-gray-100 overflow-hidden" role="progressbar" :aria-valuenow="percent(r.figures.progress)" aria-valuemin="0" aria-valuemax="100">
            <div class="h-full rounded-full" :class="r.figures.result < 0 ? 'bg-brand' : 'bg-green-500'" :style="{ width: percent(r.figures.progress) + '%' }"></div>
          </div>
          <div class="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-gray-600">
            <span>Coût {{ formatPrice(r.figures.cost) }}</span>
            <span>Récupéré {{ formatPrice(r.figures.recovered) }} HT</span>
            <span>{{ r.figures.piecesTotal }} {{ r.figures.piecesTotal > 1 ? 'pièces rattachées' : 'pièce rattachée' }}</span>
            <span>{{ r.figures.unitsSold }} vendue{{ r.figures.unitsSold > 1 ? 's' : '' }}</span>
            <span>{{ r.figures.unitsInStock }} en stock ({{ formatPrice(r.figures.stockValueHT) }} HT)</span>
          </div>
        </router-link>

        <button v-if="closedRows.length" type="button" class="text-[12px] text-gray-500 underline" @click="showClosed = !showClosed">
          {{ showClosed ? 'Masquer' : 'Afficher' }} {{ closedRows.length > 1 ? `les ${closedRows.length} véhicules clos` : 'le véhicule clos' }}
        </button>
      </template>

      <p v-if="unattached" class="text-[12px] text-gray-500">
        {{ unattached }} pièce{{ unattached > 1 ? 's' : '' }} d'occasion du stock {{ unattached > 1 ? 'ne sont rattachées' : "n'est rattachée" }} à aucun véhicule.
        Le rattachement se fait depuis la fiche du véhicule.
      </p>
    </template>

    <VehicleFormModal :open="formOpen" @close="formOpen = false" @saved="(id) => router.push('/vehicules/' + id)" />
  </div>
</template>
