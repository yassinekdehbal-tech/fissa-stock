# ÉTAT PROJET — FISSA STOCK / FISSA PIÈCE AUTO

> **Rôle de ce fichier** : document vivant de pilotage. Il décrit *où en est le projet*, *la logique métier*, *les décisions prises* et *ce qui reste à faire*, afin que n'importe quelle session (humaine ou IA) puisse reprendre le dossier sans contexte préalable.
>
> **À tenir à jour** : à chaque évolution significative, ajouter une entrée dans le §11 Journal des mises à jour et actualiser les sections concernées.

- **Dernière mise à jour** : 02/12/2026
- **Version du document** : 3.17
- **Repo** : `github.com/yassinekdehbal-tech/fissa-stock` (branche `main`)
- **Documents compagnons** : `SCHEMA_PROJET.md` (schéma des pages, fonctions, modèle de données) · `MIGRATION_SUPABASE.md` (état du branchement app ↔ Supabase et reste à câbler) · `RETOURS.md` (retours fournisseur, retours client, pièces de l'atelier : état, règles, décisions ouvertes)

---

## 1. Vision & objectif du projet

Digitaliser l'activité **FISSA PIÈCE AUTO** : vente de pièces détachées automobiles (occasion + neuf) et chantiers de mécanique (atelier). L'outil doit couvrir toute la chaîne, du référencement d'une pièce jusqu'à sa vente ou son intégration dans un chantier facturé, avec un vrai suivi du stock et des comptes.

Le projet est un **repositionnement** d'un premier jet démarré début 2026. On repart de l'existant (déjà solide sur le stock) en le structurant autour de 5 fondamentaux.

### Les 5 fondamentaux

| N° | Module | Description | Priorité actuelle |
|----|--------|-------------|-------------------|
| 1 | **Site vitrine** | Présentation publique de l'activité FISSA PIÈCE AUTO | P2 (moyen terme) |
| 2 | **Vente en ligne (multidiffusion)** | Publier une annonce une seule fois dans FISSA STOCK → diffusion auto sur les marketplaces (LeBonCoin actuel ; cible eBay, OVOKO, autres) | P2 (moyen terme) |
| 3 | **Stock + code-barres** | Référencement des pièces par les préparateurs (formulaire → étiquette code-barres), sortie de stock à la vente | **P0 (prioritaire)** |
| 4 | **Atelier / chantiers** | Enregistrement daté/heuré des chantiers, facture-chiffrage, pièces (neuves ou occasion) sélectionnables et déduites du stock, suivi des chantiers réalisés | **P0 (prioritaire)** |
| 5 | **Gestion des comptes** | Comptes utilisateurs + suivi financier (caisse, CA, à terme comptabilité) | P1 |

> **Décision de session (22/07/2026)** : cette phase se concentre sur les modules **3 (Stock)** et **4 (Atelier)**, déjà les plus avancés. La vitrine et la vente en ligne viennent ensuite, une fois le socle backend consolidé.

### 1bis. Vision SaaS (exprimée le 19/08/2026)

**FISSA STOCK est pensé comme un SaaS** : la solution doit pouvoir être vendue à d'autres exploitants (magasins de pièces auto). **FISSA PIÈCE AUTO est le premier exploitant** — le client n°1 et le banc d'essai du produit.

Conséquences structurantes :

- **Hiérarchie de comptes** : super-admin plateforme (FISSA LIV) → **admin exploitant** → **utilisateur** → **sous-utilisateur** (permissions granulaires `magasinier` / `vendeur` / `historique`, déjà amorcées dans le store `users`).
- **Isolation des données par exploitant** : table `organizations` + colonne `org_id` sur toutes les tables métier + RLS par organisation. ⚠️ **À faire AVANT la première donnée réelle** : la base est vide aujourd'hui (audit v2.9), la migration est donc triviale ; elle deviendrait risquée une fois le stock FISSA référencé.
- **Séquencement volontaire** : le schéma multi-tenant se pose maintenant (coût quasi nul), mais la **plomberie SaaS** (inscription self-service, facturation d'abonnement Stripe Billing, branding par exploitant, CGU/CGV/DPA RGPD) attend que FISSA utilise l'outil au quotidien — pas de produit à vendre avant un produit validé en magasin.
- **Provenance des pièces** : les pièces proviennent de canaux distincts — don, démontage (véhicule donneur), achat de lot d'occasion, grossiste neuf, web. Un champ `source` normalisé doit être ajouté à `pieces` (analyse de marge par canal). L'« achat de lot » implique aussi un **import en masse** (CSV) + impression d'étiquettes en lot.
- **Style** : UI et app voulues **dynamiques** ; le passage design se fera une fois les écrans stabilisés par l'usage réel.

---

## 2. État d'avancement synthétique

> **⚠️ Constat d'audit (19/08/2026)** — Le code est bien plus avancé que l'usage réel. La base Supabase de production est **totalement vide** : 0 profil, 0 pièce, 0 vente, 0 chantier (seuls les 9 canaux de vente sont pré-remplis). **Aucun compte admin n'a jamais été créé**, donc l'application n'a jamais été mise en service. Le projet est par ailleurs **sans commit depuis le 31/07/2026**. Le blocage n°1 n'est donc pas technique : c'est la mise en service.

| Module | Existant | État | Reste à faire (clé) |
|--------|----------|------|---------------------|
| 3 — Stock + code-barres | Oui | 🟢 Opérationnel (jamais utilisé) | Upload photos direct (aujourd'hui : simple champ URL), pagination |
| 4 — Atelier / chantiers | Oui | 🟢 Câblé sur les RPC stock | **Facture non conforme** (voir §5), planning calendrier daté/heuré |
| 5 — Comptes / caisse | Oui | 🟡 Écrans en place, base vide | **Créer le 1er compte (= admin)**, facturation TVA conforme |
| 1 — Vitrine | Oui | 🟡 Boutique publique en place | SEO, déployer l'edge `product-feed` (écrite, non déployée) |
| 2 — Vente en ligne | Partiel | 🟡 Tour de contrôle + anti-survente | **Connecteurs eBay/OVOKO = stubs** (`TODO` dans `publish-listing`) : ne diffuse rien en réel |

Légende : 🟢 opérationnel · 🟡 démarré / incomplet · 🔴 non commencé

---

## 3. Stack technique actuelle

Le projet a été migré d'un **mono-fichier HTML/JS vanilla** (`index.old.html`, ~103 Ko, conservé pour référence) vers une application **Vue 3 componentisée**.

| Couche | Technologie |
|--------|-------------|
| Frontend | Vue 3 (`<script setup>`) + TypeScript |
| Build | Vite 8 |
| State | Pinia (stores par domaine) |
| Routing | vue-router (routes lazy-loaded) |
| Style | Tailwind CSS 4 |
| Backend / BDD | **Supabase Postgres** (socle + app branchée le 22/07/2026, voir §3bis) — *migration terminée : plus aucun store sur Firebase* |
| Auth | **Supabase Auth** (branchée, LoginView email + inscription en place) |
| App native | Capacitor 8 (iOS ; Android possible) |
| Code-barres | JsBarcode (génération) + html5-qrcode (lecture caméra) |
| PWA | Service Worker + manifest |
| Hébergement web | **Vercel**, deux projets sur le même dépôt : portail public **FISSA GROUPE** `https://fissagroupe.fr` (projet `fissa-groupe`, dossier `site/`, Astro SSR) et intranet **FISSA STOCK** `https://stock.fissagroupe.fr` (projet `fissa-stock`, racine du dépôt) ; GitHub Pages `/fissa-stock/` conservé en repli |

### Arborescence `src/`

```
src/
├── App.vue
├── main.ts               # init session Supabase avant montage
├── router.ts             # 10 routes + garde d'auth
├── lib/supabase.ts       # client Supabase typé
├── types/
│   ├── index.ts          # Piece, Intervention, ...
│   └── database.types.ts # types générés depuis la base
├── stores/               # auth, stock, planning, cart, history, users, publications → tous sur SUPABASE
├── composables/          # useFirebase (legacy, orphelin : plus importé nulle part → à supprimer)
└── components/
    ├── auth/  dashboard/  stock/  scanner/  planning/
    ├── history/  reporting/  caisse/  users/  ui/
```

### 3bis. Infrastructure Supabase (socle créé + app branchée le 22/07/2026)

Projet Supabase dédié créé dans l'organisation **FISSA LIV**. Le client `@supabase/supabase-js` est branché (voir `MIGRATION_SUPABASE.md` pour le reste à câbler).

| Élément | Valeur |
|---------|--------|
| Nom du projet | `fissa-stock` |
| Project ref / ID | `mkgxnnihcldspbedqwge` |
| Région | eu-central-1 (Francfort) |
| URL API | `https://mkgxnnihcldspbedqwge.supabase.co` |
| Clé publique (publishable) | `sb_publishable_yry1baN65W8aJxPs28bk8Q_A_LskQQq` |

> La clé *publishable* est publique par nature (destinée au client) : la sécurité repose sur l'**auth + les RLS**, pas sur le secret de cette clé. La clé `service_role` (secrète, côté serveur uniquement) est à récupérer dans le dashboard Supabase et **ne doit jamais** être mise dans le frontend. La config front est dans `.env` (modèle : `.env.example`).

**12 tables** (toutes avec RLS activé) : `profiles` (rôles), `pieces` (+ colonne `notes`), `stock_movements`, `interventions`, `intervention_parts`, `invoices`, `invoice_lines`, `sales_channels` (3 canaux pré-remplis : LeBonCoin/eBay/OVOKO), `publications`, `sales`, `sale_items`.

**3 fonctions métier** (RPC, logique atomique côté base) :
- `add_intervention_part(intervention, piece, qty, prix)` → ajoute la pièce au chantier **+ décompte le stock + trace le mouvement** (garde-fou stock insuffisant).
- `remove_intervention_part(part)` → désistement : **retour au stock** + mouvement de retour.
- `mark_piece_sold(piece, channel, prix)` → vente marketplace : stock à 0 + **délistage automatique des autres canaux** (anti-survente).

**Auth & bootstrap** : Supabase Auth (email + mot de passe), profil auto-créé à l'inscription, **le 1er compte inscrit devient automatiquement `admin`**, rôle non modifiable par un non-admin. Realtime activé sur `pieces`, `interventions`, `intervention_parts`, `publications`.

**Sécurité** : RLS par rôle, lecture publique limitée au catalogue diffusable. Advisors : alertes critiques corrigées ; restent des avertissements attendus (écritures ouvertes à l'équipe authentifiée) à durcir plus tard si besoin.

---

## 4. Logique métier (référence pour toute reprise)

### 4.1 Module Stock (fondamental 3)

**Entité `Piece`** — une pièce référencée en stock. Champs clés : `ref` (référence unique interne, sert de code-barres), `name`, `cat` (catégorie), `vehicle` (véhicule compatible), `oem` (n° OEM constructeur), `supplier`, `donor` (véhicule donneur pour l'occasion), `qty`, `price`, `threshold` (seuil d'alerte), `zone` (emplacement), `etat` (état de la pièce d'occasion), `compat` (compatibilités), `photo`, `notes`, `fmt` (format code-barres CODE128/CODE39), `added`, `archived`.

**Cycle de vie d'une pièce**
1. Un **préparateur** remplit le formulaire d'ajout (vue `AddPieceView`).
2. La pièce est enregistrée dans la base via `stockStore.addPiece()` (Supabase).
3. Une **étiquette code-barres** est générée (à partir de `ref`) et imprimée (format 62×29 mm, Brother/Dymo/NIIMBOT), à coller sur la pièce physique.
4. À la vente : le **scanner** lit le code-barres → la pièce est ajoutée au panier → la vente décrémente `qty` et écrit un mouvement de type `vente`.
5. Archivage possible (`toggleArchive`) : passe `archived=true` et `qty=0`.

**Catégories** : moteur, carrosserie, train-avant, train-arrière, électronique, autre.
**États (occasion)** : Bon état, Très bon état, État moyen, Pour pièces.

> **Règle métier importante** : chaque pièce d'occasion est le plus souvent **unique** (qty = 1, issue d'un véhicule donneur précis). Ce n'est pas du stock fongible « classique ». → Impacte fortement la vente en ligne (§7.3) : catalogue de pièces uniques + **risque de survente** si la même pièce est listée sur plusieurs marketplaces.

### 4.2 Module Atelier / chantiers (fondamental 4)

**Entité `Intervention`** (table `interventions` + `intervention_parts`). Champs : client, véhicule, `description`, `notes`, `status` (`todo` / `in_progress` / `done`), pièces utilisées, `estimated_total`, `date_scheduled`, `date_done`, etc.

**Cycle de vie d'un chantier**
1. Création : client + véhicule + date/heure planifiée (`date_scheduled`) + description.
2. Ajout des **pièces utilisées** (neuves ou occasion) sélectionnées depuis le stock.
3. **Décision métier (validée 22/07/2026)** : **ajouter une pièce à un chantier = le chantier est validé pour cette pièce → le stock est décompté immédiatement** (`qty -= part.qty`) au moment de l'ajout. Il n'y a **pas d'état intermédiaire « réservé »**.
4. **Désistement / retrait d'une pièce** : le retrait du chantier **la retourne au stock** (`qty += part.qty`) et trace un mouvement de retour.
5. Suivi Kanban : `todo` → `in_progress` → `done`.
6. **Édition d'une facture-chiffrage** (devis puis facture, TVA normale).

> ✅ **IMPLÉMENTÉ DE BOUT EN BOUT (base + store + UI)** : logique atomique côté base (`add_intervention_part` / `remove_intervention_part`), exposée dans le store `planning.ts` (`addPart` / `removePart` / `adjustPart`), et **câblée dans l'UI** — `PlanningView.vue:162-208` appelle bien ces méthodes. *(Vérifié le 19/08/2026 ; la mention « reste à câbler » des versions 2.4 à 2.8 était obsolète.)*

> ⚠️ **Règle remplacée le 02/12/2026 (étape 4 du chantier retours, écrite et testée, pas encore en ligne)** : un chantier commence par un **devis** (`DEV-…`) qui ne bloque aucune pièce ; quand le client l'accepte, les pièces sont **réservées** (plus vendables, toujours sur l'étagère) et ce que le stock ne couvre pas part dans une liste **« à commander »** ; la pièce sort du stock quand elle est **posée**. États : `devis` → `todo` → `in_progress` → `done`, plus `annule`. Acompte facultatif, inscrit en caisse. Tant que cette étape n'est pas en ligne, les points 3 à 5 ci-dessus décrivent l'application en production. Détail dans `RETOURS.md` §9.

### 4.3 Module Comptes (fondamental 5)

- **Comptes utilisateurs** : rôles `admin` / `user`, permissions granulaires (`magasinier`, `vendeur`, `historique`). Créés par l’admin (Utilisateurs → Créer un compte) avec un identifiant court ou un e-mail ; connexion par cet identifiant.
- **Caisse journalière** : total du jour, répartition par mode de paiement, récapitulatif imprimable.
- **Reporting** : CA mensuel/tendance, top pièces, délai entrée→vente.
- **À construire** : facturation conforme **TVA normale** (mentions légales, TVA, numérotation séquentielle — table `invoices` avec numérotation auto déjà prête), export comptable (FEC/Pennylane), suivi financier consolidé pièces + chantiers.

### 4.4 Modules Vitrine & Vente en ligne (fondamentaux 1 & 2)

Reformulés en session (22/07/2026). Le besoin réel n'est **pas** une boutique isolée mais la **multidiffusion** : une annonce créée dans FISSA STOCK est publiée automatiquement sur les marketplaces où FISSA a des comptes (LeBonCoin aujourd'hui ; cible eBay, OVOKO, autres). Le stock reste la **source de vérité unique** ; chaque pièce porte un **état de publication par canal** (table `publications`). Enjeu critique : **éviter la survente** d'une pièce unique → délistage automatique dès qu'elle est vendue sur un canal (fonction `mark_piece_sold`). Faisabilité par plateforme et reco en §7.3. La vitrine SEO sur le domaine propre devient secondaire.

---

## 5. Sécurité & conformité (points de vigilance)

| Sujet | État | Action |
|-------|------|--------|
| Auth | **Supabase Auth + RLS branchées**, LoginView OK | ⚠️ **Aucun compte n'existe encore** → créer le 1er (devient admin) |
| Config secrets | Clé publishable OK dans le front ; `service_role` à garder secrète | Ne jamais exposer la clé service_role |
| Validation données | Contraintes + RLS côté Postgres | Compléter la validation applicative |
| Facturation légale | ⚠️ **NON CONFORME** : `PlanningView.vue:308` numérote avec `Date.now()` — numéro ni séquentiel ni persisté, table `invoices` **inutilisée** | Brancher la facture sur la table `invoices` (numérotation séquentielle en base) + mentions légales |
| RGPD | Non traité | Données clients (chantiers) → registre, durée de conservation |
| Intégrité CI | ⚠️ Aucune validation automatique sur les PR jusqu'au 19/08/2026 — un lockfile désynchronisé est passé inaperçu ~1 mois | Workflow `ci.yml` ajouté (`npm ci` + typecheck + build) |

---

## 6. Priorités court terme (feuille de route)

> Feuille de route **réordonnée le 19/08/2026** d'après l'audit : le socle logiciel est fait, ce qui bloque est la mise en service et la conformité.

**Sprint 0 — Démarrer pour de vrai (le vrai blocage)**
1. 🟡 **Schéma multi-tenant** — **écrit et versionné** (19/08/2026) : 3 migrations dans `supabase/migrations/` (`organizations`+`sites`, `org_id` partout, unicités par org, RLS par org, RPC org-aware, champ `source`, compteur de factures par org). ⚠️ **Reste à APPLIQUER sur le projet Supabase** — action utilisateur ou permission requise (l'agent a été bloqué par les permissions). **À faire avant de merger la PR frontend et avant la première donnée réelle.** *(P0)*
2. **Créer le 1er compte** sur l'app déployée (il devient automatiquement admin de l'organisation FISSA PIÈCE AUTO), puis les comptes préparateurs. *(P0)*
3. **Saisir 10 pièces réelles** + imprimer les étiquettes : c'est ce qui transforme le livrable en outil et fera remonter les vrais irritants terrain. *(P0)*

**Sprint A — Conformité (le seul risque réglementaire)**
3. 🟡 **Facture chantier sur la table `invoices`** — **implémentée** (19/08/2026) : RPC `create_invoice_for_intervention` (numéro séquentiel par org/année via `invoice_counters`, idempotent, lignes pièces + main d'œuvre, prix TTC → HT/TVA 20 % décomposées) + `PlanningView` réécrit (impression avec vrai numéro, totaux HT/TVA/TTC, mentions légales). Actif dès que la migration du point 1 est appliquée. Reste : SIRET/adresse/TVA intracom à saisir dans `organizations` (colonnes prêtes). *(P0)* — voir §5.
4. **Planning daté/heuré** complet (vue calendrier + statut). *(P1)*

**Sprint B — Fiabiliser**
5. ✅ Garde-fou CI sur les PR (`npm ci` + typecheck + build) — fait 19/08/2026, workflow `ci.yml`.
6. **Build iOS TestFlight** : débloquer côté compte Apple (droits de la clé App Store Connect, App ID `com.fissa.pieceauto`, certificat de distribution) — le code et le workflow ne sont pas en cause. *(P1)* — voir §10.
7. Upload photos direct (Supabase Storage) — aujourd'hui simple champ URL. *(P1)*
8. ✅ `useFirebase.ts`, `firebase.json`, `database.rules.json` supprimés + dépendance `firebase` retirée (−72 paquets) — fait 19/08/2026.
9. Pagination du stock (> 1000 pièces). *(P2)*

**Sprint C — Vente en ligne (modules 1 & 2)**
10. **Connecteurs marketplaces réels** : remplacer les stubs `TODO` de `publish-listing` par les appels API eBay + OVOKO. L'écran, les canaux et l'anti-survente sont déjà là ; il ne manque que la couche API. *(P1)*
11. Déployer l'edge `product-feed` (écrite, non déployée) ; LeBonCoin via connecteur tiers ; vitrine SEO. *(P2)*

---

## 7. Recommandation technique (demandée en session du 22/07/2026)

> Contexte : l'utilisateur a demandé « recommande-moi ». Voici l'orientation conseillée, avec justification.

### 7.1 Garder ce qui est bon

Le **frontend est moderne et bien choisi** : Vue 3 + Vite + Pinia + Tailwind + Capacitor. On **le conserve**. Le scanner (JsBarcode + html5-qrcode) et l'app native Capacitor sont adaptés au terrain. Pas de refonte frontend.

### 7.2 Décision structurante n°1 — Backend : migrer Firebase RTDB → Supabase ✅ VALIDÉE + SOCLE + APP BRANCHÉE (22/07/2026)

**Décision actée et exécutée : Supabase (PostgreSQL + Auth + Storage + Row Level Security).** Projet, schéma, RLS, fonctions métier en place (§3bis), et **app Vue branchée** (client + stores auth/stock/planning, build OK). Reste à migrer les stores secondaires et finaliser l'UI.

Pourquoi :
- Le métier est **relationnel** : pièces ↔ chantiers ↔ factures ↔ mouvements ↔ comptes ↔ publications marketplace. Postgres gère l'intégrité référentielle et les jointures.
- **Facturation & comptabilité** : numérotation séquentielle fiable, TVA, exports (FEC/Pennylane) simples en SQL.
- **Auth réelle** : Supabase Auth + **RLS** appliquent les droits par rôle *côté serveur*.
- **Multidiffusion** : les **Edge Functions** hébergent les appels aux API marketplaces et les webhooks entrants.
- Offre gratuite généreuse, migration progressive.

### 7.3 Décision structurante n°2 — Vente en ligne : moteur de MULTIDIFFUSION, pas une boutique classique

Reformulation du besoin (22/07/2026) : créer une annonce **une seule fois** dans FISSA STOCK et la **publier automatiquement** sur les marketplaces où FISSA a des comptes (LeBonCoin ; cible eBay, OVOKO, autres).

**État réel des canaux (vérifié 22/07/2026)** :
- **eBay** : API officielle **Sell / Inventory** complète → publication par programme. ✅ Automatisable proprement.
- **OVOKO** : API fournisseur (intégration à notre charge). Bonus : OVOKO **rediffuse lui-même vers eBay et Allegro** et gère une partie de la logistique. ✅ Automatisable.
- **LeBonCoin** : **pas d'API publique de dépôt d'annonces** pour les pièces → **connecteur de multidiffusion tiers** (AllYouCanPost / X-Studio) ou dépôt semi-manuel. ⚠️ Ne pas bloquer le projet dessus.

**Reco** : FISSA STOCK = **PIM / source de vérité** + une **couche « canaux »** (tables `sales_channels` / `publications` déjà créées). Démarrer par **eBay + OVOKO**. LeBonCoin en best-effort.

**⚠️ Point technique central — la survente** : pièce unique (qty 1) listée sur plusieurs plateformes → dès la vente sur un canal, **retrait immédiat des autres** (webhooks → `mark_piece_sold` → délistage). C'est LE vrai défi et la vraie valeur.

### 7.4 Architecture cible en une phrase

Une base **Supabase** unique, un **frontend Vue** unique décliné en 3 surfaces : (1) **site public** vitrine + moteur de multidiffusion, (2) **app interne** préparateurs/atelier (PWA + Capacitor), (3) **espace admin** (comptes, caisse, factures, reporting).

### 7.5 Récapitulatif des choix conseillés

| Sujet | Reco |
|-------|------|
| Frontend | Vue 3 + Vite + Pinia + Tailwind (conserver) |
| App native | Capacitor (conserver) |
| Backend/BDD | **Supabase (Postgres)** ✅ socle créé + app branchée |
| Auth | **Supabase Auth + RLS** par rôle |
| Fichiers/photos | Supabase Storage |
| Vente en ligne | **Multidiffusion** : eBay + OVOKO (API) d'abord, LeBonCoin via connecteur tiers ; vitrine SEO secondaire |
| Paiement | **TPE physique en magasin** ; en ligne = géré par chaque marketplace ; Stripe reporté |
| Hébergement web | Vercel / Netlify / Cloudflare Pages |
| Code-barres | JsBarcode + html5-qrcode (conserver) |
| Monitoring | Sentry (déjà dispo en MCP) |

---

## 8. Décisions

### 8.1 Décisions actées (22/07/2026)

1. ✅ **Backend** : migration vers **Supabase** — socle créé **et app branchée** (auth/stock/atelier, build OK), voir §3bis + `MIGRATION_SUPABASE.md`.
2. ✅ **Pièce ↔ chantier** : décompte du stock **dès l'ajout**, **retour au stock si désistement** — implémenté (base + store).
3. ✅ **TVA** : régime **TVA normale** → facturation avec TVA, numérotation séquentielle, mentions légales.
4. ✅ **Paiement** : **TPE physique en magasin** pour l'instant. Aucun compte de paiement en ligne créé → le paiement en ligne est géré par chaque marketplace ; passerelle (Stripe) reportée.
5. ✅ **Vente en ligne** : priorité au **moteur de multidiffusion marketplaces** (eBay + OVOKO d'abord, LeBonCoin via connecteur tiers). Voir §7.3.

### 8.2 Décisions encore à trancher

6. **LeBonCoin** : connecteur de multidiffusion tiers (lequel, budget) ou dépôt semi-manuel ?
7. **OVOKO** : l'utiliser comme canal **et** rediffuseur (eBay/Allegro), ou intégrer eBay en direct pour garder marge + relation client ?
8. **Vitrine/boutique directe** sur le domaine FISSA : à faire (SEO, vente directe) ou non prioritaire ?
9. **Multi-tenant** : valider le passage du schéma en multi-organisation **maintenant** (base vide, recommandé §1bis) — puis calendrier de la plomberie SaaS (billing, self-service).
10. **Étiquettes** : ajouter un QR code en complément du CODE128 (scan téléphone plus rapide et tolérant) ?
11. **Compatibilité véhicule** : passer de `compat` texte libre à des champs structurés marque/modèle/motorisation (voire données type TecDoc, payantes) ?

### 8.3 Standards à prévoir (suggestions actées comme backlog, 19/08/2026)

| Sujet | Détail | Priorité |
|-------|--------|----------|
| Inventaire tournant | Comptage par scan d'un rayon, écart théorique/réel automatique | Haute |
| Ordre de réparation signé | Devis accepté → OR signé client → facture (protection juridique atelier) | Haute |
| Garantie légale occasion | Vente pro→particulier : garantie légale de conformité 12 mois, à mentionner sur les factures | Haute (conformité) |
| Import en masse + étiquettes en lot | Indispensable pour les achats de lots d'occasion | Haute |
| Mode hors-ligne de l'app | File d'attente locale synchronisée (wifi d'entrepôt peu fiable) | Moyenne |
| Multi-site par exploitant | Table `sites`, stock par dépôt — schéma dès maintenant, UI plus tard | Moyenne |
| CGU/CGV + DPA RGPD du SaaS | Bloquant avant le premier exploitant tiers, pas avant | Basse aujourd'hui |

---

## 9. Glossaire métier

- **Préparateur** : opérateur qui démonte les véhicules et référence les pièces en stock.
- **Véhicule donneur** : véhicule d'où provient une pièce d'occasion.
- **Pièce « pour pièces »** : pièce vendue en l'état, non garantie fonctionnelle.
- **OEM** : référence constructeur d'origine (Original Equipment Manufacturer).
- **Chantier / intervention** : prestation atelier sur un véhicule client.
- **Chiffrage** : devis estimatif d'un chantier (pièces + main d'œuvre).
- **Désistement** : retrait d'une pièce d'un chantier → retour au stock.
- **Multidiffusion** : publication automatique d'une même annonce sur plusieurs marketplaces depuis une source unique.
- **Survente (overselling)** : vendre deux fois une pièce unique parce que le retrait n'a pas été propagé aux autres canaux.

---

## 10. État des chaînes de build & déploiement (19/10/2026)

| Chaîne | Workflow | État | Détail |
|--------|----------|------|--------|
| Validation PR | `ci.yml` | 🟢 | `npm ci` (strict lockfile) + `vue-tsc --noEmit` + `npm run build`. |
| Web / PWA (GitHub Pages) | `deploy.yml` | 🟢 | Déclenché sur push `main`. C'est la version utilisée sur le terrain (installable sur l'écran d'accueil iOS/Android). |
| iOS (TestFlight → App Store) | `ios-testflight.yml` | 🟢 **Premier build envoyé sur TestFlight le 19/10/2026** (run #14, 3 min) | Blocage de juillet résolu : contrat Apple accepté par le titulaire + clé API Admin + App ID + fiche app. Le workflow vérifie le compte Apple avant de compiler (`scripts/check-asc.mjs`), génère icônes/splash, ajoute les textes d'usage caméra, numérote les builds. Reste : testeurs TestFlight, captures, fiche App Store, soumission → `STORES_GUIDE.md` §1.8-1.9. |
| Android (Play Store) | `android-playstore.yml` | 🟡 **Nouveau, prêt** | Créé le 19/10/2026. Sans secret : APK debug installable + AAB. Avec keystore : AAB/APK signés. Avec compte de service : envoi automatique sur la piste interne. Reste côté Google : keystore, compte Play Console, fiche app → **`STORES_GUIDE.md` §2**. |

**Historique du blocage iOS** (5 échecs, 25→30/07/2026) — erreurs renvoyées par `xcodebuild -exportArchive` :

```
error: exportArchive Cloud signing permission error
error: exportArchive No profiles for 'com.fissa.pieceauto' were found
error: exportArchive No signing certificate "iOS Distribution" found
```

C'était un problème **de compte Apple, pas de code** : rôle de la clé API, App ID, fiche app, puis **contrat de licence Apple à accepter par le titulaire** (erreur `REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED`, propagation ≈ 1 h après acceptation). **Résolu le 19/10/2026** : build #14 archivé, signé (cloud signing) et envoyé sur TestFlight. Le workflow détecte chacun de ces manques avant de compiler. Procédure complète, secrets et dépannage : `STORES_GUIDE.md`.

---

## 11. Journal des mises à jour

| Date | Version | Auteur | Résumé |
|------|---------|--------|--------|
| 26/05/2026 | 1.0 | — | CAHIER_DES_CHARGES initial (repo) |
| 22/07/2026 | 2.0 | Session Cowork | Repositionnement autour des 5 fondamentaux ; analyse de l'existant Vue/Firebase ; recommandation technique (migration Supabase) ; identification de l'écart « déduction stock chantier » ; création de ETAT_PROJET.md + SCHEMA_PROJET.md |
| 22/07/2026 | 2.1 | Session Cowork | Décisions : migration Supabase **validée** ; logique pièce↔chantier (décompte à l'ajout, retour si désistement) |
| 22/07/2026 | 2.2 | Session Cowork | Décisions : **TVA normale**, **paiement TPE magasin**. Vente en ligne = **multidiffusion marketplaces** (eBay/OVOKO API, LeBonCoin via tiers) + anti-survente |
| 22/07/2026 | 2.3 | Session Cowork | **Socle Supabase créé** : projet `fissa-stock` (§3bis), 11 tables + RLS, 3 fonctions métier (déduction/retour/anti-survente), durcissement sécurité |
| 22/07/2026 | 2.4 | Session Cowork | **App Vue branchée sur Supabase** : client + stores auth/stock/planning, RPC exposés (`addPart`/`removePart`), types générés, 1er inscrit = admin, realtime, colonne `notes`. **Build de production vérifié OK.** Voir `MIGRATION_SUPABASE.md`. MAJ §2, §3, §4, §5, §6, §7, §8, §10 |
| 23/07/2026 | 2.5 | Session Cowork | **Encaissement comptoir** (`/panier`, RPC `checkout_sale` atomique : stock + vente + mouvements), **historique** sur `stock_movements`/`sales`, **gestion utilisateurs** (edge `admin-users`). Firebase retiré des stores. |
| 23/07/2026 | 2.6 | Session Cowork | **Multidiffusion** : tour de contrôle (`/multidiffusion`), 9 canaux, entités `sales_channels`/`publications`, edge `publish-listing` (connecteurs eBay/OVOKO en stubs lisant les secrets), edge `marketplace-webhook` anti-survente (`mark_piece_sold`). Voir `MULTIDIFFUSION.md`. |
| 23/07/2026 | 2.7 | Session Cowork | **Boutique publique** : `/boutique` + `/boutique/:id`, lecture anonyme scopée RLS (`pieces_read_public` : publiable + non archivée + stock>0), bouton « Publiable ». Edge `product-feed` (Google Shopping XML/CSV) écrite, non déployée. Voir `BOUTIQUE.md`. |
| 25/07/2026 | 2.8 | Session Cowork | **Hébergement web** : `.env.production` public commité (URL Supabase + clé publishable) pour que `deploy.yml` produise un build connecté au backend. Site GitHub Pages : `https://yassinekdehbal-tech.github.io/fissa-stock/` (à activer : Settings → Pages → Source = GitHub Actions). Build prod vérifié : creds injectés dans le bundle, fallback SPA `404.html` OK. |
| 19/08/2026 | 2.9 | Session Claude Code | **Audit d'état** (code + Supabase + CI, pas seulement la doc). Constats : base de production **vide** (0 profil / 0 pièce → jamais mise en service) ; **facture non conforme** (`Date.now()`, table `invoices` inutilisée) ; **connecteurs marketplaces = stubs** ; **build iOS en échec** (cloud signing Apple) ; `PlanningView` en fait **déjà câblé** (la doc 2.4→2.8 disait le contraire). Correctifs : **lockfile resynchronisé** (`@supabase/supabase-js` absent depuis `99f1e71`, `npm ci` cassé) + **workflow `ci.yml`** (garde-fou `npm ci`/typecheck/build sur les PR). Feuille de route §6 réordonnée, §10 ajoutée. |
| 19/08/2026 | 3.0 | Session Claude Code | **Vision SaaS actée** (§1bis) : FISSA STOCK = solution multi-exploitant, FISSA PIÈCE AUTO = premier exploitant. Hiérarchie super-admin → admin exploitant → utilisateur → sous-utilisateur. Reco : **schéma multi-tenant maintenant** (base vide, migration triviale), plomberie SaaS (billing, self-service) après validation en magasin. Champ `source` (don/démontage/lot/grossiste/web), import en masse, backlog standards (§8.3 : inventaire tournant, OR signé, garantie légale occasion, offline, multi-site). Décisions 9-11 ouvertes (§8.2). |
| 19/08/2026 | 3.1 | Session Claude Code | **Exécution Sprint 0/A** : PR #2 mergée + déployée. **3 migrations multi-tenant écrites et versionnées** (`supabase/migrations/`) — ⚠️ à appliquer sur Supabase (permission requise). **Facture conforme implémentée** (RPC `create_invoice_for_intervention` + PlanningView : numéro séquentiel par org, HT/TVA/TTC, mentions légales, idempotence). Champ `source` (provenance) dans AddPieceView. **Firebase supprimé** (code + config + dépendance). `deploy.yml` passé à `npm ci`. Types Supabase complétés (`source`, RPC). |
| 19/10/2026 | 3.2 | Session Claude Code | **Chaînes stores** : workflow iOS refait (pré-vérification du compte Apple via l'API App Store Connect, icônes/splash auto, permissions caméra Info.plist, version/build auto) ; **chaîne Android créée** (`android-playstore.yml` : AAB/APK, signature par secrets, envoi Play Store optionnel) ; scripts `prepare-native.mjs`, `check-asc.mjs`, `generate-android-keystore.sh` ; **`STORES_GUIDE.md`** (procédure Apple + Google pas à pas). `ios/` et `android/` ignorés par git (régénérés en CI). Diagnostic confirmé : blocage iOS = rôle de la clé API Apple, pas le code. |
| 19/10/2026 | 3.3 | Session Claude Code | **Refonte visuelle** d'après la maquette : thème clair, barre latérale sombre + accent jaune FISSA, barre de recherche globale, système de styles partagé (`src/assets/main.css` : `.card`, `.btn`, `.input`, `.badge`…), icônes vectorielles (`AppIcon.vue`), nouvelles mises en page Dashboard / Stock / Ajout / Scanner (panier de sortie intégré), connexion, fiche pièce en consultation, toggle « visible sur la boutique » à l'ajout. **Page `/confidentialite`** (politique de confidentialité exigée par les stores). Toutes les autres pages converties au thème clair. Build + typecheck OK, vérification visuelle par captures Chromium (desktop + mobile). |
| 19/10/2026 | 3.4 | Session Claude Code | **Premier build iOS sur TestFlight** (run #14). Blocage levé après acceptation du contrat Apple par le titulaire (propagation ≈ 1 h). `check-asc.mjs` : codes d'erreur Apple par endpoint + liste des fiches app. **Refonte visuelle fusionnée et déployée** (PR #11). Chaîne Android en attente des 4 secrets keystore côté GitHub ; procédure Play Console en cours via Claude pour Chrome. |
| 19/10/2026 | 3.5 | Session Claude Code | **Interface mobile d'après les 12 maquettes validées** : en-tête sombre + barre d'onglets (Accueil · Stock · Scanner · Panier · Plus), menu secondaire, **ajout de pièce en 3 étapes** (référence scannable, stepper, résumé), **scanner** avec flash, fiche détectée inline et panier de sortie, **fiche produit** (`/piece/:id`, sortie de stock, modification, étiquette), **stock** en liste de cartes (catégories, état, tri), **panier de sortie** avec confirmation (date, utilisateur, lignes), **profil** (`/profil` : nom, mot de passe, notifications, espace Pièce/Mécanique), **mot de passe oublié** (e-mail Supabase). Panier **persistant** sur l'appareil. Desktop conservé (barre latérale + tableau). Écart assumé : 1 photo par pièce (le modèle de données n'en stocke qu'une). |
| 19/10/2026 | 3.6 | Session Claude Code | **Défilement dans l'app native** : l'en-tête et la barre d'onglets bougeaient avec le contenu sur iOS. Cause : la coque défilait avec la page (`fixed`/`sticky`) **et** la WebView gardait une marge native (`contentInset: automatic`) déplaçant tout l'écran. Correctif : coque à hauteur d'écran où seule la zone `#app-scroll` défile (PR #15), `contentInset: never` + verrouillage `html/body` quand l'app interne est affichée. Builds iOS 15 (visuel) et 16 (coque) sur TestFlight ; build 17 = correctif complet. |
| 20/10/2026 | 3.7 | Session Claude Code | **Deux marquages de pièce** à l'étape 3 de l'ajout : étiquette code-barres à imprimer **ou** référence écrite à la main (écran dédié : référence en grand + conseils d'écriture ; choix mémorisé sur l'appareil ; les deux options aussi sur la fiche produit). **Scanner** : nouvel onglet « Réf. écrite » (photo de l'inscription, lecture OCR Tesseract.js chargée à la demande, texte corrigeable), correspondance exacte tolérante aux séparateurs et au n° OEM, et **pièces proches proposées** pour sélection manuelle quand la lecture est incertaine (distance d'édition pondérée par les confusions O/0, I/1, S/5, B/8…), y compris en saisie manuelle et pour un code-barres inconnu. Lecture OCR à valider sur appareil (téléchargement du moteur ≈ 10 Mo à la première utilisation, puis cache). |
| 20/10/2026 | 3.8 | Session Claude Code | **Catégories paramétrables par l'administrateur** (Paramètres → Catégories, aussi dans la barre latérale) : libellé, **code à 2 lettres sûres** (sans I, O, Q ; B/S/Z/G déconseillées avec avertissement), couleur, ordre, archivage ; suppression refusée si des pièces l'utilisent. Migration appliquée sur Supabase (`categories`, `pieces.cat` enum → texte + clé étrangère, `ref_counters`, fonctions `format_piece_ref` / `next_piece_ref_for` / `peek_piece_ref`, trigger `pieces_assign_ref`, catégories par défaut MT · CA · TA · TR · EL · AU, seed automatique pour toute nouvelle organisation). **Référence générée** à l'ajout : code + numéro sur 4 positions (`MT0142`, affichée « MT 0142 »), 6 caractères jusqu'à 32 999 pièces par catégorie (lettre sûre en tête du numéro au-delà de 9 999), jamais recyclée, saisie manuelle toujours possible (choix mémorisé). Testé en base : MT0001, MT0002, saisie manuelle `mt0003` → MT0003, puis MT0004. NB : `drop type piece_category` bloque sur l'instance hébergée, type orphelin laissé en place. |
| 17/11/2026 | 3.9 | Session Claude Code | **Comptes employés sans e-mail.** Le champ « Identifiant » de l’écran Utilisateurs était envoyé tel quel à Supabase Auth, qui refusait tout ce qui n’est pas une adresse e-mail, et l’écran affichait « Identifiant déjà utilisé » pour n’importe quel échec. Désormais : identifiant court (`jean.dupont`) **ou** e-mail ; pour un identifiant court, l’edge `admin-users` crée le compte Auth avec une adresse technique dérivée de celle de l’admin (`admin+jean.dupont@domaine`, aucun mail envoyé) et stocke l’identifiant dans `profiles.username` ; connexion par identifiant via la RPC `login_email_for_username` (migration `20261117600001_username_login.sql`, index unique `(org_id, lower(username))`) ; les vrais messages d’erreur de la fonction sont affichés. « Mot de passe oublié » reste réservé aux comptes avec e-mail (l’admin change le mot de passe depuis Utilisateurs). |
| 17/11/2026 | 3.10 | Session Claude Code | **Correctifs après test en conditions réelles** (compte préparateur créé, flux ajout → étiquette → scanner → panier → sortie → caisse validé). (1) **Alertes stock** : seuil par défaut 0 au lieu de 1 (migration `20261117600002_threshold_default_zero.sql`, pièces existantes remises à 0) ; alerte seulement en rupture sauf seuil saisi — avant, toute pièce à 1 exemplaire était « en alerte ». (2) **Session fantôme** : la déconnexion ne touche plus que l’appareil courant (`scope: 'local'`) ; au chargement la session est vérifiée auprès du serveur et un 401 de l’edge `admin-users` renvoie à l’écran de connexion. (3) **Autofill** : `autocomplete="off"` / `new-password` sur Créer / Modifier un compte (Chrome pré-remplissait l’e-mail et le mot de passe de l’admin). |
| 17/11/2026 | 3.11 | Session Claude Code | **Sous-catégories** (`subcategories` par organisation et catégorie, migration `20261117600003_subcategories.sql`, 80 familles classiques pré-chargées : alternateur, démarreur, turbo, pare-chocs, triangle…) et colonne `pieces.subcat` (libellé libre). Formulaire d’ajout : puces de sous-catégories + désignations les plus saisies non encore listées + saisie libre, enregistrable dans la liste par un magasinier ; la désignation se pré-remplit avec la sous-catégorie. **Champs nettoyés** : « Compatibilités » fusionné dans « Véhicule(s) compatible(s) », « Seuil d’alerte » retiré de l’ajout (reste dans la modification), Fournisseur / Véhicule donneur remplacés par un seul champ d’origine affiché selon la provenance. Stock : recherche et filtre par sous-catégorie ; fiche : badge ; export CSV ; admin : gestion des sous-catégories depuis Catégories (ajout, archivage, suppression, suggestions d’après les désignations). |
| 19/11/2026 | 3.12 | Session Claude Code | **Domaine + hébergement Vercel + vision portail.** `fissa.fr` n'est pas achetable (déposé 2004 par un tiers, expire 11/2027) et `fissa.com` est à 76 000 $ sur Afternic → **`fissagroupe.fr` acheté chez OVH** (DNS OVH `dns103/ns103.ovh.net`). Vision actée : portail **FISSA GROUPE** à la racine (FISSA PIÈCE AUTO `/pieces`, FISSA AUTO `/autos`, FISSA MÉCANIQUE AUTO `/garage`) en **site pré-rendu** séparé pour le SEO (une pièce du stock = une page générée, le site est un canal de multidiffusion), lancement en 3 phases ; **FISSA STOCK reste l'intranet sur `stock.fissagroupe.fr`**. Fait : projet Vercel `fissa-stock` relié au repo (intégration GitHub étendue au dépôt), déploiement prod OK sur `fissa-stock.vercel.app`, domaine `stock.fissagroupe.fr` rattaché. Code rendu indépendant du chemin : `vite.config.ts` sert à la racine quand `VERCEL=1` (sinon `/fissa-stock/` pour GitHub Pages), `vercel.json` (rewrites SPA + cache immutable), `manifest.json` depuis `public/` avec `start_url`/`scope` relatifs, `product-feed` pointe par défaut sur `https://fissagroupe.fr`. DNS OVH posé : `stock` et `www` en CNAME `cname.vercel-dns.com.`, apex `A 216.198.79.1` (MX/SPF OVH conservés) ; certificats Vercel émis ; **`https://stock.fissagroupe.fr` répond** (HTTP→HTTPS 308). `fissagroupe.fr` et `www` sont rattachés au projet `fissa-stock` avec une **redirection 307 temporaire vers `stock.`** jusqu'au portail. Reste : Supabase Auth (Site URL `https://stock.fissagroupe.fr`, Redirect URLs `https://stock.fissagroupe.fr/**`), site public phase 1 (déplacer alors l'apex et `www` vers le projet du portail). |
| 19/11/2026 | 3.13 | Session Claude Code | **Portail public FISSA GROUPE en ligne sur `https://fissagroupe.fr`** (phase 1). Dossier `site/` : Astro 5 en rendu serveur (adaptateur Vercel), Tailwind 4, lit Supabase avec la clé publishable (RLS anon). Pages : accueil (3 entrées + recherche + Connexion vers l'intra), `/pieces` (catalogue SSR, recherche ref/nom/véhicule/OEM, filtre catégorie), `/pieces/<slug>-<uuid>` (fiche, canonique, JSON-LD Product + fil d'Ariane, **410** si vendue, `/boutique/:id` → 301), `/autos` (dépôt-vente), `/garage` (prestations + devis, JSON-LD AutoRepair), mentions légales, confidentialité, `sitemap.xml` dynamique, `robots.txt`. Formulaire de demande sans JS → `POST /api/lead` → table **`public.leads`** (migration `20261119800001_leads.sql`, insertion anon / lecture exploitant) — migration **appliquée** le 19/11/2026, formulaire testé de bout en bout (envoi navigateur → ligne dans `leads`). Le contrôle d'origine intégré d'Astro (`checkOrigin`) refusait tous les envois derrière Vercel : remplacé par une comparaison Origin/Referer ↔ `x-forwarded-host` dans `/api/lead`. Projet Vercel `fissa-groupe` (`prj_kz1MKfLyIDKHE3kivcme00Iv9v67`, rootDirectory `site`) ; `fissagroupe.fr` et `www` (308 → apex) déplacés dessus, `stock.` reste sur `fissa-stock`. À compléter : coordonnées dans `site/src/config.ts` (téléphone, adresse, SIRET, e-mail à créer chez OVH), écran « Demandes » dans FISSA STOCK pour lire `leads`, déploiement de l'edge `product-feed` (liens → `/pieces/<id>`). Build local : rollup en WebAssembly (`overrides` dans `site/package.json`) car le binaire natif est bloqué par la stratégie Windows du poste. |

| 18/11/2026 | 3.12 | Session Claude Code | **Multidiffusion opérationnelle** (PR #19). Étape « Mettre en ligne » en fin de référencement + bloc « Mise en ligne » sur la fiche pièce (panneau `PiecePublishPanel`, réutilisé par l’écran Multidiffusion) ; canaux à dépôt manuel (LeBonCoin, Facebook…) : « Marquer déposée » (lien de l’annonce) puis « Vendue ici ». **Connecteur eBay réel** (`supabase/functions/_shared/ebay.ts` : publication, retrait, import des commandes, n° de suivi). **Commandes en ligne** (`/commandes`, table `marketplace_orders`, RPC idempotente `record_marketplace_sale`) : expédition (transporteur, suivi transmis à eBay), encaissement suivi par commande, synchro eBay. Correctif : `mark_piece_sold` échouait sur un cast `publication_status` (le délistage automatique n’avait jamais fonctionné). OVOKO : pas d’API vendeur publique, accès à demander (voir `MULTIDIFFUSION.md`). |
| 19/11/2026 | 3.13 | Session Claude Code | **Pièces NEUVES / OCCASION** (migration `20261119700001_piece_condition_photos_suppliers.sql`). Choix du type en tête du référencement : **neuve** → provenance = fournisseur (table `suppliers`, puces + ajout à la volée, gestion admin dans Paramètres → Fournisseurs), état « Neuf » ; **occasion** → démontage / don / réutilisation / lot, état, véhicule donneur. **Photos** : galerie `pieces.photos` (`photo` = principale) avec emplacements guidés, **3 angles obligatoires pour une occasion** (vue d’ensemble, autre angle, référence/défauts). **Recherche comptoir** : nouveaux champs `supplier_ref` (référence article du fournisseur) et `ean` (code-barres emballage, scannable) ; recherche Stock et scanner sur toutes les références (interne, OEM, fournisseur, EAN) séparateurs ignorés, mots-clés multiples. eBay : état NEW / galerie ; flux produit : `condition` new/used + images additionnelles. |
| 19/11/2026 | 3.14 | Session Claude Code | **Disponibilité au comptoir & tarifs fournisseurs** (migration `20261119700002_supplier_catalog.sql`). Écran `/disponibilite` : une référence (OEM, fournisseur, EAN, PartsLink24…) ou des mots-clés → pièces en stock chez nous (neuves / occasion, panier) puis lignes des **catalogues fournisseurs importés** (`supplier_catalog`, RPC `search_supplier_catalog` : référence exacte, EAN, préfixe, désignation) avec prix net / public et lien vers le site fournisseur ; **« Associer cette référence à une pièce »** (`pieces.alt_refs`, reconnues ensuite partout). Import des fichiers tarifs Excel / CSV (Paramètres → Fournisseurs → Tarif, colonnes reconnues d'après les en-têtes, correspondance mémorisée, dépendance `xlsx`). Fournisseurs : lien de recherche `{ref}`. Audit des portails MGA / Otto'Go / Auto Partner et marche à suivre : `FOURNISSEURS.md`. eBay : bouton « Configurer eBay » (politiques, lieu d'expédition, portée `sell.account`). || 20/11/2026 | 3.15 | Session Claude Code | **Écran « Demandes »** (`/demandes`) : les formulaires du portail fissagroupe.fr (table `leads`) sont enfin lisibles dans FISSA STOCK. Liste du plus récent au plus ancien, filtres par statut (Nouvelles par défaut / Traitées / Archivées / Toutes) et par type (Devis atelier / Véhicule / Pièce / Contact), recherche ; fiche en modale avec téléphone et e-mail cliquables (`tel:` / `mailto:`), véhicule, message, page d’origine et lien vers la fiche pièce interne quand la demande vient d’une fiche du catalogue ; boutons Marquer traitée / Archiver / Rouvrir, suppression réservée aux admins (RLS). Compteur de nouvelles demandes sur le tableau de bord (carte « Demandes du site ») et dans la barre latérale (entrée « Demandes », visible par tous). Store `src/stores/leads.ts`, type `Lead`, table `leads` ajoutée aux types Supabase, icônes `inbox` / `phone`. Migration `20261120800001_leads_realtime.sql` (table `leads` dans la publication realtime) **appliquée** le 20/11/2026. Typecheck + build OK ; demandes de test insérées puis supprimées ; vérification visuelle connectée à faire. |
| 26/11/2026 | 3.15 | Session Claude Code | **Socle des retours + retours fournisseur** (3 migrations `202611269000xx` et `20261127900001_retours_grants`, **appliquées en production le 27/11/2026** ; application en ligne le 02/12/2026, demande de fusion n° 23). Socle : permissions `responsable` et `livreur` ; réceptions `stock_receipts` (prix d'achat HT, n° de BL, hors de `pieces` qui est lisible en anonyme) et RPC `receive_stock` ; numérotation par type de document `doc_counters` (FACT / DEV / AV / T / BR, remplace `invoice_counters`) ; n° de ticket sur chaque vente (`sales.number`) ; journal de caisse `cash_entries` alimenté par `checkout_sale`, écran Caisse rebranché dessus. **Retours fournisseur** : bons `supplier_returns` / `supplier_return_lines`, pièce sortie du stock vendable dès la décision (mouvement `retour-fournisseur`), validation de chaque pièce par le livreur (scan ou saisie), remise avec photo du bon tamponné (bucket privé `documents`), refus (retour en stock ou perte), solde par avoir ou remboursement, avoirs en attente par fournisseur, export Excel mensuel, bon imprimable. Écrans `/retours-fournisseur` et `/retours-fournisseur/:id`, actions « Réceptionner » et « Retour au fournisseur » sur la fiche pièce. 90 vérifications SQL sur Postgres en mémoire (`supabase/tests/`). Suite et décisions ouvertes : `RETOURS.md`. |
| 02/12/2026 | 3.16 | Session Claude Code | **Retours client et garantie** (étape 3 du chantier retours ; migrations `20261202900001_customer_returns_enums.sql` et `20261202900002_customer_returns.sql`, **appliquées en production le 02/12/2026**, application en ligne le même jour, demande de fusion n° 26). Retour rattaché au ticket `T-…`, quantité plafonnée au vendu moins le déjà revenu ; deux parcours, retour commercial (refusable, bloqué par catégorie via `categories.returns_blocked`, dérogation tracée d'un responsable) et garantie ; quatre sorts par pièce (remise en vente, mise de côté pour contrôle, renvoi au fournisseur sur un bon `BR-…`, rebut) ; remboursement plafonné au prix payé, écrit au journal de caisse (`remboursement-client`) ; annulation avec contre-passation. Tables `customer_returns` / `customer_return_lines`, RPC `customer_return_create` / `_resolve` / `_cancel`, numérotation `RC-`. Écran `/retours-client`, réglage du blocage dans `/categories`, rappel au tableau de bord. 79 vérifications SQL (`supabase/tests/retours-client.test.mjs`). Détail et limites : `RETOURS.md` §8. |
| 02/12/2026 | 3.17 | Session Claude Code | **Devis atelier, réservation, liste « à commander »** (étape 4 du chantier retours ; migrations `20261202900003_atelier_enums.sql` et `20261202900004_atelier_devis.sql`, **écrites et testées, pas encore appliquées en production ni déployées**). Décisions du 02/12/2026 : « réservée puis sortie » remplace la règle du 22/07/2026 ; acompte facultatif. Un chantier commence par un devis `DEV-…` qui ne bloque rien ; accepté, il réserve les pièces (`pieces.reserved`, `pieces.qty` reste le vendable) et le manquant part dans l’onglet « à commander », groupé par fournisseur ; la pose sort la pièce du stock ; refus ou annulation libère tout. Pièces hors stock, main d’œuvre, acompte et règlement en caisse, facture reprenant la main d’œuvre, impression du devis. Écritures par RPC `intervention_*` uniquement. Écrans : `PlanningView.vue` réécrit, `InterventionModal.vue`, `ToOrderList.vue`, `utils/workshopPrint.ts`. Tests : `supabase/tests/atelier.test.mjs` (112 vérifications). Détail dans `RETOURS.md` §9 |

---

*Fin du document. Voir `SCHEMA_PROJET.md` pour le détail des pages, fonctions et modèle de données.*
