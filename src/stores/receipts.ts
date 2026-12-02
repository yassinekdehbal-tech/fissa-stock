import { defineStore } from 'pinia'
import { supabase } from '@/lib/supabase'
import type { StockReceiptRow } from '@/lib/supabase'
import type { Piece, StockReceipt } from '@/types'
import { useSuppliersStore } from '@/stores/suppliers'
import { useStockStore } from '@/stores/stock'

function rowToReceipt(r: StockReceiptRow): StockReceipt {
  return {
    id: r.id,
    pieceId: r.piece_id,
    supplierName: r.supplier_name ?? '',
    qty: r.qty,
    unitCost: r.unit_cost === null || r.unit_cost === undefined ? null : Number(r.unit_cost),
    docRef: r.doc_ref ?? '',
    receivedAt: r.received_at,
  }
}

/** Montant saisi → nombre positif arrondi au centime, ou null si vide / invalide. */
export function parseCost(value: unknown): number | null {
  if (value === '' || value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null
}

/**
 * Réceptions (table `stock_receipts`) : prix d'achat HT et n° de BL ou de
 * facture de chaque approvisionnement. Rangées à part de `pieces`, qui est
 * lisible depuis la boutique publique : seuls l'administrateur, les
 * magasiniers et les responsables les lisent (RLS).
 * Elles servent au retour fournisseur (avoir attendu, facture à pointer).
 */
export const useReceiptsStore = defineStore('receipts', () => {
  /** Réceptions d'une pièce, de la plus récente à la plus ancienne. */
  async function listFor(pieceId: string): Promise<StockReceipt[]> {
    const { data, error } = await supabase
      .from('stock_receipts')
      .select('*')
      .eq('piece_id', pieceId)
      .order('received_at', { ascending: false })
      .limit(20)
    if (error) throw error
    return ((data as StockReceiptRow[]) ?? []).map(rowToReceipt)
  }

  /** Dernière réception d'une pièce (prix d'achat et BL proposés au retour). */
  async function lastFor(pieceId: string): Promise<StockReceipt | null> {
    return (await listFor(pieceId))[0] ?? null
  }

  /**
   * Réception de la toute première entrée d'une pièce qui vient d'être
   * référencée (la quantité est déjà sur la fiche, le mouvement `ajout` aussi).
   */
  async function recordInitial(piece: Piece, unitCost: number | null, docRef: string) {
    if (!piece._id || piece.qty < 1) return
    const supplier = useSuppliersStore().byName(piece.supplier)
    const { error } = await supabase.from('stock_receipts').insert({
      piece_id: piece._id,
      ref: piece.ref,
      name: piece.name,
      supplier_id: supplier?.id ?? null,
      supplier_name: supplier?.name ?? piece.supplier ?? '',
      qty: piece.qty,
      unit_cost: unitCost,
      doc_ref: docRef.trim(),
    })
    if (error) throw error
  }

  /**
   * Réapprovisionnement d'une pièce déjà référencée : la RPC `receive_stock`
   * ajoute la quantité, trace le mouvement et enregistre la réception en une
   * seule transaction. Renvoie la nouvelle quantité en stock.
   */
  async function receive(pieceId: string, qty: number, unitCost: number | null, docRef: string): Promise<number> {
    const { data, error } = await supabase.rpc('receive_stock', {
      p_piece: pieceId,
      p_qty: qty,
      p_unit_cost: unitCost,
      p_doc_ref: docRef.trim(),
    })
    if (error) throw error
    await useStockStore().fetchAll()
    return data as number
  }

  return { listFor, lastFor, recordInitial, receive }
})
