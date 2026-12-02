// Test de la migration « retours client » sur un Postgres en mémoire.
// Usage : npm install --no-save @electric-sql/pglite && node supabase/tests/retours-client.test.mjs
// (aucune connexion à Supabase : tout se passe dans un Postgres jetable, en mémoire)
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
process.on('unhandledRejection', (e) => { console.log('ERREUR NON PREVUE : ' + e.message + ' | ' + (e.where || '') + ' | ' + (e.query || '')); process.exit(2) })
const migDir = process.argv[2] || join(here, '..', 'migrations')
const db = new PGlite()

let pass = 0, fail = 0
function ok(cond, label, detail = '') {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (detail ? '  -> ' + detail : '')) }
}
const eq = (a, b, label) => ok(String(a) === String(b), label, `obtenu ${JSON.stringify(a)}, attendu ${JSON.stringify(b)}`)
async function q(sql, params) { return (await db.query(sql, params)).rows }
async function one(sql, params) { return (await q(sql, params))[0] }
async function as(uid) { await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? '']) }
async function fails(sql, params, pattern, label) {
  try { await db.query(sql, params); ok(false, label, 'aucune erreur levée') }
  catch (e) { ok(pattern.test(e.message), label, e.message) }
}
async function migrate(file) {
  await db.exec('begin;\n' + readFileSync(join(migDir, file), 'utf8') + '\ncommit;')
  console.log('migration appliquée : ' + file)
}
const CREATE = `select customer_return_create($1, $2, $3::jsonb, $4, $5, $6, $7) r`
/** Enregistre un retour ; renvoie { id, number, refund, refund_max }. */
async function ret(sale, kind, lines, { refund = null, payment = null, notes = '', override = '' } = {}) {
  return (await one(CREATE, [sale, kind, JSON.stringify(lines), refund, payment, notes, override])).r
}
const args = (sale, kind, lines, { refund = null, payment = null, override = '' } = {}) => [sale, kind, JSON.stringify(lines), refund, payment, '', override]
const qty = async (id) => (await one(`select qty from pieces where id=$1`, [id])).qty
const cash = async (sale) => Number((await one(`select coalesce(sum(amount),0) s from cash_entries where sale_id=$1`, [sale])).s)

const A = '00000000-0000-0000-0000-00000000000a' // admin
const M = '00000000-0000-0000-0000-00000000000b' // magasinier
const L = '00000000-0000-0000-0000-00000000000c' // livreur
const V = '00000000-0000-0000-0000-00000000000d' // vendeur
const R = '00000000-0000-0000-0000-00000000000e' // responsable
const X = '00000000-0000-0000-0000-0000000000ff' // admin d'une AUTRE organisation

await db.exec(readFileSync(join(here, 'base.sql'), 'utf8'))
const org = (await one(`insert into organizations(name, slug) values ('FISSA', 'fissa') returning id`)).id
const org2 = (await one(`insert into organizations(name, slug) values ('AUTRE', 'autre') returning id`)).id
await db.query(`insert into profiles(id, name, role, perm_magasinier, perm_vendeur, org_id) values
  ($1,'Admin','admin',false,false,$6), ($2,'Mag','user',true,false,$6), ($3,'Liv','user',false,false,$6),
  ($4,'Vend','user',false,true,$6), ($5,'Resp','user',false,false,$6)`, [A, M, L, V, R, org])
await db.query(`insert into profiles(id, name, role, org_id) values ($1,'Autre','admin',$2)`, [X, org2])
const mga = (await one(`insert into suppliers(org_id, name) values ($1,'MGA') returning id`, [org])).id
await db.query(`insert into categories(org_id, key, label) values ($1,'moteur','Moteur'), ($1,'electronique','Électricité'), ($1,'carrosserie','Carrosserie'), ($2,'electronique','Électricité')`, [org, org2])
const piece = async (ref, name, n, price, cat, supplier) =>
  (await one(`insert into pieces(org_id, ref, name, qty, price, cat, supplier) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [org, ref, name, n, price, cat, supplier])).id
const P1 = await piece('MT0001', 'Alternateur', 5, 120, 'moteur', 'MGA')
const P2 = await piece('EL0002', 'Capteur ABS', 3, 45, 'electronique', 'MGA')
const P3 = await piece('CA0003', 'Rétroviseur', 2, 60, 'carrosserie', '')
const P4 = await piece('MT0004', 'Démarreur', 1, 80, 'moteur', 'MGA')

for (const f of ['20261126900001_socle_retours.sql', '20261126900002_supplier_returns.sql', '20261127900001_retours_grants.sql',
  '20261202900001_customer_returns_enums.sql', '20261202900002_customer_returns.sql']) await migrate(f)
await as(A)
await db.query(`update profiles set perm_livreur = true where id = $1`, [L])
await db.query(`update profiles set perm_responsable = true where id = $1`, [R])

console.log('\n1. Migration')
eq((await q(`select key from categories where returns_blocked and org_id=$1`, [org])).map(r => r.key).join(','), 'electronique', 'seule la catégorie électricité est bloquée au départ')

console.log('\n2. Vente de départ (remise 10 %)')
await as(V)
const sale = (await one(`select checkout_sale($1::jsonb, 'especes', 10, 'Client X') id`, [JSON.stringify([
  { piece_id: P1, qty: 3, prix: 120 }, { piece_id: P2, qty: 2, prix: 45 }, { piece_id: P3, qty: 1, prix: 60 }, { piece_id: P4, qty: 1, prix: 80 }])])).id
const items = Object.fromEntries((await q(`select id, ref from sale_items where sale_id=$1`, [sale])).map(r => [r.ref, r.id]))
const total = Number((await one(`select total from sales where id=$1`, [sale])).total)
eq(total, 531, 'total du ticket après remise')
eq(await qty(P1), 2, 'stock après la vente')

console.log('\n3. Retour commercial, remise en vente')
const r1 = await ret(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 1, reason: 'erreur-client', outcome: 'restock' }])
eq(r1.number, 'RC-2026-00001', 'numéro RC attribué')
eq(r1.refund, 108, 'remboursement par défaut = prix payé, remise déduite')
eq(await qty(P1), 3, 'pièce remise en stock')
const mv = await one(`select type, qty_delta, note from stock_movements where piece_id=$1 order by created_at desc, id desc limit 1`, [P1])
eq(`${mv.type}|${mv.qty_delta}|${mv.note}`, 'retour-client|1|RC-2026-00001', 'mouvement retour-client tracé avec le n° du retour')
const c1 = await one(`select kind, amount, payment, label, note from cash_entries where customer_return_id=$1`, [r1.id])
eq(`${c1.kind}|${Number(c1.amount)}|${c1.payment}|${c1.label}`, 'remboursement-client|-108|especes|RC-2026-00001', 'remboursement inscrit en caisse, mode de la vente')
eq(c1.note, 'T-2026-00001', 'ligne de caisse rattachée au ticket')
eq(await cash(sale), 423, 'caisse du ticket = vente moins remboursement')
const h1 = await one(`select sale_number, client, kind, status, refund_max from customer_returns where id=$1`, [r1.id])
eq(`${h1.sale_number}|${h1.client}|${h1.kind}|${h1.status}|${Number(h1.refund_max)}`, 'T-2026-00001|Client X|commercial|valide|108', 'retour rattaché au ticket et au client')

console.log('\n4. Plafond : vendu moins déjà revenu')
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 3, reason: 'autre', outcome: 'restock' }]), /quantite trop elevee.*vendu 3, deja revenu 1/, 'refus au-delà de la quantité vendue')
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 1, reason: 'autre', outcome: 'restock' }, { sale_item_id: items.MT0001, qty: 2, reason: 'autre', outcome: 'restock' }]), /quantite trop elevee/, 'refus quand deux lignes du même retour dépassent ensemble')
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 0, reason: 'autre', outcome: 'restock' }]), /quantite invalide/, 'quantité nulle refusée')
await fails(CREATE, args(sale, 'commercial', []), /aucune piece/, 'retour vide refusé')
await fails(CREATE, args(sale, 'echange', [{ sale_item_id: items.MT0001, qty: 1, reason: 'autre', outcome: 'restock' }]), /type de retour invalide/, 'type inconnu refusé')
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 1, reason: 'autre', outcome: 'poubelle' }]), /sort de la piece invalide/, 'sort inconnu refusé')
eq(await qty(P1), 3, 'aucun effet des tentatives refusées sur le stock')
eq((await one(`select count(*)::int n from customer_returns`)).n, 1, 'aucun retour créé par les tentatives refusées')

console.log('\n5. Catégorie bloquée et dérogation')
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.EL0002, qty: 1, reason: 'plus-besoin', outcome: 'restock' }]), /retour bloque pour la categorie Électricité.*derogation/, 'vendeur : retour commercial d’une pièce électrique refusé')
eq(await qty(P2), 1, 'stock inchangé après le refus')
await as(R)
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.EL0002, qty: 1, reason: 'plus-besoin', outcome: 'restock' }]), /motif de la derogation requis/, 'responsable : dérogation sans motif refusée')
const r2 = await ret(sale, 'commercial', [{ sale_item_id: items.EL0002, qty: 1, reason: 'plus-besoin', outcome: 'restock' }], { override: 'Emballage non ouvert, client régulier' })
eq(r2.number, 'RC-2026-00002', 'numérotation continue malgré les refus')
const o2 = await one(`select override_by, override_reason from customer_returns where id=$1`, [r2.id])
eq(`${o2.override_by}|${o2.override_reason}`, `${R}|Emballage non ouvert, client régulier`, 'dérogation tracée : qui et pourquoi')
eq(await qty(P2), 2, 'pièce électrique remise en stock après dérogation')
await as(V)
const r3 = await ret(sale, 'garantie', [{ sale_item_id: items.EL0002, qty: 1, reason: 'defectueuse', outcome: 'controle' }])
ok(!!r3.id, 'garantie : pas de blocage par catégorie pour un vendeur')
eq((await one(`select override_by from customer_returns where id=$1`, [r3.id])).override_by, null, 'garantie : aucune dérogation enregistrée')
eq(await qty(P2), 2, 'pièce mise de côté : stock inchangé')

console.log('\n6. Tri d’une pièce mise de côté')
const l3 = (await one(`select id from customer_return_lines where return_id=$1`, [r3.id])).id
await fails(`select customer_return_resolve($1, 'restock')`, [l3], /not authorized/, 'vendeur : ne trie pas')
await as(M)
await fails(`select customer_return_resolve($1, 'controle')`, [l3], /sort de la piece invalide/, 'sort invalide refusé')
await db.query(`select customer_return_resolve($1, 'fournisseur')`, [l3])
const s3 = await one(`select resolved_outcome, resolved_by, supplier_return_id from customer_return_lines where id=$1`, [l3])
eq(`${s3.resolved_outcome}|${s3.resolved_by}`, `fournisseur|${M}`, 'décision tracée')
const br = await one(`select r.number, r.status, l.reason, l.qty, l.reason_note from supplier_returns r join supplier_return_lines l on l.return_id = r.id where r.id=$1`, [s3.supplier_return_id])
eq(`${br.number}|${br.status}|${br.reason}|${br.qty}`, 'BR-2026-00001|preparation|retour-client|1', 'pièce inscrite sur un bon de retour fournisseur')
ok(/RC-2026-00003/.test(br.reason_note), 'le bon fournisseur cite le retour client')
eq(await qty(P2), 2, 'entrée puis sortie : stock vendable inchangé')
eq((await q(`select type from stock_movements where piece_id=$1 and note in ('RC-2026-00003','BR-2026-00001') `, [P2])).map(r => r.type).sort().join(','), 'retour-client,retour-fournisseur', 'les deux mouvements sont tracés')
await fails(`select customer_return_resolve($1, 'restock')`, [l3], /pas en attente de controle/, 'une pièce déjà triée ne se retrie pas')

console.log('\n7. Renvoi direct au fournisseur')
await as(V)
await fails(CREATE, args(sale, 'garantie', [{ sale_item_id: items.CA0003, qty: 1, reason: 'defectueuse', outcome: 'fournisseur' }]), /magasinier ou un responsable/, 'vendeur : ne renvoie pas lui-même au fournisseur')
await as(A)
await fails(CREATE, args(sale, 'garantie', [{ sale_item_id: items.CA0003, qty: 1, reason: 'defectueuse', outcome: 'fournisseur' }]), /fournisseur a preciser/, 'pièce sans fournisseur : fournisseur demandé')
eq(await qty(P3), 1, 'stock inchangé après le refus')
const r4 = await ret(sale, 'garantie', [{ sale_item_id: items.CA0003, qty: 1, reason: 'defectueuse', outcome: 'fournisseur', supplier_id: mga }], { refund: 0 })
eq(r4.refund, 0, 'retour sans remboursement accepté')
eq((await one(`select count(*)::int n from cash_entries where customer_return_id=$1`, [r4.id])).n, 0, 'aucune ligne de caisse sans remboursement')
eq((await one(`select count(*)::int n from supplier_return_lines where reason='retour-client'`)).n, 2, 'deuxième ligne sur le bon du fournisseur')
eq(await qty(P3), 1, 'stock vendable inchangé')

console.log('\n8. Montant remboursé')
await as(V)
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 1, reason: 'autre', outcome: 'rebut' }], { refund: 500 }), /remboursement invalide \(maximum 108/, 'remboursement supérieur au prix payé refusé')
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 1, reason: 'autre', outcome: 'rebut' }], { refund: -1 }), /remboursement invalide/, 'remboursement négatif refusé')
const before = await qty(P1)
const r5 = await ret(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 1, reason: 'autre', outcome: 'rebut' }], { refund: 50, payment: 'carte' })
eq(r5.refund, 50, 'remboursement partiel accepté')
eq((await one(`select payment from cash_entries where customer_return_id=$1`, [r5.id])).payment, 'carte', 'mode de remboursement choisi')
eq(await qty(P1), before, 'rebut : aucun mouvement de stock')
eq(await cash(sale), 531 - 108 - 40.5 - 40.5 - 50, 'caisse du ticket cohérente avec tous les remboursements')

console.log('\n9. Annulation')
await fails(`select customer_return_cancel($1, 'erreur')`, [r1.id], /not authorized/, 'vendeur : n’annule pas')
await as(R)
await fails(`select customer_return_cancel($1, ' ')`, [r1.id], /motif de l'annulation requis/, 'annulation sans motif refusée')
await fails(`select customer_return_cancel($1, 'erreur')`, [r3.id], /bon de retour fournisseur/, 'annulation refusée quand la pièce est sur un bon fournisseur')
await db.query(`select customer_return_cancel($1, 'Mauvais ticket')`, [r1.id])
eq(await qty(P1), 2, 'pièce ressortie du stock')
eq((await one(`select type from stock_movements where piece_id=$1 order by created_at desc, id desc limit 1`, [P1])).type, 'retour-client-annule', 'mouvement d’annulation tracé')
eq(Number((await one(`select sum(amount) s from cash_entries where customer_return_id=$1`, [r1.id])).s), 0, 'remboursement contre-passé en caisse')
const k1 = await one(`select status, cancelled_by, cancel_reason from customer_returns where id=$1`, [r1.id])
eq(`${k1.status}|${k1.cancelled_by}|${k1.cancel_reason}`, `annule|${R}|Mauvais ticket`, 'annulation tracée')
await fails(`select customer_return_cancel($1, 'encore')`, [r1.id], /deja annule/, 'double annulation refusée')
await as(V)
const r6 = await ret(sale, 'commercial', [{ sale_item_id: items.MT0001, qty: 2, reason: 'erreur-client', outcome: 'restock' }])
eq(r6.refund, 216, 'la quantité d’un retour annulé redevient reprenable')
await db.query(`select checkout_sale($1::jsonb, 'carte', 0, null)`, [JSON.stringify([{ piece_id: P1, qty: 4, prix: 120 }])])
await as(R)
await fails(`select customer_return_cancel($1, 'erreur')`, [r6.id], /deja ete revendue/, 'annulation refusée si la pièce a été revendue')
eq(await qty(P1), 0, 'stock intact après ce refus')

console.log('\n10. Plafond du remboursement sur tout le ticket')
await as(V)
const sale2 = (await one(`select checkout_sale($1::jsonb, 'especes', 33, null) id`, [JSON.stringify([{ piece_id: P2, qty: 2, prix: 0.99 }])])).id
const it2 = (await one(`select id from sale_items where sale_id=$1`, [sale2])).id
const t2 = Number((await one(`select total from sales where id=$1`, [sale2])).total)
await as(R)
const ra = await ret(sale2, 'garantie', [{ sale_item_id: it2, qty: 1, reason: 'defectueuse', outcome: 'rebut' }])
const rb = await ret(sale2, 'garantie', [{ sale_item_id: it2, qty: 1, reason: 'defectueuse', outcome: 'rebut' }])
eq((ra.refund + rb.refund).toFixed(2), t2.toFixed(2), 'les arrondis ne font pas rembourser plus que le ticket')
eq((await cash(sale2)).toFixed(2), '0.00', 'ticket entièrement remboursé : caisse à zéro')

console.log('\n11. Pièce supprimée du stock')
await db.exec(`reset role`)
await db.query(`delete from pieces where id=$1`, [P4])
await as(V)
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.MT0004, qty: 1, reason: 'autre', outcome: 'restock' }]), /supprimee du stock/, 'remise en vente impossible pour une pièce supprimée')
const r7 = await ret(sale, 'commercial', [{ sale_item_id: items.MT0004, qty: 1, reason: 'autre', outcome: 'controle' }])
eq((await one(`select piece_id from customer_return_lines where return_id=$1`, [r7.id])).piece_id, null, 'retour enregistré sans lien vers la pièce supprimée')
await as(M)
await fails(`select customer_return_resolve((select id from customer_return_lines where return_id=$1), 'restock')`, [r7.id], /supprimee du stock/, 'tri : remise en vente impossible')
await db.query(`select customer_return_resolve((select id from customer_return_lines where return_id=$1), 'rebut')`, [r7.id])
eq((await one(`select resolved_outcome from customer_return_lines where return_id=$1`, [r7.id])).resolved_outcome, 'rebut', 'tri : rebut accepté')

console.log('\n12. Cloisonnement et droits')
await as(X)
await fails(CREATE, args(sale, 'commercial', [{ sale_item_id: items.CA0003, qty: 1, reason: 'autre', outcome: 'rebut' }]), /ticket introuvable/, 'autre organisation : ticket invisible')
await as(V)
await fails(CREATE, args(sale2, 'garantie', [{ sale_item_id: items.MT0001, qty: 1, reason: 'autre', outcome: 'rebut' }]), /ligne absente de ce ticket/, 'ligne d’un autre ticket refusée')
await as(M)
await fails(CREATE, args(sale, 'garantie', [{ sale_item_id: items.EL0002, qty: 1, reason: 'autre', outcome: 'rebut' }]), /not authorized/, 'magasinier : n’enregistre pas de retour client')
await as(L)
await fails(CREATE, args(sale, 'garantie', [{ sale_item_id: items.EL0002, qty: 1, reason: 'autre', outcome: 'rebut' }]), /not authorized/, 'livreur : n’enregistre pas de retour client')
await db.exec(`set role authenticated`)
await as(V)
ok((await one(`select count(*)::int n from customer_returns`)).n > 0, 'lecture des retours de son organisation')
await fails(`insert into customer_returns(number, kind) values ('RC-X', 'commercial')`, [], /row-level security/, 'écriture directe sur les retours refusée')
await fails(`insert into customer_return_lines(return_id, qty, reason, outcome) values ($1, 1, 'autre', 'restock')`, [r5.id], /row-level security/, 'écriture directe sur les lignes refusée')
await db.query(`update customer_returns set refund_amount = 0`).catch(() => {})
eq(Number((await one(`select refund_amount from customer_returns where id=$1`, [r5.id])).refund_amount), 50, 'retours inchangés après tentative directe')
await fails(`select customer_return_apply((select l from customer_return_lines l limit 1), 'restock', 'X', null)`, [], /permission denied/, 'fonction interne non appelable')
await as(X)
eq((await one(`select count(*)::int n from customer_returns`)).n, 0, 'autre organisation : aucun retour visible')
eq((await one(`select count(*)::int n from customer_return_lines`)).n, 0, 'autre organisation : aucune ligne visible')
await db.exec(`set role anon`); await as(null)
await fails(`select customer_return_cancel($1, 'x')`, [r5.id], /permission denied/, 'anonyme : RPC non appelable')
eq((await one(`select count(*)::int n from customer_returns`)).n, 0, 'anonyme : aucun retour lisible')
await db.exec(`reset role`)

console.log(`\n${pass} vérifications réussies, ${fail} en échec`)
process.exit(fail ? 1 : 0)
