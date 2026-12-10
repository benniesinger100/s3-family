-- Realtime: the dashboard listens for pieces logged from the phone.
-- Realtime applies the "pieces: select own" policy to each subscriber.
--
-- This changes a project-wide object (the supabase_realtime publication), so it is a
-- separate migration: in a shared project, review it before applying. It only ADDS
-- gum.pieces; tables already in the publication are left as they are.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'gum' and tablename = 'pieces'
     ) then
    alter publication supabase_realtime add table gum.pieces;
  end if;
end;
$$;
