/**
 * Numbered pairs of demo accounts for contest judges: an owner who keeps one fictional story,
 * and a relative who has added a memory to it. See docs/DEMO_ACCOUNTS.md before running this.
 *
 *   npm run demo:accounts -- create --pairs 3 --env preview
 *   npm run demo:accounts -- reset --pair 2 --env preview
 *   npm run demo:accounts -- delete --pair 2 --env preview
 *
 * --local        use the local stack instead of --env
 * --dry-run      print the commands, and change nothing
 * --no-passwords don't show the new passwords (for testing the script itself)
 *
 * Passwords are made here, passed to the CLI on stdin, and shown once in the terminal. They are
 * never written to a file, and the script refuses to print them anywhere but a terminal.
 */
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { createClient } from '@aws-amplifygen3/backend-client-js';
import { EXAMPLE_FAMILY_STORY as EXAMPLE } from '../src/data/exampleFamilyStory.ts';
import { DEMO_STORY_DISCLOSURE, EXAMPLE_STORY } from '../src/data/exampleStory.ts';

const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  options: {
    pairs: { type: 'string' },
    pair: { type: 'string' },
    env: { type: 'string' },
    'branch-arn': { type: 'string' },
    local: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'no-passwords': { type: 'boolean', default: false },
  },
});
const [action] = positionals;
const isDryRun = options['dry-run'];

function stop(message) {
  console.error(message);
  process.exit(1);
}
const wholeNumber = (text, max) => (/^\d+$/.test(text ?? '') && +text >= 1 && +text <= max ? +text : null);
const pairs =
  action === 'create'
    ? Array.from({ length: wholeNumber(options.pairs, 10) ?? stop('create needs --pairs, from 1 to 10.') }, (_, i) => i + 1)
    : action === 'reset' || action === 'delete'
      ? [wholeNumber(options.pair, 10) ?? stop(`${action} needs --pair, from 1 to 10.`)]
      : stop('Say what to do: create, reset or delete.');
if (options.local === Boolean(options.env)) stop('Choose one: --local, or --env <name>.');
if (!isDryRun && action !== 'delete' && !options['no-passwords'] && !process.stdout.isTTY) {
  stop('Run this in your own terminal: the passwords are shown once, and this output is being recorded.');
}

// ------------------------------------------------------------------ the backend

const where = options.local
  ? []
  : ['--env', options.env, ...(options['branch-arn'] ? ['--branch-arn', options['branch-arn']] : [])];

function cli(args, input) {
  const full = ['amplifygen3', ...(options.local ? ['local'] : []), ...args];
  if (isDryRun) {
    console.log(`aws ${full.join(' ')}${input ? '   (password on stdin)' : ''}`);
    return '{}';
  }
  const run = spawnSync('aws', full, { encoding: 'utf8', input });
  if (run.status !== 0) throw new Error(`aws ${full.slice(0, 5).join(' ')}: ${(run.stderr || String(run.error)).trim()}`);
  return run.stdout;
}

function findBackend() {
  if (isDryRun) return null;
  if (options.local) {
    return { url: JSON.parse(readFileSync('amplify.local.json', 'utf8')).local.endpoint, key: 'hpk_v1.local' };
  }
  const info = JSON.parse(cli(['backend', 'info', ...where, '--output', 'json']));
  return { url: info.BackendUrl, key: info.PublishableKey };
}

// ------------------------------------------------------------------ accounts

// example.com is reserved: nobody owns these mailboxes, so nobody can reset a password by email.
const emailOf = (role, pair) => `keepsake-demo-${role}-${pair}@example.com`;
const ROLES = [
  ['owner', 'Nora (fictional demo)'],
  ['relative', 'Helen (fictional demo)'],
];
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const newPassword = () =>
  Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-');

function findUser(email) {
  if (isDryRun) return null;
  const { Items } = JSON.parse(cli(['backend', 'user', 'list', ...where, '--email', email, '--output', 'json']));
  return Items.find((user) => user.Email === email) ?? null;
}

function deletePair(pair) {
  for (const [role] of ROLES) {
    const email = emailOf(role, pair);
    // Their stories, memories, invites and sessions go with them.
    if (isDryRun || findUser(email)) cli(['backend', 'user', 'delete', ...where, '--email', email, '--yes']);
  }
}

async function signIn(backend, email, password) {
  const client = createClient(backend.url, backend.key);
  const { error } = await client.auth.signIn.email({ email, password });
  if (error) throw new Error(`${email} could not sign in: ${error.code ?? error.message}`);
  return client;
}
function unwrap({ data, error }) {
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data;
}

/** Everything below goes through the same rules as any visitor: no admin rights are used. */
async function fillPair(backend, pair, passwords) {
  const title = `Fictional demo ${pair}: ${EXAMPLE.title}`;
  const introduction = `${EXAMPLE.introduction} ${DEMO_STORY_DISCLOSURE}`;
  const owner = await signIn(backend, emailOf('owner', pair), passwords.owner);
  const storyId = unwrap(
    await owner.rpc('save_archive_story', {
      p_local_id: `fictional-demo-${pair}`,
      p_owner_name: 'Nora (fictional demo)',
      p_object_name: EXAMPLE.objectName,
      p_title: title,
      p_introduction: introduction,
      p_body: EXAMPLE.body,
      p_people: EXAMPLE.people,
      p_places: EXAMPLE.places,
      p_edited_by_owner: false,
      p_told_at: EXAMPLE.toldAt,
      p_source_updated_at: EXAMPLE.sourceUpdatedAt,
      p_stock_image_path: EXAMPLE.imageUrl,
      p_photo: null,
      // isDemo travels with it, so a copy opened in a browser still says it is fictional.
      p_snapshot: { ...EXAMPLE_STORY, id: `fictional-demo-${pair}`, title, introduction, imageUrl: undefined },
      p_base_version: null,
    })
  );
  const [invite] = unwrap(
    await owner.rpc('create_story_invite', { p_story_id: storyId, p_label: 'Helen (fictional demo)' })
  );

  const relative = await signIn(backend, emailOf('relative', pair), passwords.relative);
  const [joined] = unwrap(
    await relative.rpc('accept_story_invite', {
      p_token: invite.token,
      p_display_name: 'Helen (fictional demo)',
      p_relation: 'Nora’s mom, and the bear’s first owner',
    })
  );
  if (joined.outcome !== 'joined') throw new Error(`The relative of pair ${pair} could not join: ${joined.outcome}`);
  const memory = EXAMPLE.contributions.find((c) => c.authorId === 'example-helen');
  unwrap(
    await relative
      .from('story_contributions')
      .insert({ story_id: storyId, body: memory.body, quoted_line: memory.quotedLine })
      .select('id')
  );
}

// ------------------------------------------------------------------ asking

function ask(question, { isHidden = false } = {}) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (isHidden) {
    let isShown = false;
    prompt._writeToOutput = (text) => {
      if (!isShown) process.stdout.write(text);
      isShown = true;
    };
  }
  return new Promise((resolve) => {
    prompt.question(question, (answer) => {
      prompt.close();
      if (isHidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function choosePasswords(pair) {
  const passwords = { owner: newPassword(), relative: newPassword() };
  if (action !== 'reset' || isDryRun || options['no-passwords']) return passwords;
  console.log('To keep the passwords the judges already have, type them. Leave one empty to get a new one.');
  for (const [role] of ROLES) {
    const typed = await ask(`Password for ${emailOf(role, pair)}: `, { isHidden: true });
    if (typed && typed.length < 10) stop('That is shorter than 10 characters, so nothing was changed.');
    if (typed) passwords[role] = typed;
  }
  return passwords;
}

// ------------------------------------------------------------------ run

const target = options.local ? 'the local stack' : `the ${options.env} environment`;
if (!options.local && !isDryRun) {
  const change = { create: 'create', reset: 'delete and recreate', delete: 'delete' }[action];
  const answer = await ask(`This will ${change} demo pair ${pairs.join(', ')} in ${target}. Type ${options.env} to go on: `);
  if (answer !== options.env) stop('Nothing was changed.');
}

const backend = findBackend();
const created = [];
try {
  for (const pair of pairs) {
    if (action === 'create' && ROLES.some(([role]) => findUser(emailOf(role, pair)))) {
      console.log(`Pair ${pair} already exists, so it was left alone. Use reset --pair ${pair} to start it again.`);
      continue;
    }
    const passwords = action === 'delete' ? null : await choosePasswords(pair);
    if (action !== 'create') deletePair(pair);
    if (!passwords) continue;
    for (const [role, name] of ROLES) {
      const email = emailOf(role, pair);
      cli(['backend', 'user', 'create', ...where, '--email', email, '--name', name, '--email-verified'], passwords[role]);
    }
    created.push([pair, passwords]);
    if (!isDryRun) await fillPair(backend, pair, passwords);
    else console.log(`(then pair ${pair} signs in and adds its fictional story through the Data API)`);
    if (!isDryRun) console.log(`Pair ${pair} is ready in ${target}.`);
  }
} catch (error) {
  console.error(`Stopped: ${error.message}`);
  if (created.length) console.error(`Pair ${created.at(-1)[0]} may be incomplete. Run reset --pair ${created.at(-1)[0]}.`);
  process.exitCode = 1;
}

if (isDryRun) console.log(`Dry run: nothing was changed in ${target}.`);
else if (action === 'delete' && !process.exitCode) console.log(`Pair ${pairs[0]} is deleted from ${target}.`);
if (created.length && !isDryRun && !options['no-passwords']) {
  console.log('\nShown once. Put these in the contest’s private notes for judges, and nowhere else:\n');
  for (const [pair, passwords] of created) {
    for (const [role] of ROLES) console.log(`  Pair ${pair}  ${emailOf(role, pair).padEnd(38)} ${passwords[role]}`);
  }
}
