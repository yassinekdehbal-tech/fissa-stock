// Test de la migration « multidiffusion : anti-survente » sur un Postgres en mémoire.
// Usage : npm install --no-save @electric-sql/pglite && node supabase/tests/multidiffusion.test.mjs
// (aucune connexion à Supabase ni à eBay : tout se passe dans un Postgres jetable)
//
// Ce test couvre la base : ce qui marque une annonce « à synchroniser », le stock
// après une vente en ligne, la survente, les droits. Il ne couvre pas les appels
// à eBay (fonctions Edge), qui ne se vérifient qu'avec un compte vendeur réel.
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
  try { return (await db.query(sql, params)).rows } finally { await db.exec(`reset role`); await as(null) }
}
/** Exécute une requête comme une fonction Edge (clé de service, sans utilisateur). */
async function service(sql, params) {
  await as(null)
  await db.exec(`set role service_role`)
  try { return (await db.query(sql, params)).rows } finally { await db.exec(`reset role`) }
}
async function refused(run, pattern, label) {
  try { const rows = await run(); ok(false, label, 'aucune erreur levée, ' + rows.length + ' ligne(s)') }
  catch (e) { ok(pattern.test(e.message), label, e.message.slice(0, 160)) }
}
async function migrate(file) {
  await db.exec('begin;\n' + readFileSync(join(migDir, file), 'utf8') + '\ncommit;')
  console.log('migration appliquée : ' + file)
}

const A = '00000000-0000-0000-0000-00000000000a' // admin
const M = '00000000-0000-0000-0000-00000000000b' // magasinier
const V = '00000000-0000-0000-0000-00000000000d' // vendeur
const X = '00000000-0000-0000-0000-0000000000ff' // admin d'une AUTRE organisation

await db.exec(readFileSync(join(here, 'base.sql'), 'utf8'))
// Comme chez Supabase, la clé de service passe outre les règles d'accès par ligne.
await db.exec(`alter role service_role bypassrls`)
// Tables de la multidiffusion, créées en production avant les migrations du dépôt :
// réplique des colonnes relevées dans information_schema le 19/12/2026.
await db.exec(`
  alter table public.pieces add column condition text not null default 'occasion';
  create type public.publication_status as enum ('draft', 'published', 'sold', 'error', 'delisted');
  create type public.channel_integration as enum ('api', 'connector', 'manual');
  create table public.sales_channels (
    id uuid primary key default gen_random_uuid(),
    key public.channel_key not null,
    label text not null,
    integration public.channel_integration not null default 'manual',
    active boolean not null default false,
    config jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    org_id uuid not null default public.current_org_id() references public.organizations(id),
    unique (org_id, key)
  );
  create table public.publications (
    id uuid primary key default gen_random_uuid(),
    piece_id uuid not null references public.pieces(id) on delete cascade,
    channel_id uuid not null references public.sales_channels(id) on delete cascade,
    status public.publication_status not null default 'draft',
    external_id text, url text, error_msg text, date_published timestamptz,
    updated_at timestamptz not null default now(),
    org_id uuid not null default public.current_org_id() references public.organizations(id),
    unique (piece_id, channel_id)
  );
`)
const org = (await one(`insert into organizations(name, slug) values ('FISSA', 'fissa') returning id`)).id
const org2 = (await one(`insert into organizations(name, slug) values ('AUTRE', 'autre') returning id`)).id
await db.query(`insert into profiles(id, name, role, perm_magasinier, perm_vendeur, org_id) values
  ($1,'Admin','admin',false,false,$4), ($2,'Mag','user',true,false,$4), ($3,'Vend','user',false,true,$4)`, [A, M, V, org])
await db.query(`insert into profiles(id, name, role, org_id) values ($1,'Autre','admin',$2)`, [X, org2])

for (const f of ['20261118700001_marketplace_orders.sql', '20261118700002_fix_mark_piece_sold_cast.sql',
  '20261126900001_socle_retours.sql', '20261126900002_supplier_returns.sql', '20261127900001_retours_grants.sql',
  '20261202900001_customer_returns_enums.sql', '20261202900002_customer_returns.sql',
  '20261202900003_atelier_enums.sql', '20261202900004_atelier_devis.sql', '20261219900001_cout_fige_marges.sql',
  '20261221900001_multidiffusion_anti_survente.sql']) await migrate(f)

const EBAY = (await one(`insert into sales_channels(org_id, key, label, integration, active) values ($1,'ebay','eBay','api',true) returning id`, [org])).id
const LBC = (await one(`insert into sales_channels(org_id, key, label, integration, active) values ($1,'leboncoin','LeBonCoin','connector',true) returning id`, [org])).id
const piece = async (ref, name, n, price, o = org) =>
  (await one(`insert into pieces(org_id, ref, name, cat, qty, price) values ($1,$2,$3,'Moteur',$4,$5) returning id`, [o, ref, name, n, price])).id
const publish = async (p, channel, listing) =>
  (await one(`insert into publications(org_id, piece_id, channel_id, status, external_id) values ($1,$2,$3,'published',$4) returning id`, [org, p, channel, listing])).id
const pub = async (p, channel) => { const r = await one(`select status, sync_pending from publications where piece_id=$1 and channel_id=$2`, [p, channel]); return r ? `${r.status}|${r.sync_pending}` : 'absente' }
const qty = async (p) => (await one(`select qty from pieces where id=$1`, [p])).qty
const settle = (p, channel, status = 'published') => db.query(`update publications set sync_pending=false, status=$3 where piece_id=$1 and channel_id=$2`, [p, channel, status])
const counter = (uid, p, n, prix) => user(uid, `select checkout_sale($1::jsonb, 'especes', 0, null)`, [JSON.stringify([{ piece_id: p, qty: n, prix }])])
const ebaySale = (p, order, n, prix, line = 'L1') => service(
  `select record_marketplace_sale($1, 'ebay', $2, $3, $4, 'Acheteur', '1 rue X, 75001 Paris', 'a@b.fr', $5, true, 'Commande eBay') id`, [p, prix, order, line, n])

console.log('\n1. Vente au comptoir d’une pièce en ligne')
const P1 = await piece('MT0001', 'Démarreur Golf', 1, 100)
await publish(P1, EBAY, 'E-1'); await publish(P1, LBC, null)
eq(await pub(P1, EBAY), 'published|false', 'au départ : en ligne, rien à synchroniser')
await counter(V, P1, 1, 100)
eq(await qty(P1), 0, 'la caisse baisse le stock')
eq(await pub(P1, EBAY), 'published|true', 'annonce eBay marquée à synchroniser (à retirer)')
eq(await pub(P1, LBC), 'published|true', 'annonce déposée à la main marquée à retirer')
const pending = await service(`select p.ref, sc.key from publications pub join pieces p on p.id = pub.piece_id join sales_channels sc on sc.id = pub.channel_id
  where pub.sync_pending and pub.status = 'published' order by sc.key::text`)
eq(pending.map((r) => `${r.ref}/${r.key}`).join(','), 'MT0001/ebay,MT0001/leboncoin', 'la fonction planifiée retrouve les annonces à traiter')

console.log('\n2. Ce qui déclenche, ou non, une synchronisation')
const P2 = await piece('MT0002', 'Alternateur', 3, 20)
await publish(P2, EBAY, 'E-2')
await user(A, `update pieces set name = 'Alternateur Clio' where id = $1`, [P2])
eq(await pub(P2, EBAY), 'published|false', 'changer le nom ne déclenche rien')
await user(A, `update pieces set price = 25 where id = $1`, [P2])
eq(await pub(P2, EBAY), 'published|true', 'changer le prix marque l’annonce à mettre à jour')
await settle(P2, EBAY)
await user(A, `update pieces set price = 25, qty = 3 where id = $1`, [P2])
eq(await pub(P2, EBAY), 'published|false', 'réécrire les mêmes valeurs ne déclenche rien')
await user(A, `update pieces set archived = true where id = $1`, [P2])
eq(await pub(P2, EBAY), 'published|true', 'archiver marque l’annonce à retirer')
await user(A, `update pieces set archived = false where id = $1`, [P2]); await settle(P2, EBAY)
const P0 = await piece('MT0000', 'Jamais publiée', 1, 10)
await counter(V, P0, 1, 10)
eq((await q(`select 1 from publications where piece_id=$1`, [P0])).length, 0, 'pièce jamais publiée : la vente passe, rien n’est créé')
const PD = await piece('MT0009', 'Déjà retirée', 1, 10)
const pdPub = await publish(PD, EBAY, 'E-9'); await db.query(`update publications set status='delisted' where id=$1`, [pdPub])
await counter(V, PD, 1, 10)
eq(await pub(PD, EBAY), 'delisted|false', 'annonce déjà retirée : pas de synchronisation demandée')

console.log('\n3. Vente sur eBay : le stock baisse de la quantité vendue')
const o1 = (await ebaySale(P2, 'CMD-1', 1, 25))[0].id
eq(await qty(P2), 2, '1 vendu sur eBay : il reste 2 (et non plus 0)')
eq(await pub(P2, EBAY), 'published|true', 'l’annonce reste en ligne, quantité à aligner')
const mv = await one(`select qty_delta, prix, type, channel from stock_movements where piece_id=$1 order by created_at desc limit 1`, [P2])
eq(`${mv.qty_delta}|${Number(mv.prix)}|${mv.type}|${mv.channel}`, '-1|25|vente-marketplace|ebay', 'mouvement de stock : 1 pièce, au prix eBay')
const ord = await one(`select qty, amount, payment_status, shipping_status, external_listing_id, notes from marketplace_orders where id=$1`, [o1])
eq(`${ord.qty}|${Number(ord.amount)}|${ord.payment_status}|${ord.shipping_status}|${ord.external_listing_id}`, '1|25|paid|to_ship|E-2', 'commande à expédier créée, payée, rattachée à l’annonce')
ok(!/SURVENTE/.test(ord.notes), 'pas d’alerte de survente')
const sc = await one(`select qty, kind from sale_costs where movement_id = (select id from stock_movements where piece_id=$1 order by created_at desc limit 1)`, [P2])
eq(`${sc?.qty}|${sc?.kind}`, '1|marketplace', 'coût figé pour la quantité vendue')
const again = (await ebaySale(P2, 'CMD-1', 1, 25))[0].id
eq(again, o1, 'même commande relue : même ligne')
eq(await qty(P2), 2, 'même commande relue : le stock ne rebaisse pas')
await settle(P2, EBAY)
await ebaySale(P2, 'CMD-2', 2, 25)
eq(await qty(P2), 0, '2 vendus ensuite : stock à 0')
eq(await pub(P2, EBAY), 'sold|false', 'dernier exemplaire parti sur eBay : annonce « vendue », rien à retirer')
eq((await one(`select amount from marketplace_orders where external_order_id='CMD-2'`)).amount * 1, 50, 'montant de la commande : 2 × 25')

console.log('\n4. Survente : vendue au comptoir, puis commande eBay')
const P3 = await piece('MT0003', 'Rétroviseur', 1, 60)
await publish(P3, EBAY, 'E-3')
await counter(V, P3, 1, 60)
const o3 = (await ebaySale(P3, 'CMD-3', 1, 60))[0].id
eq(await qty(P3), 0, 'le stock ne passe pas sous 0')
const ord3 = await one(`select notes, qty from marketplace_orders where id=$1`, [o3])
ok(/SURVENTE/.test(ord3.notes), 'la commande est gardée avec une alerte SURVENTE', ord3.notes)
eq((await q(`select 1 from stock_movements where piece_id=$1 and type='vente-marketplace'`, [P3])).length, 0, 'aucun mouvement de stock inventé')
eq(await pub(P3, EBAY), 'sold|false', 'l’annonce eBay est close par sa propre vente : rien à retirer')

console.log('\n5. « Vendue ici » sur un canal à dépôt manuel')
const P4 = await piece('MT0004', 'Phare', 1, 80)
await publish(P4, EBAY, 'E-4'); await publish(P4, LBC, null)
await user(V, `select record_marketplace_sale($1, 'leboncoin', 75, null, null, 'Client', '', '', 1, true, 'Vente saisie')`, [P4])
eq(await qty(P4), 0, 'stock à 0')
eq(await pub(P4, LBC), 'sold|false', 'canal vendeur : « vendue »')
eq(await pub(P4, EBAY), 'published|true', 'eBay : encore en ligne et à retirer (et non plus noté « retiré » sans l’être)')
const P5 = await piece('MT0005', 'Bougies', 4, 5)
await publish(P5, LBC, null)
await user(V, `select record_marketplace_sale($1, 'leboncoin', 5, null, null, 'Client', '', '', 1, true, 'Vente saisie')`, [P5])
eq(await qty(P5), 3, 'pièce en 4 exemplaires : il en reste 3')
eq(await pub(P5, LBC), 'published|true', 'l’annonce reste en ligne')
await user(A, `select mark_piece_sold($1, 'leboncoin', 5)`, [P5])
eq(await qty(P5), 0, 'mark_piece_sold sans quantité : tout le stock, comme avant')

console.log('\n6. Droits')
const P6 = await piece('MT0006', 'Capot', 1, 150)
const PX = await piece('MT0007', 'Pièce autre organisation', 1, 10, org2)
await refused(() => user(M, `select record_marketplace_sale($1, 'leboncoin', 150)`, [P6]), /not authorized/, 'magasinier sans droit vendeur : vente en ligne refusée')
await refused(() => user(V, `select record_marketplace_sale($1, 'leboncoin', 10)`, [PX]), /not authorized/, 'pièce d’une autre organisation : refusée')
await refused(() => user(V, `select mark_piece_sold($1, 'leboncoin', 10)`, [PX]), /not authorized/, 'mark_piece_sold sur une autre organisation : refusé')
await refused(() => user(A, `select * from internal_settings`), /permission denied/, 'réglages internes : illisibles même pour l’administrateur')
await db.exec(`set role anon`)
try { await db.query(`select * from internal_settings`); ok(false, 'réglages internes : illisibles sans connexion') }
catch (e) { ok(/permission denied/.test(e.message), 'réglages internes : illisibles sans connexion', e.message) }
finally { await db.exec(`reset role`) }
await refused(() => user(A, `select internal_cron_check('x')`), /permission denied/, 'vérification du secret : réservée à la clé de service')
await refused(() => user(A, `select marketplace_sync_kick()`), /permission denied/, 'réveil de la synchronisation : pas appelable depuis l’application')
const secret = (await one(`select value from internal_settings where key='cron_secret'`)).value
ok(secret.length >= 32, 'un secret d’appel planifié est tiré au hasard à l’installation')
eq((await service(`select internal_cron_check($1) v`, [secret]))[0].v, true, 'bon secret accepté')
eq((await service(`select internal_cron_check($1) v`, [secret.slice(0, -1) + (secret.endsWith('0') ? '1' : '0')]))[0].v, false, 'mauvais secret refusé')
eq((await service(`select internal_cron_check('') v`))[0].v, false, 'secret vide refusé')
eq((await service(`select internal_cron_check(null) v`))[0].v, false, 'secret absent refusé')

console.log('\n7. La vente ne dépend pas d’eBay')
await db.query(`insert into internal_settings(key, value) values ('functions_url', 'https://exemple.invalid/functions/v1')`)
await publish(P6, EBAY, 'E-6')
await counter(V, P6, 1, 150)
eq(await qty(P6), 0, 'sans pg_net (ou eBay injoignable), la vente au comptoir passe quand même')
eq(await pub(P6, EBAY), 'published|true', 'et l’annonce attend le passage planifié')
await db.query(`update sales_channels set active = false where id = $1`, [EBAY])
await db.query(`select marketplace_sync_kick()`)
ok(true, 'canal eBay inactif : le réveil ne fait rien et ne lève rien')

console.log(`\n${pass} réussis, ${fail} échoués`)
process.exit(fail ? 1 : 0)
