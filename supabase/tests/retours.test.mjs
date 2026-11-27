// Test des migrations « socle » et « retours fournisseur » sur un Postgres en mémoire.
// Usage : npm install --no-save @electric-sql/pglite && node supabase/tests/retours.test.mjs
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
async function attempt(sql, params) { try { await db.query(sql, params) } catch { /* refus attendu ou sans effet */ } }
async function migrate(file) {
  const sql = readFileSync(join(migDir, file), 'utf8')
  await db.exec('begin;\n' + sql + '\ncommit;')
  console.log('migration appliquée : ' + file)
}

const A = '00000000-0000-0000-0000-00000000000a' // admin
const M = '00000000-0000-0000-0000-00000000000b' // magasinier
const L = '00000000-0000-0000-0000-00000000000c' // livreur (permission posée après migration)
const V = '00000000-0000-0000-0000-00000000000d' // vendeur
const R = '00000000-0000-0000-0000-00000000000e' // responsable (après migration)
const X = '00000000-0000-0000-0000-0000000000ff' // admin d'une AUTRE organisation

await db.exec(readFileSync(join(here, 'base.sql'), 'utf8'))

// ---- Données d'avant migration -------------------------------------------
const org = (await one(`insert into organizations(name, slug) values ('FISSA', 'fissa') returning id`)).id
const org2 = (await one(`insert into organizations(name, slug) values ('AUTRE', 'autre') returning id`)).id
await db.query(`insert into profiles(id, name, role, perm_magasinier, perm_vendeur, org_id) values
  ($1,'Admin','admin',false,false,$6), ($2,'Mag','user',true,false,$6), ($3,'Liv','user',false,false,$6),
  ($4,'Vend','user',false,true,$6), ($5,'Resp','user',false,false,$6)`, [A, M, L, V, R, org])
await db.query(`insert into profiles(id, name, role, org_id) values ($1,'Autre','admin',$2)`, [X, org2])
const mga = (await one(`insert into suppliers(org_id, name) values ($1,'MGA') returning id`, [org])).id
const otto = (await one(`insert into suppliers(org_id, name) values ($1,'OTTO''GO') returning id`, [org])).id
const P1 = (await one(`insert into pieces(org_id, ref, name, qty, price, supplier, supplier_ref, ean, oem, alt_refs) values ($1,'MT0001','Alternateur',5,120,'MGA','MGA-123','3661234567890','5702.E2','{AB-77}') returning id`, [org])).id
const P2 = (await one(`insert into pieces(org_id, ref, name, qty, price, supplier) values ($1,'EL0002','Capteur ABS',1,45,' mga ') returning id`, [org])).id
const P3 = (await one(`insert into pieces(org_id, ref, name, qty, price, supplier) values ($1,'CA0003','Rétroviseur',2,60,'') returning id`, [org])).id
await db.query(`insert into sales(org_id, total, payment, user_id, created_at) values ($1, 50, 'especes', $2, '2026-11-17 10:00+00'), ($1, 30, 'carte', $2, '2026-11-18 10:00+00'), ($1, 10, 'carte', $2, '2025-12-30 10:00+00')`, [org, V])
await db.query(`insert into invoice_counters(org_id, year, last_value) values ($1, 2026, 3)`, [org])

// ---- Migrations (une transaction chacune, comme en production) ------------
await migrate('20261126900001_socle_retours.sql')
await migrate('20261126900002_supplier_returns.sql')
await migrate('20261127900001_retours_grants.sql')
await as(A) // les permissions ne se posent que par un administrateur (trigger guard_profile_role)
await db.query(`update profiles set perm_livreur = true where id = $1`, [L])
await db.query(`update profiles set perm_responsable = true where id = $1`, [R])

console.log('\n1. Reprise des données existantes')
eq((await q(`select number from sales where org_id=$1 order by created_at`, [org])).map(r => r.number).join(','), 'T-2025-00001,T-2026-00001,T-2026-00002', 'ventes numérotées par année, dans l’ordre')
eq((await one(`select last_value from doc_counters where org_id=$1 and doc_type='ticket' and year=2026`, [org])).last_value, 2, 'compteur de tickets 2026 repris')
eq((await one(`select last_value from doc_counters where org_id=$1 and doc_type='facture' and year=2026`, [org])).last_value, 3, 'compteur de factures repris')
eq(Number((await one(`select count(*)::int n, sum(amount) s from cash_entries where org_id=$1`, [org])).s), 90, 'ventes reprises au journal de caisse')
eq((await q(`select to_regclass('public.invoice_counters') r`))[0].r, null, 'ancienne table invoice_counters supprimée')

console.log('\n2. Vente comptoir : ticket et caisse')
await as(V)
const sale = (await one(`select checkout_sale($1::jsonb, 'especes', 10, 'Client X') id`, [JSON.stringify([{ piece_id: P1, qty: 1, prix: 120 }])])).id
const s = await one(`select number, total from sales where id=$1`, [sale])
eq(s.number, 'T-2026-00003', 'numéro de ticket attribué à la suite')
eq(Number(s.total), 108, 'total remisé')
const ce = await one(`select kind, amount, payment, label from cash_entries where sale_id=$1`, [sale])
eq(`${ce.kind}|${Number(ce.amount)}|${ce.payment}|${ce.label}`, 'vente|108|especes|T-2026-00003', 'ligne de caisse de la vente')
eq((await one(`select qty from pieces where id=$1`, [P1])).qty, 4, 'stock décrémenté par la vente')
eq((await one(`select note from stock_movements where type='vente-comptoir' and piece_id=$1`, [P1])).note, 'T-2026-00003', 'mouvement de vente porte le ticket')

console.log('\n3. Numérotation par type de document')
await as(A)
eq((await one(`insert into invoices(org_id, type, date_issued) values ($1,'facture','2026-11-26') returning number`, [org])).number, 'FACT-2026-00004', 'facture : série continuée')
eq((await one(`insert into invoices(org_id, type, date_issued) values ($1,'devis','2026-11-26') returning number`, [org])).number, 'DEV-2026-00001', 'devis : série propre')
eq((await one(`insert into invoices(org_id, type, date_issued) values ($1,'avoir','2026-11-26') returning number`, [org])).number, 'AV-2026-00001', 'avoir : série propre')
eq((await one(`insert into invoices(org_id, type, date_issued) values ($1,'facture','2026-11-26') returning number`, [org2])).number, 'FACT-2026-00001', 'autre organisation : série indépendante')

console.log('\n4. Réception (prix d’achat, BL)')
await as(V)
await fails(`select receive_stock($1, 3, 12.5, 'BL-778')`, [P1], /not authorized/, 'un vendeur ne peut pas réceptionner')
await as(M)
eq((await one(`select receive_stock($1, 3, 12.5, ' BL-778 ') q`, [P1])).q, 7, 'réception : quantité ajoutée')
const rc = await one(`select qty, unit_cost, doc_ref, supplier_id, supplier_name from stock_receipts where piece_id=$1`, [P1])
eq(`${rc.qty}|${Number(rc.unit_cost)}|${rc.doc_ref}|${rc.supplier_id === mga}|${rc.supplier_name}`, '3|12.5|BL-778|true|MGA', 'réception enregistrée avec fournisseur reconnu')
eq((await one(`select qty_delta, note from stock_movements where type='ajout' and piece_id=$1`, [P1])).note, 'BL-778', 'mouvement d’ajout porte le BL')
await fails(`select receive_stock($1, 0)`, [P1], /quantite invalide/, 'quantité nulle refusée')

console.log('\n5. Mise en retour fournisseur')
await as(V); await fails(`select supplier_return_add(p_piece => $1, p_qty => 1)`, [P1], /not authorized/, 'un vendeur ne peut pas préparer un retour')
await as(L); await fails(`select supplier_return_add(p_piece => $1, p_qty => 1)`, [P1], /not authorized/, 'un livreur ne peut pas préparer un retour')
await as(M)
let r = (await one(`select supplier_return_add(p_piece => $1, p_qty => 2, p_reason => 'erreur-modele') j`, [P1])).j
const BR = r.return_id
eq(r.number, 'BR-2026-00001', 'bon de retour créé et numéroté')
eq(r.piece_qty, 5, 'pièce sortie du stock vendable dès la décision')
let l1 = await one(`select qty, unit_cost, purchase_doc, supplier_ref, from_stock from supplier_return_lines where id=$1`, [r.line_id])
eq(`${l1.qty}|${Number(l1.unit_cost)}|${l1.purchase_doc}|${l1.supplier_ref}|${l1.from_stock}`, '2|12.5|BL-778|MGA-123|true', 'ligne : prix d’achat et BL repris de la dernière réception')
eq((await one(`select supplier_id from supplier_returns where id=$1`, [BR])).supplier_id, mga, 'fournisseur déduit de la fiche pièce')
const mv = await one(`select qty_delta, note, prix from stock_movements where type='retour-fournisseur' and piece_id=$1`, [P1])
eq(`${mv.qty_delta}|${mv.note}|${mv.prix}`, '-2|BR-2026-00001|null', 'mouvement retour-fournisseur tracé, sans prix d’achat')
r = (await one(`select supplier_return_add(p_piece => $1, p_qty => 1, p_reason => 'erreur-modele') j`, [P1])).j
eq(`${r.return_id === BR}|${r.line_id === (await one(`select id from supplier_return_lines where return_id=$1 and piece_id=$2`, [BR, P1])).id}`, 'true|true', 'même pièce, même motif : cumulée sur le bon en préparation')
eq((await one(`select qty from supplier_return_lines where id=$1`, [r.line_id])).qty, 3, 'quantité cumulée')
r = (await one(`select supplier_return_add(p_piece => $1, p_qty => 1, p_reason => 'defectueuse', p_reason_note => 'connecteur cassé') j`, [P2])).j
eq(r.return_id === BR, true, 'fournisseur reconnu malgré casse et espaces')
eq(r.piece_qty, 0, 'pièce unique : stock à 0')
await fails(`select supplier_return_add(p_piece => $1, p_qty => 1)`, [P3], /fournisseur a preciser/, 'pièce sans fournisseur : demande de préciser')
r = (await one(`select supplier_return_add(p_supplier => $2, p_piece => $1, p_qty => 1, p_reason => 'surstock', p_unit_cost => 30, p_purchase_doc => 'F-2026-11') j`, [P3, mga])).j
const L3 = r.line_id
eq(r.return_id === BR, true, 'fournisseur choisi : ajoutée au même bon')
r = (await one(`select supplier_return_add(p_return => $1, p_ref => 'xyz-9', p_name => 'Pièce jamais référencée', p_qty => 1, p_reason => 'erreur-commande', p_unit_cost => 8) j`, [BR])).j
eq((await one(`select from_stock, piece_id from supplier_return_lines where id=$1`, [r.line_id])).from_stock, false, 'ligne libre sans mouvement de stock')
await fails(`select supplier_return_add(p_piece => $1, p_qty => 99)`, [P1], /stock insuffisant/, 'quantité supérieure au stock refusée')
await fails(`select supplier_return_add(p_piece => $1, p_qty => 1, p_reason => 'nimporte')`, [P1], /motif de retour invalide/, 'motif inconnu refusé')
await fails(`select supplier_return_add(p_supplier => $1)`, [mga], /reference requise/, 'ligne sans pièce ni référence refusée')
eq((await one(`select count(*)::int n from supplier_returns where org_id=$1`, [org])).n, 1, 'un seul bon créé malgré les erreurs')

console.log('\n6. Validation par scan (livreur)')
await as(L)
await fails(`select supplier_return_handover($1, 'Paul')`, [BR], /4 piece\(s\) du bon ne sont pas encore validees/, 'remise refusée tant que tout n’est pas validé')
r = (await one(`select supplier_return_scan($1, 'mga 123') j`, [BR])).j
eq(`${r.ref}|${r.qty_scanned}|${r.lines_left}`, 'MT0001|1|4', 'scan par référence fournisseur (séparateurs ignorés)')
r = (await one(`select supplier_return_scan($1, '5702E2', 9) j`, [BR])).j
eq(r.qty_scanned, 3, 'scan par OEM, quantité plafonnée à celle du bon')
await fails(`select supplier_return_scan($1, 'MT0001')`, [BR], /deja validee/, 'pièce déjà validée signalée')
await fails(`select supplier_return_scan($1, 'INCONNU')`, [BR], /ne figure pas sur ce bon/, 'référence étrangère au bon refusée')
await fails(`select supplier_return_scan($1, ' - ')`, [BR], /reference vide/, 'code vide refusé')
await db.query(`select supplier_return_scan($1, 'el0002')`, [BR])
await db.query(`select supplier_return_scan($1, 'CA0003')`, [BR])
r = (await one(`select supplier_return_scan($1, 'XYZ9') j`, [BR])).j
eq(r.lines_left, 0, 'toutes les pièces validées')
await fails(`select supplier_return_remove_line($1)`, [L3], /not authorized/, 'un livreur ne peut pas retirer une ligne')

console.log('\n7. Retrait d’une ligne avant remise')
await as(M)
await db.query(`select supplier_return_remove_line($1)`, [L3])
eq((await one(`select qty from pieces where id=$1`, [P3])).qty, 2, 'pièce retirée du bon : revenue en stock')
eq((await one(`select qty_delta from stock_movements where type='retour-fournisseur-annule' and piece_id=$1`, [P3])).qty_delta, 1, 'mouvement de réintégration tracé')

console.log('\n8. Remise au fournisseur')
await as(V); await fails(`select supplier_return_handover($1)`, [BR], /not authorized/, 'un vendeur ne peut pas remettre')
await as(L)
await db.query(`select supplier_return_handover($1, ' Paul (comptoir MGA) ', 'RMA-42', $2)`, [BR, org + '/retours/x.jpg'])
let br = await one(`select status, handed_by, receiver_name, rma_number, proof_path, handed_at is not null h from supplier_returns where id=$1`, [BR])
eq(`${br.status}|${br.handed_by === L}|${br.receiver_name}|${br.rma_number}|${br.h}`, 'remis|true|Paul (comptoir MGA)|RMA-42|true', 'bon remis, livreur et réceptionnaire tracés')
await fails(`select supplier_return_scan($1, 'MT0001')`, [BR], /plus en preparation/, 'plus de scan après la remise')
await as(M)
await fails(`select supplier_return_add(p_return => $1, p_piece => $2)`, [BR, P1], /plus en preparation/, 'plus d’ajout sur un bon remis')
await fails(`select supplier_return_cancel($1)`, [BR], /plus en preparation/, 'un bon remis ne s’annule pas')
r = (await one(`select supplier_return_add(p_piece => $1, p_qty => 2, p_reason => 'surstock') j`, [P1])).j
eq(r.number, 'BR-2026-00002', 'nouveau bon pour le même fournisseur après la remise')
const BR2 = r.return_id
eq((await one(`select qty from pieces where id=$1`, [P1])).qty, 2, 'stock avant annulation du 2e bon')
await db.query(`select supplier_return_cancel($1)`, [BR2])
eq((await one(`select qty from pieces where id=$1`, [P1])).qty, 4, 'annulation : pièces réintégrées')
eq((await one(`select status from supplier_returns where id=$1`, [BR2])).status, 'annule', 'bon annulé conservé pour l’historique')
await db.query(`select supplier_return_update($1, p_notes => 'déposé au comptoir')`, [BR])
br = await one(`select notes, rma_number from supplier_returns where id=$1`, [BR])
eq(`${br.notes}|${br.rma_number}`, 'déposé au comptoir|RMA-42', 'mise à jour partielle : le reste est conservé')

console.log('\n9. Refus du fournisseur')
const LP1 = (await one(`select id from supplier_return_lines where return_id=$1 and piece_id=$2`, [BR, P1])).id
const LP2 = (await one(`select id from supplier_return_lines where return_id=$1 and piece_id=$2`, [BR, P2])).id
await db.query(`select supplier_return_refuse_line($1, 1, 'restock', 'hors délai')`, [LP2])
eq((await one(`select qty from pieces where id=$1`, [P2])).qty, 1, 'refus avec retour en stock')
await fails(`select supplier_return_refuse_line($1, 1, 'restock')`, [LP2], /quantite refusee invalide/, 'pas de refus au-delà de la quantité')
await db.query(`select supplier_return_refuse_line($1, 1, 'perte', 'emballage ouvert')`, [LP1])
eq((await one(`select qty from pieces where id=$1`, [P1])).qty, 4, 'refus en perte : stock inchangé')
await fails(`select supplier_return_refuse_line($1, 1, 'restock')`, [LP1], /autre nature/, 'une ligne ne mélange pas perte et retour en stock')
await fails(`select supplier_return_refuse_line($1, 1, 'poubelle')`, [LP1], /issue du refus invalide/, 'issue inconnue refusée')

console.log('\n10. Solde : avoir ou remboursement')
await as(M); await fails(`select supplier_return_settle($1, 'avoir', 25)`, [BR], /not authorized/, 'un magasinier ne solde pas')
await as(R)
await fails(`select supplier_return_settle($1, 'cadeau', 25)`, [BR], /type de solde invalide/, 'type de solde inconnu refusé')
await fails(`select supplier_return_settle($1, 'avoir', -1)`, [BR], /montant invalide/, 'montant négatif refusé')
await db.query(`select supplier_return_settle($1, 'remboursement', 20, '', '2026-11-30', '', 'especes')`, [BR])
eq((await one(`select status from supplier_returns where id=$1`, [BR])).status, 'solde', 'bon soldé par un responsable')
const rce = await one(`select kind, amount, payment, label from cash_entries where supplier_return_id=$1`, [BR])
eq(`${rce.kind}|${Number(rce.amount)}|${rce.payment}|${rce.label}`, 'remboursement-fournisseur|20|especes|BR-2026-00001', 'remboursement inscrit en caisse')
await fails(`select supplier_return_settle($1, 'avoir', 25)`, [BR], /pas en attente/, 'un bon soldé ne se solde pas deux fois')
await db.query(`select supplier_return_reopen($1)`, [BR])
eq((await one(`select count(*)::int n from cash_entries where supplier_return_id=$1`, [BR])).n, 0, 'réouverture : ligne de caisse retirée')
await db.query(`select supplier_return_settle($1, 'avoir', 33.5, 'AV-5512', '2026-12-02', 'F-2026-12-001')`, [BR])
br = await one(`select status, credit_kind, credit_amount, credit_number, deducted_invoice, credit_date::text d, settled_by from supplier_returns where id=$1`, [BR])
eq(`${br.status}|${br.credit_kind}|${Number(br.credit_amount)}|${br.credit_number}|${br.deducted_invoice}|${br.d}|${br.settled_by === R}`, 'solde|avoir|33.5|AV-5512|F-2026-12-001|2026-12-02|true', 'avoir pointé avec la facture')
eq((await one(`select count(*)::int n from cash_entries where supplier_return_id=$1`, [BR])).n, 0, 'un avoir ne touche pas la caisse')
await fails(`select supplier_return_update($1, p_notes => 'x')`, [BR], /clos/, 'un bon soldé n’est plus modifiable')

console.log('\n11. Cohérence du stock')
for (const [id, name] of [[P1, 'P1'], [P2, 'P2'], [P3, 'P3']]) {
  const row = await one(`select p.qty, (select coalesce(sum(qty_delta),0) from stock_movements m where m.piece_id = p.id)::int moved from pieces p where p.id=$1`, [id])
  const initial = { P1: 5, P2: 1, P3: 2 }[name]
  eq(row.qty, initial + row.moved, `${name} : quantité = stock initial + somme des mouvements`)
}

console.log('\n12. Cloisonnement entre organisations')
await as(X)
await fails(`select supplier_return_scan($1, 'MT0001')`, [BR], /introuvable/, 'autre organisation : bon invisible')
await fails(`select supplier_return_add(p_piece => $1)`, [P1], /not authorized/, 'autre organisation : pièce intouchable')
await fails(`select supplier_return_add(p_supplier => $1, p_ref => 'A')`, [mga], /fournisseur a preciser/, 'autre organisation : fournisseur inconnu')
await fails(`select receive_stock($1, 1)`, [P1], /not authorized/, 'autre organisation : réception refusée')

console.log('\n13. Droits du rôle authenticated (RLS et privilèges)')
await db.exec(`set role authenticated`)
await as(L)
eq((await one(`select count(*)::int n from supplier_returns`)).n, 2, 'lecture des bons de son organisation')
await fails(`insert into supplier_returns(number, supplier_id) values ('BR-X', $1)`, [mga], /row-level security/, 'écriture directe sur les bons refusée')
await attempt(`update supplier_return_lines set qty_scanned = 0`)
eq((await one(`select count(*)::int n from supplier_return_lines where qty_scanned = 0 and return_id = $1`, [BR])).n, 0, 'lignes inchangées après tentative directe')
await fails(`select next_doc_number($1, 'facture', 'FACT')`, [org], /permission denied/, 'numérotation non appelable directement')
await fails(`insert into cash_entries(kind, amount) values ('entree', 1000)`, [], /row-level security/, 'écriture directe en caisse refusée')
eq((await one(`select count(*)::int n from stock_receipts`)).n, 0, 'un livreur ne lit pas les prix d’achat')
await as(M)
eq((await one(`select count(*)::int n from stock_receipts`)).n, 1, 'un magasinier lit les réceptions')
await as(X)
eq((await one(`select count(*)::int n from supplier_returns`)).n, 0, 'autre organisation : aucun bon visible')
await as(L)
await attempt(`update profiles set perm_responsable = true, perm_magasinier = true where id = $1`, [L])
await db.exec(`reset role`)
const lp = await one(`select perm_responsable, perm_magasinier from profiles where id=$1`, [L])
eq(`${lp.perm_responsable}|${lp.perm_magasinier}`, 'false|false', 'un utilisateur ne s’attribue pas de permission')
await db.exec(`set role anon`); await as(null)
await fails(`select supplier_return_cancel($1)`, [BR], /permission denied/, 'anonyme : RPC non appelable')
eq((await one(`select count(*)::int n from stock_receipts`)).n, 0, 'anonyme : aucune réception lisible')
await db.exec(`reset role`)

console.log(`\n${pass} vérifications réussies, ${fail} en échec`)
process.exit(fail ? 1 : 0)
