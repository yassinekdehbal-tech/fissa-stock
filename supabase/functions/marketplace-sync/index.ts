// Fonction Edge `marketplace-sync` — appel planifié, sans utilisateur.
//
// Réveillée par la base (pg_cron toutes les 10 minutes, et tout de suite quand le
// stock, le prix ou l'archivage d'une pièce en ligne change). Pour chaque
// organisation dont le canal eBay est actif :
//   1. importe les commandes eBay (le stock local baisse avant toute mise à jour) ;
//   2. traite les annonces « à synchroniser » : retrait ou quantité et prix.
//
// Accès : en-tête `x-cron-secret`, comparé au secret gardé en base
// (`internal_cron_check`). À déployer avec `--no-verify-jwt`.
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { ebayConfigured } from '../_shared/ebay.ts'
import { importEbayOrders, pushPending } from '../_shared/marketplace-sync.ts'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'méthode non autorisée' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const secret = req.headers.get('x-cron-secret') ?? ''
  const { data: allowed, error: checkError } = await admin.rpc('internal_cron_check', { p_secret: secret })
  if (checkError || allowed !== true) return json({ error: 'non autorisé' }, 401)

  const { data: channels } = await admin.from('sales_channels').select('id, org_id').eq('key', 'ebay').eq('active', true)
  if (!channels?.length) return json({ ok: true, message: 'Canal eBay inactif' })
  if (!ebayConfigured()) return json({ ok: false, message: 'eBay non configuré (jeton manquant)' })

  const results = []
  for (const ch of channels) {
    const orders = await importEbayOrders(admin, ch.org_id as string, ch.id as string)
    // Sans lecture fiable des commandes, on ne pousse pas de quantité vers eBay ;
    // les retraits, eux, restent sûrs et sont traités dans tous les cas.
    const push = await pushPending(admin, ch.org_id as string, !orders.ok)
    results.push({ orders: { ok: orders.ok, imported: orders.imported, skipped: orders.skipped, cancelled: orders.cancelled, message: orders.message }, push })
  }
  return json({ ok: true, results })
})
