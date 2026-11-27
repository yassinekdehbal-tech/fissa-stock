<script setup lang="ts">
import { computed } from 'vue'
import { useHistoryStore } from '@/stores/history'
import { useCashStore } from '@/stores/cash'
import { useUsersStore } from '@/stores/users'
import { formatPrice } from '@/utils/format'
import { CASH_KIND_LABELS } from '@/types'

/**
 * Caisse du jour. Les totaux viennent du journal de caisse (`cash_entries`) :
 * ventes au montant réellement encaissé (remise déduite), remboursements en
 * négatif. Le détail des pièces vendues reste lu dans l'historique.
 */
const history = useHistoryStore()
const cash = useCashStore()
const users = useUsersStore()

const PAYMENT_LABELS: Record<string, string> = { especes: 'Espèces', carte: 'Carte', virement: 'Virement', cheque: 'Chèque', 'N/A': 'Non précisé' }

const todaySales = computed(() => {
  const today = new Date().toDateString()
  return history.sales.filter(s => new Date(s.ts).toDateString() === today)
})

function userName(id: string | null) {
  return id ? users.users.find(u => u._id === id)?.name || '' : ''
}
function time(iso: string) {
  return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
}

const todayFormatted = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
</script>

<template>
  <div class="card p-5">
    <div class="card-title">
      Clôture de caisse — {{ todayFormatted }}
    </div>

    <!-- Total -->
    <div class="text-center py-4">
      <div class="text-3xl font-bold" :class="cash.todayTotal < 0 ? 'text-red-600' : 'text-green-600'">{{ formatPrice(cash.todayTotal) }}</div>
      <div class="text-[11px] text-gray-500 mt-1">Encaissements moins remboursements du jour</div>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
      <!-- Par paiement -->
      <div class="bg-gray-50 border border-gray-200 rounded-lg p-3.5">
        <div class="card-title mb-2">Par mode de paiement</div>
        <div v-if="!cash.todayByPayment.length" class="text-gray-500 text-xs">Aucun mouvement</div>
        <div v-for="[method, amount] in cash.todayByPayment" :key="method" class="flex items-center gap-2 py-1.5 text-xs">
          <span class="text-[11px] text-gray-600 min-w-[90px]">{{ PAYMENT_LABELS[method] || method }}</span>
          <span class="text-sm ml-auto" :class="amount < 0 ? 'text-red-600' : 'text-amber-600'">{{ formatPrice(amount) }}</span>
        </div>
      </div>

      <!-- Journal du jour -->
      <div class="bg-gray-50 border border-gray-200 rounded-lg p-3.5">
        <div class="card-title mb-2">Journal du jour</div>
        <div v-if="!cash.today.length" class="text-gray-500 text-xs py-2">Aucun mouvement de caisse aujourd'hui</div>
        <div v-for="e in cash.today" :key="e.id" class="flex items-center gap-1.5 py-1 border-b border-gray-200 text-[11px]">
          <span class="text-gray-500 w-10 shrink-0">{{ time(e.createdAt) }}</span>
          <span v-if="e.label" class="badge-ref">{{ e.label }}</span>
          <span class="flex-1 truncate">{{ CASH_KIND_LABELS[e.kind] || e.kind }}<template v-if="e.payment"> · {{ PAYMENT_LABELS[e.payment] || e.payment }}</template></span>
          <span class="text-gray-500 truncate max-w-[90px]">{{ userName(e.userId) }}</span>
          <span class="font-semibold" :class="e.amount < 0 ? 'text-red-600' : 'text-green-600'">{{ formatPrice(e.amount) }}</span>
        </div>
      </div>
    </div>

    <!-- Pièces vendues -->
    <div class="bg-gray-50 border border-gray-200 rounded-lg p-3.5 mt-3.5">
      <div class="card-title mb-2">Pièces vendues aujourd'hui <span class="text-[11px] font-normal text-gray-500">(prix avant remise)</span></div>
      <div v-if="!todaySales.length" class="text-gray-500 text-xs py-2">Aucune vente aujourd'hui</div>
      <div v-for="v in todaySales.slice(0, 40)" :key="v._id" class="flex items-center gap-1.5 py-1 border-b border-gray-200 text-[11px]">
        <span class="badge-ref">{{ v.ref }}</span>
        <span class="flex-1 truncate">{{ v.name }}<template v-if="v.qty && v.qty > 1"> ×{{ v.qty }}</template>{{ v.client ? ' · ' + v.client : '' }}</span>
        <span v-if="v.ticket" class="text-gray-500 font-mono">{{ v.ticket }}</span>
        <span class="text-gray-500">{{ v.user }}</span>
        <span class="text-gray-900 font-semibold">{{ ((v.prixVente || 0) * (v.qty || 0)).toFixed(2) }} €</span>
      </div>
    </div>
  </div>
</template>
