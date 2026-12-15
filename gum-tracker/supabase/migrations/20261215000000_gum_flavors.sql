-- Gum flavours. Each piece can record which gum it was, and the settings row keeps the list
-- of flavours to choose from plus the one picked last (the dashboard's switch, and what a
-- plain POST /log uses when the request names no flavour):
--
--   gum.pieces.flavor        the flavour's name, exactly as it appears in settings.flavors
--                            when it was logged. Null for pieces from before flavours
--                            ("No flavour" in the dashboard; set them by editing).
--   gum.settings.flavors     the flavours to pick from, in display order. Add one later with
--                            update gum.settings set flavors = flavors || '{Spearmint}';
--   gum.settings.last_flavor the flavour picked last. Null means the first in the list.
--
-- Matching a request's flavour to the list (case-insensitively) is done by the app and the
-- function; the database only keeps the values sane. Everything here is inside schema gum.

alter table gum.pieces add column if not exists flavor text null;
alter table gum.pieces add constraint pieces_flavor_check check (flavor is null or char_length(btrim(flavor)) between 1 and 40);
comment on column gum.pieces.flavor is 'Gum flavour (a name from gum.settings.flavors when logged). Null for pieces logged before flavours.';

alter table gum.settings add column if not exists flavors text[] not null default '{Peppermint,Wintermint}';
alter table gum.settings add constraint settings_flavors_check check (
  cardinality(flavors) between 1 and 12
  and array_position(flavors, null) is null
);
comment on column gum.settings.flavors is 'Flavours to choose from, in display order.';

alter table gum.settings add column if not exists last_flavor text null;
alter table gum.settings add constraint settings_last_flavor_check check (last_flavor is null or last_flavor = any (flavors));
comment on column gum.settings.last_flavor is 'The flavour picked last (dashboard switch, POST /log with a flavor). Null means the first of flavors.';

-- New columns inherit the tables' grants (authenticated: own rows under RLS; service_role:
-- everything). Restate that anon and public get nothing.
revoke all on table gum.pieces from public, anon;
revoke all on table gum.settings from public, anon;
