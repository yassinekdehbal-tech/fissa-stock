// Synchronisation multidiffusion partagée par `marketplace-orders` (bouton
// « Synchroniser eBay ») et `marketplace-sync` (appel planifié, sans utilisateur).
//
//   - importEbayOrders : commandes eBay des 30 derniers jours → `record_marketplace_sale`
//     (idempotent). Une commande annulée sur eBay avant d'être connue ici est
//     ignorée ; annulée ou remboursée après coup, son statut local suit.
//   - pushPending : annonces marquées « à synchroniser » par la base (stock, prix
//     ou archivage de la pièce modifié). Pièce plus vendable → retrait sur eBay ;
//     sinon → quantité et prix mis à jour. Un échec laisse l'annonce « à
//     synchroniser » avec le message d'erreur : elle sera reprise au passage suivant.
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { fetchOrders, shipToText, withdrawPiece, syncPriceQuantity } from './ebay.ts'

export interface ImportResult {
  ok: boolean
  imported: number
  skipped: number
  cancelled: number
  unknown: string[]
  total: number
  message?: string
}

export interface PushResult {
  withdrawn: number
  updated: number
  failed: number
  manual: number
  errors: string[]
}

interface OrderRow {
  id: string
  external_order_id: string | null
  external_line_item_id: string | null
  shipping_status: string
  payment_status: string
  notes: string | null
}

const errText = (e: unknown) => (e as { message?: string })?.message ?? String(e)

export async function importEbayOrders(admin: SupabaseClient, orgId: string, ebayChannelId: string): Promise<ImportResult> {
  const out: ImportResult = { ok: true, imported: 0, skipped: 0, cancelled: 0, unknown: [], total: 0 }
  let orders
  try {
    orders = await fetchOrders(new Date(Date.now() - 30 * 86400000))
  } catch (e) {
    return { ...out, ok: false, message: errText(e) }
  }
  out.total = orders.length
  if (!orders.length) return out

  const { data: pubs } = await admin.from('publications').select('piece_id, external_id').eq('channel_id', ebayChannelId).not('external_id', 'is', null)
  const byListing = new Map<string, string>()
  for (const p of pubs ?? []) byListing.set(String(p.external_id), p.piece_id as string)

  const { data: known } = await admin.from('marketplace_orders')
    .select('id, external_order_id, external_line_item_id, shipping_status, payment_status, notes')
    .eq('org_id', orgId).eq('channel_id', ebayChannelId)
    .in('external_order_id', orders.map((o) => o.orderId))
  const existing = new Map<string, OrderRow>()
  for (const r of (known ?? []) as OrderRow[]) existing.set(`${r.external_order_id}|${r.external_line_item_id ?? ''}`, r)

  for (const o of orders) {
    const ship = shipToText(o)
    const cancelled = o.cancelStatus?.cancelState === 'CANCELED'
    const refunded = o.orderPaymentStatus === 'FULLY_REFUNDED'
    for (const li of o.lineItems ?? []) {
      const row = existing.get(`${o.orderId}|${li.lineItemId ?? ''}`)

      // Annulée sur eBay avant d'être arrivée ici : rien à vendre, le stock ne bouge pas.
      if (!row && cancelled) { out.cancelled++; continue }

      if (!row) {
        let pieceId = li.legacyItemId ? byListing.get(li.legacyItemId) : undefined
        if (!pieceId && li.sku) {
          const { data: p } = await admin.from('pieces').select('id').eq('org_id', orgId).eq('ref', li.sku).maybeSingle()
          pieceId = p?.id
        }
        if (!pieceId) { out.unknown.push(`${o.orderId} / ${li.sku ?? li.legacyItemId ?? li.title ?? '?'}`); out.skipped++; continue }
        const qty = Math.max(1, Number(li.quantity) || 1)
        const cost = Number(li.lineItemCost?.value ?? li.total?.value ?? 0)
        const { error } = await admin.rpc('record_marketplace_sale', {
          p_piece: pieceId,
          p_channel: 'ebay',
          p_prix: cost > 0 ? Math.round((cost / qty) * 100) / 100 : null,
          p_external_order_id: o.orderId,
          p_external_line_item_id: li.lineItemId,
          p_buyer_name: ship.name,
          p_buyer_address: ship.address,
          p_buyer_contact: ship.contact,
          p_qty: qty,
          p_paid: o.orderPaymentStatus === 'PAID',
          p_notes: `Commande eBay ${o.orderId}`,
        })
        if (error) { out.skipped++; out.unknown.push(`${o.orderId} : ${error.message}`) } else out.imported++
        continue
      }

      // Commande déjà connue : le paiement et l'annulation suivent eBay.
      const patch: Record<string, unknown> = {}
      if (o.orderPaymentStatus === 'PAID' && row.payment_status === 'pending') { patch.payment_status = 'paid'; patch.paid_at = new Date().toISOString() }
      if (refunded && row.payment_status !== 'refunded') patch.payment_status = 'refunded'
      if (cancelled && row.shipping_status === 'to_ship') patch.shipping_status = 'cancelled'
      if (patch.payment_status === 'refunded' || patch.shipping_status === 'cancelled') {
        const what = patch.shipping_status === 'cancelled' ? 'Annulée' : 'Remboursée'
        patch.notes = [row.notes, `${what} sur eBay (vu le ${new Date().toLocaleDateString('fr-FR')}) : le stock n'est pas remis tout seul, corrigez-le si la pièce est toujours là.`].filter(Boolean).join('\n')
      }
      if (Object.keys(patch).length) {
        const { error } = await admin.from('marketplace_orders').update(patch).eq('id', row.id)
        if (error) out.unknown.push(`${o.orderId} : ${error.message}`)
      }
    }
  }
  return out
}

/**
 * Traite les annonces « à synchroniser » d'une organisation (ou de toutes).
 * `withdrawOnly` : ne fait que les retraits. À utiliser quand les commandes eBay
 * n'ont pas pu être lues : pousser une quantité sans connaître les dernières
 * ventes eBay pourrait remettre en vente un exemplaire déjà vendu là-bas.
 */
export async function pushPending(admin: SupabaseClient, orgId?: string, withdrawOnly = false): Promise<PushResult> {
  const out: PushResult = { withdrawn: 0, updated: 0, failed: 0, manual: 0, errors: [] }
  let query = admin.from('publications')
    .select('id, piece_id, channel_id, sync_attempts, sales_channels(key, integration, active, config), pieces(*)')
    .eq('sync_pending', true).eq('status', 'published')
  if (orgId) query = query.eq('org_id', orgId)
  const { data, error } = await query.limit(200)
  if (error) { out.errors.push(error.message); return out }

  for (const row of (data ?? []) as Record<string, unknown>[]) {
    const channel = row.sales_channels as { key?: string; integration?: string; config?: unknown } | null
    const piece = row.pieces as Record<string, unknown> | null
    if (!channel || !piece) continue
    // Dépôt manuel : seule une personne peut retirer l'annonce, elle reste signalée.
    if (channel.integration !== 'api') { out.manual++; continue }
    if (channel.key !== 'ebay') continue

    const gone = !!piece.archived || Number(piece.qty) <= 0
    if (!gone && withdrawOnly) continue
    const done = (patch: Record<string, unknown>) =>
      admin.from('publications').update({ sync_pending: false, sync_attempts: 0, error_msg: null, updated_at: new Date().toISOString(), ...patch }).eq('id', row.id)
    try {
      if (gone) {
        await withdrawPiece(piece, channel.config)
        await done({ status: 'delisted' })
        out.withdrawn++
      } else {
        const r = await syncPriceQuantity(piece, channel.config)
        // Plus d'annonce en ligne côté eBay alors que la pièce est en stock : retirée ou close là-bas.
        await done(r === 'absent' ? { status: 'delisted' } : {})
        out.updated++
      }
    } catch (e) {
      out.failed++
      const msg = (gone ? 'Retrait automatique impossible : ' : 'Mise à jour eBay impossible : ') + errText(e)
      out.errors.push(`${piece.ref ?? row.piece_id} : ${msg}`)
      await admin.from('publications').update({ error_msg: msg, sync_attempts: Number(row.sync_attempts ?? 0) + 1, updated_at: new Date().toISOString() }).eq('id', row.id)
    }
  }
  return out
}
