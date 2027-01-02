# Amplify skill log

How the AWS Agent Toolkit's `aws-amplify` skill (version 3) was used to build the family archive.
Entries record what was run and what happened, failures included. An AI coding agent did this work
in River Pilot, reading the skill from its installed folder. Times are China Standard Time (UTC+8).
Everything here ran on a local machine. No command created or changed anything in an AWS account.

## 2 January 2027

### Installing the skill (15:43)

| Command | Result |
|---|---|
| `aws --version` | `aws-cli/2.44.11 Python/3.14.11 Windows/11 exe/AMD64` |
| `aws agent-toolkit add-skill --skill-name aws-amplify --agent universal` | Installed `aws-amplify` (v3) to `~/.agents/skills` |
| `aws agent-toolkit list-installed-skills` | Lists `aws-amplify` |
| `aws agent-toolkit get-skill-metadata --skill-name aws-amplify` | Failed, exit 253: `NoRegion`, no AWS region configured. Not needed for local work |

### Choosing the approach (from 15:45)

| Skill file | What it led to |
|---|---|
| `SKILL.md` | No `amplify.jsonc` and no Gen 2 files in the project, so Gen 3. Local stack first. Every table gets its grants, RLS and policies in its migration. Only the publishable key reaches the browser |
| `backend-overview.md`, `backend-start.md`, `backend-local-setup.md`, `backend-page-with-login.md` | The order of work: scaffold, migration, client, local run, checks |
| `backend-auth-policies.md` | Members who see each other need a `SECURITY DEFINER` helper in a schema the Data API doesn't serve (`private.my_story_ids`), or the policy recurses |
| `backend-auth-grants-rls.md`, `backend-auth-keys.md` | Column-level grants, so a caller can't set an owner, an author or a timestamp |
| `backend-postgres-best-practices.md` | `(select auth.uid())` in policies, an index on each foreign key, membership checks as subqueries |
| `backend-available.md` | No file storage in the CLI, and an `s3` integration is for server code. This is a static site, so photos went into Postgres under the same policies as the story |
| `backend-auth-config.md`, `backend-auth-signup-email.md` | `backend.auth` with `appName`, and `emailAndPassword` kept on because a block replaces the defaults whole. Email verification was left off at first, and turned on after a review (below) |
| `core-routes.md` | Hash links instead of paths, so invite links need no rewrite and the token isn't sent to the web server |

### Scaffolding

| Command | Result |
|---|---|
| `docker desktop start` | The engine came up, then stopped when the agent's command ended and took its child processes with it. Opening Docker Desktop normally fixed it |
| `aws amplifygen3 local init --type fullstack --app keepsake` | Wrote `amplify.jsonc`, `migrations/` and `.secrets/`, updated `.gitignore`, and installed four SDK packages |
| `npm uninstall` of `db-js`, `auth-js` and `postgrest-js` | Our choice, not the skill's: the site imports only `backend-client-js`, which brings the other two it needs |
| Edit to `package-lock.json` | The machine's npm mirror had been written into the new entries. Changed them to `registry.npmjs.org`, like the rest of the file |
| `aws amplifygen3 local migration create --description "family archive"` | Created `20270102074831_family_archive.sql`, then filled in |

### Running and checking

| Skill file | Command | Result |
|---|---|---|
| `backend-local-run.md`, `backend-local-dev-server.md` | `aws amplifygen3 local run` | Pulled the local backend image 1.2.1 and Mailpit, applied the migration on the first try, started the site on port 5173 with the backend's URL and key |
| `backend-migrations-create.md` | `aws amplifygen3 local migration list` | 1 applied, 0 pending |
| `backend-database-local.md` | `aws amplifygen3 local db lint --schema public,private --level info --fail-on error` | No findings, exit 0. The same at `--level performance` |
| `backend-database-local.md` | `aws amplifygen3 local db query` on `pg_class`, grants and functions | RLS on for all 6 tables. `anon` has no table grants and can run one function, `peek_story_invite` |
| `backend-migrations-seed-types.md` | `aws amplifygen3 local gen-types --output-file src/types/database.ts` | Types for the client |
| `backend-auth-policies.md` "Testing policies", `backend-auth-data-api.md` | `npm run test:family` (our script) at commit `925e46a` | 90 of 90 checks passed with four local users, then `local backend user delete` removed them |
| `backend-auth-policies.md` "Testing policies" | `npm run test:family` at commit `285b09a`, after most refusals were tied to the exact error they should give | 90 of 90 again, with four new users, also deleted. Ten checks still accepted any HTTP error, which a later review caught. **This result does not cover later commits** |
| `backend-page-with-login.md` step 4 | `npm run build`, with and without `AMPLIFY_BACKEND_URL` and its key, just before commit `49e6090` | Both pass. The local database password is not in the bundle |
| `agent-workflows.md` "Before You Hand Off" | A two-person walk through the site in headless Chrome | Stopped partway when our script typed an invalid email address. The script is fixed, but the second run was put off because the computer's system drive was almost full. The owner's half worked, as far as creating an invite, and the invite page opened on a phone-sized screen. **The rest has not been checked in a browser** |
| `backend-local-commands.md` | Ended the site's dev server by its process id, not with `local stop`, which also stops the containers | The backend kept running. Docker Desktop was stopped later, to free memory |
| `backend-postgres-best-practices.md` | `aws amplifygen3 local migration create --description "limit people and places length"` | A re-read of the schema found that one story's list of names had no length limit. Written as a second migration, never applied |
| `backend-migrations-create.md` rules 2 and 3, `backend-migrations-seed-types.md` "Reset the local database" | No command | After a code review, that limit was folded into the first migration, with a check that stops one device from replacing a newer archive copy. The skill forbids editing an applied migration and gives `local reset` as the local way out. Only one local test database had applied it, and no deployed one exists. **The edited migration has not been applied or tested yet**: it needs `local reset`, which deletes local data and so needs the owner's yes, and the local stack is down |
| `backend-auth-signup-email.md`, `backend-auth-signin.md`, `backend-sdk-auth.md` | No command | A second review found that an unconfirmed, mistyped address could hand an archive to a stranger through password reset. Turned on `requireEmailVerification`, with links that come back to the site. **Not run yet** |
| `backend-auth-grants-rls.md`, `backend-postgres-best-practices.md` | No command | The same review led to these changes in the migration: removing someone closes open invites, quotes must be whole lines, a lock makes the 50-story limit hold, and every grant starts from an explicit `revoke`. **Not applied yet** |
| `backend-auth-policies.md`, `backend-auth-grants-rls.md` | No command | The owner can now leave sentences out before a story is written, and those must not stay in the archive. Added a trigger, owned by the schema and callable by nobody, that removes a pinned line from relatives' memories when the owner changes or removes it. **Not applied yet** |

### Read for deployment, not run

`backend-add.md`, `backend-deploy.md`, `backend-environments.md`, `core-app.md`, `core-git.md` and
`pull-request-deployments.md`. They led to the steps in
[FAMILY_ARCHIVE.md](FAMILY_ARCHIVE.md#deploying-it).
