-- Artistas bloqueados de YouToo: no se reproducen en automático, pero nunca se borran de las listas.
-- Ejecutar en el SQL Editor de Supabase (una sola vez).
-- La app ya funciona sin esta columna (guarda la lista localmente y reintenta la
-- sincronización sin ella); esta migración solo habilita la sincronización entre dispositivos.

alter table public.nowarfy_user_taste
  add column if not exists blocked_artists jsonb not null default '[]'::jsonb;
