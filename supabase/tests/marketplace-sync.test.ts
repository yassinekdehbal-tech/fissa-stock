// Test de la synchronisation multidiffusion avec un faux eBay et une fausse base.
// Aucun appel réseau : `fetch` est remplacé, la base est un tableau en mémoire.
// Vérifie les décisions (retirer, mettre à jour, laisser, signaler l'échec) et
// l'import des commandes. Ne remplace pas un essai réel avec un compte vendeur.
//
// Usage (Deno, depuis un dossier hors du projet à cause de node_modules) :
//   cp -r supabase /tmp/x && cd /tmp/x && npx -y deno@2.9.6 run --allow-env supabase/tests/marketplace-sync.test.ts
import { importEbayOrders, pushPending } from '../functions/_shared/marketplace-sync.ts'

Deno.env.set('EBAY_CLIENT_ID', 'id'); Deno.env.set('EBAY_CLIENT_SECRET', 'secret'); Deno.env.set('EBAY_REFRESH_TOKEN', 'refresh')

let pass = 0, fail = 0
function ok(cond: boolean, label: string, detail = '') {
  if (cond) { pass++; console.log('  ok   ' + label) } else { fail++; console.log('  FAIL ' + label + (detail ? '  -> ' + detail : '')) }
}
const eq = (a: unknown, b: unknown, label: string) => ok(JSON.stringify(a) === JSON.stringify(b), label, `obtenu ${JSON.stringify(a)}, attendu ${JSON.stringify(b)}`)

// --- Faux eBay ---------------------------------------------------------
type Row = Record<string, unknown>
const ebay = {
  offers: {} as Record<string, { offerId: string; status: string }>,
  failWithdraw: new Set<string>(),
  refuseUpdate: new Set<string>(),
  orders: [] as Row[],
  ordersDown: false,
  calls: [] as string[],
  updates: [] as Row[],
}
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  const path = url.replace('https://api.ebay.com', '')
  const reply = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }))
  if (path.startsWith('/identity/v1/oauth2/token')) return reply(200, { access_token: 'jeton', expires_in: 7200 })
  if (path.startsWith('/sell/inventory/v1/offer?sku=')) {
    const sku = decodeURIComponent(path.split('sku=')[1].split('&')[0])
    return ebay.offers[sku] ? reply(200, { offers: [ebay.offers[sku]] }) : reply(404, { errors: [{ message: 'introuvable' }] })
  }
  const w = path.match(/^\/sell\/inventory\/v1\/offer\/([^/]+)\/withdraw$/)
  if (w) {
    const sku = Object.keys(ebay.offers).find((k) => ebay.offers[k].offerId === w[1])!
    ebay.calls.push('withdraw ' + sku)
    if (ebay.failWithdraw.has(sku)) return reply(500, { errors: [{ message: 'Erreur interne eBay' }] })
    ebay.offers[sku].status = 'UNPUBLISHED'
    return reply(200, {})
  }
  if (path === '/sell/inventory/v1/bulk_update_price_quantity') {
    const req = JSON.parse(String(init?.body)).requests[0]
    ebay.calls.push('update ' + req.sku)
    ebay.updates.push(req)
    if (ebay.refuseUpdate.has(req.sku)) return reply(200, { responses: [{ statusCode: 400, sku: req.sku, errors: [{ message: 'Prix refusé' }] }] })
    return reply(200, { responses: [{ statusCode: 200, sku: req.sku }] })
  }
  if (path.startsWith('/sell/fulfillment/v1/order')) return ebay.ordersDown ? reply(503, { errors: [{ message: 'Service indisponible' }] }) : reply(200, { orders: ebay.orders })
  return reply(404, { errors: [{ message: 'chemin inattendu ' + path }] })
}) as typeof fetch

// --- Fausse base (le strict nécessaire du client Supabase) ---------------
const tables: Record<string, Row[]> = { publications: [], pieces: [], sales_channels: [], marketplace_orders: [] }
const rpcCalls: Row[] = []
function builder(table: string) {
  const filters: ((r: Row) => boolean)[] = []
  let patch: Row | null = null
  let single = false
  const run = () => {
    let rows = tables[table].filter((r) => filters.every((f) => f(r)))
    if (patch) { rows.forEach((r) => Object.assign(r, patch)); return { data: null, error: null } }
    if (table === 'publications') rows = rows.map((r) => ({ ...r, sales_channels: tables.sales_channels.find((c) => c.id === r.channel_id) ?? null, pieces: tables.pieces.find((p) => p.id === r.piece_id) ?? null }))
    return { data: single ? (rows[0] ?? null) : rows, error: null }
  }
  const b: Record<string, unknown> = {
    select: () => b,
    update: (p: Row) => { patch = p; return b },
    eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
    in: (k: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[k])); return b },
    not: (k: string, _op: string, v: unknown) => { filters.push((r) => r[k] !== v); return b },
    limit: () => b,
    maybeSingle: () => { single = true; return Promise.resolve(run()) },
    then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
  }
  return b
}
const admin = {
  from: (t: string) => builder(t),
  rpc: (name: string, args: Row) => { rpcCalls.push({ name, ...args }); return Promise.resolve({ data: 'cmd', error: args.p_piece === 'P-ERR' ? { message: 'piece introuvable' } : null }) },
// deno-lint-ignore no-explicit-any
} as any

const ORG = 'org-1'
tables.sales_channels.push(
  { id: 'ch-ebay', key: 'ebay', integration: 'api', active: true, config: { marketplaceId: 'EBAY_FR' } },
  { id: 'ch-lbc', key: 'leboncoin', integration: 'connector', active: true, config: {} },
)
const piece = (id: string, ref: string, qty: number, price: number, archived = false) => { tables.pieces.push({ id, org_id: ORG, ref, qty, price, archived }); return id }
const pubRow = (id: string, piece_id: string, channel_id: string, external_id: string | null = null) => {
  const r: Row = { id, org_id: ORG, piece_id, channel_id, status: 'published', sync_pending: true, sync_attempts: 0, error_msg: null, external_id }
  tables.publications.push(r); return r
}
const online = (sku: string, n: number) => { ebay.offers[sku] = { offerId: 'offre-' + n, status: 'PUBLISHED' } }

console.log('\n1. Annonces à synchroniser')
piece('p1', 'MT0001', 0, 100); const u1 = pubRow('u1', 'p1', 'ch-ebay'); online('MT0001', 1)          // vendue au comptoir
piece('p2', 'MT0002', 2, 25); const u2 = pubRow('u2', 'p2', 'ch-ebay'); online('MT0002', 2)           // quantité et prix à aligner
piece('p3', 'MT0003', 0, 60); const u3 = pubRow('u3', 'p3', 'ch-ebay'); online('MT0003', 3); ebay.failWithdraw.add('MT0003')
piece('p4', 'MT0004', 0, 80); const u4 = pubRow('u4', 'p4', 'ch-lbc')                                 // dépôt manuel
piece('p5', 'MT0005', 1, 40, true); const u5 = pubRow('u5', 'p5', 'ch-ebay'); online('MT0005', 5)     // archivée
piece('p6', 'MT0006', 1, 30); const u6 = pubRow('u6', 'p6', 'ch-ebay')                                // plus d'annonce côté eBay
piece('p7', 'MT0007', 3, 15); const u7 = pubRow('u7', 'p7', 'ch-ebay'); online('MT0007', 7); ebay.refuseUpdate.add('MT0007')
piece('p8', 'MT0008', 0, 10); const u8 = pubRow('u8', 'p8', 'ch-ebay'); u8.sync_pending = false; online('MT0008', 8) // rien demandé

const r1 = await pushPending(admin, ORG)
eq([r1.withdrawn, r1.updated, r1.failed, r1.manual], [2, 2, 2, 1], 'bilan : 2 retraits, 2 mises à jour, 2 échecs, 1 dépôt manuel laissé')
eq([u1.status, u1.sync_pending, ebay.offers.MT0001.status], ['delisted', false, 'UNPUBLISHED'], 'pièce vendue au comptoir : annonce retirée sur eBay et notée retirée')
eq([u5.status, u5.sync_pending, ebay.offers.MT0005.status], ['delisted', false, 'UNPUBLISHED'], 'pièce archivée : annonce retirée')
eq([u2.status, u2.sync_pending], ['published', false], 'pièce encore en stock : annonce gardée, synchronisation soldée')
const up2 = ebay.updates.find((x) => x.sku === 'MT0002') as { shipToLocationAvailability: { quantity: number }; offers: { availableQuantity: number; price: { value: string } }[] }
eq([up2.shipToLocationAvailability.quantity, up2.offers[0].availableQuantity, up2.offers[0].price.value], [2, 2, '25.00'], 'eBay reçoit la quantité en stock et le prix de la fiche')
eq([u3.status, u3.sync_pending, u3.sync_attempts], ['published', true, 1], 'retrait refusé par eBay : l’annonce reste en ligne et à reprendre')
ok(/Retrait automatique impossible/.test(String(u3.error_msg)), 'retrait refusé : message visible à l’écran', String(u3.error_msg))
eq([u7.status, u7.sync_pending], ['published', true], 'mise à jour refusée ligne par ligne (réponse 200) : détectée, à reprendre')
ok(/Mise à jour eBay impossible : eBay : Prix refusé/.test(String(u7.error_msg)), 'mise à jour refusée : message eBay gardé', String(u7.error_msg))
eq([u4.status, u4.sync_pending], ['published', true], 'dépôt manuel : reste « à retirer », aucune fausse promesse')
eq([u6.status, u6.sync_pending], ['delisted', false], 'plus d’annonce côté eBay : notée retirée')
ok(!ebay.calls.includes('withdraw MT0008'), 'annonce sans demande : pas touchée')

console.log('\n2. Reprise après un échec')
ebay.failWithdraw.clear(); ebay.calls.length = 0
const r2 = await pushPending(admin, ORG)
eq([u3.status, u3.sync_pending, u3.error_msg, u3.sync_attempts], ['delisted', false, null, 0], 'au passage suivant le retrait réussit, l’erreur s’efface')
eq(r2.withdrawn, 1, 'un seul retrait au second passage')

console.log('\n3. Commandes illisibles : retraits seulement')
piece('p9', 'MT0009', 0, 10); const u9 = pubRow('u9', 'p9', 'ch-ebay'); online('MT0009', 9)
u2.sync_pending = true; ebay.calls.length = 0
await pushPending(admin, ORG, true)
eq([u9.status, ebay.calls.includes('update MT0002'), u2.sync_pending], ['delisted', false, true], 'le retrait passe, aucune quantité n’est poussée, la mise à jour attend')

console.log('\n4. Import des commandes')
tables.publications.push({ id: 'u10', org_id: ORG, piece_id: 'p2', channel_id: 'ch-ebay', status: 'published', sync_pending: false, external_id: 'ANN-2' })
tables.marketplace_orders.push(
  { id: 'o-old', org_id: ORG, channel_id: 'ch-ebay', external_order_id: 'CMD-OLD', external_line_item_id: 'L1', shipping_status: 'to_ship', payment_status: 'paid', notes: 'Commande eBay CMD-OLD' },
  { id: 'o-ship', org_id: ORG, channel_id: 'ch-ebay', external_order_id: 'CMD-SHIP', external_line_item_id: 'L1', shipping_status: 'shipped', payment_status: 'paid', notes: '' },
  { id: 'o-wait', org_id: ORG, channel_id: 'ch-ebay', external_order_id: 'CMD-WAIT', external_line_item_id: 'L1', shipping_status: 'to_ship', payment_status: 'pending', notes: '' },
)
const order = (orderId: string, extra: Row, li: Row) => ({ orderId, creationDate: '2026-12-19T10:00:00.000Z', orderPaymentStatus: 'PAID', lineItems: [{ lineItemId: 'L1', quantity: 1, ...li }], ...extra })
ebay.orders = [
  order('CMD-NEW', {}, { legacyItemId: 'ANN-2', quantity: 2, lineItemCost: { value: '50.00' } }),          // par n° d'annonce
  order('CMD-SKU', {}, { sku: 'MT0007', lineItemCost: { value: '15.00' } }),                                // par référence
  order('CMD-CANCEL', { cancelStatus: { cancelState: 'CANCELED' } }, { sku: 'MT0006' }),                    // annulée avant d'arriver
  order('CMD-INCONNUE', {}, { sku: 'ZZ9999' }),                                                             // pièce inconnue
  order('CMD-OLD', { cancelStatus: { cancelState: 'CANCELED' }, orderPaymentStatus: 'FULLY_REFUNDED' }, {}), // annulée après coup
  order('CMD-SHIP', { cancelStatus: { cancelState: 'CANCELED' }, orderPaymentStatus: 'FULLY_REFUNDED' }, {}),
  order('CMD-WAIT', {}, {}),                                                                                 // payée depuis
]
const imp = await importEbayOrders(admin, ORG, 'ch-ebay')
eq([imp.ok, imp.imported, imp.skipped, imp.cancelled, imp.total], [true, 2, 1, 1, 7], 'bilan : 2 nouvelles, 1 non reconnue, 1 annulée ignorée, sur 7 lues')
const cNew = rpcCalls.find((c) => c.p_external_order_id === 'CMD-NEW')!
eq([cNew.name, cNew.p_piece, cNew.p_qty, cNew.p_prix, cNew.p_paid], ['record_marketplace_sale', 'p2', 2, 25, true], 'nouvelle commande : pièce trouvée par l’annonce, 2 pièces, prix à l’unité')
eq(rpcCalls.find((c) => c.p_external_order_id === 'CMD-SKU')?.p_piece, 'p7', 'pièce trouvée par sa référence')
ok(!rpcCalls.some((c) => c.p_external_order_id === 'CMD-CANCEL'), 'commande annulée avant d’arriver : aucune vente, le stock ne bouge pas')
ok(!rpcCalls.some((c) => ['CMD-OLD', 'CMD-SHIP', 'CMD-WAIT'].includes(String(c.p_external_order_id))), 'commandes déjà connues : pas revendues')
ok(imp.unknown.some((u) => u.includes('CMD-INCONNUE')), 'pièce inconnue : signalée')
const byId = (id: string) => tables.marketplace_orders.find((o) => o.id === id)!
eq([byId('o-old').shipping_status, byId('o-old').payment_status], ['cancelled', 'refunded'], 'annulée et remboursée sur eBay après coup : la commande suit')
ok(/le stock n'est pas remis tout seul/.test(String(byId('o-old').notes)), 'avec un rappel sur le stock', String(byId('o-old').notes))
eq([byId('o-ship').shipping_status, byId('o-ship').payment_status], ['shipped', 'refunded'], 'déjà expédiée : reste expédiée, passe remboursée')
eq(byId('o-wait').payment_status, 'paid', 'paiement arrivé depuis : la commande passe payée')
const notesBefore = byId('o-old').notes
await importEbayOrders(admin, ORG, 'ch-ebay')
eq(byId('o-old').notes, notesBefore, 'second passage : le rappel n’est pas ajouté deux fois')
ebay.ordersDown = true
const down = await importEbayOrders(admin, ORG, 'ch-ebay')
eq([down.ok, /Service indisponible/.test(String(down.message))], [false, true], 'eBay injoignable : échec signalé, sans rien casser')

console.log(`\n${pass} réussis, ${fail} échoués`)
Deno.exit(fail ? 1 : 0)
