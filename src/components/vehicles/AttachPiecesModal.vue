<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useStockStore } from '@/stores/stock'
import { useVehiclesStore } from '@/stores/vehicles'
import { useToast } from '@/composables/useToast'
import { formatPrice, formatRef } from '@/utils/format'
import type { DonorVehicle } from '@/utils/vehicle'
import type { Piece } from '@/types'
import BaseModal from '@/components/ui/BaseModal.vue'

/**
 * Rattachement groupé : on coche les pièces d'occasion issues du véhicule,
 * parmi celles qui ne sont rattachées à aucun autre. Les pièces déjà vendues
 * restent proposées : leurs ventes comptent dans le résultat du véhicule.
 */
const props = defineProps<{ open: boolean; vehicle: DonorVehicle }>()
const emit = defineEmits<{ close: [] }>()

const stock = useStockStore()
const vehicles = useVehiclesStore()
const { toast } = useToast()

const search = ref('')
const model = ref('')
const onlyDismantled = ref(false)
const withArchived = ref(false)
const checked = ref<Set<string>>(new Set())
const saving = ref(false)

watch(() => props.open, (open) => {
  if (!open) return
  search.value = ''
  model.value = ''
  onlyDismantled.value = false
  withArchived.value = false
  checked.value = new Set()
})

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** Pièces d'occasion libres (rattachées à aucun véhicule). */
const candidates = computed(() =>
  stock.pieces.filter((p) => p._id && p.condition === 'occasion' && !vehicles.vehicleOf[p._id] && (withArchived.value || !p.archived)),
)
const archivedCount = computed(() => stock.pieces.filter((p) => p._id && p.condition === 'occasion' && p.archived && !vehicles.vehicleOf[p._id]).length)

/** Modèles les plus fréquents parmi les pièces libres : un clic filtre la liste. */
const models = computed(() => {
  const count = new Map<string, number>()
  for (const p of candidates.value) {
    const m = p.vehicle.trim()
    if (m) count.set(m, (count.get(m) ?? 0) + 1)
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).slice(0, 14)
})

const filtered = computed(() => {
  const words = norm(search.value).split(/\s+/).filter(Boolean)
  return candidates.value
    .filter((p) => !model.value || p.vehicle.trim() === model.value)
    .filter((p) => !onlyDismantled.value || p.source === 'demontage')
    .filter((p) => {
      if (!words.length) return true
      const hay = norm([p.ref, p.name, p.vehicle, p.oem, p.donor, p.zone].join(' '))
      return words.every((w) => hay.includes(w))
    })
    .sort((a, b) => a.vehicle.localeCompare(b.vehicle, 'fr') || a.ref.localeCompare(b.ref))
})

const allChecked = computed(() => filtered.value.length > 0 && filtered.value.every((p) => checked.value.has(p._id as string)))

function toggle(p: Piece) {
  const id = p._id as string
  const next = new Set(checked.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  checked.value = next
}
function toggleAll() {
  const next = new Set(checked.value)
  const all = allChecked.value
  for (const p of filtered.value) {
    if (all) next.delete(p._id as string)
    else next.add(p._id as string)
  }
  checked.value = next
}

async function save() {
  if (saving.value || !checked.value.size) return
  saving.value = true
  const n = checked.value.size
  try {
    await vehicles.attach(props.vehicle.id, [...checked.value])
    toast(n > 1 ? `${n} pièces rattachées` : '1 pièce rattachée')
    emit('close')
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <BaseModal :open="open" :title="'Rattacher des pièces à ' + vehicle.label" max-width="760px" @close="emit('close')">
    <div class="space-y-3">
      <p class="text-[12px] text-gray-500 leading-snug">
        Cochez les pièces d'occasion qui viennent de ce véhicule. Les pièces déjà vendues sont proposées aussi : leurs ventes comptent dans le résultat.
      </p>
      <input v-model="search" class="input" type="search" placeholder="Référence, désignation, modèle…" aria-label="Chercher une pièce">
      <div v-if="models.length" class="flex flex-wrap gap-1">
        <button v-for="[name, n] in models" :key="name" type="button" class="chip" :class="{ 'chip-on': model === name }" @click="model = model === name ? '' : name">
          {{ name }} <span class="text-gray-400">{{ n }}</span>
        </button>
      </div>
      <div class="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-gray-700">
        <label class="flex items-center gap-1.5"><input v-model="onlyDismantled" type="checkbox"> Provenance « démontage » seulement</label>
        <label v-if="archivedCount" class="flex items-center gap-1.5"><input v-model="withArchived" type="checkbox"> Avec les {{ archivedCount }} pièces archivées</label>
      </div>

      <div class="border border-gray-200 rounded-lg overflow-hidden">
        <label class="flex items-center gap-2.5 px-3 py-2 bg-gray-50 border-b border-gray-200 text-[12px] font-semibold text-gray-700">
          <input type="checkbox" :checked="allChecked" :disabled="!filtered.length" @change="toggleAll">
          Tout cocher ({{ filtered.length }} affichée{{ filtered.length > 1 ? 's' : '' }})
        </label>
        <div class="max-h-[46vh] overflow-y-auto">
          <div v-if="!filtered.length" class="px-3 py-6 text-center text-[13px] text-gray-500">
            {{ candidates.length ? 'Aucune pièce ne correspond.' : "Toutes les pièces d'occasion sont déjà rattachées à un véhicule." }}
          </div>
          <label v-for="p in filtered" :key="p._id" class="flex items-center gap-2.5 px-3 py-2 border-b border-gray-100 last:border-0 text-[13px] cursor-pointer hover:bg-gray-50">
            <input type="checkbox" :checked="checked.has(p._id as string)" @change="toggle(p)">
            <span class="font-mono font-semibold text-amber-600 shrink-0 w-[64px]">{{ formatRef(p.ref) }}</span>
            <span class="flex-1 min-w-0">
              <span class="block truncate text-gray-900">{{ p.name }}</span>
              <span class="block truncate text-[11px] text-gray-500">{{ p.vehicle || 'Modèle non renseigné' }}</span>
            </span>
            <span v-if="p.archived" class="badge badge-gray shrink-0">archivée</span>
            <span v-else-if="p.qty <= 0" class="badge badge-blue shrink-0">vendue</span>
            <span v-else class="text-[11px] text-gray-500 shrink-0">{{ p.qty }} en stock</span>
            <span class="text-gray-700 shrink-0 w-[70px] text-right">{{ formatPrice(p.price) }}</span>
          </label>
        </div>
      </div>

      <div class="flex items-center justify-end gap-2">
        <button type="button" class="btn btn-secondary" @click="emit('close')">Annuler</button>
        <button type="button" class="btn btn-primary" :disabled="saving || !checked.size" @click="save">
          {{ checked.size ? `Rattacher ${checked.size} pièce${checked.size > 1 ? 's' : ''}` : 'Rattacher' }}
        </button>
      </div>
    </div>
  </BaseModal>
</template>
