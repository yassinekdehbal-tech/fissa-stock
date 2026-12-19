// Test de la migration « coût figé à la vente et marges » sur un Postgres en mémoire.
// Usage : npm install --no-save @electric-sql/pglite && node supabase/tests/marges.test.mjs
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
const num = (v) => (v === null || v === undefined ? null : Number(v))
// Ligne de coût : quantité | prix payé | coût | origine
const fmt = (r) => (r ? `${r.qty}|${num(r.unit_price)}|${num(r.unit_cost)}|${r.cost_source}` : 'absente')
const costOfItem = async (item) => fmt(await one(`select * from sale_costs where sale_item_id=$1`, [item]))
const costsOfPart = async (part) => (await q(`select * from sale_costs where intervention_part_id=$1 order by created_at, qty desc`, [part])).map(fmt).join(' ; ')
const sell = async (piece, qty, prix, discount = 0) => {
  const sale = (await one(`select checkout_sale($1::jsonb, 'especes', $2, null) id`, [JSON.stringify([{ piece_id: piece, qty, prix }]), discount])).id
  return { sale, item: (await one(`select id from sale_items where sale_id=$1`, [sale])).id }
}

const A = '00000000-0000-0000-0000-00000000000a' // admin
const M = '00000000-0000-0000-0000-00000000000b' // magasinier
const V = '00000000-0000-0000-0000-00000000000d' // vendeur
const R = '00000000-0000-0000-0000-00000000000e' // responsable
const X = '00000000-0000-0000-0000-0000000000ff' // admin d'une AUTRE organisation

await db.exec(readFileSync(join(here, 'base.sql'), 'utf8'))
await db.exec(`alter table public.pieces add column condition text not null default 'occasion'`)
const org = (await one(`insert into organizations(name, slug) values ('FISSA', 'fissa') returning id`)).id
const org2 = (await one(`insert into organizations(name, slug) values ('AUTRE', 'autre') returning id`)).id
await db.query(`insert into profiles(id, name, role, perm_magasinier, perm_vendeur, org_id) values
  ($1,'Admin','admin',false,false,$5), ($2,'Mag','user',true,false,$5), ($3,'Vend','user',false,true,$5), ($4,'Resp','user',false,false,$5)`, [A, M, V, R, org])
await db.query(`insert into profiles(id, name, role, org_id) values ($1,'Autre','admin',$2)`, [X, org2])
const mga = (await one(`insert into suppliers(org_id, name) values ($1,'MGA') returning id`, [org])).id
const piece = async (ref, name, n, price, condition = 'neuve') =>
  (await one(`insert into pieces(org_id, ref, name, cat, qty, price, supplier, condition) values ($1,$2,$3,'Moteur',$4,$5,'MGA',$6) returning id`, [org, ref, name, n, price, condition])).id
const P1 = await piece('MT0001', 'Filtre à huile', 20, 12)
const P2 = await piece('MT0002', 'Filtre à air', 20, 15)
const P3 = await piece('CA0003', 'Rétroviseur', 5, 60, 'occasion')
const P4 = await piece('MT0004', 'Plaquettes', 10, 50)

for (const f of ['20261126900001_socle_retours.sql', '20261126900002_supplier_returns.sql', '20261127900001_retours_grants.sql',
  '20261202900001_customer_returns_enums.sql', '20261202900002_customer_returns.sql',
  '20261202900003_atelier_enums.sql', '20261202900004_atelier_devis.sql']) await migrate(f)
await as(A)
await db.query(`update profiles set perm_responsable = true where id = $1`, [R])

// ---- Données d'avant la migration ----------------------------------------
await as(M)
await db.query(`select receive_stock($1, 5, 5.00, 'BL-1', $2)`, [P1, mga]) // P1 : acheté 5,00 € HT
await db.query(`select receive_stock($1, 5, null, 'BL-1', $2)`, [P2, mga]) // P2 : prix d'achat inconnu
await as(V)
const old1 = await sell(P1, 2, 12, 10) // remise 10 %
const old2 = await sell(P2, 1, 15)
const old3 = await sell(P3, 1, 60)     // occasion, aucun coût
await as(A)
const oldDevis = (await one(`insert into interventions(client_name) values ('Ancien') returning id`)).id
const oldPart = (await one(`select intervention_part_add($1, $2, 2, null, '', '', null) id`, [oldDevis, P1])).id
await db.query(`select intervention_accept($1, 0, null)`, [oldDevis])
await db.query(`select intervention_part_use($1, 2)`, [oldPart])
const oldMkt = (await one(`insert into stock_movements(piece_id, ref, name, type, qty_delta, prix, channel, org_id) values ($1,'CA0003','Rétroviseur','vente-marketplace',-1,55,'ebay',$2) returning id`, [P3, org])).id

await migrate('20261219900001_cout_fige_marges.sql')

console.log('\n1. Reprise des ventes passées')
eq(await costOfItem(old1.item), '2|10.8|5|reconstitue', 'vente passée : dernier prix d’achat connu, marqué reconstitué, remise déduite')
eq(await costOfItem(old2.item), '1|15|null|inconnu', 'vente passée sans prix d’achat : coût inconnu')
eq(await costOfItem(old3.item), '1|60|null|inconnu', 'occasion sans coût : inconnu, pas zéro')
eq(await costsOfPart(oldPart), '2|12|5|reconstitue', 'pose passée à l’atelier reprise')
eq(fmt(await one(`select * from sale_costs where movement_id=$1`, [oldMkt])), '1|55|null|inconnu', 'vente en ligne passée reprise')
eq((await one(`select count(*) n from sale_costs`)).n, 5, 'une ligne de coût par sortie passée, pas plus')

console.log('\n2. Vente en caisse : le coût est figé')
await as(V)
const s1 = await sell(P1, 3, 12)
eq(await costOfItem(s1.item), '3|12|5|reception', 'coût de la dernière réception noté à la vente')
await as(M)
await db.query(`select receive_stock($1, 10, 6.50, 'BL-2', $2)`, [P1, mga]) // le prix d'achat monte
await as(V)
const s2 = await sell(P1, 1, 12)
eq(await costOfItem(s2.item), '1|12|6.5|reception', 'vente suivante au nouveau prix d’achat')
eq(await costOfItem(s1.item), '3|12|5|reception', 'la vente d’avant garde son coût : la marge ne bouge plus')
const s3 = await sell(P2, 2, 15, 20)
eq(await costOfItem(s3.item), '2|12|null|inconnu', 'prix d’achat inconnu : ligne notée inconnu, remise 20 % déduite')

console.log('\n3. Prix d’achat saisi après la vente (rattrapage)')
await as(M)
await db.exec(`set role authenticated`)
await db.query(`update stock_receipts set unit_cost = 7 where piece_id = $1`, [P2])
await db.exec(`reset role`)
eq(await costOfItem(s3.item), '2|12|7|reconstitue', 'ligne sans coût complétée et marquée reconstitué')
eq(await costOfItem(old2.item), '1|15|7|reconstitue', 'vente passée complétée aussi')
eq(await costOfItem(s1.item), '3|12|5|reception', 'une ligne déjà figée n’est pas touchée')
await as(V)
const s4 = await sell(P2, 1, 15)
eq(await costOfItem(s4.item), '1|15|7|reception', 'vente suivante : coût connu dès la vente')

console.log('\n4. Atelier : pose, pose annulée, pièce commandée')
await as(A)
const devis = (await one(`insert into interventions(client_name, labor) values ('Client', '[{"label":"Pose","qty":1,"prix":60}]'::jsonb) returning id`)).id
const part = (await one(`select intervention_part_add($1, $2, 2, null, '', '', null) id`, [devis, P4])).id
const hors = (await one(`select intervention_part_add($1, null, 1, 90, 'REF-X', 'Turbo', $2) id`, [devis, mga])).id
const hors2 = (await one(`select intervention_part_add($1, null, 1, 40, 'REF-Y', 'Durite', $2) id`, [devis, mga])).id
await db.query(`select intervention_accept($1, 0, null)`, [devis])
eq(await costsOfPart(part), '', 'réserver une pièce ne note aucun coût')
await db.query(`select intervention_part_use($1, 2)`, [part])
eq(await costsOfPart(part), '2|50|null|inconnu', 'pose : ligne de coût au prix du devis, coût inconnu faute de réception')
await db.query(`select intervention_part_use($1, -1)`, [part])
eq(await costsOfPart(part), '2|50|null|inconnu ; -1|50|null|inconnu', 'pose annulée : ligne négative')
await as(M)
await db.query(`insert into stock_receipts(org_id, piece_id, ref, name, qty, unit_cost) values ($1, $2, 'MT0004', 'Plaquettes', 10, 22)`, [org, P4])
eq(await costsOfPart(part), '2|50|22|reconstitue ; -1|50|22|reconstitue', 'prix saisi ensuite : pose et annulation complétées ensemble')
await as(A)
await db.query(`select intervention_part_receive($1, 1, 48.5)`, [hors])
const rec = await one(`select qty, unit_cost, doc_ref, supplier_name, piece_id from stock_receipts where intervention_part_id=$1`, [hors])
eq(`${rec.qty}|${num(rec.unit_cost)}|${rec.supplier_name}|${rec.piece_id}`, '1|48.5|MGA|null', 'pièce commandée reçue : réception rattachée à la ligne, avec son prix')
ok(/^DEV-/.test(rec.doc_ref), 'réception rattachée au devis', rec.doc_ref)
await db.query(`select intervention_part_use($1, 1)`, [hors])
eq(await costsOfPart(hors), '1|90|48.5|reception', 'pose d’une pièce commandée : coût de sa réception')
await db.query(`select intervention_part_receive($1, 1)`, [hors2])
eq(num((await one(`select unit_cost from stock_receipts where intervention_part_id=$1`, [hors2])).unit_cost), null, 'ancien appel sans prix : réception tracée, prix à compléter')
await db.query(`select intervention_part_use($1, 1)`, [hors2])
eq(await costsOfPart(hors2), '1|40|null|inconnu', 'pose sans prix d’achat : inconnu')
await fails(`select intervention_part_receive($1, 1, -3)`, [hors2], /prix d'achat invalide|quantite recue invalide/, 'prix d’achat négatif refusé')

console.log('\n5. Vente en ligne')
await db.query(`insert into stock_movements(piece_id, ref, name, type, qty_delta, prix, channel, org_id) values ($1,'MT0001','Filtre à huile','vente-marketplace',-1,14,'ebay',$2)`, [P1, org])
eq(fmt(await one(`select * from sale_costs where kind='marketplace' and piece_id=$1`, [P1])), '1|14|6.5|reception', 'vente en ligne : coût figé')
const before = (await one(`select count(*) n from sale_costs`)).n
await db.query(`insert into stock_movements(piece_id, ref, name, type, qty_delta, org_id) values ($1,'MT0001','Filtre à huile','ajout',3,$2)`, [P1, org])
eq((await one(`select count(*) n from sale_costs`)).n, before, 'un ajout de stock ne note aucun coût')

console.log('\n6. Qui voit les coûts et les marges')
const seen = async (uid) => { await as(uid); await db.exec(`set role authenticated`); const n = (await one(`select count(*) n from sale_costs`)).n; await db.exec(`reset role`); return Number(n) }
ok(await seen(A) > 0, 'administrateur : lit les coûts')
ok(await seen(R) > 0, 'responsable : lit les coûts')
eq(await seen(V), 0, 'vendeur : ne lit aucun coût')
eq(await seen(M), 0, 'magasinier : ne lit aucune marge')
eq(await seen(X), 0, 'autre organisation : rien')
await as(V); await db.exec(`set role authenticated`)
await fails(`select * from margin_lines()`, [], /not authorized/, 'vendeur : lignes de marge refusées')
await fails(`insert into sale_costs(org_id, kind, sale_item_id, qty) values ($1, 'comptoir', $2, 1)`, [org, s1.item], /permission denied|row-level security/, 'écriture directe d’un coût refusée')
await fails(`select sale_cost_add($1, 'comptoir', $2, null, null, null, $3, '', '', 1, 1, now())`, [org, s1.item, P1], /permission denied/, 'fonction interne non exposée')
await db.query(`update sale_items set prix_unitaire = 0.01 where id = $1`, [s1.item])
await db.query(`delete from sale_items where id = $1`, [s1.item])
await db.exec(`reset role`)
eq(num((await one(`select prix_unitaire p from sale_items where id=$1`, [s1.item]))?.p), 12, 'une ligne de vente passée ne se modifie ni ne se supprime plus à la main')
await as(X); await db.exec(`set role authenticated`)
eq((await q(`select * from margin_lines()`)).length, 0, 'autre organisation : aucune ligne de marge')
await db.exec(`reset role`)

console.log('\n7. Lignes de marge et retours client')
await as(V)
const sale = (await one(`select checkout_sale($1::jsonb, 'especes', 10, 'Client X') id`, [JSON.stringify([
  { piece_id: P1, qty: 3, prix: 12 }, { piece_id: P2, qty: 2, prix: 15 }])])).id
const items = Object.fromEntries((await q(`select id, ref from sale_items where sale_id=$1`, [sale])).map(r => [r.ref, r.id]))
const CREATE = `select customer_return_create($1, $2, $3::jsonb, $4, $5, $6, $7) r`
const ret = async (lines) => (await one(CREATE, [sale, 'commercial', JSON.stringify(lines), null, null, '', ''])).r
const r1 = await ret([{ sale_item_id: items.MT0001, qty: 1, reason: 'erreur-client', outcome: 'restock' },
  { sale_item_id: items.MT0002, qty: 1, reason: 'defectueuse', outcome: 'rebut' }])
await as(R); await db.exec(`set role authenticated`)
let lines = await q(`select * from margin_lines()`)
await db.exec(`reset role`)
const ml = (item) => { const l = lines.find((x) => x.id && x.sale_id === sale && x.ref === item); return l ? `${l.qty}|${num(l.unit_price)}|${num(l.unit_cost)}|${num(l.refund)}|${l.qty_back}|${l.doc}|${l.cat}|${l.condition}` : 'absente' }
eq(ml('MT0001'), `3|10.8|6.5|10.8|1|${(await one(`select number from sales where id=$1`, [sale])).number}|Moteur|neuve`, 'ligne de marge : remboursement et pièce revenue en stock')
eq(ml('MT0002').split('|').slice(0, 5).join('|'), '2|13.5|7|13.5|0', 'pièce mise au rebut : remboursée, coût perdu')
eq(num(r1.refund), 24.3, 'le remboursement du retour est bien réparti sur ses deux lignes')
ok(lines.some((l) => l.kind === 'chantier' && l.intervention_id === devis && /^DEV-/.test(l.doc)), 'les poses de l’atelier figurent avec le n° du devis')
ok(lines.some((l) => l.kind === 'marketplace' && l.doc === 'ebay'), 'les ventes en ligne figurent avec leur canal')
await as(A)
await db.query(`select customer_return_cancel($1, 'erreur de saisie')`, [r1.id])
await db.exec(`set role authenticated`)
lines = await q(`select * from margin_lines()`)
const june = await q(`select * from margin_lines('2020-01-01', '2020-02-01')`)
await db.exec(`reset role`)
eq(ml('MT0001').split('|').slice(3, 5).join('|'), '0|0', 'retour annulé : la marge de la vente revient')
eq(june.length, 0, 'filtre par période')

console.log(`\n${pass} réussis, ${fail} échoués`)
process.exit(fail ? 1 : 0)
