-- Family archive: one object, remembered by several people.
--
-- Who can reach what (enforced here, not in the page):
--   owner        their stories, photo, interview snapshot, invites, members, every memory on the story
--   contributor  the story card, photo, members and memories of the stories they joined;
--                writes only their own memory
--   anyone else  nothing. A signed-out visitor holding a live invite link can read the
--                owner's name and the object's name, so the link can say what it is for.
--
-- Rows are created with column-level grants, so a caller can never name another
-- person as owner or author, or set a timestamp.

create schema private;

-- ---------------------------------------------------------------- tables

create table public.archive_stories (
  id                uuid primary key default gen_random_uuid(),
  owner_id          text not null default auth.uid() references auth."user"(id) on delete cascade,
  -- The story's id in the browser it came from: adding it again updates the same row.
  local_id          text not null check (char_length(local_id) between 1 and 128),
  owner_name        text not null check (char_length(btrim(owner_name)) between 1 and 60),
  object_name       text not null check (char_length(btrim(object_name)) between 1 and 200),
  title             text not null check (char_length(btrim(title)) between 1 and 300),
  introduction      text not null default '' check (char_length(introduction) <= 2000),
  body              text not null check (char_length(btrim(body)) between 1 and 20000),
  people            text[] not null default '{}'
    constraint archive_stories_people_limit
    check (cardinality(people) <= 60 and octet_length(array_to_string(people, ',')) <= 6000),
  places            text[] not null default '{}'
    constraint archive_stories_places_limit
    check (cardinality(places) <= 60 and octet_length(array_to_string(places, ',')) <= 6000),
  -- One of the site's own pictures. A person's photo lives in archive_story_photos.
  stock_image_path  text check (stock_image_path ~ '^/images/[A-Za-z0-9/_-]+\.(jpg|jpeg|png|webp|avif|svg)$'),
  edited_by_owner   boolean not null default false,
  told_at           timestamptz not null,
  source_updated_at timestamptz not null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (owner_id, local_id)
);

-- Kept apart from the card so a list never loads photos. Re-encoded JPEG, about 210 KB at most.
create table public.archive_story_photos (
  story_id uuid primary key references public.archive_stories(id) on delete cascade,
  data_url text not null check (
    char_length(data_url) <= 290000
    and data_url ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$'
  )
);

-- What the owner needs to open the card again. Only the owner can read it: relatives see the
-- card. Sentences the owner left out are removed before this is sent (src/services/archiveSnapshot.ts);
-- the database can't tell which those were.
create table public.archive_story_snapshots (
  story_id uuid primary key references public.archive_stories(id) on delete cascade,
  snapshot jsonb not null check (octet_length(snapshot::text) <= 400000)
);

create table public.story_members (
  story_id     uuid not null references public.archive_stories(id) on delete cascade,
  user_id      text not null references auth."user"(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  relation     text not null default '' check (char_length(relation) <= 80),
  joined_at    timestamptz not null default now(),
  primary key (story_id, user_id)
);
create index story_members_user_idx on public.story_members (user_id);
-- No two people on a story have the same name. Look-alike letters from other alphabets still
-- pass, so the page also marks the owner by id, not by name.
create unique index story_members_name_idx on public.story_members (story_id, lower(display_name));

create table public.story_invites (
  id         uuid primary key default gen_random_uuid(),
  story_id   uuid not null references public.archive_stories(id) on delete cascade,
  label      text not null default '' check (char_length(label) <= 60),
  -- SHA-256 of the token. The token itself is returned once and never stored.
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz,
  used_by    text references auth."user"(id) on delete set null
);
create index story_invites_story_idx on public.story_invites (story_id);
create index story_invites_used_by_idx on public.story_invites (used_by);

create table public.story_contributions (
  id          uuid primary key default gen_random_uuid(),
  story_id    uuid not null references public.archive_stories(id) on delete cascade,
  author_id   text not null default auth.uid() references auth."user"(id) on delete cascade,
  -- Exactly what the person typed, spaces and line breaks included.
  body        text not null check (body ~ '\S' and char_length(body) <= 8000),
  -- A line copied from the owner's story that this person remembers differently.
  quoted_line text check (char_length(btrim(quoted_line)) between 1 and 1000),
  -- The owner has since changed or removed that line, so it is no longer kept here.
  quote_withdrawn boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (story_id, author_id)
);
create index story_contributions_author_idx on public.story_contributions (author_id);

-- ---------------------------------------------------------------- helpers

-- A policy on story_members can't read story_members itself (42P17), so the
-- caller's own memberships come from here. The Data API does not serve this schema.
create function private.my_story_ids() returns setof uuid
  language sql stable security definer set search_path = ''
  as $$ select m.story_id from public.story_members m where m.user_id = (select auth.uid()) $$;

-- Names are compared and shown without invisible characters or wide and narrow variants.
create function private.clean_name(p_name text) returns text
  language sql immutable set search_path = ''
  as $$
    select btrim(regexp_replace(
      regexp_replace(normalize(coalesce(p_name, ''), NFKC), '[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\U000E0000-\U000E0FFF]', '', 'g'),
      '[[:space:][:cntrl:]]+', ' ', 'g'))
  $$;

create function private.touch_story() returns trigger
  language plpgsql set search_path = ''
  as $$ begin new.updated_at := now(); return new; end $$;

create trigger archive_stories_touch before update on public.archive_stories
  for each row execute function private.touch_story();

-- Keeps one account from filling the database (the Basic plan allows 1 GB).
create function private.limit_stories() returns trigger
  language plpgsql set search_path = ''
  as $$
  begin
    -- One insert at a time per owner: otherwise parallel requests can't see each other's rows.
    perform pg_advisory_xact_lock(hashtextextended(new.owner_id, 0));
    if (select count(*) from public.archive_stories s where s.owner_id = new.owner_id) > 50 then
      raise exception 'archive_full' using errcode = 'P0001';
    end if;
    return null;
  end $$;

create trigger archive_stories_limit after insert on public.archive_stories
  for each row execute function private.limit_stories();

-- The whole lines of a text: split at line breaks, and after a sentence's end unless what
-- follows starts in lower case or the full stop belongs to a title or an initial ("Mr.", "J.").
-- src/services/storyLines.ts splits the same way; scripts/family-security-check.mjs compares them.
create function private.story_lines(p_text text) returns setof text
  language sql immutable set search_path = ''
  as $$
    select line from (
      select btrim(piece, E' \t\r\n') as line
      from regexp_split_to_table(coalesce(p_text, ''),
        '[ \t\r]*\n[ \t\r\n]*|(?<=[.!?\u2026\u3002\uFF01\uFF1F]|[.!?\u2026\u3002\uFF01\uFF1F]["''\u201D\u2019)\]])(?<!\m(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Prof|vs|No|[A-Z])\.)[ \t]+(?![a-z \t])'
      ) as piece
    ) lines
    where line <> ''
  $$;

-- The quoted line must be a whole line of the owner's story when it is pinned: a fragment
-- ("I lost it" from "I never said I lost it") could put words in the owner's mouth.
create function private.check_contribution() returns trigger
  language plpgsql set search_path = ''
  as $$
  begin
    if new.quoted_line is not null and (tg_op = 'INSERT' or new.quoted_line is distinct from old.quoted_line) then
      -- Takes turns with withdraw_old_quotes, so a line can't be pinned while the owner removes it.
      perform pg_advisory_xact_lock(hashtextextended(new.story_id::text, 1));
      if not exists (
        select 1 from public.archive_stories s
        where s.id = new.story_id
          and (new.quoted_line in (select private.story_lines(s.body))
            or new.quoted_line in (select private.story_lines(s.introduction)))
      ) then
        raise exception 'quote_not_in_story' using errcode = 'P0001';
      end if;
    end if;
    if new.quoted_line is not null then
      new.quote_withdrawn := false;
    end if;
    -- Withdrawing a quote is the owner's doing, so the memory doesn't count as edited.
    if tg_op = 'UPDATE' and (old.quote_withdrawn or not new.quote_withdrawn) then
      new.updated_at := now();
    end if;
    return new;
  end $$;

create trigger story_contributions_check before insert or update on public.story_contributions
  for each row execute function private.check_contribution();

-- When the owner changes their story, pinned lines that are no longer in it go: they are the
-- owner's words, and the owner may have taken them back. The relative's own words stay.
-- SECURITY DEFINER because an owner can't otherwise touch a relative's row. Nobody can call
-- it: it runs only after an update that the policies on archive_stories allowed.
create function private.withdraw_old_quotes() returns trigger
  language plpgsql security definer set search_path = ''
  as $$
  begin
    perform pg_advisory_xact_lock(hashtextextended(new.id::text, 1));
    update public.story_contributions c
      set quoted_line = null, quote_withdrawn = true
      where c.story_id = new.id and c.quoted_line is not null
        and c.quoted_line not in (
          select private.story_lines(new.body) union all select private.story_lines(new.introduction)
        );
    return null;
  end $$;

create trigger archive_stories_withdraw_quotes after update of body, introduction on public.archive_stories
  for each row execute function private.withdraw_old_quotes();

-- When the owner removes someone, the story's open links close too: that person may hold one.
-- Runs as the caller, so it does nothing when a member leaves.
create function private.close_open_invites() returns trigger
  language plpgsql set search_path = ''
  as $$
  begin
    delete from public.story_invites i
      where i.story_id = old.story_id and i.used_at is null
        and exists (
          select 1 from public.archive_stories s
          where s.id = old.story_id and s.owner_id = (select auth.uid())
        );
    return null;
  end $$;

create trigger story_members_close_invites after delete on public.story_members
  for each row execute function private.close_open_invites();

-- ---------------------------------------------------------------- row level security

alter table public.archive_stories enable row level security;
alter table public.archive_story_photos enable row level security;
alter table public.archive_story_snapshots enable row level security;
alter table public.story_members enable row level security;
alter table public.story_invites enable row level security;
alter table public.story_contributions enable row level security;

create policy "stories_select_owner_or_member" on public.archive_stories for select to authenticated
  using (owner_id = (select auth.uid()) or id in (select private.my_story_ids()));
create policy "stories_insert_own" on public.archive_stories for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "stories_update_own" on public.archive_stories for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "stories_delete_own" on public.archive_stories for delete to authenticated
  using (owner_id = (select auth.uid()));

-- The subquery runs as the caller, so "stories I can see" is the policy above.
create policy "photos_select_visible_story" on public.archive_story_photos for select to authenticated
  using (story_id in (select id from public.archive_stories));
create policy "photos_insert_owner" on public.archive_story_photos for insert to authenticated
  with check (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));
create policy "photos_update_owner" on public.archive_story_photos for update to authenticated
  using (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())))
  with check (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));
create policy "photos_delete_owner" on public.archive_story_photos for delete to authenticated
  using (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));

create policy "snapshots_select_owner" on public.archive_story_snapshots for select to authenticated
  using (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));
create policy "snapshots_insert_owner" on public.archive_story_snapshots for insert to authenticated
  with check (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));
create policy "snapshots_update_owner" on public.archive_story_snapshots for update to authenticated
  using (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())))
  with check (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));

create policy "members_select_visible_story" on public.story_members for select to authenticated
  using (story_id in (select id from public.archive_stories));
-- The owner removes anyone; a member can leave. Joining happens only in accept_story_invite.
create policy "members_delete_owner_or_self" on public.story_members for delete to authenticated
  using (
    user_id = (select auth.uid())
    or story_id in (select id from public.archive_stories where owner_id = (select auth.uid()))
  );

create policy "invites_select_owner" on public.story_invites for select to authenticated
  using (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));
-- Revoking deletes the row, so a revoked link has nothing left to match.
create policy "invites_delete_owner" on public.story_invites for delete to authenticated
  using (story_id in (select id from public.archive_stories where owner_id = (select auth.uid())));

-- A memory shows while its author is a member. Someone who was removed still sees,
-- and can delete, their own words.
create policy "contributions_select_story_or_own" on public.story_contributions for select to authenticated
  using (
    author_id = (select auth.uid())
    or (story_id, author_id) in (select m.story_id, m.user_id from public.story_members m)
  );
create policy "contributions_insert_own_as_member" on public.story_contributions for insert to authenticated
  with check (author_id = (select auth.uid()) and story_id in (select private.my_story_ids()));
create policy "contributions_update_own_as_member" on public.story_contributions for update to authenticated
  using (author_id = (select auth.uid()) and story_id in (select private.my_story_ids()))
  with check (author_id = (select auth.uid()) and story_id in (select private.my_story_ids()));
create policy "contributions_delete_own" on public.story_contributions for delete to authenticated
  using (author_id = (select auth.uid()));

-- ---------------------------------------------------------------- grants (nothing for anon)

-- Start from nothing, whatever the platform's defaults are: a table-level grant would undo
-- the column limits below.
revoke all on public.archive_stories, public.archive_story_photos, public.archive_story_snapshots,
  public.story_members, public.story_invites, public.story_contributions
  from public, anon, authenticated;

grant select, delete on public.archive_stories to authenticated;
grant insert (local_id, owner_name, object_name, title, introduction, body, people, places,
              stock_image_path, edited_by_owner, told_at, source_updated_at)
  on public.archive_stories to authenticated;
grant update (object_name, title, introduction, body, people, places,
              stock_image_path, edited_by_owner, told_at, source_updated_at)
  on public.archive_stories to authenticated;

grant select, insert, delete on public.archive_story_photos to authenticated;
grant update (data_url) on public.archive_story_photos to authenticated;

grant select, insert on public.archive_story_snapshots to authenticated;
grant update (snapshot) on public.archive_story_snapshots to authenticated;

grant select, delete on public.story_members to authenticated;

-- token_hash is granted to nobody, the owner included.
grant select (id, story_id, label, created_at, expires_at, used_at), delete
  on public.story_invites to authenticated;

grant select, delete on public.story_contributions to authenticated;
grant insert (story_id, body, quoted_line), update (body, quoted_line)
  on public.story_contributions to authenticated;

grant usage on schema private to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.my_story_ids() to authenticated;
-- Called by the trigger on story_contributions, which runs as the person writing.
grant execute on function private.story_lines(text) to authenticated;

-- ---------------------------------------------------------------- functions the page calls

-- Adds a browser story to the caller's archive, or updates the copy already there.
-- p_base_version is the source_updated_at of the copy the caller means to replace. If the
-- archive holds another version by now, nothing changes and the caller hears about it.
-- Runs as the caller: every write below goes through the grants and policies above.
create function public.save_archive_story(
  p_local_id text, p_owner_name text, p_object_name text, p_title text, p_introduction text,
  p_body text, p_people text[], p_places text[], p_edited_by_owner boolean,
  p_told_at timestamptz, p_source_updated_at timestamptz,
  p_stock_image_path text, p_photo text, p_snapshot jsonb, p_base_version timestamptz
) returns uuid
  language plpgsql security invoker set search_path = ''
  as $$
  declare
    v_id uuid;
  begin
    insert into public.archive_stories as s (
      local_id, owner_name, object_name, title, introduction, body, people, places,
      stock_image_path, edited_by_owner, told_at, source_updated_at)
    values (
      p_local_id, p_owner_name, p_object_name, p_title, coalesce(p_introduction, ''), p_body,
      coalesce(p_people, '{}'), coalesce(p_places, '{}'),
      case when p_photo is null then p_stock_image_path end,
      coalesce(p_edited_by_owner, false), p_told_at, p_source_updated_at)
    on conflict (owner_id, local_id) do update set
      object_name = excluded.object_name,
      title = excluded.title,
      introduction = excluded.introduction,
      body = excluded.body,
      people = excluded.people,
      places = excluded.places,
      -- With neither a photo nor a stock picture, the picture already in the archive stays.
      stock_image_path = case
        when p_photo is not null then null
        else coalesce(excluded.stock_image_path, s.stock_image_path) end,
      edited_by_owner = excluded.edited_by_owner,
      told_at = excluded.told_at,
      source_updated_at = excluded.source_updated_at
      where s.source_updated_at = p_base_version
    returning s.id into v_id;

    if v_id is null then
      raise exception 'archive_changed' using errcode = 'P0001';
    end if;

    if p_photo is not null then
      insert into public.archive_story_photos (story_id, data_url) values (v_id, p_photo)
      on conflict (story_id) do update set data_url = excluded.data_url;
    elsif p_stock_image_path is not null then
      delete from public.archive_story_photos where story_id = v_id;
    end if;

    insert into public.archive_story_snapshots (story_id, snapshot) values (v_id, p_snapshot)
    on conflict (story_id) do update set snapshot = excluded.snapshot;

    return v_id;
  end $$;

-- The three functions below are SECURITY DEFINER because their callers must not reach
-- story_invites directly: the token is generated here, and only its hash is kept.

create function public.create_story_invite(p_story_id uuid, p_label text)
  returns table (invite_id uuid, token text, expires_at timestamptz)
  language plpgsql volatile security definer set search_path = ''
  as $$
  #variable_conflict use_column
  declare
    v_uid text := auth.uid();
    v_token text;
  begin
    -- Locks the story, so two calls at once can't pass the limit together.
    perform 1 from public.archive_stories s where s.id = p_story_id and s.owner_id = v_uid for update;
    if v_uid is null or not found then
      raise exception 'story_not_found' using errcode = 'P0001';
    end if;

    delete from public.story_invites i
      where i.story_id = p_story_id and i.used_at is null and i.expires_at <= now();
    if (select count(*) from public.story_invites i where i.story_id = p_story_id and i.used_at is null)
       + (select count(*) from public.story_members m where m.story_id = p_story_id) >= 30 then
      raise exception 'too_many_invites' using errcode = 'P0001';
    end if;

    -- Two random uuids: 244 random bits, 64 hex characters.
    v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    return query
      insert into public.story_invites as i (story_id, label, token_hash, expires_at)
      values (p_story_id, left(private.clean_name(p_label), 60),
              sha256(convert_to(v_token, 'UTF8')), now() + interval '7 days')
      returning i.id, v_token, i.expires_at;
  end $$;

-- What a link is for, before signing in. No rows for a wrong, used, revoked or expired token.
create function public.peek_story_invite(p_token text)
  returns table (owner_name text, object_name text, label text, expires_at timestamptz)
  language sql stable security definer set search_path = ''
  as $$
    select s.owner_name, s.object_name, i.label, i.expires_at
    from public.story_invites i
    join public.archive_stories s on s.id = i.story_id
    where i.token_hash = sha256(convert_to(coalesce(p_token, ''), 'UTF8'))
      and i.used_at is null and i.expires_at > now()
  $$;

-- outcome: joined, already_in, invalid, name_required or name_taken.
create function public.accept_story_invite(p_token text, p_display_name text, p_relation text)
  returns table (outcome text, joined_story_id uuid)
  language plpgsql volatile security definer set search_path = ''
  as $$
  declare
    v_uid text := auth.uid();
    v_name text := private.clean_name(p_display_name);
    v_invite public.story_invites%rowtype;
    v_story public.archive_stories%rowtype;
  begin
    if v_uid is null then
      raise exception 'sign_in_required' using errcode = 'P0001';
    end if;

    select * into v_invite from public.story_invites i
      where i.token_hash = sha256(convert_to(coalesce(p_token, ''), 'UTF8')) for update;
    if not found or v_invite.used_at is not null or v_invite.expires_at <= now() then
      return query select 'invalid'::text, null::uuid;
      return;
    end if;

    select * into v_story from public.archive_stories s where s.id = v_invite.story_id;
    if v_story.owner_id = v_uid or exists (
      select 1 from public.story_members m where m.story_id = v_story.id and m.user_id = v_uid
    ) then
      return query select 'already_in'::text, v_story.id;
      return;
    end if;

    if char_length(v_name) not between 1 and 60 then
      return query select 'name_required'::text, null::uuid;
      return;
    end if;
    if lower(v_name) = lower(private.clean_name(v_story.owner_name)) then
      return query select 'name_taken'::text, null::uuid;
      return;
    end if;

    begin
      insert into public.story_members (story_id, user_id, display_name, relation)
      values (v_story.id, v_uid, v_name, left(private.clean_name(p_relation), 80));
    exception when unique_violation then
      return query select 'name_taken'::text, null::uuid;
      return;
    end;

    update public.story_invites i set used_at = now(), used_by = v_uid where i.id = v_invite.id;
    return query select 'joined'::text, v_story.id;
  end $$;

revoke execute on function public.save_archive_story(text, text, text, text, text, text, text[], text[], boolean,
  timestamptz, timestamptz, text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function public.create_story_invite(uuid, text) from public, anon, authenticated;
revoke execute on function public.peek_story_invite(text) from public, anon, authenticated;
revoke execute on function public.accept_story_invite(text, text, text) from public, anon, authenticated;

grant execute on function public.save_archive_story(text, text, text, text, text, text, text[], text[], boolean,
  timestamptz, timestamptz, text, text, jsonb, timestamptz) to authenticated;
grant execute on function public.create_story_invite(uuid, text) to authenticated;
grant execute on function public.accept_story_invite(text, text, text) to authenticated;
grant execute on function public.peek_story_invite(text) to anon, authenticated;
