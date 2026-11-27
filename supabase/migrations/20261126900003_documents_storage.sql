-- Bucket PRIVÉ pour les pièces justificatives (bons de retour tamponnés par le
-- fournisseur, plus tard devis signés…). Contrairement à `piece-photos`, rien
-- n'y est lisible publiquement : l'app affiche les fichiers par URL signée.
-- Lecture et écriture : utilisateurs authentifiés, uniquement dans le dossier
-- de LEUR organisation (chemin <org_id>/...).
insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do nothing;

create policy "documents_org_read"
on storage.objects for select to authenticated
using (
  bucket_id = 'documents'
  and (storage.foldername(name))[1] = public.current_org_id()::text
);

create policy "documents_org_insert"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'documents'
  and (storage.foldername(name))[1] = public.current_org_id()::text
);

create policy "documents_org_delete"
on storage.objects for delete to authenticated
using (
  bucket_id = 'documents'
  and (storage.foldername(name))[1] = public.current_org_id()::text
  and public.is_admin()
);
