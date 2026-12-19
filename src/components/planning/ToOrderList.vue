<script setup lang="ts">
import { ref, computed } from 'vue'
import { usePlanningStore } from '@/stores/planning'
import type { ToOrderItem } from '@/stores/planning'
import { useStockStore } from '@/stores/stock'
import { useSuppliersStore } from '@/stores/suppliers'
import { useToast } from '@/composables/useToast'
import { formatRef } from '@/utils/format'
import { parseCost } from '@/stores/receipts'
import AppIcon from '@/components/ui/AppIcon.vue'

/**
 * Liste « à commander » : ce que le stock ne couvre pas sur les chantiers
 * acceptés, regroupé par fournisseur pour passer une commande par appel.
 */
const emit = defineEmits<{ open: [interventionId: string] }>()

const planning = usePlanningStore()
const stock = useStockStore()
const suppliers = useSuppliersStore()
const { toast } = useToast()

const busy = ref(false)
const NO_SUPPLIER = 'Fournisseur non renseigné'

interface Line extends ToOrderItem {
  /** Sellable du moment, pour une pièce du stock : il peut couvrir le manquant. */
  available: number
  supplierRef: string
}
interface Group {
  supplier: string
  phone: string
  lines: Line[]
  pending: number
}

const groups = computed<Group[]>(() => {
  const map = new Map<string, Group>()
  for (const item of planning.toOrder) {
    const piece = item.part.pieceId ? stock.pieces.find((p) => p._id === item.part.pieceId) : undefined
    const sup = item.part.pieceId
      ? suppliers.items.find((s) => s.name === piece?.supplier)
      : suppliers.items.find((s) => s.id === item.part.supplierId)
    const name = (item.part.pieceId ? piece?.supplier : sup?.name) || NO_SUPPLIER
    let g = map.get(name)
    if (!g) map.set(name, (g = { supplier: name, phone: sup?.phone ?? '', lines: [], pending: 0 }))
    g.lines.push({ ...item, available: Math.max(0, piece?.qty ?? 0), supplierRef: piece?.supplierRef || piece?.oem || '' })
    if (!item.part.orderedAt) g.pending += item.missing
  }
  // Le groupe sans fournisseur en dernier ; les autres par ordre alphabétique.
  return [...map.values()].sort((a, b) =>
    a.supplier === NO_SUPPLIER ? 1 : b.supplier === NO_SUPPLIER ? -1 : a.supplier.localeCompare(b.supplier, 'fr'),
  )
})

const pendingTotal = computed(() => groups.value.reduce((a, g) => a + g.pending, 0))

function day(iso: string) {
  return new Date(iso).toLocaleDateString('fr-FR')
}
function refOf(l: Line): string {
  if (!l.part.pieceId) return l.part.ref
  return l.supplierRef || formatRef(l.part.ref)
}

async function run(fn: () => Promise<unknown>, done?: string) {
  if (busy.value) return
  busy.value = true
  try {
    await fn()
    if (done) toast(done)
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    busy.value = false
  }
}

function toggleOrdered(l: Line) {
  if (!l.part.id) return
  void run(() => planning.orderPart(l.part.id!, !l.part.orderedAt), l.part.orderedAt ? 'Coche « commandée » retirée' : 'Pièce notée comme commandée')
}
/** Ligne en cours de réception : son prix d'achat est demandé, sans être obligatoire. */
const receivingId = ref('')
const receiveCost = ref('')
function receive(l: Line) {
  if (!l.part.id) return
  receivingId.value = l.part.id
  receiveCost.value = ''
}
function confirmReceive(l: Line) {
  if (!l.part.id) return
  const raw = receiveCost.value.replace(',', '.').trim()
  const cost = raw ? parseCost(raw) : null
  if (raw && cost === null) { toast("Prix d'achat invalide", true); return }
  void run(async () => {
    await planning.receivePart(l.part.id!, l.missing, cost)
    receivingId.value = ''
  }, 'Pièce reçue : elle est tenue pour le chantier')
}
function reserve(l: Line) {
  if (!l.intervention._id) return
  void run(async () => {
    const n = await planning.reserve(l.intervention._id!)
    toast(n ? `${n} pièce${n > 1 ? 's' : ''} réservée${n > 1 ? 's' : ''} pour ${l.intervention.clientName}` : 'Rien à réserver pour ce chantier', !n)
  })
}

/** Texte à coller dans un message ou à dicter au téléphone. */
async function copyGroup(g: Group) {
  const lines = g.lines
    .filter((l) => !l.part.orderedAt)
    .map((l) => `- ${l.missing} x ${l.part.name}${refOf(l) ? ' (réf. ' + refOf(l) + ')' : ''} pour ${l.intervention.vehicleMake} ${l.intervention.vehicleModel} ${l.intervention.vehiclePlate}`.replace(/\s+/g, ' ').trim())
  if (!lines.length) { toast('Tout est déjà noté comme commandé chez ce fournisseur', true); return }
  try {
    await navigator.clipboard.writeText(`Commande FISSA PIÈCE AUTO\n${lines.join('\n')}`)
    toast('Liste copiée')
  } catch {
    toast('Copie impossible sur ce navigateur', true)
  }
}
</script>

<template>
  <div class="space-y-3">
    <div v-if="!groups.length" class="card p-10 text-center">
      <AppIcon name="check-circle" class="w-8 h-8 mx-auto text-green-600 mb-2" />
      <div class="text-sm font-semibold text-gray-900">Rien à commander</div>
      <div class="text-xs text-gray-500 mt-1">Le stock couvre toutes les pièces des chantiers acceptés.</div>
    </div>

    <p v-else class="text-[12px] text-gray-500">
      {{ pendingTotal }} pièce{{ pendingTotal > 1 ? 's' : '' }} à commander. Une pièce entre ici quand un devis accepté dépasse le stock, et en sort quand elle est réservée, reçue ou retirée du chantier.
    </p>

    <div v-for="g in groups" :key="g.supplier" class="card overflow-hidden">
      <div class="px-4 py-3 border-b border-gray-200 flex flex-wrap items-center gap-2">
        <AppIcon name="truck" class="w-4 h-4 text-gray-500" />
        <span class="text-sm font-bold text-gray-900">{{ g.supplier }}</span>
        <a v-if="g.phone" :href="'tel:' + g.phone.replace(/\s+/g, '')" class="text-[12px] text-amber-700 underline">{{ g.phone }}</a>
        <span class="badge" :class="g.pending ? 'badge-orange' : 'badge-violet'">{{ g.pending ? g.pending + ' à commander' : 'Tout est commandé' }}</span>
        <button type="button" class="btn btn-sm btn-secondary ml-auto" @click="copyGroup(g)">Copier la liste</button>
      </div>

      <div class="divide-y divide-gray-100">
        <div v-for="l in g.lines" :key="l.part.id" class="px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span class="text-[13px] font-bold text-gray-900 w-8 shrink-0">{{ l.missing }} ×</span>
          <div class="min-w-0 flex-1 basis-56">
            <div class="text-[13px] text-gray-900 truncate">
              {{ l.part.name }}
              <span v-if="refOf(l)" class="badge-ref ml-1">{{ refOf(l) }}</span>
              <span v-if="!l.part.pieceId" class="badge badge-gray ml-1">Hors stock</span>
            </div>
            <button type="button" class="text-[11px] text-gray-500 hover:text-gray-900 underline text-left" @click="emit('open', l.intervention._id!)">
              {{ l.intervention.clientName }} · {{ l.intervention.vehicleMake }} {{ l.intervention.vehicleModel }} {{ l.intervention.vehiclePlate }}<template v-if="l.intervention.dateScheduled"> · prévu le {{ day(l.intervention.dateScheduled) }}</template>
            </button>
          </div>
          <span v-if="l.part.orderedAt" class="badge badge-violet shrink-0">Commandée le {{ day(l.part.orderedAt) }}</span>
          <span v-if="l.available > 0" class="badge badge-green shrink-0">{{ l.available }} arrivée{{ l.available > 1 ? 's' : '' }} en stock</span>
          <div class="flex gap-1.5 shrink-0">
            <button v-if="l.available > 0" type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="reserve(l)">Réserver</button>
            <button v-if="!l.part.pieceId" type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="receive(l)">Reçue</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="toggleOrdered(l)">{{ l.part.orderedAt ? 'Pas commandée' : 'Commandée' }}</button>
          </div>
          <!-- Réception : le prix d'achat sert à la marge du chantier -->
          <div v-if="receivingId === l.part.id" class="basis-full flex flex-wrap items-end gap-2 rounded-lg bg-amber-50 border border-amber-200 p-2">
            <label class="block">
              <span class="text-[11px] text-gray-600 block mb-0.5">Prix d'achat HT l'unité (facultatif)</span>
              <input v-model="receiveCost" inputmode="decimal" class="input !w-32" placeholder="0,00" @keydown.enter.prevent="confirmReceive(l)">
            </label>
            <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="confirmReceive(l)">Valider la réception</button>
            <button type="button" class="btn btn-sm btn-secondary" :disabled="busy" @click="receivingId = ''">Annuler</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
