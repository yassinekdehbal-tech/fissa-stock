<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useStockStore } from '@/stores/stock'
import { useSuppliersStore } from '@/stores/suppliers'
import { useCategoriesStore } from '@/stores/categories'
import { useCustomerReturnsStore } from '@/stores/customerReturns'
import { useToast } from '@/composables/useToast'
import { formatPrice, formatRef } from '@/utils/format'
import BaseModal from '@/components/ui/BaseModal.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import type {
  ReturnableSale, ReturnableItem, CustomerReturnKind, CustomerReturnReason, CustomerReturnOutcome,
} from '@/types'
import {
  CUSTOMER_RETURN_KIND_LABELS, CUSTOMER_RETURN_REASON_LABELS, CUSTOMER_RETURN_REASONS, CUSTOMER_RETURN_OUTCOME_LABELS,
} from '@/types'

/**
 * Reprise de pièces sur un ticket de vente.
 *  - Retour commercial : le client change d'avis ; refusable, et bloqué pour
 *    certaines catégories sauf dérogation d'un responsable.
 *  - Garantie : la pièce a un défaut ; jamais bloqué.
 * La base plafonne les quantités et le remboursement au ticket d'origine.
 */
const props = defineProps<{ open: boolean; sale: ReturnableSale | null }>()
const emit = defineEmits<{ close: []; done: [returnId: string] }>()

const auth = useAuthStore()
const stock = useStockStore()
const suppliers = useSuppliersStore()
const cats = useCategoriesStore()
const returns = useCustomerReturnsStore()
const { toast } = useToast()

const canSort = computed(() => auth.isAdmin || auth.hasPerm('magasinier') || auth.hasPerm('responsable'))
const canOverride = computed(() => auth.isAdmin || auth.hasPerm('responsable'))

const PAYMENTS = [{ v: 'especes', l: 'Espèces' }, { v: 'carte', l: 'Carte' }, { v: 'virement', l: 'Virement' }, { v: 'cheque', l: 'Chèque' }]

interface Row {
  item: ReturnableItem
  left: number
  on: boolean
  qty: number
  reason: CustomerReturnReason
  reasonNote: string
  outcome: CustomerReturnOutcome
  supplierId: string
}

const kind = ref<CustomerReturnKind>('commercial')
const rows = ref<Row[]>([])
const noRefund = ref(false)
const refundInput = ref<number | ''>('')
const refundEdited = ref(false)
const payment = ref('especes')
const notes = ref('')
const overrideReason = ref('')
const saving = ref(false)

function defaultOutcome(k: CustomerReturnKind, it: ReturnableItem): CustomerReturnOutcome {
  // Une pièce supprimée du stock ne peut pas y revenir.
  if (!it.pieceId) return 'rebut'
  // Une pièce signalée défectueuse ne repart pas en rayon sans avoir été regardée.
  return k === 'garantie' ? 'controle' : 'restock'
}

function reset() {
  const s = props.sale
  kind.value = 'commercial'
  noRefund.value = false
  refundInput.value = ''
  refundEdited.value = false
  payment.value = s?.payment || 'especes'
  notes.value = ''
  overrideReason.value = ''
  const left = (it: ReturnableItem) => Math.max(0, it.qtySold - it.qtyReturned)
  const open = (s?.items ?? []).filter((it) => left(it) > 0)
  rows.value = (s?.items ?? []).map((it) => {
    const piece = stock.pieces.find((p) => p._id === it.pieceId)
    return {
      item: it,
      left: left(it),
      // Un seul article restant sur le ticket : il est coché d'office.
      on: open.length === 1 && left(it) > 0,
      qty: Math.min(1, left(it)) || 1,
      reason: CUSTOMER_RETURN_REASONS.commercial[0]!,
      reasonNote: '',
      outcome: defaultOutcome('commercial', it),
      supplierId: suppliers.byName(piece?.supplier)?.id ?? '',
    }
  })
}
watch(() => [props.open, props.sale?.id], ([o]) => { if (o) reset() }, { immediate: true })

function setKind(k: CustomerReturnKind) {
  if (kind.value === k) return
  kind.value = k
  for (const r of rows.value) {
    r.reason = CUSTOMER_RETURN_REASONS[k][0]!
    r.outcome = defaultOutcome(k, r.item)
  }
}

const OUTCOMES = computed<CustomerReturnOutcome[]>(() =>
  canSort.value ? ['restock', 'controle', 'fournisseur', 'rebut'] : ['restock', 'controle', 'rebut'],
)
const OUTCOME_HINTS: Record<CustomerReturnOutcome, string> = {
  restock: 'La pièce revient tout de suite dans le stock vendable.',
  controle: 'La pièce est mise de côté : un magasinier ou un responsable décidera de son sort.',
  fournisseur: 'La pièce rejoint le bon de retour en préparation de ce fournisseur.',
  rebut: 'La pièce ne revient pas en stock.',
}

const selected = computed(() => rows.value.filter((r) => r.on && r.left > 0))

/** Catégories bloquées concernées par un retour commercial. */
const blockedLabels = computed(() => {
  if (kind.value !== 'commercial') return []
  const out = new Set<string>()
  for (const r of selected.value) {
    const c = cats.categories.find((x) => x.key === r.item.cat)
    if (c?.returnsBlocked) out.add(c.label)
  }
  return [...out]
})
const blockedForMe = computed(() => blockedLabels.value.length > 0 && !canOverride.value)

/** Maximum remboursable, calculé comme le fait la base. */
const refundMax = computed(() => {
  const s = props.sale
  if (!s) return 0
  let value = selected.value.reduce((a, r) => a + r.qty * r.item.unitPrice, 0)
  // Ticket entièrement repris : le centime d'arrondi de la remise est rendu aussi.
  const all = rows.value.every((r) => r.item.qtyReturned + (r.on ? r.qty : 0) >= r.item.qtySold)
  if (all && selected.value.length) {
    const before = returns.valid.filter((x) => x.saleId === s.id).reduce((a, x) => a + x.lines.reduce((b, l) => b + l.qty * l.unitPrice, 0), 0)
    value += s.total - (before + value)
  }
  return Math.max(0, Math.round(Math.min(value, s.total - s.refunded) * 100) / 100)
})
const refund = computed(() => {
  if (noRefund.value) return 0
  return refundEdited.value && refundInput.value !== '' ? Number(refundInput.value) : refundMax.value
})
const refundError = computed(() => {
  if (noRefund.value) return ''
  if (!Number.isFinite(refund.value) || refund.value < 0) return 'Montant invalide'
  if (refund.value > refundMax.value + 0.001) return `Maximum ${formatPrice(refundMax.value)}`
  return ''
})

const problem = computed(() => {
  if (!selected.value.length) return 'Cochez la pièce reprise'
  for (const r of selected.value) {
    if (!Number.isInteger(r.qty) || r.qty < 1 || r.qty > r.left) return `Quantité invalide pour ${r.item.ref}`
    if (!r.item.pieceId && (r.outcome === 'restock' || r.outcome === 'fournisseur')) return `${r.item.ref} n'existe plus dans le stock`
    if (r.outcome === 'fournisseur' && !r.supplierId) return `Choisissez le fournisseur pour ${r.item.ref}`
    if (r.reason === 'autre' && !r.reasonNote.trim()) return `Précisez le motif pour ${r.item.ref}`
  }
  if (blockedForMe.value) return 'Retour bloqué pour cette catégorie'
  if (blockedLabels.value.length && !overrideReason.value.trim()) return 'Indiquez le motif de la dérogation'
  if (refundError.value) return refundError.value
  return ''
})

function day(iso: string) {
  return new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}
function paymentLabel(v: string | null) {
  return PAYMENTS.find((p) => p.v === v)?.l || 'non précisé'
}

async function submit() {
  if (!props.sale || problem.value || saving.value) return
  saving.value = true
  try {
    const r = await returns.create({
      saleId: props.sale.id,
      kind: kind.value,
      lines: selected.value.map((l) => ({
        saleItemId: l.item.saleItemId,
        qty: l.qty,
        reason: l.reason,
        reasonNote: l.reasonNote.trim(),
        outcome: l.outcome,
        supplierId: l.outcome === 'fournisseur' ? l.supplierId : undefined,
      })),
      // Montant laissé tel quel : la base rend la valeur exacte des pièces reprises.
      refund: noRefund.value ? 0 : refundEdited.value ? refund.value : null,
      payment: payment.value,
      notes: notes.value.trim(),
      overrideReason: blockedLabels.value.length ? overrideReason.value.trim() : '',
    })
    toast(r.refund > 0
      ? `Retour ${r.number} enregistré : ${formatPrice(r.refund)} à rendre (${paymentLabel(payment.value).toLowerCase()})`
      : `Retour ${r.number} enregistré, sans remboursement`)
    emit('done', r.id)
    emit('close')
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <BaseModal :title="sale ? 'Retour client · ticket ' + sale.number : 'Retour client'" :open="open" max-width="640px" @close="emit('close')">
    <div v-if="sale" class="space-y-4">
      <div class="text-[12px] text-gray-600">
        Vente du {{ day(sale.createdAt) }}<template v-if="sale.client"> · {{ sale.client }}</template> · {{ formatPrice(sale.total) }} payés ({{ paymentLabel(sale.payment).toLowerCase() }})<template v-if="sale.discount"> · remise {{ sale.discount }} %</template><template v-if="sale.refunded"> · <strong class="text-gray-900">{{ formatPrice(sale.refunded) }} déjà remboursés</strong></template>
      </div>

      <!-- Parcours -->
      <div>
        <div class="flex rounded-xl bg-gray-100 p-1 text-[12px] font-semibold">
          <button v-for="k in (['commercial', 'garantie'] as CustomerReturnKind[])" :key="k" type="button" class="flex-1 py-2 rounded-lg transition-colors" :class="kind === k ? 'bg-brand text-gray-900' : 'text-gray-500'" :aria-pressed="kind === k" @click="setKind(k)">{{ CUSTOMER_RETURN_KIND_LABELS[k] }}</button>
        </div>
        <p class="text-[11px] text-gray-500 mt-1.5 leading-snug">
          <template v-if="kind === 'commercial'">Le client change d'avis ou s'est trompé de pièce. Geste commercial : il peut être refusé.</template>
          <template v-else>La pièce a un défaut ou n'est pas conforme. La reprise est due au client, quelle que soit la catégorie.</template>
        </p>
      </div>

      <!-- Pièces du ticket -->
      <div class="space-y-2">
        <div v-for="r in rows" :key="r.item.saleItemId" class="rounded-lg border p-3" :class="r.on && r.left ? 'border-brand bg-amber-50/40' : 'border-gray-200'">
          <label class="flex items-start gap-2.5" :class="r.left ? 'cursor-pointer' : 'opacity-60'">
            <input v-model="r.on" type="checkbox" class="mt-1 w-4 h-4 accent-amber-500" :disabled="!r.left">
            <span class="min-w-0 flex-1">
              <span class="flex flex-wrap items-center gap-1.5">
                <span class="badge-ref">{{ formatRef(r.item.ref) }}</span>
                <span v-if="!r.left" class="badge badge-gray">Déjà reprise</span>
                <span v-else-if="r.item.qtyReturned" class="badge badge-amber">{{ r.item.qtyReturned }} déjà reprise{{ r.item.qtyReturned > 1 ? 's' : '' }}</span>
                <span v-if="!r.item.pieceId" class="badge badge-gray">Pièce supprimée du stock</span>
              </span>
              <span class="block text-[13px] font-semibold text-gray-900 truncate mt-0.5">{{ r.item.name || 'Pièce' }}</span>
              <span class="block text-[11px] text-gray-500">{{ r.item.qtySold }} vendue{{ r.item.qtySold > 1 ? 's' : '' }} · {{ formatPrice(r.item.unitPrice) }} payés l'unité</span>
            </span>
          </label>

          <div v-if="r.on && r.left" class="mt-3 space-y-3 pl-6">
            <div class="grid grid-cols-1 sm:grid-cols-[110px_1fr] gap-3">
              <div class="flex flex-col gap-1">
                <label class="label">Quantité</label>
                <input v-model.number="r.qty" type="number" inputmode="numeric" min="1" :max="r.left" class="input" :disabled="r.left === 1">
              </div>
              <div class="flex flex-col gap-1">
                <label class="label">Motif</label>
                <select v-model="r.reason" class="input">
                  <option v-for="m in CUSTOMER_RETURN_REASONS[kind]" :key="m" :value="m">{{ CUSTOMER_RETURN_REASON_LABELS[m] }}</option>
                </select>
              </div>
            </div>
            <input v-model="r.reasonNote" class="input" maxlength="200" :placeholder="r.reason === 'autre' ? 'Précisez le motif (obligatoire)' : kind === 'garantie' ? 'Défaut constaté (facultatif)' : 'Précision (facultatif)'">
            <div class="flex flex-col gap-1.5">
              <label class="label">Que devient la pièce ?</label>
              <div class="flex flex-wrap gap-1.5">
                <button v-for="o in OUTCOMES" :key="o" type="button" class="chip" :class="r.outcome === o ? 'chip-on' : ''" :aria-pressed="r.outcome === o" @click="r.outcome = o">{{ CUSTOMER_RETURN_OUTCOME_LABELS[o] }}</button>
              </div>
              <p class="text-[11px] text-gray-500 leading-snug">{{ OUTCOME_HINTS[r.outcome] }}</p>
              <select v-if="r.outcome === 'fournisseur'" v-model="r.supplierId" class="input" aria-label="Fournisseur du renvoi">
                <option value="">Choisir le fournisseur…</option>
                <option v-for="s in suppliers.active" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
              <p v-if="!r.item.pieceId && r.outcome !== 'rebut' && r.outcome !== 'controle'" class="text-[11px] text-red-600">Cette pièce n'existe plus dans le stock : choisissez « Rebut » ou « Mise de côté pour contrôle ».</p>
            </div>
          </div>
        </div>
      </div>

      <!-- Catégorie bloquée -->
      <div v-if="blockedLabels.length" class="rounded-lg border p-3 space-y-2" :class="blockedForMe ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'">
        <div class="flex items-start gap-2 text-[12px] leading-snug" :class="blockedForMe ? 'text-red-700' : 'text-amber-800'">
          <AppIcon name="lock" class="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <strong>Retour commercial bloqué pour {{ blockedLabels.map((l) => '« ' + l + ' »').join(', ') }}.</strong>
            <template v-if="blockedForMe"> Seul un responsable peut déroger. Si la pièce a un défaut, passez en « Garantie ».</template>
            <template v-else> Vous pouvez déroger : le motif est conservé avec votre nom.</template>
          </span>
        </div>
        <input v-if="!blockedForMe" v-model="overrideReason" class="input" maxlength="200" placeholder="Motif de la dérogation (obligatoire)">
      </div>

      <!-- Remboursement -->
      <div v-if="selected.length" class="rounded-lg border border-gray-200 p-3 space-y-3">
        <div class="flex items-center justify-between gap-3">
          <div>
            <div class="text-[13px] font-semibold text-gray-900">Remboursement</div>
            <div class="text-[11px] text-gray-500">Maximum {{ formatPrice(refundMax) }} : ce que le client a payé pour ces pièces</div>
          </div>
          <div class="text-xl font-bold" :class="refund > 0 && !refundError ? 'text-gray-900' : 'text-gray-400'">{{ formatPrice(noRefund ? 0 : Number.isFinite(refund) ? refund : 0) }}</div>
        </div>
        <label class="flex items-center gap-2 text-[12px] text-gray-700 cursor-pointer">
          <input v-model="noRefund" type="checkbox" class="w-4 h-4 accent-amber-500"> Ne rien rembourser (échange contre une autre pièce, reprise sans remboursement)
        </label>
        <div v-if="!noRefund" class="grid grid-cols-1 sm:grid-cols-[150px_1fr] gap-3">
          <div class="flex flex-col gap-1">
            <label class="label">Montant rendu</label>
            <input v-model.number="refundInput" type="number" inputmode="decimal" min="0" step="0.01" class="input" :placeholder="refundMax.toFixed(2)" @input="refundEdited = true">
            <span v-if="refundError" class="text-[11px] text-red-600">{{ refundError }}</span>
          </div>
          <div class="flex flex-col gap-1">
            <label class="label">Rendu en</label>
            <div class="flex flex-wrap gap-1.5">
              <button v-for="p in PAYMENTS" :key="p.v" type="button" class="px-3 py-1.5 rounded-lg text-[12px] font-semibold border transition-colors" :class="payment === p.v ? 'bg-brand border-brand text-gray-900' : 'bg-white border-gray-200 text-gray-600'" :aria-pressed="payment === p.v" @click="payment = p.v">{{ p.l }}</button>
            </div>
          </div>
        </div>
        <p v-if="!noRefund" class="text-[11px] text-gray-500 leading-snug">Le remboursement est écrit dans la caisse du jour, en négatif.</p>
      </div>

      <div class="flex flex-col gap-1">
        <label class="label">Note</label>
        <input v-model="notes" class="input" maxlength="300" placeholder="Remarque sur ce retour (facultatif)">
      </div>

      <div class="flex items-center gap-2 justify-end pt-1">
        <span v-if="problem && selected.length" class="text-[12px] text-red-600 mr-auto">{{ problem }}</span>
        <button class="btn btn-secondary" @click="emit('close')">Annuler</button>
        <button class="btn btn-primary" :disabled="!!problem || saving" @click="submit">{{ saving ? 'Enregistrement…' : 'Enregistrer le retour' }}</button>
      </div>
    </div>
  </BaseModal>
</template>
