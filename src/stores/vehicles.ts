import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { normalizePlate } from '@/utils/vehicle'
import type { DonorVehicle } from '@/utils/vehicle'

// Tables ajoutées par la migration « véhicules démontés », absentes des types générés
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any

function rowToVehicle(r: Record<string, unknown>): DonorVehicle {
  const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v))
  return {
    id: r.id as string,
    label: (r.label as string) ?? '',
    plate: (r.plate as string) ?? '',
    vin: (r.vin as string) ?? '',
    seller: (r.seller as string) ?? '',
    docRef: (r.doc_ref as string) ?? '',
    purchaseDate: (r.purchase_date as string) ?? '',
    purchasePrice: num(r.purchase_price),
    fees: num(r.fees),
    carcassResale: num(r.carcass_resale),
    notes: (r.notes as string) ?? '',
    closedAt: (r.closed_at as string) ?? null,
    createdAt: (r.created_at as string) ?? '',
  }
}

export type VehicleInput = Pick<DonorVehicle, 'label' | 'plate' | 'vin' | 'seller' | 'docRef' | 'purchaseDate' | 'purchasePrice' | 'fees' | 'carcassResale' | 'notes'>

function inputToRow(v: Partial<VehicleInput>): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  if (v.label !== undefined) row.label = v.label.replace(/\s+/g, ' ').trim()
  if (v.plate !== undefined) row.plate = normalizePlate(v.plate)
  if (v.vin !== undefined) row.vin = v.vin.trim().toUpperCase()
  if (v.seller !== undefined) row.seller = v.seller.trim()
  if (v.docRef !== undefined) row.doc_ref = v.docRef.trim()
  if (v.purchaseDate !== undefined) row.purchase_date = v.purchaseDate
  if (v.purchasePrice !== undefined) row.purchase_price = v.purchasePrice
  if (v.fees !== undefined) row.fees = v.fees
  if (v.carcassResale !== undefined) row.carcass_resale = v.carcassResale
  if (v.notes !== undefined) row.notes = v.notes.trim()
  return row
}

/**
 * Véhicules démontés et rattachement des pièces d'occasion (tables
 * `donor_vehicles` et `donor_vehicle_pieces`). Réservé à l'administrateur et
 * au responsable : la base ne renvoie rien aux autres comptes.
 */
export const useVehiclesStore = defineStore('vehicles', () => {
  const auth = useAuthStore()
  const items = ref<DonorVehicle[]>([])
  /** Pièce → véhicule. */
  const vehicleOf = ref<Record<string, string>>({})
  const loaded = ref(false)
  const error = ref('')
  let pending: Promise<void> | null = null

  const canSee = computed(() => auth.isAdmin || auth.hasPerm('responsable'))

  async function load(force = false): Promise<void> {
    if (!canSee.value) { items.value = []; vehicleOf.value = {}; return }
    if (loaded.value && !force) return
    if (pending) return pending
    pending = (async () => {
      const [v, l] = await Promise.all([
        db.from('donor_vehicles').select('*').order('purchase_date', { ascending: false }).order('created_at', { ascending: false }),
        db.from('donor_vehicle_pieces').select('piece_id, vehicle_id'),
      ])
      if (v.error || l.error) { error.value = (v.error ?? l.error).message ?? 'Véhicules indisponibles'; return }
      error.value = ''
      items.value = ((v.data as Record<string, unknown>[]) ?? []).map(rowToVehicle)
      const map: Record<string, string> = {}
      for (const r of (l.data as { piece_id: string; vehicle_id: string }[]) ?? []) map[r.piece_id] = r.vehicle_id
      vehicleOf.value = map
      loaded.value = true
    })().finally(() => { pending = null })
    return pending
  }

  function byId(id: string): DonorVehicle | undefined {
    return items.value.find((v) => v.id === id)
  }

  /** Identifiants des pièces rattachées, par véhicule. */
  const piecesOf = computed(() => {
    const map: Record<string, string[]> = {}
    for (const [piece, vehicle] of Object.entries(vehicleOf.value)) (map[vehicle] ??= []).push(piece)
    return map
  })

  async function create(input: VehicleInput): Promise<DonorVehicle> {
    const { data, error: e } = await db.from('donor_vehicles').insert(inputToRow(input)).select('*').single()
    if (e) throw translate(e)
    await load(true)
    return rowToVehicle(data)
  }

  async function update(id: string, patch: Partial<VehicleInput>) {
    const { error: e } = await db.from('donor_vehicles').update(inputToRow(patch)).eq('id', id)
    if (e) throw translate(e)
    await load(true)
  }

  async function setClosed(id: string, closed: boolean) {
    const { error: e } = await db.from('donor_vehicles').update({ closed_at: closed ? new Date().toISOString() : null }).eq('id', id)
    if (e) throw translate(e)
    await load(true)
  }

  async function remove(id: string) {
    const { error: e } = await db.from('donor_vehicles').delete().eq('id', id)
    if (e) throw translate(e)
    await load(true)
  }

  /** Rattache des pièces d'occasion au véhicule (une pièce, un seul véhicule). */
  async function attach(vehicleId: string, pieceIds: string[]) {
    if (!pieceIds.length) return
    const { error: e } = await db.from('donor_vehicle_pieces').insert(pieceIds.map((piece_id) => ({ vehicle_id: vehicleId, piece_id })))
    await load(true)
    if (e) throw translate(e)
  }

  async function detach(pieceIds: string[]) {
    if (!pieceIds.length) return
    const { error: e } = await db.from('donor_vehicle_pieces').delete().in('piece_id', pieceIds)
    await load(true)
    if (e) throw translate(e)
  }

  function translate(e: { message?: string; code?: string }): Error {
    const m = e.message || ''
    if (m.includes('donor_vehicles_org_plate_key')) return new Error('Un véhicule porte déjà cette immatriculation')
    if (m.includes('donor_vehicles_label_check')) return new Error('Nom du véhicule de 1 à 120 caractères')
    if (m.includes('donor_vehicle_pieces_pkey')) return new Error('Une de ces pièces est déjà rattachée à un véhicule')
    if (m.includes('piece neuve')) return new Error("Seule une pièce d'occasion se rattache à un véhicule")
    if (m.includes('check')) return new Error('Montant invalide')
    if (e.code === '42501' || m.includes('row-level security')) return new Error("Action réservée à l'administrateur ou au responsable")
    return new Error(m || 'Erreur inconnue')
  }

  return { items, vehicleOf, piecesOf, loaded, error, canSee, load, byId, create, update, setClosed, remove, attach, detach }
})
