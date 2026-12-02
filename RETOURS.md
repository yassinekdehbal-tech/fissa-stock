# Retours fournisseur, retours client, pièces de l'atelier — FISSA STOCK

> Document de pilotage du chantier « retours ». Il décrit ce qui est construit, les
> règles retenues, les décisions encore ouvertes et la suite prévue.
> Dernière mise à jour : 02/12/2026.

## 1. Pourquoi

Trois flux font sortir ou revenir une pièce autrement que par une vente, et tous
finissent par toucher le fournisseur ou la caisse :

1. **Retour fournisseur** — une pièce commandée par erreur repart ; le fournisseur doit
   un avoir ou un remboursement. Avant ce chantier, la seule trace était un papier.
2. **Retour client** — une pièce vendue revient ; il faut la réintégrer et rembourser.
3. **Atelier** — un devis réserve des pièces, en commande d'autres, puis les consomme.

Ils sont construits dans cet ordre, sur un socle commun.

| Étape | Contenu | État |
|---|---|---|
| 1 | Socle : permissions, réceptions (prix d'achat, BL), n° de ticket, journal de caisse, numérotation par type de document | **En ligne** depuis le 02/12/2026 (base depuis le 27/11/2026) |
| 2 | Retours fournisseur | **En ligne** depuis le 02/12/2026 (base depuis le 27/11/2026) |
| 3 | Retours client et garantie | À faire |
| 4 | Devis atelier, réservation, liste « à commander » | À faire |
| 5 | Rapprochement à la réception, avancement par rubrique, notifications client | À faire |

## 2. Mise en service

Les migrations passent **avant** l'application : le nouveau code lit des tables et des
colonnes qui doivent déjà exister.

1. **Fait le 27/11/2026.** Migrations appliquées, dans l'ordre, sur le projet Supabase
   `fissa-stock` :
   - `supabase/migrations/20261126900001_socle_retours.sql`
   - `supabase/migrations/20261126900002_supplier_returns.sql`
   - `supabase/migrations/20261126900003_documents_storage.sql`
   - `supabase/migrations/20261127900001_retours_grants.sql` (droits d'exécution resserrés
     sur `assign_sale_number` et `norm_ref`, signalés par l'audit de sécurité Supabase)
2. **Fait le 02/12/2026.** Branche fusionnée (demande de fusion n° 23), application déployée
   par Vercel sur `stock.fissagroupe.fr`.
3. **Reste à faire.** Dans **Utilisateurs**, cocher « Livreur » et « Responsable » sur les
   comptes concernés.

Les migrations sont additives : l'application actuellement en ligne continue de
fonctionner. Elles ont repris l'existant : les 5 ventes sont numérotées `T-2026-00001` à
`T-2026-00005` et reportées au journal de caisse (2 290,00 €, égal au total des ventes).
À partir de maintenant, chaque vente comptoir reçoit son numéro de ticket et sa ligne de
caisse, même avec l'ancienne version de l'application.

Contrôles faits en production après application : empreinte des 21 fonctions et des
5 tables identique à celle des fichiers testés ; parcours complet (réception, mise en
retour, scan refusé puis accepté, remise, refus, remboursement, vente) joué avec le compte
administrateur dans une transaction annulée, sans aucune donnée laissée en base.

Reste à contrôler depuis l'application en ligne, avec un vrai compte : un retour complet sur
une pièce de test, dont l'envoi de la photo du bon tamponné et le retrait de l'annonce quand
le stock tombe à zéro.

## 3. Socle

### Permissions

| Permission | Qui | Ce qu'elle ouvre |
|---|---|---|
| `responsable` | personne de confiance | pointage des avoirs fournisseur ; demain, dérogation sur un retour client bloqué |
| `livreur` | livreur | validation par scan et remise des retours au fournisseur |

L'administrateur a toutes les permissions. Un utilisateur ne peut pas se les attribuer
(trigger `guard_profile_role`).

### Réceptions — table `stock_receipts`

Prix d'achat unitaire HT et n° de BL ou de facture de chaque approvisionnement.

- **Rangées à part de `pieces`** : la table `pieces` est lisible par le rôle anonyme
  (boutique, portail public). Un prix d'achat n'a rien à y faire. `stock_receipts` n'est
  lue que par l'administrateur, les magasiniers et les responsables.
- Saisie au référencement (étape « Stock et tarif », bloc « Achat », facultatif) et à
  chaque réapprovisionnement (fiche pièce → **Réceptionner**, RPC `receive_stock` :
  quantité, mouvement `ajout` et réception en une transaction).
- Les mouvements de stock ne portent jamais le prix d'achat (ils sont lus par toute l'équipe).

### Numérotation — table `doc_counters`

Une série continue par organisation, par type et par année : `FACT-`, `DEV-`, `AV-`
(factures, devis, avoirs, table `invoices`), `T-` (tickets de vente), `BR-` (bons de
retour fournisseur). Remplace `invoice_counters`, dont les valeurs sont reprises.

### Ticket de vente — `sales.number`

Chaque vente comptoir reçoit un numéro `T-2026-00042`, affiché à la validation du
panier, dans l'historique et en caisse. C'est lui qui rattachera un retour client à sa vente.

### Journal de caisse — table `cash_entries`

Une ligne par encaissement ou décaissement, montant signé. Écrit uniquement par les RPC :
la vente comptoir (`checkout_sale`, montant remisé) et le remboursement fournisseur.
L'écran **Caisse** additionne ce journal. Les types `remboursement-client`, `acompte` et
`reglement` sont prévus pour les étapes 3 et 4.

## 4. Retours fournisseur

### Le trajet d'une pièce

```
Décision de retour ──► À RETOURNER ──► REMIS ──► SOLDÉ
(fiche pièce ou        pièce sortie    livreur    avoir reçu
 « Nouveau retour »)   du vendable     a scanné   et pointé
                            │              │
                            │              └─ pièce refusée ─► retour en stock, ou perte
                            └─ annulation ─► retour en stock
```

- **Sortie du vendable dès la décision.** La quantité est décomptée tout de suite
  (mouvement `retour-fournisseur`), sans attendre le livreur : la pièce ne peut plus être
  vendue au comptoir ni en ligne. Si le stock tombe à zéro, l'annonce est retirée des
  canaux où elle est publiée.
- **Un bon par fournisseur.** Une pièce mise en retour rejoint le bon en préparation de
  son fournisseur ; sinon un bon `BR-…` est créé.
- **Validation par le livreur.** Sur le bon, il scanne ou tape la référence de chaque
  pièce (référence interne, référence fournisseur, EAN, n° OEM ; séparateurs ignorés).
  Une référence absente du bon est refusée. La remise n'est possible que si tout est validé.
- **Preuve.** À la remise : nom de la personne au comptoir du fournisseur, n° d'accord de
  retour, photo du bon tamponné (bucket privé `documents`, lien signé).
- **Refus.** Après la remise, une pièce non reprise revient en stock ou passe en perte ;
  elle sort de l'avoir attendu.
- **Solde.** Avoir (n°, montant, date, facture où il est déduit), remboursement (inscrit
  en caisse) ou clôture sans avoir. L'écart avec l'attendu est affiché : frais de retour,
  décote.
- **Pièce jamais référencée.** Une pièce reçue par erreur et renvoyée sans entrer en
  stock se suit par une ligne « hors stock », sans mouvement.

### Suivi et pointage

- Écran **Retours fournisseur** : bons à remettre, **avoirs en attente** (montant total et
  par fournisseur, ancienneté, alerte au-delà de 30 jours), reçu du mois.
- Filtres par état, fournisseur, mois, recherche ; **export Excel** de la liste affichée,
  une ligne par pièce, à rapprocher du relevé du fournisseur.
- Tableau de bord : rappel des avoirs en attente. Fiche pièce : quantité en retour.
- Bon imprimable, avec ou sans prix, à faire tamponner.

### Qui fait quoi

| Action | Admin | Magasinier | Responsable | Livreur |
|---|---|---|---|---|
| Mettre une pièce en retour, retirer, annuler | oui | oui | oui | non |
| Valider par scan, confirmer la remise, saisir un refus | oui | oui | oui | oui |
| Solder (avoir, remboursement), rouvrir | oui | non | oui | non |
| Voir les prix d'achat à l'écran | oui | oui | oui | non |

### Données

- `supplier_returns` : le bon (numéro, fournisseur, état, remise, avoir).
- `supplier_return_lines` : les pièces (quantités retournée, validée, refusée ; prix
  d'achat ; BL d'origine ; motif).
- Écriture par RPC uniquement : `supplier_return_add`, `_remove_line`, `_cancel`, `_scan`,
  `_handover`, `_update`, `_refuse_line`, `_settle`, `_reopen`.

## 5. Choix faits par défaut, à confirmer

Ces points ont été tranchés pour avancer. Chacun se change sans reprise des données.

1. **Livreur** : un compte à lui, limité. Le scan fonctionne aussi depuis l'appareil du
   magasin avec un compte magasinier.
2. **Responsable** : une permission à part, distincte de l'administrateur.
3. **Achats** : pas de module de factures fournisseur. On saisit l'avoir sur le retour et
   on exporte l'état mensuel.
4. **Solde** : réservé à l'administrateur et aux responsables, pas aux magasiniers.

Deux décisions restent ouvertes, elles concernent l'étape 4 :

5. **Réservation atelier** : abandonner la règle du 22/07/2026 (ajouter une pièce à un
   chantier la décompte aussitôt) pour « réservé à la validation du devis, sorti à l'utilisation ».
6. **Notifications client** : e-mail seul au début, ou SMS dès le départ (coût par envoi).

## 6. Limites connues

- Une annonce retirée parce que le stock est tombé à zéro n'est pas republiée si le
  retour est annulé ou refusé : à relancer depuis la fiche pièce.
- Une vente au comptoir ne retire pas l'annonce en ligne (comportement antérieur, hors
  de ce chantier).
- L'export Excel et l'impression du bon s'utilisent sur ordinateur ; ils ne sont pas
  vérifiés dans l'application iOS.
- Le nom du fournisseur et la référence fournisseur d'une pièce publiée restent lisibles
  par le rôle anonyme (colonnes de `pieces`). Le prix d'achat, lui, ne l'est pas.

## 7. Tests

`supabase/tests/retours.test.mjs` rejoue les migrations (hors stockage) sur un Postgres en mémoire
(réplique minimale du schéma dans `supabase/tests/base.sql`) et déroule 90 vérifications :
reprise des données, ticket, caisse, numérotation, réception, mise en retour, scan,
remise, refus, solde, cohérence du stock, cloisonnement entre organisations, droits.

```
npm install --no-save @electric-sql/pglite
node supabase/tests/retours.test.mjs
```

La migration du bucket `documents` n'est pas couverte (schéma `storage` propre à Supabase).

## 8. Suite : étape 3, retours client

- Retour rattaché au ticket `T-…`, quantité plafonnée à ce qui a été vendu moins ce qui
  est déjà revenu.
- Trois issues : remise en vente, mise de côté pour contrôle, renvoi au fournisseur
  (ligne `retour-client` d'un bon de retour).
- Blocage par catégorie (pièces électriques), dérogation tracée d'un responsable.
- **Deux parcours distincts** : retour commercial, refusable ; garantie pour défaut, qui
  ne se refuse pas au motif de la catégorie. Les ventes à distance ouvrent en plus un
  droit de rétractation. Règles à valider avec le comptable ou un juriste.
- Remboursement au journal de caisse (`remboursement-client`), avoir `AV-…` si la vente
  était facturée.
