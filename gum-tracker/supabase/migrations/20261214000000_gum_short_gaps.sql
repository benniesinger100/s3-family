-- Short gaps ("quick repeats"): a piece that starts less than N minutes after the
-- previous one. Nothing is stored about gaps themselves; packages/stats works them out
-- from chewed_at, so edits and deletes recalculate everything. This migration adds only
-- the two inputs that calculation needs:
--
--   gum.pieces.source                 how a piece was added: 'tap' (the New piece button,
--                                     the Shortcut's plain /log), 'backfill' ("Add past
--                                     pieces", or /log with a chewed_at or a count) or
--                                     'import' (CSV import). Gaps that involve a backfill or
--                                     import piece are ignored: those are spaced a minute
--                                     apart on purpose.
--   gum.settings.quick_repeat_minutes N, editable next to the daily limit (default 30).
--
-- Everything here is inside schema gum.

alter table gum.pieces add column if not exists source text not null default 'tap';
alter table gum.pieces add constraint pieces_source_check check (source in ('tap', 'backfill', 'import'));
comment on column gum.pieces.source is 'How the piece was added: tap, backfill (Add past pieces) or import (CSV). Gaps involving backfill/import pieces are not counted as short gaps.';

-- Existing rows: a piece whose chewed_at is well before the moment it was saved was
-- added after the fact (Add past pieces or an import), so it is not a tap.
update gum.pieces set source = 'backfill' where source = 'tap' and created_at - chewed_at > interval '15 minutes';

alter table gum.settings add column if not exists quick_repeat_minutes integer not null default 30;
alter table gum.settings add constraint settings_quick_repeat_minutes_check check (quick_repeat_minutes between 5 and 240);
comment on column gum.settings.quick_repeat_minutes is 'A piece starting less than this many minutes after the previous one is a short gap.';
