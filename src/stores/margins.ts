import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import type { CostSource, MarginKind, MarginLine } from '@/utils/margin'

function rowToLine(r: Record<string, unknown>): MarginLine {
  const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v))
  return {
    id: r.id as string,
    kind: r.kind as MarginKind,
    soldAt: r.sold_at as string,
    doc: (r.doc as string) ?? '',
    saleId: (r.sale_id as string) ?? null,
    saleItemId: (r.sale_item_id as string) ?? null,
    movementId: (r.movement_id as string) ?? null,
    interventionId: (r.intervention_id as string) ?? null,
    pieceId: (r.piece_id as string) ?? null,
    ref: (r.ref as string) ?? '',
    name: (r.name as string) ?? '',
    cat: (r.cat as string) ?? '',
    supplier: (r.supplier as string) ?? '',
    condition: (r.condition as string) ?? '',
    qty: num(r.qty),
    unitPrice: num(r.unit_price),
    unitCost: r.unit_cost === null || r.unit_cost === undefined ? null : Number(r.unit_cost),
    costSource: r.cost_source as CostSource,
    refund: num(r.refund),
    qtyBack: num(r.qty_back),
  }
}

/**
 * Marges (fonction `margin_lines`) : le coût de chaque pièce, figé au moment
 * de sa sortie. Réservé à l'administrateur et au responsable : la base refuse
 * les autres comptes, et rien n'est demandé pour eux.
 */
export const useMarginsStore = defineStore('margins', () => {
  const auth = useAuthStore()
  const lines = ref<MarginLine[]>([])
  const loaded = ref(false)
  const error = ref('')
  let pending: Promise<void> | null = null

  const canSee = computed(() => auth.isAdmin || auth.hasPerm('responsable'))

  async function load(force = false): Promise<void> {
    if (!canSee.value) { lines.value = []; return }
    if (loaded.value && !force) return
    if (pending) return pending
    pending = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error: e } = await (supabase as any).rpc('margin_lines')
      if (e) { error.value = e.message ?? 'Marges indisponibles'; return }
      error.value = ''
      lines.value = ((data as Record<string, unknown>[]) ?? []).map(rowToLine)
      loaded.value = true
    })().finally(() => { pending = null })
    return pending
  }

  /** Ligne de marge d'une ligne de ticket ou d'un mouvement de vente en ligne. */
  const byEntry = computed(() => {
    const map: Record<string, MarginLine> = {}
    for (const l of lines.value) {
      if (l.saleItemId) map[l.saleItemId] = l
      if (l.movementId) map[l.movementId] = l
    }
    return map
  })

  function forIntervention(id: string): MarginLine[] {
    return lines.value.filter((l) => l.interventionId === id)
  }

  return { lines, loaded, error, canSee, load, byEntry, forIntervention }
})
