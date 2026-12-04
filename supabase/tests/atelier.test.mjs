// Test de la migration « devis atelier » sur un Postgres en mémoire.
// Usage : npm install --no-save @electric-sql/pglite && node supabase/tests/atelier.test.mjs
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
const Y = new Date().getFullYear()
const stock = async (id) => { const r = await one(`select qty, reserved from pieces where id=$1`, [id]); return `${r.qty}/${r.reserved}` }
const line = async (id) => { const r = await one(`select qty, qty_reserved, qty_used from intervention_parts where id=$1`, [id]); return r ? `${r.qty}/${r.qty_reserved}/${r.qty_used}` : 'absente' }
const chantier = async (id) => one(`select status::text status, quote_number, estimated_total::float total, paid_total::float paid, accepted_at, date_done, cancel_reason from interventions where id=$1`, [id])
const lastMove = async (piece) => { const r = await one(`select type::text t, qty_delta, reserved_delta, note from stock_movements where piece_id=$1 order by created_at desc, id desc limit 1`, [piece]); return `${r.t}|${r.qty_delta}|${r.reserved_delta}|${r.note}` }
const devis = async (client = 'Client') => (await one(`insert into interventions(client_name, vehicle_plate, description) values ($1, 'AB-123-CD', 'Révision') returning id`, [client])).id
const add = async (c, piece, n, extra = {}) => (await one(`select intervention_part_add($1, $2, $3, $4, $5, $6, $7) id`, [c, piece, n, extra.prix ?? null, extra.ref ?? '', extra.name ?? '', extra.supplier ?? null])).id

const A = '00000000-0000-0000-0000-00000000000a' // admin
const M = '00000000-0000-0000-0000-00000000000b' // magasinier
const V = '00000000-0000-0000-0000-00000000000d' // vendeur
const R = '00000000-0000-0000-0000-00000000000e' // responsable
const X = '00000000-0000-0000-0000-0000000000ff' // admin d'une AUTRE organisation

await db.exec(readFileSync(join(here, 'base.sql'), 'utf8'))
const org = (await one(`insert into organizations(name, slug) values ('FISSA', 'fissa') returning id`)).id
const org2 = (await one(`insert into organizations(name, slug) values ('AUTRE', 'autre') returning id`)).id
await db.query(`insert into profiles(id, name, role, perm_magasinier, perm_vendeur, org_id) values
  ($1,'Admin','admin',false,false,$5), ($2,'Mag','user',true,false,$5), ($3,'Vend','user',false,true,$5), ($4,'Resp','user',false,false,$5)`, [A, M, V, R, org])
await db.query(`insert into profiles(id, name, role, org_id) values ($1,'Autre','admin',$2)`, [X, org2])
const mga = (await one(`insert into suppliers(org_id, name) values ($1,'MGA') returning id`, [org])).id
const piece = async (ref, name, n, price) =>
  (await one(`insert into pieces(org_id, ref, name, qty, price, supplier) values ($1,$2,$3,$4,$5,'MGA') returning id`, [org, ref, name, n, price])).id
const P1 = await piece('MT0001', 'Alternateur', 5, 120)
const P2 = await piece('EL0002', 'Capteur ABS', 1, 45)
const P3 = await piece('CA0003', 'Rétroviseur', 0, 60)

// Un chantier de l'ancienne règle : sa pièce est déjà sortie du stock.
await as(A)
const old = (await one(`insert into interventions(client_name, status) values ('Ancien', 'in_progress') returning id`)).id
await db.query(`insert into intervention_parts(intervention_id, piece_id, ref, name, qty, prix_unitaire) values ($1, $2, 'MT0001', 'Alternateur', 2, 120)`, [old, P1])

for (const f of ['20261126900001_socle_retours.sql', '20261126900002_supplier_returns.sql', '20261127900001_retours_grants.sql',
  '20261202900001_customer_returns_enums.sql', '20261202900002_customer_returns.sql',
  '20261202900003_atelier_enums.sql', '20261202900004_atelier_devis.sql']) await migrate(f)
await db.query(`update profiles set perm_responsable = true where id = $1`, [R])

console.log('\n1. Migration')
eq((await one(`select column_default d from information_schema.columns where table_name='interventions' and column_name='status'`)).d.includes('devis'), true, 'un nouveau chantier est un devis par défaut')
eq((await q(`select policyname from pg_policies where tablename='intervention_parts'`)).map(r => r.policyname).join(','), 'iparts_read', 'lignes de chantier en lecture seule')
eq(await line((await one(`select id from intervention_parts where intervention_id=$1`, [old])).id), '2/0/2', 'ancien chantier : pièce déjà sortie reprise comme utilisée')
eq(await stock(P1), '5/0', 'aucun stock touché par la migration')

console.log('\n2. Devis en préparation : rien n’est bloqué')
await as(M)
const c1 = await devis('Dupont')
let c = await chantier(c1)
eq(`${c.status}|${c.quote_number}`, `devis|DEV-${Y}-00001`, 'devis numéroté à la création')
await fails(`insert into interventions(client_name, status) values ('X', 'done')`, [], /commence par un devis/, 'création directe d’un chantier terminé refusée')
const l1 = await add(c1, P1, 2)
const l2 = await add(c1, P2, 3)
const l3 = await add(c1, null, 2, { prix: 30, ref: 'CT123', name: 'Courroie accessoire', supplier: mga })
eq(await stock(P1), '5/0', 'pièce ajoutée au devis : stock intact')
eq(await line(l2), '3/0/0', 'quantité supérieure au stock acceptée sur un devis')
eq((await chantier(c1)).total, 435, 'total du devis = pièces')
await fails(`select intervention_part_add($1, $2, 1)`, [c1, P1], /deja sur ce chantier/, 'même pièce deux fois refusée')
await fails(`select intervention_part_add($1, null, 1, 10, '', '', null)`, [c1], /designation obligatoire/, 'pièce hors stock sans désignation refusée')
await fails(`select intervention_part_add($1, null, 1, 10, '', 'Joint', $2)`, [c1, P1], /fournisseur introuvable/, 'fournisseur inconnu refusé')
await db.query(`update interventions set labor = $2::jsonb where id = $1`, [c1, JSON.stringify([{ label: 'Pose', qty: 1.5, prix: 60 }])])
eq((await chantier(c1)).total, 525, 'total du devis = pièces + main d’œuvre')
await fails(`update interventions set labor = $2::jsonb where id = $1`, [c1, JSON.stringify([{ label: '', qty: 1, prix: 60 }])], /main d'oeuvre invalide/, 'main d’œuvre sans libellé refusée')
await fails(`update interventions set labor = $2::jsonb where id = $1`, [c1, JSON.stringify([{ label: 'Pose', qty: 1, prix: -5 }])], /main d'oeuvre invalide/, 'main d’œuvre à prix négatif refusée')
await db.query(`select intervention_part_set_price($1, 32)`, [l3])
eq((await chantier(c1)).total, 529, 'prix d’une ligne modifiable sur le devis')
await db.query(`select intervention_part_set_price($1, 30)`, [l3])
await fails(`select intervention_part_use($1, 1)`, [l1], /doit etre accepte/, 'pose refusée tant que le devis n’est pas accepté')
await fails(`select intervention_pay($1, 50, 'especes')`, [c1], /doit etre accepte/, 'encaissement refusé sur un devis non accepté')
await fails(`select intervention_close($1)`, [c1], /pas en cours/, 'un devis ne se termine pas')

console.log('\n3. Écritures directes')
await db.exec(`set role authenticated`)
await fails(`update interventions set status = 'todo' where id = $1`, [c1], /reserve aux actions/, 'acceptation par écriture directe refusée')
await fails(`insert into intervention_parts(intervention_id, qty) values ($1, 1)`, [c1], /row-level security/, 'ligne ajoutée par écriture directe refusée')
await db.query(`update intervention_parts set qty_used = 1 where id = $1`, [l1])
await db.query(`update interventions set paid_total = 999, quote_number = 'DEV-X' where id = $1`, [c1])
await db.query(`update interventions set client_phone = '0600000000' where id = $1`, [c1])
await db.exec(`reset role`)
c = await chantier(c1)
eq(`${c.paid}|${c.quote_number}|${await line(l1)}`, `0|DEV-${Y}-00001|2/0/0`, 'paiement, numéro et lignes inchangés par écriture directe')
eq((await one(`select client_phone p from interventions where id=$1`, [c1])).p, '0600000000', 'coordonnées du client modifiables directement')

console.log('\n4. Acceptation : réservation et acompte')
await fails(`select intervention_accept($1, 600, 'carte')`, [c1], /superieur au reste a payer/, 'acompte supérieur au devis refusé')
await fails(`select intervention_accept($1, 100, null)`, [c1], /mode de paiement obligatoire/, 'acompte sans mode de paiement refusé')
eq((await chantier(c1)).status, 'devis', 'acceptation refusée : le devis reste en préparation')
eq(await stock(P1), '5/0', 'acceptation refusée : aucune réservation')
const acc = (await one(`select intervention_accept($1, 100, 'carte') r`, [c1])).r
eq(`${acc.reserved}|${acc.missing}`, '3|4', 'réservé ce que le stock couvre, le reste est à commander')
c = await chantier(c1)
eq(`${c.status}|${c.paid}|${c.accepted_at !== null}`, 'todo|100|true', 'devis accepté : chantier à faire, acompte compté')
eq(await stock(P1), '3/2', 'pièce réservée : sortie du vendable, restée sur l’étagère')
eq(await stock(P2), '0/1', 'stock insuffisant : tout le disponible est réservé')
eq(`${await line(l1)} ${await line(l2)} ${await line(l3)}`, '2/2/0 3/1/0 2/0/0', 'état des lignes après acceptation')
eq(await lastMove(P1), `reservation-atelier|-2|2|DEV-${Y}-00001`, 'mouvement de réservation tracé avec le n° du devis')
const dep = await one(`select kind, amount::float a, payment::text p, label, note from cash_entries where intervention_id=$1`, [c1])
eq(`${dep.kind}|${dep.a}|${dep.p}|${dep.label}|${dep.note}`, `acompte|100|carte|DEV-${Y}-00001|Dupont`, 'acompte inscrit en caisse')
await fails(`select intervention_accept($1)`, [c1], /deja accepte/, 'un devis ne s’accepte qu’une fois')
await as(V)
await fails(`select checkout_sale($1::jsonb, 'especes', 0, '')`, [JSON.stringify([{ piece_id: P2, qty: 1, prix: 45 }])], /stock insuffisant/, 'pièce réservée : vente au comptoir refusée')
await as(M)

console.log('\n5. À commander, réception, réservation')
await db.query(`select intervention_part_order($1, true)`, [l2])
eq((await one(`select ordered_at is not null o, ordered_by from intervention_parts where id=$1`, [l2])).o, true, 'ligne cochée « commandée »')
await db.query(`update pieces set qty = qty + 2 where id = $1`, [P2])
eq((await one(`select intervention_reserve($1) n`, [c1])).n, 2, 'après réception : le manquant est réservé')
eq(`${await stock(P2)} ${await line(l2)}`, '0/3 3/3/0', 'pièce reçue réservée au chantier')
eq((await one(`select ordered_at is null o from intervention_parts where id=$1`, [l2])).o, true, 'ligne couverte : la coche « commandée » tombe')
await fails(`select intervention_part_receive($1, 1)`, [l1], /piece du stock/, 'réception directe réservée aux pièces hors stock')
await fails(`select intervention_part_receive($1, 3)`, [l3], /quantite recue invalide/, 'réception au-delà du manquant refusée')
await db.query(`select intervention_part_receive($1, 2)`, [l3])
eq(await line(l3), '2/2/0', 'pièce hors stock reçue : tenue pour le chantier')

console.log('\n6. Pose')
await db.query(`select intervention_part_use($1, 1)`, [l1])
eq(`${await line(l1)} ${await stock(P1)}`, '2/1/1 3/1', 'pièce posée : elle quitte l’étagère')
eq(await lastMove(P1), `sortie-chantier|0|-1|DEV-${Y}-00001`, 'mouvement de sortie chantier tracé')
await fails(`select intervention_part_use($1, 2)`, [l1], /non reservee/, 'pose au-delà du réservé refusée')
await db.query(`select intervention_part_use($1, -1)`, [l1])
eq(`${await line(l1)} ${await stock(P1)}`, '2/2/0 3/2', 'pose annulée : la pièce revient en réservation')
eq(await lastMove(P1), `retour-chantier|0|1|DEV-${Y}-00001`, 'annulation de pose tracée')
await fails(`select intervention_part_use($1, -1)`, [l1], /utilisee insuffisante/, 'annulation de pose sans pose refusée')
await db.query(`select intervention_part_use($1, 1)`, [l1])

console.log('\n7. Quantités')
await db.query(`select intervention_part_set_qty($1, 3)`, [l1])
eq(`${await line(l1)} ${await stock(P1)}`, '3/2/1 2/2', 'quantité augmentée : le supplément est réservé')
eq((await chantier(c1)).total, 645, 'total recalculé')
await db.query(`select intervention_part_set_qty($1, 1)`, [l1])
eq(`${await line(l1)} ${await stock(P1)}`, '1/0/1 4/0', 'quantité réduite : la réservation en trop est levée')
await fails(`select intervention_part_set_qty($1, 0)`, [l1], /quantite invalide/, 'quantité nulle refusée')
await db.query(`select intervention_part_set_qty($1, 2)`, [l1])
eq(`${await line(l1)} ${await stock(P1)}`, '2/1/1 3/1', 'quantité remontée : nouvelle réservation')
await fails(`select intervention_part_remove($1)`, [l1], /deja utilisee/, 'ligne posée : retrait refusé')
const l4 = await add(c1, P3, 1)
eq(`${await line(l4)} ${await stock(P3)}`, '1/0/0 0/0', 'pièce en rupture ajoutée à un chantier accepté : à commander')
await fails(`select intervention_close($1)`, [c1], /a commander ou a recevoir/, 'clôture refusée tant qu’il reste à commander')
await db.query(`select intervention_part_remove($1)`, [l4])
eq((await chantier(c1)).total, 525, 'ligne retirée : total recalculé')

console.log('\n8. Paiements')
await fails(`select intervention_pay($1, 500, 'especes')`, [c1], /superieur au reste a payer/, 'encaissement au-delà du reste refusé')
await fails(`select intervention_pay($1, -50, 'carte')`, [c1], /reserve a un responsable/, 'magasinier : remboursement refusé')
await as(R)
eq(Number((await one(`select intervention_pay($1, -50, 'carte', 'Geste') p`, [c1])).p), 50, 'responsable : acompte en partie remboursé')
await fails(`select intervention_pay($1, -80, 'carte')`, [c1], /superieur a ce qui a ete encaisse/, 'remboursement au-delà de l’encaissé refusé')
await as(M)
eq(Number((await one(`select sum(amount) s from cash_entries where intervention_id=$1`, [c1])).s), 50, 'caisse du chantier = acompte moins remboursement')

console.log('\n9. Fin du chantier')
await db.exec(`set role authenticated`)
await db.query(`update interventions set status = 'in_progress' where id = $1`, [c1])
await fails(`update interventions set status = 'done' where id = $1`, [c1], /reserve aux actions/, 'clôture directe refusée tant que des pièces sont réservées')
await db.exec(`reset role`)
eq((await chantier(c1)).status, 'in_progress', 'passage « en cours » par écriture directe accepté')
await fails(`select intervention_close($1, 'jeter')`, [c1], /choix invalide/, 'clôture : choix inconnu refusé')
await db.query(`select intervention_close($1, 'use')`, [c1])
c = await chantier(c1)
eq(`${c.status}|${c.date_done !== null}`, 'done|true', 'chantier terminé')
eq(`${await line(l1)} ${await line(l2)} ${await line(l3)}`, '2/0/2 3/0/3 2/0/2', 'clôture : les pièces réservées sont posées')
eq(`${await stock(P1)} ${await stock(P2)}`, '3/0 0/0', 'plus rien de réservé après la clôture')
await fails(`select intervention_part_add($1, $2, 1)`, [c1, P3], /termine ou annule/, 'chantier terminé : pièces figées')
eq(Number((await one(`select intervention_pay($1, 475, 'especes') p`, [c1])).p), 525, 'solde encaissé')
eq((await one(`select kind from cash_entries where intervention_id=$1 order by created_at desc, id desc limit 1`, [c1])).kind, 'reglement', 'après la clôture, l’encaissement est un règlement')
await fails(`select intervention_pay($1, 1, 'especes')`, [c1], /superieur au reste a payer/, 'chantier soldé : plus d’encaissement')

console.log('\n10. Facture')
const inv = (await one(`select create_invoice_for_intervention($1) r`, [c1])).r
eq(`${Number(inv.total_ttc)}|${inv.existing}`, '525|false', 'facture = total du chantier, main d’œuvre comprise')
eq((await q(`select kind from invoice_lines where invoice_id=$1 order by kind`, [inv.id])).map(r => r.kind).join(','), 'main-oeuvre,piece,piece,piece', 'lignes de facture : pièces et main d’œuvre')
eq((await one(`select create_invoice_for_intervention($1) r`, [c1])).r.existing, true, 'seconde demande : même facture')
await fails(`update interventions set labor = '[]'::jsonb where id = $1`, [c1], /ne se modifie plus/, 'chantier facturé : main d’œuvre figée')
await as(A)
await fails(`delete from interventions where id = $1`, [c1], /un paiement est enregistre/, 'chantier payé : suppression refusée')
await db.query(`update interventions set status = 'in_progress' where id = $1`, [c1])
eq((await chantier(c1)).date_done, null, 'chantier rouvert : date de fin effacée')
await db.exec(`set role authenticated`)
await db.query(`update interventions set status = 'done', date_done = now() where id = $1`, [c1])
await db.exec(`reset role`)
eq((await chantier(c1)).status, 'done', 'tout est posé : la clôture directe passe (ancienne application)')

console.log('\n11. Refus, annulation, réouverture')
await as(M)
const c2 = await devis('Martin')
eq((await chantier(c2)).quote_number, `DEV-${Y}-00002`, 'numérotation continue')
await fails(`select intervention_accept($1)`, [c2], /devis vide/, 'devis vide : acceptation refusée')
const m1 = await add(c2, P1, 2)
const acc2 = (await one(`select intervention_accept($1) r`, [c2])).r
eq(`${acc2.reserved}|${acc2.missing}|${await stock(P1)}`, '2|0|1/2', 'acceptation sans acompte')
eq((await one(`select count(*)::int n from cash_entries where intervention_id=$1`, [c2])).n, 0, 'sans acompte : rien en caisse')
await fails(`select intervention_cancel($1, ' ')`, [c2], /motif obligatoire/, 'annulation sans motif refusée')
await db.query(`select intervention_part_use($1, 1)`, [m1])
await fails(`select intervention_cancel($1, 'Refus')`, [c2], /deja ete utilisees/, 'annulation refusée si une pièce est posée')
await db.query(`select intervention_part_use($1, -1)`, [m1])
await db.query(`select intervention_cancel($1, 'Refus du client')`, [c2])
c = await chantier(c2)
eq(`${c.status}|${c.cancel_reason}|${await stock(P1)}|${await line(m1)}`, 'annule|Refus du client|3/0|2/0/0', 'chantier annulé : tout est libéré')
eq(await lastMove(P1), `reservation-atelier-annulee|2|-2|DEV-${Y}-00002`, 'levée de réservation tracée')
await fails(`select intervention_pay($1, 10, 'especes')`, [c2], /aucun encaissement/, 'chantier annulé : encaissement refusé')
await fails(`select intervention_cancel($1, 'Encore')`, [c2], /deja annule/, 'annulation en double refusée')
await db.query(`select intervention_reopen($1)`, [c2])
c = await chantier(c2)
eq(`${c.status}|${c.cancel_reason}|${c.accepted_at}`, 'devis||null', 'chantier rouvert : de nouveau un devis')
await fails(`select intervention_reopen($1)`, [c2], /seul un chantier annule/, 'réouverture d’un devis refusée')
await db.query(`select intervention_accept($1)`, [c2])
await db.query(`select intervention_part_use($1, 1)`, [m1])
await db.query(`select intervention_close($1, 'release')`, [c2])
eq(`${(await chantier(c2)).status}|${await line(m1)}|${await stock(P1)}|${(await chantier(c2)).total}`, 'done|1/0/1|2/0|120', 'clôture « remettre en vente » : la pièce non posée redevient vendable')

console.log('\n12. Suppression et anciennes fonctions')
const c3 = await devis('Brouillon')
await add(c3, P1, 1)
await as(A)
await db.exec(`set role authenticated`)
await db.query(`delete from interventions where id = $1`, [c3])
await db.exec(`reset role`)
eq((await one(`select count(*)::int n from intervention_parts where intervention_id=$1`, [c3])).n, 0, 'devis en préparation supprimé avec ses lignes')
await as(M)
const c4 = (await one(`insert into interventions(client_name, status) values ('Ancienne appli', 'todo') returning id, accepted_at`)).id
eq((await chantier(c4)).accepted_at !== null, true, 'chantier créé « à faire » par l’ancienne application : tenu pour accepté')
const o1 = (await one(`select add_intervention_part($1, $2, 1) id`, [c4, P1])).id
eq(`${await line(o1)} ${await stock(P1)}`, '1/1/0 1/1', 'ancien ajout de pièce : réserve au lieu de décompter')
await db.query(`select adjust_intervention_part($1, 1)`, [o1])
eq(`${await line(o1)} ${await stock(P1)}`, '2/2/0 0/2', 'ancien ajustement : réserve le supplément')
await as(A)
await fails(`delete from interventions where id = $1`, [c4], /reservees ou utilisees/, 'chantier avec réservations : suppression refusée')
await as(M)
await db.query(`select adjust_intervention_part($1, -5)`, [o1])
eq(`${await line(o1)} ${await stock(P1)}`, 'absente 2/0', 'ancien ajustement à zéro : ligne retirée, pièce libérée')
const o2 = (await one(`select add_intervention_part($1, $2, 1) id`, [c4, P1])).id
await db.query(`select remove_intervention_part($1)`, [o2])
eq(`${await line(o2)} ${await stock(P1)}`, 'absente 2/0', 'ancien retrait : pièce libérée')
const led = await one(`select coalesce(sum(qty_delta),0)::int v, coalesce(sum(reserved_delta),0)::int r from stock_movements where piece_id=$1`, [P1])
eq(`${led.v}|${led.r}`, '-3|0', 'journal des mouvements : vendable 5 → 2, plus rien de réservé')
eq((await one(`select count(*)::int n from pieces where reserved <> 0`)).n, 0, 'aucune réservation orpheline')

console.log('\n13. Droits')
await as(V)
await fails(`select intervention_part_add($1, $2, 1)`, [c4, P1], /not authorized/, 'vendeur : pas d’écriture sur un chantier')
await fails(`select intervention_accept($1)`, [c4], /not authorized/, 'vendeur : pas d’acceptation')
await as(X)
await fails(`select intervention_cancel($1, 'x')`, [c4], /not authorized/, 'autre organisation : chantier inaccessible')
await db.exec(`set role authenticated`)
eq((await one(`select count(*)::int n from interventions`)).n, 0, 'autre organisation : aucun chantier visible')
eq((await one(`select count(*)::int n from intervention_parts`)).n, 0, 'autre organisation : aucune ligne visible')
await as(M)
ok((await one(`select count(*)::int n from intervention_parts`)).n > 0, 'lecture des lignes de son organisation')
await fails(`select intervention_part_reserve($1, 'x')`, [l1], /permission denied/, 'fonction interne de réservation non appelable')
await fails(`select intervention_lock($1)`, [c4], /permission denied/, 'fonction interne de verrou non appelable')
await db.exec(`set role anon`); await as(null)
await fails(`select intervention_accept($1)`, [c4], /permission denied/, 'anonyme : RPC non appelable')
eq((await one(`select count(*)::int n from interventions`)).n, 0, 'anonyme : aucun chantier lisible')
await db.exec(`reset role`)

console.log(`\n${pass} vérifications réussies, ${fail} en échec`)
process.exit(fail ? 1 : 0)
