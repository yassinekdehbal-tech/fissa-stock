<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useStockStore } from '@/stores/stock'
import { useAuthStore } from '@/stores/auth'
import { useReceiptsStore, parseCost } from '@/stores/receipts'
import type { MissingCost } from '@/stores/receipts'
import { useToast } from '@/composables/useToast'
import { formatPrice, formatRef } from '@/utils/format'
import AppIcon from '@/components/ui/AppIcon.vue'

/**
 * Rattrapage du prix d'achat des pièces neuves déjà en stock : celles qui
 * n'ont aucune réception, ou dont la dernière réception est sans prix. La
 * liste suit la facture du fournisseur (une section par fournisseur). Le prix
 * part dans `stock_receipts`, jamais sur la fiche publique ; le stock ne bouge pas.
 */
const stock = useStockStore()
const auth = useAuthStore()
const receipts = useReceiptsStore()
const { toast } = useToast()

interface Row extends MissingCost {
  id: string
  cost: number | ''
  saving: boolean
  /** Prix enregistré pendant cette visite : la ligne reste affichée, cochée. */
  saved: number | null
}

const canEdit = computed(() => auth.isAdmin || auth.hasPerm('magasinier'))
const rows = ref<Row[]>([])
const loading = ref(true)
const loadError = ref('')
const savingAll = ref(false)

async function load() {
  if (!canEdit.value) { loading.value = false; return }
  loading.value = true
  loadError.value = ''
  try {
    const missing = await receipts.listMissingCost()
    // Une mise à jour du stock relance la lecture : les prix déjà tapés et les lignes cochées restent
    const prev = new Map(rows.value.map((r) => [r.id, r]))
    const ids = new Set(missing.map((m) => m.piece._id as string))
    rows.value = [
      ...missing.map((m) => {
        const id = m.piece._id as string
        const old = prev.get(id)
        return old ? { ...old, piece: m.piece, last: m.last } : { ...m, id, cost: '' as number | '', saving: false, saved: null }
      }),
      ...rows.value.filter((r) => r.saved !== null && !ids.has(r.id)),
    ]
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}
// Le stock peut arriver après l'ouverture de la page (accès direct par le lien)
watch(() => [canEdit.value, stock.activePieces.length], load, { immediate: true })

const remaining = computed(() => rows.value.filter((r) => r.saved === null).length)
const done = computed(() => rows.value.length - remaining.value)
const ready = computed(() => rows.value.filter((r) => r.saved === null && parseCost(r.cost) !== null))

/** Une section par fournisseur, pièces triées par référence. */
const groups = computed(() => {
  const map = new Map<string, Row[]>()
  for (const r of rows.value) {
    const key = r.piece.supplier?.trim() || 'Fournisseur non renseigné'
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(r)
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0], 'fr'))
    .map(([supplier, items]) => ({ supplier, items: items.sort((a, b) => a.piece.ref.localeCompare(b.piece.ref)) }))
})

/** Marge unitaire : prix de vente TTC ramené hors taxes (TVA 20 %) moins le prix d'achat HT. */
function margin(r: Row) {
  const cost = r.saved ?? parseCost(r.cost)
  if (cost === null || !(r.piece.price > 0)) return null
  const ht = r.piece.price / 1.2
  return { value: Math.round((ht - cost) * 100) / 100, rate: Math.round(((ht - cost) / ht) * 100) }
}

function receivedLabel(r: Row): string {
  const iso = r.last?.receivedAt || r.piece.added
  const t = iso ? Date.parse(iso) : NaN
  const date = Number.isNaN(t) ? '' : new Date(t).toLocaleDateString('fr-FR')
  const doc = r.last?.docRef ? ' · ' + r.last.docRef : ''
  return (date ? 'Entrée le ' + date : '') + doc
}

async function saveRow(r: Row, quiet = false): Promise<boolean> {
  const cost = parseCost(r.cost)
  if (cost === null) { if (!quiet) toast("Indiquez le prix d'achat HT", true); return false }
  if (r.saving || r.saved !== null) return false
  r.saving = true
  try {
    await receipts.setCost(r.piece, r.last, cost)
    r.saved = cost
    if (!quiet) toast(`${formatRef(r.piece.ref)} : prix d'achat enregistré`)
    return true
  } catch (e) {
    toast(`${formatRef(r.piece.ref)} : ` + (e instanceof Error ? e.message : String(e)), true)
    return false
  } finally {
    r.saving = false
  }
}

async function saveAll() {
  savingAll.value = true
  let ok = 0
  for (const r of ready.value) if (await saveRow(r, true)) ok++
  savingAll.value = false
  if (ok) toast(ok > 1 ? `${ok} prix d'achat enregistrés` : "1 prix d'achat enregistré")
}
</script>

<template>
  <div class="max-w-[760px] mx-auto space-y-3">
    <div class="hidden lg:flex items-center gap-3">
      <router-link to="/stock" class="icon-btn border-gray-200 bg-white w-9 h-9" title="Retour"><AppIcon name="arrow-left" class="w-4 h-4" /></router-link>
      <div class="flex-1 min-w-0">
        <h1 class="page-title">Prix d'achat à compléter</h1>
        <p class="page-subtitle">Pièces neuves en stock sans prix d'achat</p>
      </div>
    </div>

    <div v-if="!canEdit" class="card text-center py-12 text-gray-500 text-sm">
      Le prix d'achat se complète avec un compte administrateur ou magasinier.
    </div>
    <div v-else-if="loading && !rows.length" class="card text-center py-12 text-gray-500 text-sm">Chargement…</div>
    <div v-else-if="loadError" class="card text-center py-10 text-sm text-red-600 space-y-3">
      <div>Lecture impossible : {{ loadError }}</div>
      <button type="button" class="btn btn-secondary" @click="load">Réessayer</button>
    </div>
    <div v-else-if="!rows.length" class="card text-center py-12 text-gray-600 text-sm">
      Toutes les pièces neuves en stock ont un prix d'achat.
    </div>

    <template v-else>
      <div class="card p-4 lg:p-5 text-[13px] text-gray-700 leading-snug space-y-1">
        <div><strong class="text-gray-900">{{ remaining }}</strong> {{ remaining > 1 ? 'pièces neuves restent' : 'pièce neuve reste' }} sans prix d'achat<template v-if="done"> · {{ done }} {{ done > 1 ? 'complétées' : 'complétée' }}</template>.</div>
        <div class="text-gray-500">Saisissez le prix unitaire hors taxes de la facture. Il reste interne : il n'apparaît ni sur la boutique ni sur les annonces, et le stock ne bouge pas.</div>
      </div>

      <section v-for="g in groups" :key="g.supplier" class="card p-4 lg:p-5">
        <h2 class="card-title mb-1.5">{{ g.supplier }} <span class="text-gray-400 font-normal">({{ g.items.length }})</span></h2>
        <div v-for="r in g.items" :key="r.id" class="py-2.5 border-t border-gray-100 first:border-t-0 flex flex-col sm:flex-row sm:items-center gap-2">
          <div class="flex-1 min-w-0">
            <div class="text-[13px] font-semibold text-gray-900 leading-snug">
              <router-link :to="'/piece/' + r.id" class="font-mono text-gray-700 hover:underline">{{ formatRef(r.piece.ref) }}</router-link>
              · {{ r.piece.name }}
            </div>
            <div class="text-[12px] text-gray-500">
              {{ r.piece.qty }} en stock · vendue {{ formatPrice(r.piece.price) }} TTC<template v-if="receivedLabel(r)"> · {{ receivedLabel(r) }}</template>
            </div>
            <div v-if="margin(r)" class="text-[12px]" :class="margin(r)!.value < 0 ? 'text-red-600' : 'text-green-700'">
              Marge par unité : {{ margin(r)!.value.toFixed(2) }} € HT ({{ margin(r)!.rate }} %)<template v-if="margin(r)!.value < 0"> : vendue à perte</template>
            </div>
          </div>
          <div v-if="r.saved !== null" class="flex items-center gap-1.5 text-[13px] text-green-700 font-semibold whitespace-nowrap">
            <AppIcon name="check" class="w-4 h-4" /> {{ r.saved.toFixed(2) }} € HT
          </div>
          <form v-else class="flex items-center gap-1.5" novalidate @submit.prevent="saveRow(r)">
            <input v-model="r.cost" type="number" step="0.01" min="0" inputmode="decimal" placeholder="Achat HT" class="input flex-1 sm:flex-none sm:w-28 text-right" :aria-label="'Prix d\'achat HT de ' + r.piece.ref" :disabled="r.saving">
            <button type="submit" class="btn btn-secondary btn-sm whitespace-nowrap" :disabled="r.saving || parseCost(r.cost) === null">OK</button>
          </form>
        </div>
      </section>

      <div v-if="ready.length > 1" class="sticky bottom-3 z-20">
        <button type="button" class="btn btn-primary w-full shadow-lg" :disabled="savingAll" @click="saveAll">
          Enregistrer les {{ ready.length }} prix saisis
        </button>
      </div>
    </template>
  </div>
</template>
