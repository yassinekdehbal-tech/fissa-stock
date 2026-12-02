-- =============================================================
-- FISSA STOCK - retours client : types de mouvement de stock
--
-- À part de la migration suivante : une valeur d'enum ne peut pas être
-- utilisée dans la transaction qui la crée.
--   retour-client         la pièce rendue par le client rentre en stock ;
--   retour-client-annule  le retour est annulé : la pièce ressort.
-- =============================================================
alter type public.movement_type add value if not exists 'retour-client';
alter type public.movement_type add value if not exists 'retour-client-annule';
