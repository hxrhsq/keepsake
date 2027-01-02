# Demo accounts for judges

Not in use yet. This waits for the account owner to approve a cloud backend, and for a private place
to give judges the passwords. If the contest form has no private field, skip this: the built-in example
at `#family/example` needs no account.

Each numbered pair is an owner and a relative with one story, a copy of the fictional bear. Its title
starts with "Fictional demo", its introduction carries the site's fictional-demo notice, and both people
are named "(fictional demo)". Pairs can't see each other's stories.

## Create them

Needs the AWS CLI, signed in to the account that runs the app. Run it in your own terminal, not
through an AI agent or a build: the passwords are shown once, and the script stops if its output is
being recorded.

```bash
npm run demo:accounts -- create --pairs 3 --env preview --dry-run   # only prints the commands
npm run demo:accounts -- create --pairs 3 --env preview
```

Use the environment whose site the judges will open. Accounts in one environment don't exist in another.
If the command lists several branches, add `--branch-arn` with the one the site uses.

Copy the passwords straight into the contest's private notes for judges. Don't put them in the
repository, an issue, a pull request or the public description.

## Text for the private notes

> Keepsake needs no account to try: open "See how a family remembers it" on the home page.
> To use the real shared archive, pick a pair at random and sign in under Family. Sign in as the owner
> in one browser and the relative in a private window to see both sides. Everything in these accounts
> is fictional. Please don't add anything personal: other judges may use the same pair.

## Put a pair back

Two people using one pair can undo each other's changes, delete its story, fill its 50 places or
change a password. To start it again:

```bash
npm run demo:accounts -- reset --pair 2 --env preview
```

It deletes both accounts with everything they wrote, then creates them again. Type the passwords the
judges already have to keep them, or leave them empty for new ones. Nothing resets by itself: Amplify Gen 3
has no scheduled jobs. Check the pairs once a day while judging is open.

Delete them all when judging ends:

```bash
npm run demo:accounts -- delete --pair 1 --env preview
```

## Worth knowing

- The addresses end in `example.com`, where nobody has a mailbox, so nobody can reset a password by
  email. No email is sent when they are created.
- The Basic plan pauses a backend after 7 days without use. Opening a pair once a day also prevents that.
