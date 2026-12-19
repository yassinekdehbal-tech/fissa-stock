<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useStockStore } from '@/stores/stock'
import { useMarginsStore } from '@/stores/margins'
import { useVehiclesStore } from '@/stores/vehicles'
import { useToast } from '@/composables/useToast'
import { vehicleFigures } from '@/utils/vehicle'
import { lineFigures } from '@/utils/margin'
import { formatPrice, formatRef } from '@/utils/format'
import type { Piece } from '@/types'
import AppIcon from '@/components/ui/AppIcon.vue'
import StatCard from '@/components/ui/StatCard.vue'
import VehicleFormModal from '@/components/vehicles/VehicleFormModal.vue'
import AttachPiecesModal from '@/components/vehicles/AttachPiecesModal.vue'

/**
 * Fiche d'un véhicule démonté : son coût, ce que ses pièces ont rapporté au
 * fil des ventes, le stock qu'il lui reste, et le rattachement de ses pièces.
 */
const route = useRoute()
const router = useRouter()
const stock = useStockStore()
const margins = useMarginsStore()
const vehicles = useVehiclesStore()
const { toast } = useToast()


const editOpen = ref(false)
const attachOpen = ref(false)
const busy = ref(false)

watch(() => vehicles.canSee, (can) => { if (can) { void vehicles.load(true); void margins.load(true) } }, { immediate: true })

const id = computed(() => String(route.params.id ?? ''))
const vehicle = computed(() => vehicles.byId(id.value))

const pieces = computed<Piece[]>(() => {
  const ids = new Set(vehicles.piecesOf[id.value] ?? [])
  return stock.pieces.filter((p) => p._id && ids.has(p._id)).sort((a, b) => a.ref.localeCompare(b.ref))
})

const figures = computed(() =>
  vehicle.value
    ? vehicleFigures(vehicle.value, pieces.value.map((p) => ({ id: p._id as string, qty: p.qty, price: p.price, archived: p.archived })), margins.lines)
    : null,
)

/** Ventes par pièce : unités vendues (retours déduits) et montant hors taxes. */
const soldByPiece = computed(() => {
  const map: Record<string, { units: number; revenueHT: number }> = {}
  for (const s of figures.value?.sales ?? []) {
    const key = s.line.pieceId as string
    const row = (map[key] ??= { units: 0, revenueHT: 0 })
    row.units += s.line.qty - s.line.qtyBack
    row.revenueHT += s.revenueHT
  }
  return map
})

/** Part du coût récupérée, en % (peut dépasser 100) ; la barre, elle, s'arrête à 100. */
const percent = computed(() => {
  const p = figures.value?.progress
  return p === null || p === undefined ? 0 : Math.max(0, Math.round(p * 100))
})
const barWidth = computed(() => Math.min(100, percent.value))
/** Ventes de la plus récente à la plus ancienne, pour la lecture. */
const salesDesc = computed(() => [...(figures.value?.sales ?? [])].reverse())

function day(iso: string | null): string {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isNaN(t) ? '' : new Date(t).toLocaleDateString('fr-FR')
}

async function run(action: () => Promise<void>, done?: string) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
    if (done) toast(done)
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    busy.value = false
  }
}

function detach(p: Piece) {
  if (!confirm(`Détacher ${formatRef(p.ref)} de ce véhicule ? La pièce reste en stock.`)) return
  void run(() => vehicles.detach([p._id as string]), 'Pièce détachée')
}
function toggleClosed() {
  const v = vehicle.value
  if (!v) return
  void run(() => vehicles.setClosed(v.id, !v.closedAt), v.closedAt ? 'Véhicule rouvert' : 'Véhicule clos')
}
function remove() {
  const v = vehicle.value
  if (!v) return
  const n = pieces.value.length
  const detail = n ? ` Ses ${n} pièce${n > 1 ? 's' : ''} restent en stock, sans véhicule.` : ''
  if (!confirm(`Supprimer la fiche de « ${v.label} » ?${detail}`)) return
  void run(async () => { await vehicles.remove(v.id); await router.push('/vehicules') }, 'Véhicule supprimé')
}
</script>

<template>
  <div class="max-w-[980px] mx-auto space-y-3">
    <div v-if="!vehicles.canSee" class="card text-center py-12 text-gray-500 text-sm">
      Le suivi des véhicules démontés est réservé à l'administrateur et au responsable.
    </div>
    <div v-else-if="vehicles.error" class="card p-4 text-[13px] text-red-700">Lecture impossible : {{ vehicles.error }}</div>
    <div v-else-if="!vehicles.loaded" class="card text-center py-12 text-gray-500 text-sm">Chargement…</div>
    <div v-else-if="!vehicle || !figures" class="card text-center py-12 text-gray-500 text-sm space-y-3">
      <div>Ce véhicule n'existe pas ou a été supprimé.</div>
      <router-link to="/vehicules" class="btn btn-secondary inline-flex">Retour aux véhicules</router-link>
    </div>

    <template v-else>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <router-link to="/vehicules" class="icon-btn border-gray-200 bg-white w-9 h-9 hidden lg:flex" title="Retour"><AppIcon name="arrow-left" class="w-4 h-4" /></router-link>
        <div class="flex-1 min-w-[200px]">
          <h1 class="page-title flex flex-wrap items-center gap-2">
            {{ vehicle.label }}
            <span v-if="vehicle.plate" class="badge badge-gray font-mono">{{ vehicle.plate }}</span>
            <span v-if="vehicle.closedAt" class="badge badge-gray">Clos</span>
          </h1>
          <p class="page-subtitle">
            Acheté le {{ day(vehicle.purchaseDate) }}<template v-if="vehicle.seller"> à {{ vehicle.seller }}</template><template v-if="vehicle.docRef"> · facture {{ vehicle.docRef }}</template><template v-if="vehicle.vin"> · VIN {{ vehicle.vin }}</template>
          </p>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button type="button" class="btn btn-secondary btn-sm" @click="editOpen = true"><AppIcon name="edit" class="w-3.5 h-3.5" /> Modifier</button>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="toggleClosed">{{ vehicle.closedAt ? 'Rouvrir' : 'Clore' }}</button>
          <button type="button" class="btn btn-secondary btn-sm text-red-600" :disabled="busy" @click="remove"><AppIcon name="trash" class="w-3.5 h-3.5" /> Supprimer</button>
        </div>
      </div>

      <div class="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <StatCard :value="formatPrice(figures.cost)" label="Coût du véhicule" tone="gray" />
        <StatCard :value="formatPrice(figures.recovered)" label="Déjà récupéré HT" tone="blue" />
        <StatCard :value="formatPrice(Math.abs(figures.result))" :label="figures.result < 0 ? 'Reste à récupérer' : 'Bénéfice'" :tone="figures.result < 0 ? 'orange' : 'green'" />
        <StatCard :value="formatPrice(figures.stockValueHT)" label="Stock restant HT" tone="amber" />
      </div>

      <div class="card p-4 lg:p-5 space-y-2.5">
        <div v-if="figures.cost <= 0" class="text-[13px] text-orange-700">
          Le prix d'achat n'est pas renseigné : le résultat ne veut rien dire tant qu'il manque.
          <button type="button" class="underline font-semibold" @click="editOpen = true">Le renseigner</button>
        </div>
        <template v-else>
          <div class="flex items-baseline justify-between text-[12px] text-gray-600">
            <span>{{ percent }} % du coût récupéré</span>
            <span>{{ formatPrice(figures.recovered) }} sur {{ formatPrice(figures.cost) }}</span>
          </div>
          <div class="h-2.5 rounded-full bg-gray-100 overflow-hidden" role="progressbar" :aria-valuenow="barWidth" aria-valuemin="0" aria-valuemax="100">
            <div class="h-full rounded-full" :class="figures.result < 0 ? 'bg-brand' : 'bg-green-500'" :style="{ width: barWidth + '%' }"></div>
          </div>
          <p v-if="figures.result >= 0" class="text-[13px] text-green-700">
            <template v-if="figures.breakEvenAt">Le véhicule est remboursé depuis le {{ day(figures.breakEvenAt) }}<template v-if="figures.breakEvenDays !== null">, {{ figures.breakEvenDays }} jour{{ figures.breakEvenDays > 1 ? 's' : '' }} après l'achat</template>.</template>
            <template v-else>Le véhicule est remboursé.</template>
            <template v-if="figures.unitsInStock">Tout ce qui se vend maintenant est du bénéfice.</template>
          </p>
          <p v-else class="text-[13px] text-gray-700">
            Il reste <strong class="text-gray-900">{{ formatPrice(-figures.result) }}</strong> à récupérer.
            <template v-if="figures.unitsInStock">
              Si tout le stock restant part au prix affiché, le véhicule finit à
              <strong :class="figures.projected < 0 ? 'text-red-600' : 'text-green-700'">{{ figures.projected < 0 ? '' : '+' }}{{ formatPrice(figures.projected) }}</strong>.
            </template>
            <template v-else-if="figures.piecesTotal">Il n'a plus de pièce en stock.</template>
          </p>
        </template>

        <dl class="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 text-[12px] pt-1 border-t border-gray-100">
          <div><dt class="text-gray-500">Prix d'achat HT</dt><dd class="text-gray-900 font-semibold">{{ formatPrice(vehicle.purchasePrice) }}</dd></div>
          <div><dt class="text-gray-500">Frais</dt><dd class="text-gray-900 font-semibold">{{ formatPrice(vehicle.fees) }}</dd></div>
          <div><dt class="text-gray-500">Ventes des pièces HT</dt><dd class="text-gray-900 font-semibold">{{ formatPrice(figures.salesHT) }}</dd></div>
          <div><dt class="text-gray-500">Carcasse revendue</dt><dd class="text-gray-900 font-semibold">{{ formatPrice(figures.carcass) }}</dd></div>
        </dl>
        <p class="text-[11px] text-gray-500 leading-snug">
          Achat, frais et carcasse sont saisis hors taxes. Les ventes sont comptées hors taxes, au taux de TVA de 20 %.
        </p>
        <p v-if="vehicle.notes" class="text-[12px] text-gray-600 whitespace-pre-line">{{ vehicle.notes }}</p>
      </div>

      <section class="card p-4 lg:p-5">
        <div class="flex flex-wrap items-center gap-2 mb-2">
          <h2 class="card-title !mb-0 mr-auto">
            Pièces rattachées <span class="text-gray-400 font-normal">({{ pieces.length }})</span>
          </h2>
          <span class="text-[11px] text-gray-500">{{ figures.unitsSold }} vendue{{ figures.unitsSold > 1 ? 's' : '' }} · {{ figures.unitsInStock }} en stock</span>
          <button type="button" class="btn btn-primary btn-sm" @click="attachOpen = true"><AppIcon name="plus" class="w-3.5 h-3.5" /> Rattacher des pièces</button>
        </div>
        <div v-if="!pieces.length" class="text-[13px] text-gray-500 py-4 text-center">
          Aucune pièce rattachée. Rattachez les pièces d'occasion issues de ce véhicule pour suivre ce qu'il rapporte.
        </div>
        <div v-for="p in pieces" :key="p._id" class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 py-2 border-t border-gray-100 first:border-t-0 text-[13px]">
          <router-link :to="'/piece/' + p._id" class="font-mono font-semibold text-amber-600 hover:underline shrink-0 w-[64px]">{{ formatRef(p.ref) }}</router-link>
          <span class="flex-1 min-w-[140px] text-gray-900">{{ p.name }}</span>
          <span v-if="p.archived" class="badge badge-gray shrink-0">archivée</span>
          <span v-else-if="p.qty > 0" class="text-[12px] text-gray-500 shrink-0">{{ p.qty }} en stock à {{ formatPrice(p.price) }}</span>
          <span v-else class="badge badge-gray shrink-0">plus en stock</span>
          <span v-if="soldByPiece[p._id as string]?.units" class="badge badge-green shrink-0">
            {{ soldByPiece[p._id as string].units }} vendue{{ soldByPiece[p._id as string].units > 1 ? 's' : '' }} · {{ formatPrice(soldByPiece[p._id as string].revenueHT) }} HT
          </span>
          <button type="button" class="icon-btn shrink-0" :disabled="busy" :title="'Détacher ' + p.ref" :aria-label="'Détacher ' + p.ref" @click="detach(p)">
            <AppIcon name="x" class="w-3.5 h-3.5" />
          </button>
        </div>
      </section>

      <section class="card p-4 lg:p-5">
        <h2 class="card-title">Ventes de ses pièces</h2>
        <div v-if="!salesDesc.length" class="text-[13px] text-gray-500 py-3 text-center">Aucune vente pour l'instant.</div>
        <div v-for="s in salesDesc" :key="s.line.id" class="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 py-1.5 border-t border-gray-100 first:border-t-0 text-[12px]">
          <span class="text-gray-500 shrink-0 w-[68px]">{{ day(s.line.soldAt) }}</span>
          <span class="font-mono font-semibold text-amber-600 shrink-0">{{ formatRef(s.line.ref) }}</span>
          <span class="flex-1 min-w-[140px] text-gray-900">{{ s.line.name }}<template v-if="s.line.qty !== 1"> × {{ s.line.qty }}</template></span>
          <span v-if="s.line.doc" class="font-mono text-gray-500 shrink-0">{{ s.line.doc }}</span>
          <span v-if="s.line.refund > 0" class="text-teal-700 shrink-0">remboursé {{ formatPrice(s.line.refund) }} TTC</span>
          <span class="font-semibold text-gray-900 shrink-0">{{ formatPrice(lineFigures(s.line).revenueHT) }} HT</span>
          <span class="shrink-0 w-[96px] text-right" :class="figures.cost > 0 && s.cumulative >= figures.cost ? 'text-green-700 font-semibold' : 'text-gray-500'">cumul {{ formatPrice(s.cumulative) }}</span>
        </div>
      </section>

      <VehicleFormModal :open="editOpen" :vehicle="vehicle" @close="editOpen = false" />
      <AttachPiecesModal :open="attachOpen" :vehicle="vehicle" @close="attachOpen = false" />
    </template>
  </div>
</template>
