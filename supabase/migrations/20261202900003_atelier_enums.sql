-- =============================================================
-- FISSA STOCK - devis atelier : états du chantier et mouvements
--
-- À part de la migration suivante : une valeur d'enum ne peut pas être
-- utilisée dans la transaction qui la crée.
--   devis                        le chantier est un devis en préparation ;
--   annule                       devis refusé ou chantier annulé ;
--   reservation-atelier          la pièce quitte le vendable, réservée à un chantier ;
--   reservation-atelier-annulee  la réservation est levée, la pièce redevient vendable.
-- =============================================================
alter type public.intervention_status add value if not exists 'devis' before 'todo';
alter type public.intervention_status add value if not exists 'annule';
alter type public.movement_type add value if not exists 'reservation-atelier';
alter type public.movement_type add value if not exists 'reservation-atelier-annulee';
