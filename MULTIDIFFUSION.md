# Multidiffusion — FISSA STOCK

Objectif : référencer une pièce **une seule fois** dans FISSA STOCK, la mettre en ligne sur les canaux de vente, et piloter depuis l'app ce qui suit la vente : **stock mis à jour automatiquement** (anti-survente), **expédition** et **encaissement**.

## Parcours utilisateur

1. **Fin de référencement** (`/add`) : après l'enregistrement et le marquage (étiquette ou référence écrite), une étape **« Mettre en ligne »** propose de publier la pièce sur chaque canal actif. Bouton « Plus tard » si on ne publie pas tout de suite.
2. **Pièce déjà enregistrée** : la fiche pièce (`/piece/:id`) contient un bloc **« Mise en ligne »** avec le même panneau (publier / retirer / vendue ici) et les commandes liées à la pièce. L'écran **Multidiffusion** (`/multidiffusion`) donne la vue d'ensemble de toutes les pièces.
3. **Vente en ligne** : le stock **baisse de la quantité vendue**, un mouvement `vente-marketplace` est tracé et une **commande** apparaît dans **« Commandes en ligne »** (`/commandes`). Les commandes eBay arrivent toutes seules, toutes les 10 minutes.
   **Pièce sortie du stock autrement** (caisse, atelier, archivage, vente sur un autre canal) : son annonce eBay est **retirée toute seule** ; une annonce déposée à la main est **signalée « à retirer »** (écran Multidiffusion, bloc « Annonces à retirer »). Voir § Anti-survente.
4. **Expédition** : depuis `/commandes`, « Expédier » = transporteur + n° de suivi. Pour eBay, le suivi est **transmis à l'acheteur** automatiquement. Puis « Marquer livrée ».
5. **Encaissement** : réalisé par la marketplace (eBay, OVOKO…), qui reverse ensuite le montant. L'app suit l'état **Paiement en attente / Payée / Remboursée** (automatique pour eBay, manuel pour les autres) et affiche le total encaissé du mois.

## Canaux listés (`sales_channels`, 9 canaux, tous inactifs au départ — à activer dans Multidiffusion)

| Canal | Type | Comment ça marche aujourd'hui |
|-------|------|-------------------------------|
| **eBay** | API | **Connecteur réel** (`_shared/ebay.ts`) : publication, retrait, import des commandes, envoi du n° de suivi. Fonctionne dès que les accès eBay sont configurés (voir ci-dessous). |
| **OVOKO** | API | Pas encore de connecteur : OVOKO n'a **pas d'API vendeur publique**, l'accès et la documentation sont fournis par OVOKO après onboarding vendeur (voir § OVOKO). En attendant : dépôt dans l'espace vendeur OVOKO + « Vendue ici » dans l'app (ou webhook). OVOKO rediffuse lui-même vers eBay/Allegro. |
| **Allegro, Rakuten, Cdiscount** | API | Pas de connecteur (message explicite). Vente : webhook ou « Vendue ici ». |
| **LeBonCoin** | Dépôt manuel (pas d'API publique de dépôt) | Annonce déposée à la main sur LeBonCoin ; dans l'app : **« Marquer déposée »** (lien de l'annonce) puis **« Vendue ici »** à la vente → stock à 0, retrait partout, commande à expédier. |
| **Facebook Marketplace, La Centrale, ParuVendu** | Dépôt manuel | Idem LeBonCoin. |

Le canal **Boutique en ligne FISSA** (catalogue public `/boutique`, sans commission) se pilote par le bouton « Boutique » (`pieces.publishable`) ; il n'a pas de paiement en ligne (Stripe reporté — voir `ETAT_PROJET.md`).

## Ce qui est en place (code)

- **Panneau de mise en ligne** `src/components/multidiffusion/PiecePublishPanel.vue` : utilisé en fin de référencement, sur la fiche pièce et dans l'écran Multidiffusion.
- **Écran Commandes en ligne** `src/components/multidiffusion/OrdersView.vue` (`/commandes`) : à expédier / expédiées / livrées, acheteur, adresse, paiement, n° de suivi, synchro eBay. Badge « à expédier » dans le menu et sur le tableau de bord.
- **Store** `src/stores/publications.ts` : canaux, publications, commandes (temps réel), actions `publish`, `delist`, `recordSale`, `ship`, `setDelivered`, `setPaid`, `syncOrders`.
- **Base** :
  - table `marketplace_orders` (migration `20261118700001_marketplace_orders.sql`), RLS par organisation, écriture admin/vendeur ;
  - RPC `record_marketplace_sale(piece, canal, prix, n° commande, n° ligne, acheteur…)` : **idempotente** (un même n° de commande n'est traité qu'une fois), appelle `mark_piece_sold` (stock baissé de la quantité vendue + mouvement) puis crée la commande ; si le stock n'y est plus, la commande est gardée avec une note **SURVENTE** ;
  - anti-survente (migration `20261221900001_multidiffusion_anti_survente.sql`) : voir § Anti-survente.
- **Fonctions Edge** (déployées) :
  - `publish-listing` : publie / retire (eBay réel ; dépôt manuel tracé avec URL ; API sans connecteur → erreur explicite).
  - `marketplace-orders` : `sync` (import des commandes eBay des 30 derniers jours, statut de paiement, puis annonces à synchroniser) et `ship` (expédition + n° de suivi transmis à eBay).
  - `marketplace-sync` : la même synchronisation, sans utilisateur, réveillée par la base (à déployer avec `--no-verify-jwt`, protégée par un secret gardé en base).
  - `marketplace-webhook` : réception d'une vente (OVOKO, connecteur LeBonCoin, …) → `record_marketplace_sale`.
  - `product-feed` : flux produit public (Google Shopping XML / CSV) des pièces publiables.

## Activer eBay (seule configuration à faire)

1. **Compte développeur eBay** (developer.ebay.com, compte distinct du compte vendeur ebay.com, approbation sous 1 jour ouvrable) : créer une application (keyset production), puis obtenir un **refresh token utilisateur** pour le compte vendeur FISSA (flux « Get a Token from eBay via Your Application » : URL de redirection / RuName avec OAuth activé, consentement, puis échange du `code` sur `api.ebay.com/identity/v1/oauth2/token`). Le refresh token vaut 18 mois.
   Portées à cocher pour le jeton : `sell.inventory`, `sell.fulfillment`, `sell.account`.
   - eBay marque toute clé Production « Non conforme » tant qu'un **endpoint de suppression de compte Marketplace** n'est pas déclaré : c'est la fonction `ebay-account-deletion` (déployée avec `--no-verify-jwt`), à renseigner dans « Alertes et notifications » avec le secret `EBAY_VERIFICATION_TOKEN` (32 à 80 caractères, identique des deux côtés). Chaque notification reçue est contrôlée : la fonction vérifie la signature d'eBay (en-tête `x-ebay-signature`, clé publique récupérée avec `EBAY_CLIENT_ID` et `EBAY_CLIENT_SECRET`) et répond 412 sans rien modifier si elle est absente ou fausse.
2. **Secrets Supabase** (Dashboard → Edge Functions → Secrets, ou `npx supabase secrets set --remote=<ref> --env-file …`) :
   - `EBAY_VERIFICATION_TOKEN` pour l'endpoint de suppression de compte ;
   - `EBAY_CLIENT_ID` (App ID), `EBAY_CLIENT_SECRET` (Cert ID), `EBAY_REFRESH_TOKEN` (jeton renouvelé automatiquement) — ou, pour un test rapide, `EBAY_OAUTH_TOKEN` ;
   - `EBAY_ENV=sandbox` pour tester sur le bac à sable.
3. **Configuration automatique** : écran Multidiffusion → bouton **« Configurer eBay »** (admin). L'app vérifie le jeton, active la gestion des politiques par l'API, lit les politiques de livraison / paiement / retours et les lieux d'expédition du compte vendeur, crée le lieu « FISSA » à partir de l'adresse de l'organisation s'il n'existe pas, et enregistre le tout dans `sales_channels.config`. Le message final dit ce qui manque encore (par exemple créer une politique de livraison dans le compte vendeur).
   À la main si besoin, `sales_channels.config` du canal eBay (SQL) ou secrets `EBAY_*` :
   ```json
   { "marketplaceId": "EBAY_FR",
     "categoryId": "<catégorie eBay feuille, ex. pièces auto>",
     "categoryByCat": { "moteur": "…", "carrosserie": "…" },
     "fulfillmentPolicyId": "…", "paymentPolicyId": "…", "returnPolicyId": "…",
     "merchantLocationKey": "…" }
   ```
   Les politiques (livraison, paiement, retour) et le lieu d'expédition se créent une fois dans le compte vendeur eBay (ou via l'API Account). Tant qu'il manque quelque chose, le statut « Erreur » liste précisément ce qui manque.
4. Activer le canal eBay dans Multidiffusion. Publier une pièce de test. Les ventes remontent toutes seules toutes les 10 minutes, ou tout de suite par « Synchroniser eBay » (écran Commandes).

## Anti-survente

Règle : **le stock de FISSA STOCK fait foi**, et une annonce en ligne le suit.

- **Déclencheur en base** (`trg_pieces_publications_sync`) : dès que la quantité, le prix ou l'archivage d'une pièce change, ses annonces « en ligne » passent `sync_pending = true`. Tous les chemins sont couverts sans code côté écran : caisse, pose à l'atelier, archivage, correction de stock, retour fournisseur, vente sur un autre canal.
- **Traitement** (`_shared/marketplace-sync.ts`, fonction `pushPending`) :
  - pièce archivée ou à 0 → **retrait** de l'annonce eBay, statut « Retiré » ;
  - pièce encore en stock → **quantité et prix** poussés vers eBay (`bulk_update_price_quantity`) ;
  - échec eBay → l'annonce reste « en ligne » et « à synchroniser », le message s'affiche (« Retrait en échec »), reprise au passage suivant ;
  - canal à dépôt manuel → rien d'automatique : l'annonce reste signalée « À retirer » jusqu'au clic « Annonce retirée ».
- **Quand** : tout de suite (le déclencheur réveille `marketplace-sync` par `pg_net`), puis toutes les 10 minutes en rattrapage (`pg_cron`, tâche `marketplace-sync`, migration `20261221900002_multidiffusion_cron.sql`). Tant que le canal eBay est inactif, rien n'est appelé.
- **Ordre** : les commandes eBay sont importées **avant** toute mise à jour de quantité. Si eBay ne répond pas pour les commandes, seuls les retraits sont faits.
- **Commandes annulées ou remboursées sur eBay** : ignorées si elles arrivent déjà annulées ; sinon la commande locale passe « Annulée » / « Remboursée » avec un rappel. **Le stock n'est jamais remis tout seul.**
- **Secret de l'appel planifié** : tiré au hasard en base (`internal_settings`, table fermée à l'application), vérifié par `internal_cron_check`. Il n'existe ni dans le dépôt ni dans les secrets Supabase.

Tests : `node supabase/tests/multidiffusion.test.mjs` (base) et `supabase/tests/marketplace-sync.test.ts` (faux eBay, avec Deno). Aucun ne remplace un essai réel avec un compte vendeur.

## OVOKO : comment obtenir le connecteur

OVOKO (ex-RRR.lt) ne publie pas d'API vendeur : la seule API visible publiquement (`supply-connector.ms.ovoko.com`) sert à brancher des logiciels déjà partenaires (WooCommerce, Bosab, Bildelsbasen), sans endpoint de création de pièce ni de commande. Sa page partenaires indique que l'intégration API est à la charge du vendeur et prend « quelques semaines » une fois les accès fournis.

Marche à suivre :
1. Demander à votre contact / support vendeur OVOKO : « l'accès API d'intégration pour un logiciel de gestion de stock maison » (documentation, identifiants, environnement de test), et s'il existe un webhook ou un flux de commandes.
2. Avec la documentation, le connecteur se code dans `supabase/functions/_shared/` sur le même modèle qu'eBay (publier / retirer / commandes / suivi) : estimation 1 à 2 jours de travail.
3. Alternative sans développement : un connecteur tiers payant déjà branché sur OVOKO (BaseLinker, Kamikstudio…), auquel FISSA STOCK fournirait le flux produit `product-feed` et recevrait les ventes par webhook.

## Webhook anti-survente (OVOKO, connecteur LeBonCoin…)

- Secret `MARKETPLACE_WEBHOOK_SECRET` à définir côté Supabase.
- `POST https://mkgxnnihcldspbedqwge.supabase.co/functions/v1/marketplace-webhook`
- Corps : `{ "secret": "…", "channel": "ovoko", "external_id": "<id annonce>", "ref": "<réf. interne à défaut>", "prix": 120, "order_id": "<n° commande>", "buyer_name": "…", "buyer_address": "…", "buyer_contact": "…", "paid": true }`

## Reste à faire

- Connecteur de dépôt **OVOKO** : bloqué tant qu'OVOKO n'a pas fourni l'accès API (voir § OVOKO).
- Choisir un **connecteur LeBonCoin** tiers (AllYouCanPost / X-Studio…) si le dépôt manuel devient trop lourd.
- **Essai réel** du circuit eBay (publication, vente au comptoir puis retrait, commande, suivi) : impossible tant que le compte vendeur eBay n'existe pas.
- eBay : annulation, retour et remboursement se font sur eBay ; frais et versements ne sont pas lus ; un seul tarif d'expédition ; pas de table de compatibilité véhicule.
- Paiement en ligne de la boutique FISSA (Stripe) si on veut encaisser en direct sans marketplace.

## Références

- Reco & faisabilité par plateforme : `ETAT_PROJET.md` §7.3.
- Modèle de données et flux : `SCHEMA_PROJET.md` §5.4.
