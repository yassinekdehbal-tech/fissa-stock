<script setup lang="ts">
import { ref, reactive, computed } from 'vue'
import { usePlanningStore, partMissing } from '@/stores/planning'
import { useToast } from '@/composables/useToast'
import { sanitize } from '@/utils/security'
import { formatPrice } from '@/utils/format'
import BaseModal from '@/components/ui/BaseModal.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import InterventionModal from './InterventionModal.vue'
import ToOrderList from './ToOrderList.vue'
import type { Intervention } from '@/types'

/**
 * Atelier : un chantier commence par un devis, devient « à faire » quand le
 * client accepte (ses pièces sont alors réservées), puis « en cours » et
 * « terminé ». Ce qui manque au stock part dans l'onglet « à commander ».
 */
const planning = usePlanningStore()
const { toast } = useToast()

const tab = ref<'board' | 'order' | 'cancelled'>('board')

// ---- Fiche d'un chantier
const detailId = ref('')
const detailPanel = ref<'' | 'close'>('')
function openDetail(id: string | undefined, panel: '' | 'close' = '') {
  if (!id) return
  detailPanel.value = panel
  detailId.value = id
}

// ---- Nouveau devis
const showCreate = ref(false)
const creating = ref(false)
const form = reactive({ clientName: '', clientPhone: '', clientEmail: '', vehicleMake: '', vehicleModel: '', vehiclePlate: '', description: '', dateScheduled: '' })
function openCreate() {
  Object.assign(form, { clientName: '', clientPhone: '', clientEmail: '', vehicleMake: '', vehicleModel: '', vehiclePlate: '', description: '', dateScheduled: '' })
  showCreate.value = true
}
async function submitCreate() {
  if (!form.clientName.trim() || !form.clientPhone.trim() || !form.vehiclePlate.trim() || !form.description.trim()) {
    toast('Nom, téléphone, immatriculation et travaux demandés sont obligatoires', true)
    return
  }
  creating.value = true
  try {
    const id = await planning.addIntervention({
      clientName: sanitize(form.clientName.trim()),
      clientPhone: sanitize(form.clientPhone.trim()),
      clientEmail: sanitize(form.clientEmail.trim()),
      vehicleMake: sanitize(form.vehicleMake.trim()),
      vehicleModel: sanitize(form.vehicleModel.trim()),
      vehiclePlate: sanitize(form.vehiclePlate.trim().toUpperCase()),
      description: sanitize(form.description.trim()),
      dateScheduled: form.dateScheduled,
    })
    showCreate.value = false
    toast('Devis créé : ajoutez les pièces et la main d’œuvre')
    openDetail(id)
  } catch (e) {
    toast(e instanceof Error ? e.message : 'Création impossible', true)
  } finally {
    creating.value = false
  }
}

// ---- Tableau
const DONE_SHOWN = 15
const showAllDone = ref(false)
const columns = computed(() => [
  { key: 'devis', label: 'Devis', hint: 'En attente de la réponse du client', color: '#8b5cf6', badge: 'bg-violet-50 text-violet-700', items: planning.quotes, more: 0 },
  { key: 'todo', label: 'À faire', hint: 'Devis accepté, pièces réservées', color: '#e6a817', badge: 'bg-amber-50 text-amber-700', items: planning.todo, more: 0 },
  { key: 'in_progress', label: 'En cours', hint: 'Véhicule à l’atelier', color: '#58a6ff', badge: 'bg-blue-50 text-blue-700', items: planning.inProgress, more: 0 },
  {
    key: 'done', label: 'Terminé', hint: 'À facturer ou à encaisser', color: '#3fb950', badge: 'bg-green-50 text-green-700',
    items: showAllDone.value ? planning.done : planning.done.slice(0, DONE_SHOWN),
    more: showAllDone.value ? 0 : Math.max(0, planning.done.length - DONE_SHOWN),
  },
])

const toOrderCount = computed(() => planning.toOrder.filter((t) => !t.part.orderedAt).reduce((a, t) => a + t.missing, 0))
const waitingCount = computed(() => planning.toOrder.reduce((a, t) => a + t.missing, 0))

function missingOf(i: Intervention): number {
  return i.status === 'todo' || i.status === 'in_progress' ? i.parts.reduce((a, p) => a + partMissing(p), 0) : 0
}
function dueOf(i: Intervention): number {
  return Math.round((i.estimatedTotal - (i.paidTotal ?? 0)) * 100) / 100
}
function day(iso: string | undefined) {
  return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' }) : ''
}
function truncate(s: string, n: number) {
  return s.length > n ? s.slice(0, n).trimEnd() + '…' : s
}

async function move(i: Intervention, status: 'todo' | 'in_progress', msg: string) {
  if (!i._id) return
  try {
    await planning.moveStatus(i._id, status)
    toast(msg)
  } catch (e) {
    toast(e instanceof Error ? e.message : 'Changement impossible', true)
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- En-tête -->
    <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
      <div>
        <div class="page-title text-xl">Atelier</div>
        <div class="text-gray-500 text-xs mt-1">
          {{ planning.quotes.length }} devis en attente · {{ planning.todo.length + planning.inProgress.length }} chantier{{ planning.todo.length + planning.inProgress.length > 1 ? 's' : '' }} à réaliser
        </div>
      </div>
      <button type="button" class="btn btn-primary" @click="openCreate"><AppIcon name="plus" class="w-4 h-4" /> Nouveau devis</button>
    </div>

    <!-- Onglets -->
    <div class="flex gap-1 border-b border-gray-200">
      <button type="button" class="text-xs px-3 py-2 -mb-px border-b-2 transition-colors cursor-pointer bg-transparent" :class="tab === 'board' ? 'border-brand text-amber-600 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-900'" @click="tab = 'board'">Chantiers</button>
      <button type="button" class="text-xs px-3 py-2 -mb-px border-b-2 transition-colors cursor-pointer bg-transparent flex items-center gap-1.5" :class="tab === 'order' ? 'border-brand text-amber-600 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-900'" @click="tab = 'order'">
        À commander
        <span v-if="waitingCount" class="text-[10px] font-bold rounded-full px-1.5 py-0.5" :class="toOrderCount ? 'bg-orange-500 text-white' : 'bg-violet-100 text-violet-700'">{{ toOrderCount || waitingCount }}</span>
      </button>
      <button v-if="planning.cancelled.length" type="button" class="text-xs px-3 py-2 -mb-px border-b-2 transition-colors cursor-pointer bg-transparent" :class="tab === 'cancelled' ? 'border-brand text-amber-600 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-900'" @click="tab = 'cancelled'">Refusés et annulés ({{ planning.cancelled.length }})</button>
    </div>

    <div v-if="planning.loading" class="text-center py-12 text-gray-500 text-sm">Chargement de l'atelier…</div>

    <!-- ============ Tableau des chantiers ============ -->
    <div v-else-if="tab === 'board'" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
      <div v-for="col in columns" :key="col.key" class="card overflow-hidden flex flex-col">
        <div class="px-4 py-3 border-b border-gray-200" :style="{ borderTopWidth: '3px', borderTopStyle: 'solid', borderTopColor: col.color }">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-gray-900 uppercase tracking-wider">{{ col.label }}</span>
            <span class="text-[10px] font-bold px-2 py-0.5 rounded-full" :class="col.badge">{{ col.items.length + col.more }}</span>
          </div>
          <div class="text-[11px] text-gray-500 mt-0.5">{{ col.hint }}</div>
        </div>

        <div class="p-3 space-y-2.5 flex-1 overflow-y-auto max-h-[calc(100vh-290px)]">
          <div v-if="!col.items.length" class="text-center py-8 text-gray-500 text-xs">{{ col.key === 'devis' ? 'Aucun devis en attente' : 'Aucun chantier' }}</div>

          <div v-for="item in col.items" :key="item._id" class="bg-white hover:bg-gray-50 border border-gray-200 hover:border-gray-300 rounded-lg shadow-sm p-3 cursor-pointer transition-colors" role="button" tabindex="0" @click="openDetail(item._id)" @keydown.enter="openDetail(item._id)">
            <div class="flex items-start justify-between mb-1">
              <span class="text-gray-900 text-sm font-semibold truncate flex-1">{{ item.clientName }}</span>
              <span v-if="item.vehiclePlate" class="badge-ref ml-2 shrink-0">{{ item.vehiclePlate }}</span>
            </div>
            <div v-if="item.vehicleMake || item.vehicleModel" class="text-gray-500 text-xs mb-1">{{ item.vehicleMake }} {{ item.vehicleModel }}</div>
            <div class="text-gray-900 text-xs leading-relaxed mb-2">{{ truncate(item.description, 80) }}</div>

            <div class="flex flex-wrap items-center gap-1.5 mb-2">
              <span v-if="missingOf(item)" class="badge badge-orange">{{ missingOf(item) }} à commander</span>
              <span v-if="item.status === 'done' && dueOf(item) > 0" class="badge badge-orange">Reste {{ formatPrice(dueOf(item)) }}</span>
              <span v-else-if="item.status === 'done' && item.estimatedTotal > 0" class="badge badge-green">Réglé</span>
              <span v-else-if="item.paidTotal" class="badge badge-green">Acompte {{ formatPrice(item.paidTotal) }}</span>
              <span v-if="item.status === 'done' && item.invoiceId" class="badge badge-gray">Facturé</span>
            </div>

            <div class="flex items-center justify-between text-[11px] text-gray-500">
              <span>{{ item.quoteNumber }}<template v-if="item.dateScheduled"> · {{ day(item.dateScheduled) }}</template></span>
              <span class="text-gray-900 font-semibold">{{ formatPrice(item.estimatedTotal) }}</span>
            </div>

            <div v-if="item.status === 'todo' || item.status === 'in_progress'" class="flex gap-1.5 mt-2.5 pt-2 border-t border-gray-200" @click.stop>
              <button v-if="item.status === 'todo'" type="button" class="flex-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded px-2 py-1 transition-colors cursor-pointer" @click="move(item, 'in_progress', 'Chantier en cours')">Démarrer</button>
              <template v-else>
                <button type="button" class="flex-1 text-[11px] font-semibold text-gray-700 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded px-2 py-1 transition-colors cursor-pointer" @click="move(item, 'todo', 'Chantier remis à faire')">Remettre à faire</button>
                <button type="button" class="flex-1 text-[11px] font-semibold text-green-700 bg-green-50 hover:bg-green-100 border border-green-200 rounded px-2 py-1 transition-colors cursor-pointer" @click="openDetail(item._id, 'close')">Terminer</button>
              </template>
            </div>
          </div>

          <button v-if="col.more" type="button" class="w-full text-[11px] text-gray-500 hover:text-gray-900 underline py-1" @click="showAllDone = true">Voir les {{ col.more }} plus anciens</button>
        </div>
      </div>
    </div>

    <!-- ============ À commander ============ -->
    <ToOrderList v-else-if="tab === 'order'" @open="openDetail($event)" />

    <!-- ============ Refusés et annulés ============ -->
    <div v-else class="card divide-y divide-gray-100">
      <div v-if="!planning.cancelled.length" class="p-8 text-center text-gray-500 text-xs">Aucun devis refusé ni chantier annulé.</div>
      <button v-for="item in planning.cancelled" :key="item._id" type="button" class="w-full text-left px-4 py-3 hover:bg-gray-50 flex flex-wrap items-center gap-x-3 gap-y-1" @click="openDetail(item._id)">
        <span class="badge-ref shrink-0">{{ item.quoteNumber }}</span>
        <span class="text-[13px] font-semibold text-gray-900">{{ item.clientName }}</span>
        <span class="text-[12px] text-gray-500">{{ item.vehicleMake }} {{ item.vehicleModel }} {{ item.vehiclePlate }}</span>
        <span class="text-[12px] text-gray-500 flex-1 basis-40 truncate">{{ day(item.cancelledAt) }} : {{ item.cancelReason || 'sans motif' }}</span>
        <span v-if="item.paidTotal" class="badge badge-orange shrink-0">{{ formatPrice(item.paidTotal) }} à rembourser</span>
        <span class="text-[13px] font-semibold text-gray-900 shrink-0">{{ formatPrice(item.estimatedTotal) }}</span>
      </button>
    </div>

    <!-- ============ Nouveau devis ============ -->
    <BaseModal title="Nouveau devis" :open="showCreate" max-width="560px" @close="showCreate = false">
      <form class="space-y-3" @submit.prevent="submitCreate">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Nom du client *</span><input v-model="form.clientName" type="text" class="input" maxlength="80" autocomplete="off"></label>
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Téléphone *</span><input v-model="form.clientPhone" type="tel" class="input" maxlength="30" autocomplete="off"></label>
        </div>
        <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">E-mail</span><input v-model="form.clientEmail" type="email" class="input" maxlength="120" autocomplete="off"></label>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Marque</span><input v-model="form.vehicleMake" type="text" class="input" maxlength="40"></label>
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Modèle</span><input v-model="form.vehicleModel" type="text" class="input" maxlength="60"></label>
          <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Immatriculation *</span><input v-model="form.vehiclePlate" type="text" class="input uppercase" maxlength="15"></label>
        </div>
        <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Travaux demandés *</span><textarea v-model="form.description" rows="3" class="input resize-none" maxlength="500" placeholder="Ex. : remplacement de l'alternateur" /></label>
        <label class="block"><span class="text-[11px] text-gray-500 mb-0.5 block">Date prévue (facultative)</span><input v-model="form.dateScheduled" type="date" class="input"></label>
        <p class="text-[11px] text-gray-500">Le devis ne bloque aucune pièce tant que le client ne l'a pas accepté.</p>
        <div class="flex justify-end gap-2">
          <button type="button" class="btn btn-secondary" @click="showCreate = false">Fermer</button>
          <button type="submit" class="btn btn-primary" :disabled="creating">{{ creating ? 'Création…' : 'Créer le devis' }}</button>
        </div>
      </form>
    </BaseModal>

    <InterventionModal :open="!!detailId" :intervention-id="detailId" :start-panel="detailPanel" @close="detailId = ''" />
  </div>
</template>
