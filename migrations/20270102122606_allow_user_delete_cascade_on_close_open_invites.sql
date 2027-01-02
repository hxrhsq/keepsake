-- When BetterAuth deletes an auth."user" (remove-user), ON DELETE CASCADE removes rows in
-- public.story_members and fires story_members_close_invites under BetterAuth's DB role,
-- which has no grant on schema private or public.story_invites.
-- Making private.close_open_invites() SECURITY DEFINER (matching private.withdraw_old_quotes())
-- lets the cascade return immediately when auth.uid() is null, without granting BetterAuth's
-- role any extra privileges. When a signed-in member leaves, owner_id = auth.uid() matches
-- nothing; when the owner removes a member, open invites on that story close as before.
-- Nobody can call this function directly.
create or replace function private.close_open_invites() returns trigger
  language plpgsql security definer set search_path = ''
  as $$
  begin
    if (select auth.uid()) is null then
      return null;
    end if;
    delete from public.story_invites i
      where i.story_id = old.story_id and i.used_at is null
        and exists (
          select 1 from public.archive_stories s
          where s.id = old.story_id and s.owner_id = (select auth.uid())
        );
    return null;
  end $$;

revoke execute on function private.close_open_invites() from public, anon, authenticated;
