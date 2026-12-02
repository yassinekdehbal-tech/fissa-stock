<script setup lang="ts">
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSupplierReturnsStore, expectedCredit, acceptedQty } from '@/stores/supplierReturns'
import { useSuppliersStore } from '@/stores/suppliers'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { formatPrice, formatRef } from '@/utils/format'
import { compressImage } from '@/utils/image'
import { printSupplierReturn } from '@/utils/supplierReturnDocs'
import { parseCost } from '@/stores/receipts'
import AppIcon from '@/components/ui/AppIcon.vue'
import BaseModal from '@/components/ui/BaseModal.vue'
import BarcodeScanModal from '@/components/ui/BarcodeScanModal.vue'
import ReturnToSupplierModal from '@/components/returns/ReturnToSupplierModal.vue'
import type { SupplierCreditKind, SupplierReturnLine, SupplierReturnStatus } from '@/types'
import { SUPPLIER_RETURN_REASON_LABELS, SUPPLIER_RETURN_STATUS_LABELS } from '@/types'

/**
 * Fiche d'un bon de retour fournisseur, d'un bout à l'autre :
 *  1. préparation : pièces du bon, validation de chacune par le livreur
 *     (référence scannée ou tapée), puis confirmation de la remise ;
 *  2. remis : refus éventuels du fournisseur, saisie de l'avoir reçu ;
 *  3. soldé : avoir pointé avec la facture où il est déduit.
 */
const route = useRoute()
const router = useRouter()
const returns = useSupplierReturnsStore()
const suppliers = useSuppliersStore()
const auth = useAuthStore()
const { toast } = useToast()

onMounted(() => { if (returns.loading) returns.listen() })

const id = computed(() => String(route.params.id))
const ret = computed(() => returns.byId(id.value))
const supplier = computed(() => (ret.value ? suppliers.items.find((s) => s.id === ret.value!.supplierId) : undefined))

const canPrepare = computed(() => auth.isAdmin || auth.hasPerm('magasinier') || auth.hasPerm('responsable'))
const canDeliver = computed(() => canPrepare.value || auth.hasPerm('livreur'))
const canSettle = computed(() => auth.isAdmin || auth.hasPerm('responsable'))
/** Un compte livreur seul ne voit pas les prix d'achat. */
const seesAmounts = computed(() => canPrepare.value)

const credit = computed(() => (ret.value ? expectedCredit(ret.value) : { amount: 0, unknown: 0 }))
const totalQty = computed(() => ret.value?.lines.reduce((a, l) => a + l.qty, 0) ?? 0)
const scannedQty = computed(() => ret.value?.lines.reduce((a, l) => a + l.qtyScanned, 0) ?? 0)
const allScanned = computed(() => totalQty.value > 0 && scannedQty.value === totalQty.value)

const STATUS_BADGE: Record<SupplierReturnStatus, string> = {
  preparation: 'badge-orange', remis: 'badge-blue', solde: 'badge-green', annule: 'badge-gray',
}
const STEPS: { key: SupplierReturnStatus; label: string }[] = [
  { key: 'preparation', label: 'À retourner' },
  { key: 'remis', label: 'Remis au fournisseur' },
  { key: 'solde', label: 'Avoir reçu' },
]
const stepIndex = computed(() => STEPS.findIndex((s) => s.key === ret.value?.status))

function dateTime(iso: string | null) {
  return iso ? new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
}
function day(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString('fr-FR') : '—'
}
function fail(e: unknown) {
  toast(e instanceof Error ? e.message : String(e), true)
}

const busy = ref(false)
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try { await fn() } catch (e) { fail(e) } finally { busy.value = false }
}

// --- Préparation : ajout / retrait de pièces, annulation ----------------------
const addOpen = ref(false)
function removeLine(l: SupplierReturnLine) {
  if (!confirm(`Retirer ${l.ref} du bon ?${l.fromStock ? ' La pièce revient en stock.' : ''}`)) return
  void run(async () => { await returns.removeLine(l.id); toast(l.fromStock ? `${l.ref} retirée du bon et remise en stock` : `${l.ref} retirée du bon`) })
}
function cancelReturn() {
  if (!ret.value) return
  if (!confirm(`Annuler le bon ${ret.value.number} ? Toutes ses pièces reviennent en stock.`)) return
  void run(async () => { await returns.cancel(id.value); toast('Bon annulé, pièces remises en stock'); void router.push('/retours-fournisseur') })
}

// --- Validation par le livreur : scan ou saisie de la référence ----------------
const code = ref('')
const codeInput = ref<HTMLInputElement | null>(null)
const scanOpen = ref(false)
interface Feedback { ok: boolean; text: string; code?: string; remaining?: number }
const feedback = ref<Feedback | null>(null)

async function validate(raw: string, qty = 1) {
  const c = raw.trim()
  if (!c || busy.value) return
  busy.value = true
  try {
    const r = await returns.scan(id.value, c, qty)
    const remaining = r.qty - r.qtyScanned
    feedback.value = {
      ok: true,
      text: `${formatRef(r.ref)} validée (${r.qtyScanned}/${r.qty})` + (r.linesLeft === 0 ? ' · tout le bon est validé' : ''),
      code: remaining > 0 ? c : undefined,
      remaining,
    }
  } catch (e) {
    feedback.value = { ok: false, text: e instanceof Error ? e.message : String(e) }
  } finally {
    busy.value = false
    code.value = ''
    await nextTick()
    codeInput.value?.focus()
  }
}

// --- Remise au fournisseur ------------------------------------------------------
const receiverName = ref('')
const rma = ref('')
const notes = ref('')
const proofFile = ref<File | null>(null)
const proofInput = ref<HTMLInputElement | null>(null)
watch(() => ret.value?.id, () => {
  receiverName.value = ret.value?.receiverName ?? ''
  rma.value = ret.value?.rmaNumber ?? ''
  notes.value = ret.value?.notes ?? ''
}, { immediate: true })

function onProofPicked(e: Event) {
  proofFile.value = (e.target as HTMLInputElement).files?.[0] ?? null
}
async function uploadPicked(): Promise<string> {
  if (!proofFile.value) return ''
  const path = await returns.uploadProof(id.value, await compressImage(proofFile.value))
  proofFile.value = null
  if (proofInput.value) proofInput.value.value = ''
  return path
}
function confirmHandover() {
  if (!allScanned.value) { toast('Validez d’abord chaque pièce du bon', true); return }
  void run(async () => {
    const proofPath = await uploadPicked()
    await returns.handover(id.value, { receiverName: receiverName.value.trim(), rma: rma.value.trim(), proofPath })
    toast('✓ Remise au fournisseur enregistrée')
  })
}
/** Photo du bon tamponné ajoutée après coup. */
function addProofLater() {
  if (!proofFile.value) return
  void run(async () => {
    const proofPath = await uploadPicked()
    await returns.update(id.value, { proofPath })
    toast('✓ Photo du bon enregistrée')
  })
}
async function openProof() {
  if (!ret.value?.proofPath) return
  // Fenêtre ouverte dans le geste de l'utilisateur, puis dirigée vers le lien signé
  const win = window.open('', '_blank')
  try {
    const url = await returns.proofUrl(ret.value.proofPath)
    if (win) win.location.href = url
    else window.location.href = url
  } catch (e) {
    win?.close()
    fail(e)
  }
}
function saveDeliveryInfo() {
  void run(async () => {
    await returns.update(id.value, { receiverName: receiverName.value.trim(), rma: rma.value.trim() })
    toast('Informations de remise enregistrées')
  })
}

// --- Notes -----------------------------------------------------------------------
const notesDirty = computed(() => notes.value.trim() !== (ret.value?.notes ?? ''))
function saveNotes() {
  void run(async () => { await returns.update(id.value, { notes: notes.value.trim() }); toast('Note enregistrée') })
}

// --- Refus du fournisseur ---------------------------------------------------------
const refuseOpen = ref(false)
const refuseLine = ref<SupplierReturnLine | null>(null)
const refuseQty = ref(1)
const refuseOutcome = ref<'restock' | 'perte'>('restock')
const refuseNote = ref('')
function openRefuse(l: SupplierReturnLine) {
  refuseLine.value = l
  refuseQty.value = 1
  refuseOutcome.value = l.refusedOutcome ?? (l.fromStock ? 'restock' : 'perte')
  refuseNote.value = l.refusedNote
  refuseOpen.value = true
}
function confirmRefuse() {
  const l = refuseLine.value
  if (!l) return
  if (refuseQty.value < 1 || refuseQty.value > acceptedQty(l)) { toast('Quantité refusée invalide', true); return }
  void run(async () => {
    await returns.refuseLine(l.id, refuseQty.value, refuseOutcome.value, refuseNote.value.trim())
    refuseOpen.value = false
    toast(refuseOutcome.value === 'restock' ? `${l.ref} refusée : remise en stock` : `${l.ref} refusée : passée en perte`)
  })
}

// --- Solde : avoir, remboursement ou clôture sans avoir -------------------------------
const settleOpen = ref(false)
const settleKind = ref<SupplierCreditKind>('avoir')
const settleAmount = ref<number | ''>('')
const settleNumber = ref('')
const settleDate = ref('')
const settleInvoice = ref('')
const settlePayment = ref('virement')
const PAYMENTS = [{ v: 'virement', l: 'Virement' }, { v: 'especes', l: 'Espèces' }, { v: 'cheque', l: 'Chèque' }, { v: 'carte', l: 'Carte' }]
function openSettle() {
  settleKind.value = credit.value.amount === 0 && !credit.value.unknown ? 'aucun' : 'avoir'
  settleAmount.value = credit.value.amount || ''
  settleNumber.value = ''
  settleDate.value = new Date().toISOString().slice(0, 10)
  settleInvoice.value = ''
  settlePayment.value = 'virement'
  settleOpen.value = true
}
const settleGap = computed(() => {
  const a = parseCost(settleAmount.value)
  return a === null || settleKind.value === 'aucun' ? null : Math.round((a - credit.value.amount) * 100) / 100
})
function confirmSettle() {
  const amount = settleKind.value === 'aucun' ? 0 : parseCost(settleAmount.value)
  if (amount === null) { toast('Indiquez le montant reçu', true); return }
  if (settleKind.value === 'avoir' && !settleNumber.value.trim()) { toast("Indiquez le numéro de l'avoir", true); return }
  void run(async () => {
    await returns.settle(id.value, {
      kind: settleKind.value,
      amount,
      number: settleNumber.value.trim(),
      date: settleDate.value,
      invoice: settleInvoice.value.trim(),
      payment: settleKind.value === 'remboursement' ? settlePayment.value : null,
    })
    settleOpen.value = false
    toast('✓ Bon de retour soldé')
  })
}
function reopen() {
  if (!confirm('Rouvrir ce bon ? Le solde saisi sera effacé et le bon repassera en attente d’avoir.')) return
  void run(async () => { await returns.reopen(id.value); toast('Bon rouvert') })
}
const gap = computed(() => (ret.value?.status === 'solde' && ret.value.creditKind !== 'aucun' ? Math.round(((ret.value.creditAmount ?? 0) - credit.value.amount) * 100) / 100 : null))

async function print(withPrices: boolean) {
  if (!ret.value) return
  const ok = await printSupplierReturn(ret.value, supplier.value, withPrices)
  if (!ok) toast('Fenêtre bloquée : autorisez les popups pour imprimer', true)
}
</script>

<template>
  <div class="max-w-[820px] mx-auto space-y-3">
    <div v-if="returns.loading && !ret" class="text-center py-16 text-gray-500 text-sm">Chargement…</div>
    <div v-else-if="!ret" class="card text-center py-16 text-gray-500 text-sm">
      Bon de retour introuvable.
      <div class="mt-3"><router-link to="/retours-fournisseur" class="btn btn-secondary btn-sm">Retour à la liste</router-link></div>
    </div>

    <template v-else>
      <!-- En-tête -->
      <div class="card p-4">
        <div class="flex items-start gap-3">
          <router-link to="/retours-fournisseur" class="hidden lg:inline-flex icon-btn border-gray-200 bg-white w-9 h-9 shrink-0" title="Retour à la liste"><AppIcon name="arrow-left" class="w-4 h-4" /></router-link>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono font-bold text-lg text-gray-900">{{ ret.number }}</span>
              <span class="badge" :class="STATUS_BADGE[ret.status]">{{ SUPPLIER_RETURN_STATUS_LABELS[ret.status] }}</span>
            </div>
            <div class="text-[15px] font-semibold text-gray-900 mt-0.5">{{ supplier?.name || 'Fournisseur supprimé' }}</div>
            <div class="text-[12px] text-gray-500">Créé le {{ dateTime(ret.createdAt) }} · {{ ret.lines.length }} référence{{ ret.lines.length > 1 ? 's' : '' }}, {{ totalQty }} pièce{{ totalQty > 1 ? 's' : '' }}</div>
          </div>
          <div v-if="seesAmounts && ret.status !== 'annule'" class="text-right shrink-0">
            <div class="text-[11px] text-gray-500">Avoir attendu HT</div>
            <div class="text-lg font-bold text-gray-900">{{ formatPrice(credit.amount) }}</div>
            <div v-if="credit.unknown" class="text-[11px] text-orange-600">{{ credit.unknown }} ligne{{ credit.unknown > 1 ? 's' : '' }} sans prix d'achat</div>
          </div>
        </div>

        <!-- Étapes -->
        <div v-if="ret.status !== 'annule'" class="flex items-center gap-2 mt-4">
          <template v-for="(s, i) in STEPS" :key="s.key">
            <div class="flex items-center gap-1.5 text-[11px] font-semibold" :class="i <= stepIndex ? 'text-gray-900' : 'text-gray-400'">
              <span class="w-5 h-5 rounded-full flex items-center justify-center text-[10px]" :class="i < stepIndex ? 'bg-green-500 text-white' : i === stepIndex ? 'bg-brand text-gray-900' : 'bg-gray-200 text-gray-500'"><AppIcon v-if="i < stepIndex" name="check" class="w-3 h-3" :stroke-width="3" /><template v-else>{{ i + 1 }}</template></span>
              <span class="hidden sm:inline">{{ s.label }}</span>
            </div>
            <div v-if="i < STEPS.length - 1" class="flex-1 h-0.5 rounded" :class="i < stepIndex ? 'bg-green-500' : 'bg-gray-200'"></div>
          </template>
        </div>

        <div class="flex flex-wrap gap-2 mt-4">
          <button class="btn btn-secondary btn-sm" @click="print(false)"><AppIcon name="printer" class="w-4 h-4" /> Imprimer le bon</button>
          <button v-if="seesAmounts" class="btn btn-ghost btn-sm" @click="print(true)">Version avec prix</button>
          <span class="flex-1"></span>
          <button v-if="ret.status === 'preparation' && canPrepare" class="btn btn-ghost btn-sm text-red-600" :disabled="busy" @click="cancelReturn"><AppIcon name="x" class="w-4 h-4" /> Annuler le bon</button>
        </div>
      </div>

      <!-- Validation par le livreur -->
      <div v-if="ret.status === 'preparation' && canDeliver && ret.lines.length" class="card p-4 border-orange-200">
        <div class="card-title justify-between">
          <span class="inline-flex items-center gap-2"><AppIcon name="scan" class="w-4 h-4 text-orange-500" /> Validation du livreur</span>
          <span class="text-[12px] font-semibold" :class="allScanned ? 'text-green-600' : 'text-gray-600'">{{ scannedQty }}/{{ totalQty }} pièce{{ totalQty > 1 ? 's' : '' }}</span>
        </div>
        <div class="h-1.5 rounded-full bg-gray-100 overflow-hidden mb-3"><div class="h-full rounded-full transition-all" :class="allScanned ? 'bg-green-500' : 'bg-brand'" :style="{ width: (totalQty ? Math.round(scannedQty / totalQty * 100) : 0) + '%' }"></div></div>

        <template v-if="!allScanned">
          <p class="text-[12px] text-gray-600 mb-2 leading-snug">Scannez ou tapez la référence de chaque pièce que vous emportez. Une référence absente du bon est refusée.</p>
          <div class="flex gap-2">
            <input ref="codeInput" v-model="code" class="input font-mono uppercase placeholder:normal-case" placeholder="Référence de la pièce" autocapitalize="characters" autocomplete="off" @keydown.enter.prevent="validate(code)">
            <button class="btn btn-secondary px-3" :disabled="busy" @click="scanOpen = true" aria-label="Scanner"><AppIcon name="camera" class="w-4 h-4" /></button>
            <button class="btn btn-primary" :disabled="busy || !code.trim()" @click="validate(code)">Valider</button>
          </div>
        </template>
        <div v-if="feedback" class="mt-2 rounded-lg px-3 py-2 text-[13px] flex items-center gap-2" :class="feedback.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'">
          <AppIcon :name="feedback.ok ? 'check-circle' : 'alert'" class="w-4 h-4 shrink-0" />
          <span class="flex-1">{{ feedback.text }}</span>
          <button v-if="feedback.ok && feedback.code && feedback.remaining" class="btn btn-secondary btn-sm" :disabled="busy" @click="validate(feedback.code, feedback.remaining)">Valider les {{ feedback.remaining }} restante{{ feedback.remaining > 1 ? 's' : '' }}</button>
        </div>

        <!-- Remise -->
        <div v-if="allScanned" class="mt-3 pt-3 border-t border-gray-100 space-y-3">
          <p class="text-[12px] text-gray-600 leading-snug">Toutes les pièces sont validées. À la remise, notez qui les reçoit chez le fournisseur et photographiez le bon tamponné.</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="flex flex-col gap-1"><label class="label">Reçu par (chez le fournisseur)</label><input v-model="receiverName" class="input" placeholder="Nom de la personne au comptoir"></div>
            <div class="flex flex-col gap-1"><label class="label">N° d'accord de retour</label><input v-model="rma" class="input font-mono" placeholder="Donné par le fournisseur"></div>
          </div>
          <div class="flex flex-col gap-1">
            <label class="label">Photo du bon tamponné</label>
            <input ref="proofInput" type="file" accept="image/*" capture="environment" class="input text-[12px]" @change="onProofPicked">
          </div>
          <button class="btn btn-success w-full py-3" :disabled="busy" @click="confirmHandover"><AppIcon name="truck" class="w-4 h-4" /> {{ busy ? 'Enregistrement…' : 'Confirmer la remise au fournisseur' }}</button>
        </div>
      </div>

      <!-- Pièces -->
      <div class="card p-4">
        <div class="card-title justify-between">
          <span>Pièces du bon</span>
          <button v-if="ret.status === 'preparation' && canPrepare" class="btn btn-secondary btn-sm" @click="addOpen = true"><AppIcon name="plus" class="w-4 h-4" /> Ajouter une pièce</button>
        </div>
        <div v-if="!ret.lines.length" class="text-[13px] text-gray-500 py-4 text-center">Ce bon ne contient aucune pièce.</div>
        <div class="divide-y divide-gray-100">
          <div v-for="l in ret.lines" :key="l.id" class="py-3 flex items-start gap-3">
            <span class="w-8 h-8 rounded-full flex items-center justify-center shrink-0 mt-0.5" :class="l.qtyScanned >= l.qty ? 'bg-green-100 text-green-600' : l.qtyScanned > 0 ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-400'" :title="l.qtyScanned >= l.qty ? 'Validée par le livreur' : 'À valider'">
              <AppIcon v-if="l.qtyScanned >= l.qty" name="check" class="w-4 h-4" :stroke-width="3" />
              <span v-else class="text-[11px] font-bold">{{ l.qtyScanned }}/{{ l.qty }}</span>
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <router-link v-if="l.pieceId" :to="`/piece/${l.pieceId}`" class="badge-ref hover:underline">{{ formatRef(l.ref) }}</router-link>
                <span v-else class="badge-ref">{{ l.ref }}</span>
                <span v-if="l.supplierRef" class="text-[11px] font-mono text-gray-500">{{ l.supplierRef }}</span>
                <span v-if="!l.fromStock" class="badge badge-gray">Hors stock</span>
                <span v-if="l.qtyRefused" class="badge badge-red">{{ l.qtyRefused }} refusée{{ l.qtyRefused > 1 ? 's' : '' }} · {{ l.refusedOutcome === 'restock' ? 'remise en stock' : 'perte' }}</span>
              </div>
              <div class="text-[13px] font-medium text-gray-900 mt-0.5">{{ l.name || '—' }}</div>
              <div class="text-[12px] text-gray-600 mt-0.5">{{ SUPPLIER_RETURN_REASON_LABELS[l.reason] || l.reason }}<template v-if="l.reasonNote"> · {{ l.reasonNote }}</template></div>
              <div class="text-[11px] text-gray-500 mt-0.5">
                <template v-if="l.purchaseDoc">BL / facture {{ l.purchaseDoc }}</template><template v-else>Sans n° de BL</template>
                <template v-if="l.scannedAt"> · validée le {{ dateTime(l.scannedAt) }}</template>
                <template v-if="l.refusedNote"> · refus : {{ l.refusedNote }}</template>
              </div>
            </div>
            <div class="text-right shrink-0">
              <div class="text-[14px] font-bold text-gray-900">× {{ l.qty }}</div>
              <div v-if="seesAmounts" class="text-[11px] text-gray-500">{{ l.unitCost === null ? 'prix inconnu' : formatPrice(l.unitCost) + ' HT' }}</div>
              <button v-if="ret.status === 'preparation' && canPrepare" class="icon-btn icon-btn-danger mt-1" :disabled="busy" title="Retirer du bon" @click="removeLine(l)"><AppIcon name="trash" class="w-4 h-4" /></button>
              <button v-if="ret.status === 'remis' && canDeliver && acceptedQty(l) > 0" class="btn btn-ghost btn-sm text-red-600 mt-1 px-2" :disabled="busy" @click="openRefuse(l)">Refusée…</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Remise au fournisseur -->
      <div v-if="ret.status === 'remis' || ret.status === 'solde'" class="card p-4">
        <div class="card-title"><AppIcon name="truck" class="w-4 h-4 text-gray-400" /> Remise au fournisseur</div>
        <dl class="grid grid-cols-[130px_1fr] gap-y-1.5 gap-x-3 text-[13px]">
          <dt class="text-gray-500">Remis le</dt><dd class="text-gray-900">{{ dateTime(ret.handedAt) }}</dd>
          <dt class="text-gray-500">Reçu par</dt><dd class="text-gray-900">{{ ret.receiverName || '—' }}</dd>
          <dt class="text-gray-500">N° d'accord</dt><dd class="text-gray-900 font-mono">{{ ret.rmaNumber || '—' }}</dd>
          <dt class="text-gray-500">Bon tamponné</dt>
          <dd>
            <button v-if="ret.proofPath" class="text-blue-600 font-medium hover:underline inline-flex items-center gap-1" @click="openProof"><AppIcon name="image" class="w-4 h-4" /> Voir la photo</button>
            <span v-else class="text-gray-500">Aucune photo</span>
          </dd>
        </dl>
        <div v-if="ret.status === 'remis' && canDeliver" class="mt-3 pt-3 border-t border-gray-100 space-y-2">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input v-model="receiverName" class="input" placeholder="Reçu par">
            <input v-model="rma" class="input font-mono" placeholder="N° d'accord de retour">
          </div>
          <div class="flex flex-wrap gap-2 items-center">
            <button class="btn btn-secondary btn-sm" :disabled="busy || (receiverName.trim() === ret.receiverName && rma.trim() === ret.rmaNumber)" @click="saveDeliveryInfo">Enregistrer</button>
            <input ref="proofInput" type="file" accept="image/*" capture="environment" class="text-[12px] flex-1 min-w-[180px]" @change="onProofPicked">
            <button v-if="proofFile" class="btn btn-secondary btn-sm" :disabled="busy" @click="addProofLater"><AppIcon name="upload" class="w-4 h-4" /> {{ ret.proofPath ? 'Remplacer la photo' : 'Ajouter la photo' }}</button>
          </div>
        </div>
      </div>

      <!-- Avoir -->
      <div v-if="ret.status === 'remis'" class="card p-4 border-blue-200">
        <div class="card-title"><AppIcon name="euro" class="w-4 h-4 text-blue-500" /> Avoir à recevoir</div>
        <p class="text-[13px] text-gray-700 leading-snug">
          Le fournisseur doit <template v-if="seesAmounts"><strong class="text-gray-900">{{ formatPrice(credit.amount) }} HT</strong></template><template v-else>un avoir</template> pour ce retour : déduit d'une prochaine facture, ou remboursé.
          <span v-if="seesAmounts && credit.unknown" class="text-orange-600">Montant incomplet : {{ credit.unknown }} ligne{{ credit.unknown > 1 ? 's' : '' }} sans prix d'achat.</span>
        </p>
        <button v-if="canSettle" class="btn btn-primary mt-3" :disabled="busy" @click="openSettle"><AppIcon name="check" class="w-4 h-4" /> Saisir l'avoir reçu</button>
        <p v-else class="text-[12px] text-gray-500 mt-2">Le pointage de l'avoir est réservé à l'administrateur et aux responsables.</p>
      </div>

      <div v-if="ret.status === 'solde'" class="card p-4 border-green-200">
        <div class="card-title"><AppIcon name="check-circle" class="w-4 h-4 text-green-500" /> {{ ret.creditKind === 'remboursement' ? 'Remboursement reçu' : ret.creditKind === 'aucun' ? 'Clos sans avoir' : 'Avoir reçu' }}</div>
        <dl class="grid grid-cols-[150px_1fr] gap-y-1.5 gap-x-3 text-[13px]">
          <template v-if="ret.creditKind !== 'aucun'">
            <dt class="text-gray-500">Montant</dt><dd class="text-gray-900 font-semibold">{{ formatPrice(ret.creditAmount ?? 0) }}</dd>
            <dt class="text-gray-500">Écart avec l'attendu</dt>
            <dd :class="gap === 0 ? 'text-green-600' : 'text-orange-600'">{{ gap === 0 ? 'Aucun' : (gap! > 0 ? '+' : '') + formatPrice(gap ?? 0) }}<span v-if="gap !== null && gap < 0" class="text-gray-500"> (frais de retour, refus ou décote)</span></dd>
          </template>
          <template v-if="ret.creditNumber"><dt class="text-gray-500">N° d'avoir</dt><dd class="text-gray-900 font-mono">{{ ret.creditNumber }}</dd></template>
          <dt class="text-gray-500">Date</dt><dd class="text-gray-900">{{ day(ret.creditDate) }}</dd>
          <template v-if="ret.deductedInvoice"><dt class="text-gray-500">Déduit de la facture</dt><dd class="text-gray-900 font-mono">{{ ret.deductedInvoice }}</dd></template>
          <dt class="text-gray-500">Pointé le</dt><dd class="text-gray-900">{{ dateTime(ret.settledAt) }}</dd>
        </dl>
        <button v-if="canSettle" class="btn btn-ghost btn-sm mt-3" :disabled="busy" @click="reopen"><AppIcon name="refresh" class="w-4 h-4" /> Corriger (rouvrir le bon)</button>
      </div>

      <!-- Notes -->
      <div v-if="ret.status === 'preparation' || ret.status === 'remis' ? canDeliver : !!ret.notes" class="card p-4">
        <div class="card-title">Notes</div>
        <template v-if="(ret.status === 'preparation' || ret.status === 'remis') && canDeliver">
          <textarea v-model="notes" rows="2" class="input" placeholder="Consignes pour le livreur, échanges avec le fournisseur…"></textarea>
          <button v-if="notesDirty" class="btn btn-secondary btn-sm mt-2" :disabled="busy" @click="saveNotes">Enregistrer la note</button>
        </template>
        <div v-else class="text-[13px] text-gray-700 whitespace-pre-line">{{ ret.notes }}</div>
      </div>
    </template>

    <BarcodeScanModal :open="scanOpen" title="Scanner la pièce à emporter" @close="scanOpen = false" @scanned="(c) => validate(c)" />
    <ReturnToSupplierModal :open="addOpen" :return-id="ret?.id" @close="addOpen = false" />

    <!-- Refus du fournisseur -->
    <BaseModal :title="refuseLine ? 'Pièce refusée : ' + refuseLine.ref : 'Pièce refusée'" :open="refuseOpen" max-width="420px" @close="refuseOpen = false">
      <div v-if="refuseLine" class="space-y-3">
        <p class="text-[13px] text-gray-700 leading-snug">Le fournisseur n'a pas repris cette pièce. Elle ne comptera plus dans l'avoir attendu.</p>
        <div class="flex items-center justify-between">
          <span class="label">Quantité refusée</span>
          <div class="qty-stepper">
            <button :disabled="refuseQty <= 1" @click="refuseQty = Math.max(1, refuseQty - 1)" aria-label="Moins"><AppIcon name="minus" class="w-4 h-4" /></button>
            <span>{{ refuseQty }}</span>
            <button :disabled="refuseQty >= acceptedQty(refuseLine)" @click="refuseQty = Math.min(acceptedQty(refuseLine), refuseQty + 1)" aria-label="Plus"><AppIcon name="plus" class="w-4 h-4" /></button>
          </div>
        </div>
        <div class="flex flex-col gap-1.5">
          <span class="label">Que devient la pièce ?</span>
          <label class="flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer" :class="refuseOutcome === 'restock' ? 'border-brand bg-amber-50' : 'border-gray-200'">
            <input v-model="refuseOutcome" type="radio" value="restock" class="mt-0.5 accent-amber-500" :disabled="!refuseLine.fromStock || (!!refuseLine.refusedOutcome && refuseLine.refusedOutcome !== 'restock')">
            <span><strong class="text-[13px]">Elle revient en stock</strong><span class="block text-[11px] text-gray-500">La quantité est réintégrée et redevient vendable.</span></span>
          </label>
          <label class="flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer" :class="refuseOutcome === 'perte' ? 'border-brand bg-amber-50' : 'border-gray-200'">
            <input v-model="refuseOutcome" type="radio" value="perte" class="mt-0.5 accent-amber-500" :disabled="!!refuseLine.refusedOutcome && refuseLine.refusedOutcome !== 'perte'">
            <span><strong class="text-[13px]">Elle est perdue</strong><span class="block text-[11px] text-gray-500">Pièce inutilisable ou gardée par le fournisseur sans avoir : pas de retour en stock.</span></span>
          </label>
        </div>
        <div class="flex flex-col gap-1"><label class="label">Motif du refus</label><input v-model="refuseNote" class="input" placeholder="Hors délai, emballage ouvert…"></div>
        <div class="flex gap-2 justify-end pt-1">
          <button class="btn btn-secondary" @click="refuseOpen = false">Annuler</button>
          <button class="btn btn-danger" :disabled="busy" @click="confirmRefuse">Enregistrer le refus</button>
        </div>
      </div>
    </BaseModal>

    <!-- Solde -->
    <BaseModal title="Avoir reçu du fournisseur" :open="settleOpen" max-width="460px" @close="settleOpen = false">
      <div class="space-y-3">
        <div class="flex rounded-xl bg-gray-100 p-1 text-[12px] font-semibold">
          <button type="button" class="flex-1 py-2 rounded-lg transition-colors" :class="settleKind === 'avoir' ? 'bg-brand text-gray-900' : 'text-gray-500'" @click="settleKind = 'avoir'">Avoir</button>
          <button type="button" class="flex-1 py-2 rounded-lg transition-colors" :class="settleKind === 'remboursement' ? 'bg-brand text-gray-900' : 'text-gray-500'" @click="settleKind = 'remboursement'">Remboursement</button>
          <button type="button" class="flex-1 py-2 rounded-lg transition-colors" :class="settleKind === 'aucun' ? 'bg-brand text-gray-900' : 'text-gray-500'" @click="settleKind = 'aucun'">Sans avoir</button>
        </div>
        <p v-if="settleKind === 'aucun'" class="text-[13px] text-gray-700 leading-snug">Le bon est clos sans avoir ni remboursement (tout a été refusé, ou le fournisseur ne reprend pas).</p>
        <template v-else>
          <div class="grid grid-cols-2 gap-3">
            <div class="flex flex-col gap-1"><label class="label">Montant HT reçu (€) <span class="text-red-500">*</span></label><input v-model="settleAmount" type="number" step="0.01" min="0" inputmode="decimal" class="input"></div>
            <div class="flex flex-col gap-1"><label class="label">Date</label><input v-model="settleDate" type="date" class="input"></div>
          </div>
          <div v-if="settleGap !== null" class="text-[12px]" :class="settleGap === 0 ? 'text-green-600' : 'text-orange-600'">
            Attendu : {{ formatPrice(credit.amount) }} · écart : {{ settleGap === 0 ? 'aucun' : (settleGap > 0 ? '+' : '') + formatPrice(settleGap) }}
          </div>
          <template v-if="settleKind === 'avoir'">
            <div class="flex flex-col gap-1"><label class="label">N° de l'avoir <span class="text-red-500">*</span></label><input v-model="settleNumber" class="input font-mono" placeholder="AV-2026-0412"></div>
            <div class="flex flex-col gap-1"><label class="label">Facture sur laquelle il est déduit</label><input v-model="settleInvoice" class="input font-mono" placeholder="N° de la facture du fournisseur"><span class="text-[11px] text-gray-500">À compléter quand la facture arrive, en rouvrant le bon si besoin.</span></div>
          </template>
          <template v-else>
            <div class="flex flex-col gap-1">
              <label class="label">Mode de remboursement</label>
              <div class="flex flex-wrap gap-2">
                <button v-for="p in PAYMENTS" :key="p.v" type="button" class="px-3 py-1.5 rounded-lg text-[12px] font-semibold border transition-colors" :class="settlePayment === p.v ? 'bg-brand border-brand text-gray-900' : 'bg-white border-gray-200 text-gray-600'" @click="settlePayment = p.v">{{ p.l }}</button>
              </div>
              <span class="text-[11px] text-gray-500">Le remboursement est inscrit au journal de caisse du jour.</span>
            </div>
            <div class="flex flex-col gap-1"><label class="label">Référence (facultatif)</label><input v-model="settleNumber" class="input font-mono" placeholder="N° de virement, de chèque…"></div>
          </template>
        </template>
        <div class="flex gap-2 justify-end pt-1">
          <button class="btn btn-secondary" @click="settleOpen = false">Annuler</button>
          <button class="btn btn-primary" :disabled="busy" @click="confirmSettle"><AppIcon name="check" class="w-4 h-4" /> Solder le bon</button>
        </div>
      </div>
    </BaseModal>
  </div>
</template>
