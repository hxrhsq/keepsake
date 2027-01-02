# Family archive

One object, remembered by several people. The owner keeps a story in an archive that follows
them across devices, and invites relatives to add their own memory of the same object. Every
memory stays under its author's name, word for word. When two people remember something
differently, both versions stay, side by side. A relative's words are never
sent to an AI. When Keepsake's AI, Google Gemini, is switched on, it is used only in the owner's interview and for
writing the owner's card.

It is built with [AWS Amplify Gen 3](AMPLIFY_SKILL_LOG.md): email and password sign-in, Postgres
with row level security, and the Data API. There is no server code: the browser calls the
Data API as the signed-in person, and the database decides what that person may do.

Without an account, everything else works as before. A site deployed without a backend doesn't
show the archive.

## The example anyone can open

`#family/example` shows a fictional family remembering the example card's teddy bear, two of them differently.
It uses the same page as a real shared story, and is part of the site: it needs no account or backend and
makes no request. Every invented voice is marked "Fictional demo". A visitor can add a memory of their own,
which is kept only in their browser's storage (`keepsake.example_memory.v1`), where they can edit or delete it.

It opens from the home page, from the example card, from the sign-in page, and from the page shown when the
archive can't be reached. It can't be saved into the real archive. [DEMO_ACCOUNTS.md](DEMO_ACCOUNTS.md)
describes accounts for judges, which are not in use.

## Who can see what

| | Owner | Invited relative | Someone holding an unused link | Anyone else |
|---|---|---|---|---|
| Story card and photo | read, change, delete | read | the owner's name, the object's name, who the invite is for and when it ends | nothing |
| Everyone's memories | read | read | nothing | nothing |
| A memory | not someone else's | only their own: write, edit, delete | nothing | nothing |
| What the owner kept from the interview | read | nothing | nothing | nothing |
| Who is on the story | read, remove | read, leave | nothing | nothing |
| Invites | create, see, revoke | nothing | use it once | nothing |

In more detail:

- A relative sees the other members' names and how they describe themselves, never an email address.
  Through the Data API they can also read the story's internal ids.
- Someone holding an unused link can also tell whether a name they try is already taken on that story.
- A removed relative keeps their own memory, with the line they pinned to it while that line is in the story, and can tell
  if the story is later deleted, because their memory goes with it.

## What the owner left out

Before a story is written, the owner can leave out or reword their own sentences. A sentence they left out never
enters the archive, not even the copy that only they can read. That copy is rebuilt from the sentences they kept
or reworded and a fixed list of card fields (`src/services/archiveSnapshot.ts`). It leaves out the object's replies, which
can repeat an answer, and the list of what was left out. A field added to a story later stays out until someone
lists it there. Stories written before this step existed are copied with their whole interview, as before.

- "Update the archive copy" replaces the copy, so a sentence left out since then goes from there too. The archive
  doesn't change by itself: until the owner presses it, the earlier version stays. The archive list, the
  family story page and the card all tell the owner when their card has changed since the last copy. This compares
  with the card in the browser they are using, so another browser can't tell.
- A line that a relative pinned goes from their memory when the owner changes or removes it. Their own words stay,
  with a note that they were about a line that has changed. If a relative repeated the sentence in their own
  words, only they can take that out.
- On another device the card opens with the kept sentences. The owner can read it, edit it and write it again from
  them, and the page says that the whole interview stayed in the browser where they gave it.
- The database can't tell which sentences were left out: the page removes them before sending. The database's
  automatic backups (kept for 1 day unless changed) can hold an earlier copy until they expire.

People with access to the AWS account that runs the app can read its database, as with any
hosted app.

Removing someone ends their access at once and takes their memory off the story. The memory isn't
deleted: it still belongs to the person who wrote it, who can delete it, and it returns if they are
invited again. Deleting a story from the archive deletes its photo, invites and memories for
everyone. Copies saved in a browser stay there.

## Two copies, removed separately

The card in My Keepsakes and the story in the archive are separate copies, so neither disappears with the other.
Each page says so where something is removed:

- Under a saved card, the page says that removing it leaves the archive copy, and who can still read it. It says
  this also when nobody is signed in or the archive can't be reached, if this browser has put the card in an
  archive or opened it from there.
- The archive list says that removing a card from My Keepsakes doesn't remove it there.
- Removing a story from the archive deletes its photo with it. A photo can't be removed from a story on its own.

## Leaving a page

The family pages lie over the rest of the app, so an unsaved card, an interview or a half-finished edit is still
there on the way back, and a notice leads to it. Opening an archived story as a card asks first if that would
replace unsaved work. A memory someone is still writing stays while the page is open. It is never stored; closing
the page or signing out asks first, and signing out deletes it.

## Invite links

- The token is 244 random bits, made in the database. It is returned once; the database keeps only
  its SHA-256, which no one can read through the Data API, the owner included.
- A link opens one story, admits one person, and ends after 7 days. Revoking deletes its row.
- When the owner removes someone, every link still open for that story closes too, in case that person
  holds one.
- The token sits after `#` in the URL, which browsers don't send to the web server, and the page
  moves it out of the address bar on arrival. The browser keeps it for up to an hour, so it survives the
  trip to a confirmation email, and forgets it on joining, declining or signing out.
- Whoever opens the link first can use it. The owner sees the new name in the list and can remove
  that person.

## Quotes and names

A relative can pin a line of the owner's story next to their memory. The database accepts only a whole
line: a sentence, or a paragraph where sentences can't be told apart safely. A fragment could change what
was said. `private.story_lines` in the migration and `src/services/storyLines.ts` split text the same way.

No two people on a story have the same name, ignoring case, invisible characters and wide letters. Look-alike
letters from other alphabets still pass, so the page marks the owner with a "Keeps this story" badge that
follows the account, not the name.

## Accounts and email

An address has to be confirmed before its account can do anything. Otherwise, whoever owns a mistyped
address could reset the password and read the archive. According to the Amplify skill:

- Confirmation and reset emails come from a shared no-reply address under the name "Keepsake".
- At most 100 of them go out per AWS account, Region and UTC day. Past that, none is sent, and the page
  isn't told. An address gets one link a minute.
- A link works for 1 hour. Addresses such as `name@example.com` get no email at all.
- The app's own SMTP server, set in `platform.customEmail.smtp`, removes the daily limit.
- Resetting a password signs out other devices (confirmed on the local stack during the walkthrough).
- Clicking a confirmation link confirms the address and asks the person to sign in; a pending invite link
  survives that step.

## Photos

Photos of shared stories are stored in Postgres, in `archive_story_photos`, as a JPEG the browser
has reduced to at most 280,000 characters (about 210 KB). Site pictures are stored as a path.

The existing S3 route was not used. It identifies people by an anonymous browser id, so it has no
way to check that a relative was invited; sharing through it would need a new Lambda that verifies
Amplify sign-ins, or links that work for anyone who has them. In Postgres, the photo follows the
same rule as the story, in the same place, and is never on a public URL. Re-encoding also drops
the file's metadata, such as where it was taken.

The cost is space. At every limit at once, a story takes about 1 MB (photo, text, interview and 30
long memories), so the Basic plan's 1 GB database holds roughly 1,000 stories of the largest size.
One account can keep 50. If the archive outgrows that, photos are the part to move to S3.

## Existing stories

Browser storage and the optional DynamoDB and S3 sync are unchanged. Nothing is copied to the archive until
the person presses "Add to archive" on a story. The browser copy stays, and later edits reach the
archive only when they press "Update the archive copy".

Neither copy silently replaces a different one:

- "Open to edit" asks when the browser and the archive hold different versions. A newer browser card is
  never replaced; the archive version can be opened as a separate card.
- An update names the archive version it replaces, and the database refuses it if another device has
  saved one since. The page then shows that version's date and asks before replacing it.

Keepsake's fictional example can't be added, even after its card has been recompiled or saved.

A relative's words live only in `story_contributions`. They never enter a story's `conversation`,
which the rest of the app treats as the owner's own words.

## Run it locally

Needs Docker and AWS CLI v2. No AWS account is used.

```bash
npm ci
aws amplifygen3 local run      # backend on :3001, site on the port it prints, test mail on :8025
npm run build                  # in another terminal
npm run test:family            # access rules, tested as real users, and what the build contains
npm run test:family -- --mutate   # slow: also breaks each rule in turn and expects a check to fail
aws amplifygen3 local db lint --schema public,private
```

`npm run test:family` creates five throwaway users on the local stack and deletes them at the end.
It refuses to run against anything but localhost.

Change the schema with a new file (`aws amplifygen3 local migration create --description "..."`),
then run `aws amplifygen3 local gen-types --output-file src/types/database.ts`.

## Deploying it

Not done yet: this has run only on the local stack. Each step needs the account owner.

1. Sign in, then run `aws amplifygen3 app list` and check that `name` in `amplify.jsonc` is the name of the
   existing app. Another name would create a second app. Check with `app get` that the install
   command, build command and output folder there match `amplify.jsonc`, which takes precedence.
2. **Turn off fork pull request deployments on `preview` first.** A backend can't be added while any
   environment deploys them:
   `aws amplifygen3 env edit --env preview --deploy-on-fork-pull-request disable`.
3. **Decide which branches `preview` should track before the backend exists.** From then on, each git
   branch that deploys to `preview` gets a database of its own. It starts empty, counts against
   the account's branch limit, and stays after the branch is deleted or its pull request is closed.
   `env edit --git-branch` narrows the list (it replaces the whole set).
   `aws amplifygen3 branch delete` removes a database and its data.
4. Create the backend, in one of two ways. A push or a pull request does not create it.
   - `aws amplifygen3 app edit --app <name> --backend add`, then push this branch. The push deploys it
     and applies `migrations/`.
   - `aws amplifygen3 deploy` from this branch. This uses a database named `source-upload`, separate
     from the one this branch's pushes and pull request use.
5. Wait for the deployment: the first can stay `Queued` for up to an hour while the database is created.
   Then run `aws amplifygen3 migration list --env preview` and `aws amplifygen3 db lint --env preview`,
   and walk through an invite with two accounts.
6. Production comes last, and only with the owner's approval. If production deploys on a push to
   `main`, which connecting a repository sets up, then **merging this branch after step 4 is a
   production deployment** and creates production's own database.

If `preview` has both the push and the pull request trigger on, each commit on an open pull request
starts two deployments. Keep one of them.

On the Basic plan the service pauses a backend after 7 days without use, and when its monthly compute hours
run out. Open the site shortly before judging, and check `aws amplifygen3 app get`.

## Local verification status

Tested on the local Amplify Gen 3 stack only (Docker 29.2.1, local backend image 1.2.1, Mailpit); no cloud
backend has been created or tested.

- **Verified on real local Postgres (`c87563d` / `bbf1bab`):**
  - Clean reset (`drop schema if exists private cascade`, then `local reset --yes`) applied `20270102074831_family_archive.sql` with `drift: null` and `0` pending migrations.
  - `local db lint --schema public,private --level info --fail-on error` and `--level performance` both returned `[]` (0 findings).
  - `local gen-types --output-file src/types/database.ts` regenerated matching types (`bbf1bab`).
  - Direct Data API access tests (`npm run test:family`): **135 passed, 0 failed** (including `quote_withdrawn`, `private.story_lines` parity with JS on all 6 samples, `Prefer: count=planned` / `count=estimated` returning 400/null to a stranger, parallel 50-story lock, multi-byte limits, and bundle secret check).
  - Live-backend two-person Chrome walkthrough (desktop, 390 px, 320 px, real Mailpit emails, left-out `"zeppelin"` sentences, `quote_withdrawn` trigger, drafts and unsaved-work dialog): **37 passed, 0 failed**.
  - Demo account script (`scripts/family-demo-accounts.mjs`): `create --pairs 1 --local --no-passwords` succeeded (`exit 0`).
- **Not re-run against Docker after the last edit:**
  - A second migration (`migrations/20270102122606_allow_user_delete_cascade_on_close_open_invites.sql`) changes `private.close_open_invites()` to `security definer` (with `set search_path = ''`, execute revoked from `public, anon, authenticated`, and an early `if (select auth.uid()) is null then return null; end if;` guard) after the run uncovered an HTTP 500 in BetterAuth `remove-user` when deleting a user whose cascade deleted a `story_members` row (which failed `test:family` user cleanup after 135/135 checks passed, and demo `reset`/`delete`). Adding it as a new migration avoids `checksum_mismatch` on databases that already applied `20270102074831_family_archive.sql`. That migration — and demo `reset`/`delete` after it — has **not** been re-run against Docker yet.
  - Rule mutations (`npm run test:family -- --mutate`) were skipped on the final schema because `test:family` exited 1 during `finally` user cleanup.

## Known limits

- If a relative repeated a sentence that the owner later left out, it stays in the relative's memory until they
  change it. The database's automatic backups can also hold an earlier copy until they expire.
- Stories written before "Before we write" existed are copied with their whole interview.
- When a card reworded on another device replaces the older one here, a new wording that shares no longer word
  with the old one may be paired with the wrong sentence. "Before we write" shows both wordings.
- Accounts are free, so many accounts together could still fill the database. Each is held to 50 stories.
- The owner can't rename themselves on a story already in the archive, and a relative who wants
  another name has to leave and be invited again.
- There is no "delete my account" button yet.
