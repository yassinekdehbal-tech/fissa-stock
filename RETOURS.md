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
| 3 | Retours client et garantie | **En ligne** depuis le 02/12/2026 |
| 4 | Devis atelier, réservation, liste « à commander » | **En ligne** depuis le 04/12/2026 (voir §9) |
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

### Étape 3, retours client

Même ordre : la base d'abord, l'application ensuite.

1. **Fait le 02/12/2026.** Migrations appliquées, dans l'ordre :
   `supabase/migrations/20261202900001_customer_returns_enums.sql` puis
   `supabase/migrations/20261202900002_customer_returns.sql`. Elles sont additives ;
   la seconde bloque d'office le retour commercial de la catégorie « Électricité ».
2. **Fait le 02/12/2026.** Branche fusionnée (demande de fusion n° 26), application
   déployée par Vercel sur `stock.fissagroupe.fr`.
3. **Fait le 02/12/2026.** Essai depuis l'application en ligne, avec le compte
   administrateur, sur la pièce de test `AU0001` : vente `T-2026-00009` (2 pièces, 2,00 €),
   retour commercial `RC-2026-00001` remis en vente et remboursé en espèces, puis annulé ;
   garantie `RC-2026-00002` mise de côté, remboursée par carte, puis triée « remise en
   vente ». Stock, caisse et historique contrôlés en base après chaque geste.

Contrôles faits en production après application : empreinte des 7 fonctions identique à
celle des fichiers testés ; droits d'exécution retirés au rôle anonyme ; retour complet
(reprise avec remboursement, dépassement de quantité refusé, annulation, garantie mise de
côté puis triée, appel sans session refusé) joué avec le compte administrateur dans une
transaction annulée, sans aucune donnée laissée en base. Le blocage par catégorie n'a pas
pu y être essayé : aucune pièce électrique n'a encore été vendue au comptoir.

L'essai en ligne laisse en production la vente `T-2026-00009`, les retours `RC-2026-00001`
(annulé) et `RC-2026-00002`, et quatre lignes de caisse du 02/12/2026 (solde + 1,00 €).
La pièce `AU0001` est de nouveau archivée, stock à zéro. Restent à essayer : le renvoi au
fournisseur et le rebut depuis le tri, un compte vendeur, un compte magasinier.

### Étape 4, devis atelier

Même ordre que pour les étapes précédentes : la base d'abord, l'application ensuite.

1. **Fait le 04/12/2026.** Migrations appliquées, dans l'ordre :
   `supabase/migrations/20261202900003_atelier_enums.sql` puis
   `supabase/migrations/20261202900004_atelier_devis.sql`. La base ne contenait aucun
   chantier ni aucune facture : le changement de règle n'a touché aucune donnée.
2. **Fait le 04/12/2026.** Branche fusionnée (demande de fusion n° 28), application
   déployée par Vercel sur `stock.fissagroupe.fr`.
3. **Fait le 05/12/2026.** Essai depuis l'application en ligne, avec le compte
   administrateur, sur la pièce de test `AU0001` : devis `DEV-2026-00001` (2 pièces du
   stock pour 1 en rayon, 1 pièce hors stock, 1 ligne de main-d'œuvre, 4,00 €), accepté avec
   1,00 € d'acompte en espèces ; liste « à commander » (pièce marquée commandée, pièce hors
   stock marquée reçue, réception `BL-TEST-004` puis « Réserver ») ; chantier démarré, une
   pose, fin de chantier avec sortie des pièces encore réservées ; solde de 3,00 € par
   carte ; facture `FACT-2026-00001`. Stock, caisse et historique contrôlés en base après
   chaque geste.

Contrôles faits en production après application : empreinte des 27 fonctions identique à
celle des fichiers testés ; aucune fonction de l'atelier exécutable par le rôle anonyme ;
parcours complet (devis, écritures directes refusées, acceptation avec acompte, pièce à
commander, réception, pose et annulation d'une pose, fin de chantier, trop-perçu refusé,
règlement, facture, suppression refusée, appel sans session refusé) joué avec le compte
administrateur dans une transaction annulée, sans aucune donnée laissée en base.

L'essai en ligne laisse en production le chantier `DEV-2026-00001` (terminé, réglé,
facturé), la facture `FACT-2026-00001`, une réception `BL-TEST-004` et deux lignes de
caisse du 05/12/2026 (solde + 4,00 €). La pièce `AU0001` est de nouveau archivée, stock à
zéro. Restent à essayer : l'impression du devis et de la facture (la fenêtre d'impression
n'a pas pu être relue pendant l'essai), le refus et l'annulation d'un chantier, le
remboursement, un compte magasinier, un compte responsable.

## 3. Socle

### Permissions

| Permission | Qui | Ce qu'elle ouvre |
|---|---|---|
| `responsable` | personne de confiance | pointage des avoirs fournisseur ; dérogation sur un retour client bloqué, tri des pièces reprises, annulation d'un retour client |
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
retour fournisseur), `RC-` (retours client). Remplace `invoice_counters`, dont les valeurs sont reprises.

### Ticket de vente — `sales.number`

Chaque vente comptoir reçoit un numéro `T-2026-00042`, affiché à la validation du
panier, dans l'historique et en caisse. C'est lui qui rattachera un retour client à sa vente.

### Journal de caisse — table `cash_entries`

Une ligne par encaissement ou décaissement, montant signé. Écrit uniquement par les RPC :
la vente comptoir (`checkout_sale`, montant remisé), le remboursement fournisseur et le
remboursement d'un client (`remboursement-client`, en négatif). L'écran **Caisse**
additionne ce journal. Les types `acompte` et `reglement` sont prévus pour l'étape 4.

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

Décisions prises le 02/12/2026 pour l'étape 4 :

5. **Réservation atelier** : « réservée puis sortie ». La règle du 22/07/2026 (ajouter une
   pièce à un chantier la décompte aussitôt) est abandonnée : la pièce est réservée quand
   le client accepte le devis, sortie du stock quand elle est posée.
5 bis. **Acompte** : facultatif. L'écran le propose à l'acceptation, sans l'imposer.

Une décision reste ouverte, elle concerne l'étape 5 :

6. **Notifications client** : e-mail seul au début, ou SMS dès le départ (coût par envoi).

Choix de l'étape 3, à confirmer eux aussi :

7. **Remboursement** : le vendeur rembourse seul, jusqu'au prix payé. Un responsable
   n'intervient que pour une catégorie bloquée ou une annulation.
8. **Catégories bloquées** : « Électricité » seulement au départ ; l'administrateur en
   ajoute ou en retire dans **Catégories**.
9. **Délai de retour** : aucun délai imposé par l'application, la décision reste au comptoir.
10. **Garantie** : la pièce reprise est mise de côté par défaut, jamais remise en vente
    sans avoir été regardée.

Choix de l'étape 4, à confirmer :

11. **Qui gère l'atelier** : administrateur, magasinier et responsable font tout (devis,
    acceptation, pose, encaissement, annulation). Rembourser un client est réservé à
    l'administrateur et aux responsables. Supprimer un devis est réservé à l'administrateur.
12. **Prix** : tout est saisi TTC, TVA à 20 %, pièces comme main d'œuvre. Le prix d'une
    pièce se modifie sur le devis sans toucher au prix du stock.
13. **Devis** : numéro `DEV-AAAA-NNNNN` attribué dès la création ; validité de 30 jours
    imprimée sur le document, non contrôlée par l'application.
14. **Fin de chantier** : refusée tant qu'une pièce reste à commander ou à recevoir.

## 6. Limites connues

- Une annonce retirée parce que le stock est tombé à zéro n'est pas republiée si le
  retour est annulé ou refusé : à relancer depuis la fiche pièce.
- Une vente au comptoir ne retire pas l'annonce en ligne (comportement antérieur, hors
  de ce chantier).
- L'export Excel et l'impression du bon s'utilisent sur ordinateur ; ils ne sont pas
  vérifiés dans l'application iOS.
- Le nom du fournisseur et la référence fournisseur d'une pièce publiée restent lisibles
  par le rôle anonyme (colonnes de `pieces`). Le prix d'achat, lui, ne l'est pas.
- Atelier : voir « Ce que l'étape ne fait pas » au §9.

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

`supabase/tests/retours-client.test.mjs` rejoue en plus les deux migrations de l'étape 3 et
déroule 79 vérifications : droits de chaque rôle, plafond des quantités, blocage par
catégorie et dérogation, les quatre sorts d'une pièce, tri après contrôle, plafond du
remboursement (remise, retours partiels, centime d'arrondi), caisse, annulation et ses
refus, pièce supprimée, cloisonnement entre organisations.

```
node supabase/tests/retours-client.test.mjs
```

Les écrans ont été parcourus dans un aperçu local à données factices (vendeur, responsable,
administrateur ; ordinateur et téléphone). Ils n'ont pas encore servi sur des données réelles.

`supabase/tests/atelier.test.mjs` rejoue en plus les deux migrations de l'étape 4 et déroule
112 vérifications : devis en préparation (rien de bloqué), écritures directes refusées,
acceptation avec acompte, pièces à commander, réception et réservation, pose et annulation
d'une pose, changements de quantité, encaissements et remboursements, fin de chantier,
facture, refus, annulation, réouverture, suppression, anciennes fonctions, droits.

```
node supabase/tests/atelier.test.mjs
```

Les écrans de l'atelier ont été parcourus dans le même aperçu local (administrateur ;
ordinateur et téléphone) : tableau, acceptation d'un devis avec acompte, liste « à
commander », fin de chantier. L'impression du devis, la facture et les comptes magasinier
et responsable n'y ont pas été essayés.

## 8. Retours client et garantie (étape 3)

En ligne depuis le 02/12/2026 : voir « Mise en service ».

### Le trajet

```
Ticket T-… retrouvé ──► pièces et quantités reprises ──► sort de chaque pièce ──► remboursement
(numéro, client ou        plafonnées à ce qui a été       remise en vente             au plus ce que le
 référence de la pièce)   vendu, moins le déjà revenu     mise de côté pour contrôle  client a payé,
                                                          renvoi au fournisseur       écrit en caisse
                                                          rebut
```

- **On part du ticket.** Écran **Retours client** : recherche par numéro de ticket, nom du
  client ou référence de la pièce (client venu sans son ticket). Sans ticket retrouvé,
  pas de retour.
- **Deux parcours.** *Retour commercial* : le client change d'avis ou s'est trompé ; c'est
  un geste, il peut être refusé. *Garantie* : la pièce a un défaut ou n'est pas conforme ;
  la reprise ne dépend pas de la catégorie.
- **Blocage par catégorie.** Une catégorie peut refuser le retour commercial
  (`categories.returns_blocked`, réglage de l'administrateur dans **Catégories**, bouton
  « retour »). Au départ, seule « Électricité » est bloquée. Le vendeur est arrêté ; un
  responsable ou l'administrateur peut déroger en écrivant un motif, conservé avec son nom.
- **Quantités.** Jamais plus que ce qui a été vendu sur la ligne, moins ce qui est déjà
  revenu. Un retour annulé ne compte plus.
- **Sort de la pièce**, choisi ligne par ligne :
  - *remise en vente* : la quantité revient dans le stock (mouvement `retour-client`), une
    pièce archivée parce qu'épuisée redevient visible ;
  - *mise de côté pour contrôle* : rien ne bouge, la pièce attend dans « Pièces à trier »
    (proposé par défaut en garantie) ;
  - *renvoi au fournisseur* : la pièce rejoint le bon `BR-…` en préparation de ce
    fournisseur, motif « retour client » ; la suite est celle de l'étape 2 ;
  - *rebut* : la pièce ne revient pas en stock.
- **Tri.** Un magasinier, un responsable ou l'administrateur décide ensuite du sort d'une
  pièce mise de côté : remise en vente, renvoi au fournisseur ou rebut.
- **Remboursement.** Le maximum est le prix payé pour les pièces reprises, remise du
  ticket déduite. Tous retours confondus, un ticket ne rembourse jamais plus que son
  total. Le montant peut être baissé, ou mis à zéro (échange, reprise sans remboursement).
  Il est rendu par défaut dans le mode de paiement de la vente et écrit en négatif au
  journal de caisse (`remboursement-client`, libellé `RC-…`).
- **Annulation.** Un retour saisi par erreur s'annule avec un motif (responsable ou
  administrateur) : les pièces remises en vente ressortent du stock (mouvement
  `retour-client-annule`), le remboursement est contre-passé en caisse. Refusée si une
  pièce est déjà sur un bon de retour fournisseur, ou si elle a été revendue entre-temps.

### Suivi

- Écran **Retours client** : pièces à trier, retours du mois, remboursé du mois, liste des
  retours (tous, commerciaux, garanties, annulés) avec le détail de chaque ligne, la
  dérogation et le lien vers le bon fournisseur.
- Menu : pastille du nombre de pièces à trier. Tableau de bord : rappel des pièces à trier.
- Historique : mouvements « Retour client ». Caisse : ligne « Remboursement client ».

### Qui fait quoi

| Action | Admin | Vendeur | Magasinier | Responsable |
|---|---|---|---|---|
| Reprendre une pièce sur un ticket, rembourser | oui | oui | non | oui |
| Trier une pièce mise de côté ; décider un renvoi au fournisseur | oui | non | oui | oui |
| Déroger à un blocage de catégorie ; annuler un retour | oui | non | non | oui |
| Bloquer ou rouvrir une catégorie | oui | non | non | non |

Un compte qui cumule « vendeur » et « magasinier » peut reprendre une pièce et l'envoyer
directement au fournisseur.

### Données

- `customer_returns` : le retour (numéro `RC-AAAA-NNNNN`, ticket, parcours, remboursement
  maximum et rendu, mode, dérogation, annulation).
- `customer_return_lines` : les pièces (ligne du ticket, quantité, prix payé, motif, sort,
  décision après contrôle, bon fournisseur lié).
- `categories.returns_blocked`, `cash_entries.customer_return_id`, mouvements
  `retour-client` et `retour-client-annule`.
- Lecture par toute l'équipe de l'organisation ; écriture par RPC uniquement :
  `customer_return_create`, `customer_return_resolve`, `customer_return_cancel`.
- Migrations : `20261202900001_customer_returns_enums.sql` (types de mouvement, à part
  parce qu'une nouvelle valeur ne s'utilise pas dans la transaction qui la crée) puis
  `20261202900002_customer_returns.sql`.

### Ce que l'étape ne fait pas

- **Ventes en ligne.** Seuls les tickets du comptoir se reprennent ici. Une commande eBay
  ou d'un autre canal (`marketplace_orders`) se rembourse chez le canal ; le droit de
  rétractation des ventes à distance n'est pas géré.
- **Avoir `AV-…`.** Les ventes au comptoir ne sont pas facturées : le retour produit un
  numéro `RC-…` et une ligne de caisse, pas d'avoir. À reprendre si la facturation des
  ventes arrive.
- **Délai.** L'application affiche la date de la vente mais ne refuse pas un retour tardif.
- **Annonce en ligne.** Une pièce remise en vente n'est pas republiée d'elle-même sur les
  canaux : à relancer depuis la fiche pièce.
- **Pièce supprimée du stock.** Elle se reprend et se rembourse, mais ne peut que passer
  au rebut.
- **Échange.** Il se fait en deux gestes : le retour (remboursé ou non), puis une nouvelle
  vente au panier.
- **Règles légales.** Durées de garantie, retour commercial, mentions à remettre au
  client : à valider avec le comptable ou un juriste avant d'afficher une politique de
  retour aux clients.

## 9. Atelier : devis, réservation, à commander (étape 4)

En ligne depuis le 04/12/2026 : voir « Mise en service ».
Écran **Atelier** (`/planning`, espace MÉCANIQUE), ouvert à l'administrateur, aux
magasiniers et aux responsables.

### Le trajet d'un chantier

| État | Ce que ça veut dire | Pièces |
|---|---|---|
| **Devis** | En attente de la réponse du client | Rien n'est bloqué |
| **À faire** | Le client a accepté | Réservées, ou à commander |
| **En cours** | Le véhicule est à l'atelier | Posées au fur et à mesure |
| **Terminé** | À facturer, à encaisser | Toutes posées |
| **Annulé** | Devis refusé ou chantier abandonné | Tout est libéré |

1. **Nouveau devis** : client, téléphone, immatriculation, travaux demandés. Le numéro
   `DEV-AAAA-NNNNN` est attribué aussitôt.
2. **Lignes** : pièces du stock (recherche par référence, désignation, véhicule), pièces
   **hors stock** à commander (désignation, référence et fournisseur libres), main d'œuvre
   (libellé, heures ou forfait, prix). Le devis s'imprime, avec la mention « Bon pour accord ».
3. **Le client accepte** : chaque pièce du stock est **réservée** dans la limite du stock.
   Elle n'est plus vendable au comptoir ni en ligne, mais reste sur l'étagère. Ce que le
   stock ne couvre pas part dans la liste **à commander**. Un acompte, facultatif, est
   écrit dans la caisse.
4. **Pose** : le mécanicien note la pièce comme posée. C'est là qu'elle quitte le stock.
   Une pose saisie par erreur s'annule : la pièce redevient réservée.
5. **Terminer** : refusé tant qu'une pièce reste à commander ou à recevoir. Les pièces
   réservées mais pas notées posées sont, au choix, sorties du stock ou remises en vente.
6. **Facture** : numéro `FACT-…` continu, reprend les pièces et la main d'œuvre du devis,
   affiche l'acompte déjà versé et le reste à payer. Le solde s'encaisse depuis la fiche.

Un devis **refusé** ou un chantier **annulé** (motif obligatoire) libère toutes les
réservations. L'annulation est refusée si une pièce a déjà été posée. L'acompte reste dû
au client : un responsable le rembourse depuis la fiche, la sortie est écrite en caisse.
Un chantier annulé se **rouvre** en devis.

### Liste « à commander »

Onglet de l'écran Atelier, avec un compteur dans le menu. Elle regroupe par fournisseur
ce qui manque aux chantiers acceptés.

- **Commandée** : simple coche datée, pour savoir ce qui est déjà parti chez le fournisseur.
- **Pièce du stock** : elle se réceptionne comme d'habitude sur sa fiche ; la liste propose
  alors **Réserver**, qui la tient pour le chantier.
- **Pièce hors stock** : **Reçue** la tient pour le chantier sans la faire entrer en stock.
- **Copier la liste** : texte prêt à coller dans un message au fournisseur.

### Stock

- `pieces.qty` reste **ce qui est vendable**. Comptoir, boutique en ligne et retours
  fournisseur n'ont rien changé.
- `pieces.reserved` compte ce qui est tenu pour l'atelier. Sur l'étagère, il y a
  `qty + reserved`. La fiche pièce affiche « n réservées pour l'atelier ».
- Mouvements : `reservation-atelier` (vendable − n, réservé + n),
  `reservation-atelier-annulee` (l'inverse), `sortie-chantier` à la pose (réservé − n),
  `retour-chantier` quand une pose est annulée (réservé + n).

### Argent

- `interventions.paid_total` suit ce que le client a versé. Chaque mouvement est une
  ligne de `cash_entries` reliée au chantier : `acompte` avant la fin, `reglement` après.
  Un remboursement porte le même libellé, avec un montant négatif.
- Un encaissement ne dépasse pas le reste à payer ; un remboursement ne dépasse pas ce
  qui a été encaissé.

### Données

- `interventions` : `quote_number`, `labor` (lignes de main d'œuvre), `paid_total`,
  `accepted_at/by`, `cancelled_at/by`, `cancel_reason` ; états `devis` et `annule` ajoutés.
- `intervention_parts` : `qty_reserved`, `qty_used`, `supplier_id`, `ordered_at/by` ;
  `piece_id` vide pour une pièce hors stock. À commander = `qty − qty_reserved − qty_used`.
- `pieces.reserved`, `stock_movements.reserved_delta`, `cash_entries.intervention_id`.
- Écritures par RPC uniquement : `intervention_part_add`, `_set_qty`, `_set_price`,
  `_remove`, `_use`, `_receive`, `_order`, puis `intervention_reserve`, `_accept`, `_pay`,
  `_close`, `_cancel`, `_reopen`. L'application n'écrit directement que les informations
  du chantier, la main d'œuvre et le passage « à faire / en cours » ; un déclencheur
  refuse le reste.
- Suppression d'un chantier refusée s'il porte un paiement, une facture, ou une pièce
  réservée ou posée.
- Les anciennes fonctions `add_intervention_part`, `remove_intervention_part` et
  `adjust_intervention_part` gardent leur nom et appliquent la nouvelle règle.

### Ce que l'étape ne fait pas

- **Bon de commande fournisseur.** La liste « à commander » aide à commander, elle
  n'envoie rien et ne suit pas la livraison : c'est l'étape 5 (rapprochement à la réception).
- **Annonce en ligne.** Une pièce réservée dont le vendable tombe à zéro n'est pas retirée
  des canaux de vente : à retirer depuis la fiche pièce.
- **Indicateurs de stock.** Valeur du stock, quantités et alertes de seuil comptent le
  vendable seulement ; le réservé s'affiche à part sur la fiche pièce.
- **Chiffre d'affaires.** L'historique compte une pose comme une vente de pièce ; une pose
  annulée ne le corrige pas, et la main d'œuvre n'y figure pas. Le journal de caisse, lui,
  est exact.
- **Avoir.** Un chantier facturé puis remboursé ne produit pas d'avoir `AV-…`.
- **Signature.** Le « Bon pour accord » se signe sur le papier imprimé, pas à l'écran.
- **Planning daté et heuré.** Une date prévue par chantier, pas de calendrier.
