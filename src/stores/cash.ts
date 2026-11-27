import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { supabase } from '@/lib/supabase'
import type { CashEntryRow } from '@/lib/supabase'
import type { CashEntry } from '@/types'

function rowToEntry(r: CashEntryRow): CashEntry {
  return {
    id: r.id,
    kind: r.kind as CashEntry['kind'],
    amount: Number(r.amount),
    payment: r.payment,
    label: r.label ?? '',
    note: r.note ?? '',
    userId: r.user_id,
    createdAt: r.created_at,
  }
}

/** Nombre de jours de journal chargés (la caisse se clôture au jour le jour). */
const DAYS = 45

/**
 * Journal de caisse (table `cash_entries`) : une ligne par encaissement ou
 * décaissement, montant signé. Les lignes sont écrites par les RPC métier
 * (vente comptoir, remboursement fournisseur ; demain remboursement client et
 * acompte atelier) : la caisse du jour est la somme du journal, remises et
 * remboursements compris.
 */
export const useCashStore = defineStore('cash', () => {
  const entries = ref<CashEntry[]>([])
  const loading = ref(true)
  let channel: ReturnType<typeof supabase.channel> | null = null

  const today = computed(() => {
    const d = new Date().toDateString()
    return entries.value.filter((e) => new Date(e.createdAt).toDateString() === d)
  })
  const todayTotal = computed(() => today.value.reduce((a, e) => a + e.amount, 0))
  /** Total du jour par mode de paiement (« N/A » si non renseigné). */
  const todayByPayment = computed(() => {
    const map: Record<string, number> = {}
    for (const e of today.value) {
      const k = e.payment || 'N/A'
      map[k] = (map[k] || 0) + e.amount
    }
    return Object.entries(map)
  })

  async function fetchAll() {
    const since = new Date(Date.now() - DAYS * 86400000).toISOString()
    const { data, error } = await supabase
      .from('cash_entries')
      .select('*')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
    if (!error && data) entries.value = (data as CashEntryRow[]).map(rowToEntry)
    loading.value = false
  }

  function listen() {
    void fetchAll()
    channel?.unsubscribe()
    channel = supabase
      .channel('cash-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_entries' }, () => void fetchAll())
      .subscribe()
  }

  function dispose() {
    channel?.unsubscribe()
    channel = null
  }

  return { entries, loading, today, todayTotal, todayByPayment, listen, fetchAll, dispose }
})
