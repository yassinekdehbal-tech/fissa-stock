// Test de la migration « véhicules démontés » sur un Postgres en mémoire.
// Usage : npm install --no-save @electric-sql/pglite && node supabase/tests/vehicules.test.mjs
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
/** Exécute une requête comme un compte connecté (les règles d'accès s'appliquent). */
async function user(uid, sql, params) {
  await as(uid)
  await db.exec(`set role authenticated`)
  try { return (await db.query(sql, params)).rows } finally { await db.exec(`reset role`) }
}
async function refused(uid, sql, params, pattern, label) {
  try { const rows = await user(uid, sql, params); ok(false, label, 'aucune erreur levée, ' + rows.length + ' ligne(s)') }
  catch (e) { ok(pattern.test(e.message), label, e.message.slice(0, 160)) }
}
async function migrate(file) {
  await db.exec('begin;\n' + readFileSync(join(migDir, file), 'utf8') + '\ncommit;')
  console.log('migration appliquée : ' + file)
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
const piece = async (o, ref, name, condition = 'occasion') =>
  (await one(`insert into pieces(org_id, ref, name, cat, qty, price, condition) values ($1,$2,$3,'Moteur',1,100,$4) returning id`, [o, ref, name, condition])).id
const P1 = await piece(org, 'MT0001', 'Moteur Trafic')
const P2 = await piece(org, 'CA0002', 'Porte Trafic')
const P3 = await piece(org, 'TA0003', 'Amortisseur Kangoo')
const NEW = await piece(org, 'MT0004', 'Filtre neuf', 'neuve')
const OTHER = await piece(org2, 'MT0005', 'Moteur autre organisation')

for (const f of ['20261126900001_socle_retours.sql', '20261126900002_supplier_returns.sql', '20261127900001_retours_grants.sql',
  '20261202900001_customer_returns_enums.sql', '20261202900002_customer_returns.sql',
  '20261202900003_atelier_enums.sql', '20261202900004_atelier_devis.sql', '20261219900001_cout_fige_marges.sql']) await migrate(f)
await as(A)
await db.query(`update profiles set perm_responsable = true where id = $1`, [R])
await migrate('20261220900001_vehicules_demontes.sql')

console.log('\n1. Fiche véhicule')
const [trafic] = await user(A, `insert into donor_vehicles(label, plate, seller, purchase_price, fees) values ('Renault Trafic II', 'AB-123-CD', 'FISSA AUTO', 1000, 50) returning *`)
eq(trafic.org_id, org, 'le véhicule prend l’organisation du compte')
eq(trafic.created_by, A, 'auteur noté')
const [kangoo] = await user(R, `insert into donor_vehicles(label, purchase_price) values ('Kangoo 2', 600) returning *`)
ok(!!kangoo?.id, 'le responsable crée un véhicule')
await refused(A, `insert into donor_vehicles(label, plate) values ('Doublon', 'ab-123-cd')`, [], /donor_vehicles_org_plate_key/, 'même immatriculation refusée, sans tenir compte de la casse')
await refused(A, `insert into donor_vehicles(label, purchase_price) values ('Négatif', -1)`, [], /check/, 'prix d’achat négatif refusé')
await refused(A, `insert into donor_vehicles(label) values ('  ')`, [], /donor_vehicles_label_check/, 'nom vide refusé')
const [upd] = await user(A, `update donor_vehicles set carcass_resale = 150, org_id = $2, created_by = $3 where id = $1 returning *`, [trafic.id, org2, V])
eq(`${Number(upd.carcass_resale)}|${upd.org_id}|${upd.created_by}`, `150|${org}|${A}`, 'modification : la revente de la carcasse passe, organisation et auteur ne bougent pas')
ok(new Date(upd.updated_at) >= new Date(trafic.updated_at), 'date de modification tenue à jour')

console.log('\n2. Qui voit les véhicules')
const count = async (uid, table = 'donor_vehicles') => Number((await user(uid, `select count(*) n from ${table}`))[0].n)
eq(await count(A), 2, 'administrateur : voit les véhicules')
eq(await count(R), 2, 'responsable : voit les véhicules')
eq(await count(M), 0, 'magasinier : ne voit rien')
eq(await count(V), 0, 'vendeur : ne voit rien')
eq(await count(X), 0, 'autre organisation : ne voit rien')
await refused(M, `insert into donor_vehicles(label) values ('Interdit')`, [], /row-level security/, 'magasinier : création refusée')
await refused(V, `insert into donor_vehicles(label) values ('Interdit')`, [], /row-level security/, 'vendeur : création refusée')
eq((await user(M, `update donor_vehicles set purchase_price = 1 returning id`)).length, 0, 'magasinier : aucune modification')
eq((await user(X, `delete from donor_vehicles returning id`)).length, 0, 'autre organisation : aucune suppression')
await db.exec(`set role anon`)
let anonErr = ''
try { await db.query(`select count(*) from donor_vehicles`) } catch (e) { anonErr = e.message }
await db.exec(`reset role`)
ok(/permission denied/.test(anonErr), 'visiteur non connecté : table fermée', anonErr)

console.log('\n3. Rattachement des pièces')
const link = (uid, vehicle, ids) => user(uid, `insert into donor_vehicle_pieces(vehicle_id, piece_id) select $1, unnest($2::uuid[]) returning *`, [vehicle, ids])
const linked = await link(A, trafic.id, [P1, P2])
eq(linked.length, 2, 'deux pièces rattachées d’un coup')
eq(linked[0].org_id, org, 'le lien prend l’organisation du véhicule')
await refused(A, `insert into donor_vehicle_pieces(vehicle_id, piece_id) values ($1, $2)`, [kangoo.id, P1], /donor_vehicle_pieces_pkey/, 'une pièce ne se rattache qu’à un seul véhicule')
await refused(A, `insert into donor_vehicle_pieces(vehicle_id, piece_id) values ($1, $2)`, [trafic.id, NEW], /piece neuve/, 'pièce neuve refusée')
await refused(A, `insert into donor_vehicle_pieces(vehicle_id, piece_id) values ($1, $2)`, [trafic.id, OTHER], /organisations differentes/, 'pièce d’une autre organisation refusée')
await refused(X, `insert into donor_vehicle_pieces(vehicle_id, piece_id) values ($1, $2)`, [trafic.id, OTHER], /row-level security|organisations differentes/, 'autre organisation : rattachement à notre véhicule refusé')
await refused(M, `insert into donor_vehicle_pieces(vehicle_id, piece_id) values ($1, $2)`, [trafic.id, P3], /row-level security/, 'magasinier : rattachement refusé')
eq(await count(M, 'donor_vehicle_pieces'), 0, 'magasinier : ne voit pas les rattachements')
eq(await count(R, 'donor_vehicle_pieces'), 2, 'responsable : voit les rattachements')
const [moved] = await user(R, `update donor_vehicle_pieces set vehicle_id = $1 where piece_id = $2 returning vehicle_id`, [kangoo.id, P2])
eq(moved.vehicle_id, kangoo.id, 'une pièce change de véhicule')
await refused(R, `update donor_vehicle_pieces set piece_id = $1 where piece_id = $2`, [NEW, P2], /piece neuve/, 'le contrôle joue aussi à la modification')
eq((await user(A, `delete from donor_vehicle_pieces where piece_id = $1 returning piece_id`, [P2])).length, 1, 'pièce détachée')

console.log('\n4. Suppressions')
await link(A, kangoo.id, [P3])
await as(A)
await db.query(`delete from pieces where id = $1`, [P3])
eq(await count(A, 'donor_vehicle_pieces'), 1, 'pièce supprimée : son rattachement part avec elle')
eq((await user(A, `delete from donor_vehicles where id = $1 returning id`, [trafic.id])).length, 1, 'véhicule supprimé')
eq(await count(A, 'donor_vehicle_pieces'), 0, 'véhicule supprimé : ses rattachements partent')
eq(Number((await one(`select count(*) n from pieces where id = $1`, [P1])).n), 1, 'la pièce elle-même reste en stock')

console.log(`\n${pass} réussis, ${fail} échoués`)
process.exit(fail ? 1 : 0)
