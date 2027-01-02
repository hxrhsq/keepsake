/**
 * Tests the family archive's access rules as real users, through the Data API, with no page
 * in between. Local stack only: it creates throwaway users and deletes them at the end.
 *
 *   aws amplifygen3 local run          (in another terminal)
 *   npm run build                      (the last check reads dist/)
 *   npm run test:family
 *   npm run test:family -- --mutate    (slow: also breaks each rule in turn, and expects a check to fail)
 *   npm run test:family -- --mutate --minutes 10    (stops starting new ones after 10 minutes, and lists the rest)
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createClient } from '@aws-amplifygen3/backend-client-js';
import { splitIntoLines } from '../src/services/storyLines.ts';

const URL_ = process.env.AMPLIFY_BACKEND_URL ?? JSON.parse(readFileSync('amplify.local.json', 'utf8')).local.endpoint;
const KEY = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? 'hpk_v1.local';
if (!['localhost', '127.0.0.1'].includes(new URL(URL_).hostname)) {
  throw new Error(`This check creates users and rewrites rules, so it only runs against the local stack, not ${URL_}`);
}

// ------------------------------------------------------------------ helpers

let results = [];
let isQuiet = false;
/** While a rule is broken on purpose, one failed check is the answer: no need to run the rest. */
class Caught extends Error {}
let stopAtFirstFailure = false;
const say = (line) => isQuiet || console.log(line);
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok) });
  say(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${JSON.stringify(detail)}`}`);
  if (!ok && stopAtFirstFailure) throw new Caught(name);
}
const empty = (r) => !r.error && Array.isArray(r.data) && r.data.length === 0;
/** Refused for the reason we expect: an error code, or the message of a function's own error. */
function refused(r, expected) {
  const got = r.error ? [r.error.code, r.error.message] : ['allowed'];
  if (got.includes(expected)) return true;
  say(`      expected ${expected}, got ${got.join(' ')}`);
  return false;
}
/** Refused by one named check on a table, not by some other limit. */
function breaks(r, constraint) {
  if (!refused(r, '23514')) return false;
  if (r.error.message.includes(constraint)) return true;
  say(`      expected ${constraint}, got ${r.error.message}`);
  return false;
}

function cli(args, input) {
  const run = spawnSync('aws', ['amplifygen3', 'local', ...args], { encoding: 'utf8', input });
  if (run.status !== 0) throw new Error(`aws amplifygen3 local ${args.slice(0, 3).join(' ')} failed: ${run.stderr || run.error}`);
  return run.stdout;
}
/** Runs as the database admin, to set up or confirm what no user is able to. */
const admin = (sql) => JSON.parse(cli(['db', 'query', sql, '--output', 'json']) || '[]');
const adminDo = (sql) => cli(['db', 'query', sql, '--all-results', '--output', 'json']);

const password = randomBytes(18).toString('base64url');
const emails = [];
async function createUser(tag) {
  const email = `family-check-${tag}-${Date.now()}@example.com`;
  // The CLI reads the password from stdin, so it never shows up in a process list.
  cli(['backend', 'user', 'create', '--email', email, '--name', tag, '--email-verified'], password);
  emails.push(email);
  const client = createClient(URL_, KEY);
  const { data, error } = await client.auth.signIn.email({ email, password });
  if (error) throw new Error(`${tag}: ${error.code} ${error.message}`);
  return { client, id: data.user.id, email };
}
/** Tokens last 15 minutes, less than a run with --mutate. */
async function refresh(user) {
  const { data } = await user.client.auth.getSession();
  user.jwt = data.session.access_token;
}

/** A bare HTTP call, as a script or curl would make it. */
async function raw(method, path, { jwt, body, headers } = {}) {
  const res = await fetch(`${URL_}${path}`, {
    method,
    headers: {
      apikey: KEY,
      'content-type': 'application/json',
      Prefer: 'return=representation',
      ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON.
  }
  return { status: res.status, json, text, range: res.headers.get('content-range') };
}
/** Answered normally, with no rows: what row level security gives someone with no access. */
const rawEmpty = (r) => r.status === 200 && Array.isArray(r.json) && r.json.length === 0;
/**
 * A write with no filter and nothing returned. Postgres then doesn't consult the SELECT policy,
 * so only the write policy itself stands between the caller and everyone's rows.
 */
const blindWrite = (method, table, user, body) =>
  raw(method, `/rest/${table}`, { jwt: user.jwt, body, headers: { Prefer: 'return=minimal' } });

const jpeg = (text) => `data:image/jpeg;base64,${Buffer.from(text).toString('base64')}`;
const JPEG = jpeg('not really a photo');
const NEW_JPEG = jpeg('a different photo');
const STORY_BODY = 'We drove to Big Sur in 1984. It rained the whole week.\n\nI never said I lost it. I kept the camera under my coat.';
const V1 = '2027-01-01T10:00:00Z';
const V2 = '2027-01-01T11:00:00Z';
const storyArgs = (localId, overrides = {}) => ({
  p_local_id: localId,
  p_owner_name: 'Dad',
  p_object_name: 'Old camera',
  p_title: 'The camera from Big Sur',
  p_introduction: 'A camera that went everywhere.',
  p_body: STORY_BODY,
  p_people: ['My brother'],
  p_places: ['Big Sur'],
  p_edited_by_owner: false,
  p_told_at: V1,
  p_source_updated_at: V1,
  p_stock_image_path: null,
  p_photo: JPEG,
  p_snapshot: { conversation: [{ id: 'm1', sender: 'person', text: 'Interview only: I never told my brother.' }] },
  p_base_version: null,
  ...overrides,
});
const bareStory = (localId) => ({
  local_id: localId, owner_name: 'Dad', object_name: 'x', title: 'x', body: 'x', told_at: V1, source_updated_at: V1,
});
const TABLES = [
  'archive_stories',
  'archive_story_photos',
  'archive_story_snapshots',
  'story_members',
  'story_invites',
  'story_contributions',
];

// ------------------------------------------------------------------ the checks

async function main({ owner, mei, jun, stranger }) {
  const anon = createClient(URL_, KEY);
  for (const user of [owner, mei, jun, stranger]) {
    await refresh(user);
    await user.client.from('story_contributions').delete().eq('author_id', user.id);
    await user.client.from('archive_stories').delete().eq('owner_id', user.id);
  }

  const save = (user, args) => user.client.rpc('save_archive_story', args);
  const inviteTo = async (storyId, label) =>
    (await owner.client.rpc('create_story_invite', { p_story_id: storyId, p_label: label })).data?.[0];
  const join = (user, token, name, relation = '') =>
    user.client
      .rpc('accept_story_invite', { p_token: token, p_display_name: name, p_relation: relation })
      .then((r) => r.data?.[0]?.outcome);
  const peek = (token) => anon.rpc('peek_story_invite', { p_token: token });

  // -------------------------------------------------------- what the database itself says
  const tableGrants = admin(`select grantee || ' ' || table_name || ' ' || string_agg(privilege_type, ',' order by privilege_type) as g
    from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC')
    group by grantee, table_name order by 1`).map((r) => r.g);
  check('table-wide grants are exactly these, none for anon', JSON.stringify(tableGrants) === JSON.stringify([
    'authenticated archive_stories DELETE,SELECT',
    'authenticated archive_story_photos DELETE,INSERT,SELECT',
    'authenticated archive_story_snapshots INSERT,SELECT',
    'authenticated story_contributions DELETE,SELECT',
    'authenticated story_invites DELETE',
    'authenticated story_members DELETE,SELECT',
  ]), tableGrants);
  const callable = admin(`select r.rolname || ' ' || n.nspname || '.' || p.proname as f
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join (values ('anon'), ('authenticated')) r(rolname)
    where n.nspname in ('public', 'private') and has_function_privilege(r.rolname, p.oid, 'execute') order by 1`).map((r) => r.f);
  check('functions can be run by exactly these roles', JSON.stringify(callable) === JSON.stringify([
    'anon public.peek_story_invite',
    'authenticated private.my_story_ids',
    'authenticated private.story_lines',
    'authenticated public.accept_story_invite',
    'authenticated public.create_story_invite',
    'authenticated public.peek_story_invite',
    'authenticated public.save_archive_story',
  ]), callable);
  const rls = admin(`select count(*) filter (where relrowsecurity and not relforcerowsecurity) || '/' || count(*) as n
    from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`)[0].n;
  check('row level security is on for all six tables', rls === '6/6', rls);

  // -------------------------------------------------------- owner
  const saved = await save(owner, storyArgs('story-1'));
  const storyId = saved.data;
  check('owner can add a story', !saved.error && Boolean(storyId), saved.error);
  const otherId = (await save(owner, storyArgs('story-2', { p_title: 'A second, private story' }))).data;
  const photoOf = async (user, id) =>
    (await user.client.from('archive_story_photos').select('data_url').eq('story_id', id)).data?.[0]?.data_url;

  const again = await save(owner, storyArgs('story-1', { p_photo: null, p_base_version: V1, p_source_updated_at: V2 }));
  check('owner can update their archive copy', again.data === storyId, again);
  check('updating without a photo keeps the photo already there', (await photoOf(owner, storyId)) === JPEG);
  const stale = { p_body: 'An older version.', p_source_updated_at: '2027-01-01T12:00:00Z' };
  check('a device with an old version cannot replace a newer one',
    refused(await save(owner, storyArgs('story-1', { ...stale, p_base_version: V1 })), 'archive_changed') &&
    refused(await save(owner, storyArgs('story-1', stale)), 'archive_changed') &&
    admin(`select body from public.archive_stories where id = '${storyId}'`)[0].body === STORY_BODY);
  await save(owner, storyArgs('story-2', { p_photo: NEW_JPEG, p_base_version: V1, p_source_updated_at: V2 }));
  check('owner can replace their photo', (await photoOf(owner, otherId)) === NEW_JPEG);
  await save(owner, storyArgs('story-2', {
    p_photo: null, p_stock_image_path: '/images/objects/old-camera.jpg', p_base_version: V2, p_source_updated_at: V2,
  }));
  check('choosing a site picture removes the photo', (await photoOf(owner, otherId)) === undefined);
  const snapshot = await owner.client.from('archive_story_snapshots').select('snapshot').eq('story_id', storyId);
  check('owner can read their own interview', snapshot.data?.[0]?.snapshot?.conversation?.length === 1, snapshot);
  check('owner cannot rename themselves, hand a story over, or change its browser id',
    refused(await owner.client.from('archive_stories').update({ owner_name: 'Mei' }).eq('id', storyId), '42501') &&
    refused(await owner.client.from('archive_stories').update({ owner_id: stranger.id }).eq('id', storyId), '42501') &&
    refused(await owner.client.from('archive_stories').update({ local_id: 'x' }).eq('id', storyId), '42501'));

  const invite = await inviteTo(storyId, 'Aunt Mei');
  check('invite token is 64 hex characters', /^[0-9a-f]{64}$/.test(invite?.token ?? ''));
  const days = (Date.parse(invite?.expires_at) - Date.now()) / 86_400_000;
  check('invite expires in 7 days', days > 6.9 && days <= 7.01, days);
  const stored = admin(`select encode(token_hash, 'hex') as hash, to_jsonb(i)::text as row from public.story_invites i where id = '${invite.invite_id}'`)[0];
  check('only the SHA-256 of the token is stored',
    stored.hash === createHash('sha256').update(invite.token).digest('hex') && !stored.row.includes(invite.token));
  check('not even the owner can read the token hash, or who used a link',
    refused(await owner.client.from('story_invites').select('token_hash'), '42501') &&
    refused(await owner.client.from('story_invites').select('used_by'), '42501'));

  // -------------------------------------------------------- signed out
  for (const table of TABLES) {
    const r = await raw('GET', `/rest/${table}?select=*`);
    check(`signed out: ${table} is refused`, r.status === 401 && r.json?.code === '42501', r);
  }
  check('signed out: peek with a made-up token returns nothing', empty(await peek(randomBytes(32).toString('hex'))));
  const preview = await peek(invite.token);
  check('signed out with the link: sees only the two names, the label and the end date',
    Object.keys(preview.data?.[0] ?? {}).sort().join() === 'expires_at,label,object_name,owner_name', preview);
  for (const [fn, args] of [
    ['accept_story_invite', { p_token: invite.token, p_display_name: 'X', p_relation: '' }],
    ['create_story_invite', { p_story_id: storyId, p_label: 'X' }],
    ['save_archive_story', storyArgs('story-1')],
  ]) {
    check(`signed out: ${fn} is refused`, refused(await anon.rpc(fn, args), '42501'));
  }

  // -------------------------------------------------------- stranger, knowing every id
  for (const table of TABLES) {
    const columns = table === 'story_invites' ? 'id,story_id' : '*';
    check(`stranger: ${table} is empty`, empty(await stranger.client.from(table).select(columns)));
    const key = table === 'archive_stories' ? 'id' : 'story_id';
    const r = await raw('GET', `/rest/${table}?select=${columns}&${key}=eq.${storyId}`, { jwt: stranger.jwt });
    check(`stranger: ${table} by guessed story id is empty`, rawEmpty(r), r);
  }
  const embed = `/rest/archive_stories?select=id,archive_story_photos(data_url)&id=eq.${storyId}`;
  const ownEmbed = await raw('GET', embed, { jwt: owner.jwt });
  check('the same request with the photo embedded works for the owner',
    [ownEmbed.json?.[0]?.archive_story_photos].flat()[0]?.data_url === JPEG, ownEmbed);
  const embedded = await raw('GET', embed, { jwt: stranger.jwt });
  check('stranger: cannot reach the photo by embedding it', rawEmpty(embedded), embedded);
  const counted = await raw('HEAD', '/rest/archive_stories?select=id', { jwt: stranger.jwt, headers: { Prefer: 'count=exact' } });
  check('stranger: a count gives away nothing', counted.status === 200 && counted.range === '*/0', counted);
  for (const kind of ['planned', 'estimated']) {
    const r = await raw('HEAD', '/rest/archive_stories?select=id', { jwt: stranger.jwt, headers: { Prefer: `count=${kind}` } });
    say(`NOTE  count=${kind} answers ${r.status} with ${r.range} to a stranger`);
  }
  check('stranger: cannot invite themselves, and a hidden story answers like an unknown one',
    refused(await stranger.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'me' }), 'story_not_found') &&
    refused(await stranger.client.rpc('create_story_invite', { p_story_id: randomUUID(), p_label: 'me' }), 'story_not_found'));
  check('stranger: cannot insert a membership row',
    refused(await stranger.client.from('story_members').insert({ story_id: storyId, user_id: stranger.id, display_name: 'me' }), '42501'));
  check('stranger: cannot insert an invite row with a token of their own',
    refused(await stranger.client.from('story_invites').insert({ story_id: storyId, token_hash: '\\x00', expires_at: '2099-01-01' }), '42501'));
  check('stranger: cannot add a memory',
    refused(await stranger.client.from('story_contributions').insert({ story_id: storyId, body: 'hi' }), 'WRITE_CONFLICT'));
  check('stranger: cannot attach a photo or an interview',
    // story-2 has no photo, so nothing but the policy can refuse this one.
    refused(await stranger.client.from('archive_story_photos').insert({ story_id: otherId, data_url: JPEG }), 'WRITE_CONFLICT') &&
    refused(await stranger.client.from('archive_story_snapshots').insert({ story_id: storyId, snapshot: {} }), 'WRITE_CONFLICT'));
  check('stranger: cannot create a story in the owner’s name',
    refused(await stranger.client.from('archive_stories').insert({ ...bareStory('x'), owner_id: owner.id }), '42501'));
  const sameLocalId = await save(stranger, storyArgs('story-1', { p_owner_name: 'Stranger' }));
  check('stranger: reusing the owner’s browser id makes their own story, not a change to the owner’s',
    Boolean(sameLocalId.data) && sameLocalId.data !== storyId, sameLocalId);
  check('stranger: a wrong token is refused', (await join(stranger, randomBytes(32).toString('hex'), 'S')) === 'invalid');
  check('stranger: an invite id or its hash is not a token',
    (await join(stranger, invite.invite_id, 'S')) === 'invalid' && (await join(stranger, stored.hash, 'S')) === 'invalid');
  const privateSchema = await raw('POST', '/rest/rpc/my_story_ids', { jwt: stranger.jwt, body: {}, headers: { 'Content-Profile': 'private' } });
  // PGRST106: the schema isn't served. PGRST202: no such function in the schemas that are.
  check('stranger: helper functions in the private schema are not served',
    ['PGRST106', 'PGRST202'].includes(privateSchema.json?.code), privateSchema);
  const servedFunction = await raw('POST', '/rest/rpc/peek_story_invite', { jwt: stranger.jwt, body: { p_token: 'x' } });
  check('the same kind of call reaches a function that is served', rawEmpty(servedFunction), servedFunction);

  // -------------------------------------------------------- joining
  check('relative: cannot take the owner’s name', (await join(mei, invite.token, ' dad ')) === 'name_taken');
  const disguises = ['D\u200Bad', 'Ｄａｄ', 'Dad\u3164', 'D\u034Fad', 'Dad\u{E0041}', 'Da\uFE0Fd'];
  const outcomes = [];
  for (const name of disguises) outcomes.push(await join(mei, invite.token, name));
  check('relative: cannot take it with invisible or wide characters', outcomes.every((o) => o === 'name_taken'), outcomes);
  check('relative: cannot join with a name that is blank once cleaned', (await join(mei, invite.token, ' \u200B\u3164 ')) === 'name_required');
  check('relative: joins with the link', (await join(mei, invite.token, 'Mei', 'His little sister')) === 'joined');
  check('a used link does not admit anyone else', (await join(stranger, invite.token, 'S')) === 'invalid');
  check('a used link shows nothing', empty(await peek(invite.token)));

  const visible = await mei.client.from('archive_stories').select('id, title');
  check('relative: sees that story and no other', visible.data?.length === 1 && visible.data[0].id === storyId, visible);
  check('relative: sees its photo', (await photoOf(mei, storyId)) === JPEG);
  check('relative: cannot read the interview', empty(await mei.client.from('archive_story_snapshots').select('*')));
  const people = await mei.client.from('story_members').select('*');
  check('relative: the member list holds no email address',
    people.data?.length === 1 && Object.keys(people.data[0]).sort().join() === 'display_name,joined_at,relation,story_id,user_id', people);
  check('relative: cannot list invites', empty(await mei.client.from('story_invites').select('id')));
  check('relative: cannot invite others',
    refused(await mei.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'x' }), 'story_not_found'));
  check('relative: cannot edit the story or its photo, or delete either',
    empty(await mei.client.from('archive_stories').update({ body: 'mine now' }).eq('id', storyId).select('id')) &&
    empty(await mei.client.from('archive_stories').delete().eq('id', storyId).select('id')) &&
    empty(await mei.client.from('archive_story_photos').update({ data_url: NEW_JPEG }).eq('story_id', storyId).select('story_id')) &&
    empty(await mei.client.from('archive_story_photos').delete().eq('story_id', storyId).select('story_id')));
  check('relative: cannot write the interview',
    refused(await mei.client.from('archive_story_snapshots').insert({ story_id: storyId, snapshot: {} }), 'WRITE_CONFLICT'));
  check('relative: cannot rename themselves past the checks',
    refused(await mei.client.from('story_members').update({ display_name: 'Dad' }).eq('user_id', mei.id).select('user_id'), '42501'));

  // -------------------------------------------------------- memories
  const words = '  No.  It was ’86 — and it never rained!\n\n\tI have the sunburn to prove it 🌞 <b>really</b>  ';
  const quote = 'It rained the whole week.';
  for (const fragment of ['I lost it.', 'I lost it', 'e', 'It rained', 'I was wrong about everything.']) {
    check(`a fragment or made-up line can’t be pinned on the owner: “${fragment}”`,
      refused(await mei.client.from('story_contributions').insert({ story_id: storyId, body: 'x', quoted_line: fragment }), 'quote_not_in_story'));
  }
  const added = await mei.client.from('story_contributions').insert({ story_id: storyId, body: words, quoted_line: quote }).select().single();
  check('relative: adds a memory with a whole line they remember differently', !added.error, added.error);
  const memoryId = added.data?.id;
  const seen = await owner.client.from('story_contributions').select('*').eq('story_id', storyId);
  check('owner reads it exactly as typed, under the relative’s id',
    seen.data?.[0]?.body === words && seen.data[0].author_id === mei.id, seen);
  check('a quote can’t be swapped for a fragment later',
    refused(await mei.client.from('story_contributions').update({ quoted_line: 'I lost it.' }).eq('id', memoryId), 'quote_not_in_story'));
  check('relative: cannot sign a memory as the owner',
    refused(await mei.client.from('story_contributions').insert({ story_id: storyId, body: 'x', author_id: owner.id }), '42501'));
  check('relative: cannot hand their memory to someone else, backdate it or move it',
    refused(await mei.client.from('story_contributions').update({ author_id: owner.id }).eq('id', memoryId), '42501') &&
    refused(await mei.client.from('story_contributions').update({ created_at: '1990-01-01' }).eq('id', memoryId), '42501') &&
    refused(await mei.client.from('story_contributions').update({ story_id: otherId }).eq('id', memoryId), '42501'));
  check('relative: cannot add a memory to the owner’s other story',
    refused(await mei.client.from('story_contributions').insert({ story_id: otherId, body: 'x' }), 'WRITE_CONFLICT'));
  check('owner: cannot write a memory, or sign one as a relative',
    refused(await owner.client.from('story_contributions').insert({ story_id: storyId, body: 'x' }), 'WRITE_CONFLICT') &&
    refused(await owner.client.from('story_contributions').insert({ story_id: storyId, body: 'x', author_id: mei.id }), '42501'));
  check('owner: cannot add a member without an invite',
    refused(await owner.client.from('story_members').insert({ story_id: storyId, user_id: stranger.id, display_name: 'Made up' }), '42501'));
  check('owner: cannot edit or delete a relative’s memory',
    empty(await owner.client.from('story_contributions').update({ body: 'It did rain.' }).eq('id', memoryId).select('id')) &&
    empty(await owner.client.from('story_contributions').delete().eq('id', memoryId).select('id')));

  const junInvite = await inviteTo(storyId, 'Jun');
  check('second relative: cannot use a name already on the story', (await join(jun, junInvite.token, 'mei')) === 'name_taken');
  check('second relative: joins', (await join(jun, junInvite.token, 'Jun')) === 'joined');
  const edit = await raw('PATCH', `/rest/story_contributions?id=eq.${memoryId}`, { jwt: jun.jwt, body: { body: 'changed' } });
  check('second relative: cannot change someone else’s memory', rawEmpty(edit), edit);
  const del = await raw('DELETE', `/rest/story_contributions?id=eq.${memoryId}`, { jwt: jun.jwt });
  check('second relative: cannot delete someone else’s memory', rawEmpty(del), del);
  check('second relative: cannot remove another member',
    empty(await jun.client.from('story_members').delete().eq('user_id', mei.id).select('user_id')));
  const disagree = await jun.client.from('story_contributions').insert({ story_id: storyId, body: 'It rained, but only at night.', quoted_line: quote }).select('id');
  check('two people can differ on the same line, and both stay',
    !disagree.error && (await owner.client.from('story_contributions').select('id').eq('story_id', storyId)).data?.length === 2);
  check('a memory over 8,000 characters is refused',
    breaks(await jun.client.from('story_contributions').update({ body: 'x'.repeat(8001) }).eq('author_id', jun.id), 'story_contributions_body_check'));

  // -------------------------------------------------------- the owner takes a line back
  const pinned = () => admin(`select author_id, body, quoted_line, quote_withdrawn, updated_at::text as at
    from public.story_contributions where story_id = '${storyId}' order by author_id`);
  const beforeEdit = pinned();
  await owner.client.from('archive_stories').update({ body: `${STORY_BODY}\n\nOne line more.` }).eq('id', storyId);
  check('editing the story leaves a pinned line that is still in it', JSON.stringify(pinned()) === JSON.stringify(beforeEdit), pinned());
  await owner.client.from('archive_stories').update({ body: STORY_BODY.replace(quote, '').trim() }).eq('id', storyId);
  const afterEdit = pinned();
  check('a line the owner takes out of the story is gone from every memory it was pinned to',
    afterEdit.length === 2 && !JSON.stringify(afterEdit).includes(quote) && afterEdit.every((c) => c.quoted_line === null), afterEdit);
  check('the memories themselves stay word for word, and don’t count as edited',
    JSON.stringify(afterEdit.map((c) => [c.author_id, c.body, c.at])) === JSON.stringify(beforeEdit.map((c) => [c.author_id, c.body, c.at])), afterEdit);
  check('relative: cannot pin the removed line again',
    refused(await mei.client.from('story_contributions').update({ quoted_line: quote }).eq('id', memoryId), 'quote_not_in_story'));
  check('relative: cannot claim or hide that the owner took a line back',
    refused(await mei.client.from('story_contributions').update({ quote_withdrawn: false }).eq('id', memoryId), '42501'));
  await owner.client.from('archive_stories').update({ body: STORY_BODY }).eq('id', storyId);

  // -------------------------------------------------------- writes that skip the SELECT policies
  const open = await inviteTo(storyId, 'Still open');
  const state = () => admin(`select
      (select string_agg(title || body, '|' order by id) from public.archive_stories where owner_id = '${owner.id}')
      || (select string_agg(data_url, '|' order by story_id) from public.archive_story_photos where story_id in ('${storyId}', '${otherId}'))
      || (select string_agg(snapshot::text, '|' order by story_id) from public.archive_story_snapshots where story_id in ('${storyId}', '${otherId}'))
      || (select string_agg(user_id || display_name, '|' order by user_id) from public.story_members where story_id = '${storyId}')
      || (select count(*) from public.story_invites where story_id = '${storyId}')
      || (select string_agg(body, '|' order by author_id) from public.story_contributions where story_id = '${storyId}') as s`)[0].s;
  const before = state();
  for (const [who, user] of [['stranger', stranger], ['second relative', jun]]) {
    await blindWrite('PATCH', 'archive_stories', user, { title: 'hacked' });
    await blindWrite('PATCH', 'archive_story_photos', user, { data_url: NEW_JPEG });
    await blindWrite('PATCH', 'archive_story_snapshots', user, { snapshot: {} });
    await blindWrite('DELETE', 'story_invites', user);
    await blindWrite('DELETE', 'archive_story_photos', user);
    await blindWrite('DELETE', 'archive_stories', user);
    if (user === stranger) {
      // These two would also touch a relative's own rows, which is allowed.
      await blindWrite('PATCH', 'story_contributions', user, { body: 'hacked' });
      await blindWrite('DELETE', 'story_contributions', user);
      await blindWrite('DELETE', 'story_members', user);
    }
    check(`${who}: unfiltered updates and deletes change nothing here`, state() === before);
  }
  await blindWrite('PATCH', 'story_contributions', jun, { body: 'It rained, but only at night!' });
  await blindWrite('DELETE', 'story_contributions', owner);
  await blindWrite('PATCH', 'story_contributions', owner, { body: 'It did rain.' });
  const bodies = admin(`select body from public.story_contributions where story_id = '${storyId}' order by body`).map((r) => r.body);
  check('an unfiltered edit reaches only the person’s own memory, and never the owner’s relatives’',
    bodies.length === 2 && bodies.includes(words) && bodies.includes('It rained, but only at night!'), bodies);

  // -------------------------------------------------------- invites: reuse, expiry, limit
  check('a member or the owner opening a live link doesn’t use it up',
    (await join(jun, open.token, 'Jun')) === 'already_in' && (await join(owner, open.token, 'Dad')) === 'already_in' &&
    (await peek(open.token)).data?.length === 1);
  const revoked = await inviteTo(storyId, 'Sam');
  check('relative: cannot revoke an invite', empty(await mei.client.from('story_invites').delete().eq('id', revoked.invite_id).select('id')));
  check('owner: revokes an invite', (await owner.client.from('story_invites').delete().eq('id', revoked.invite_id).select('id')).data?.length === 1);
  check('a revoked link is refused and shows nothing',
    (await join(stranger, revoked.token, 'Sam')) === 'invalid' && empty(await peek(revoked.token)));
  const late = await inviteTo(storyId, 'Late');
  check('owner: cannot extend an invite',
    refused(await owner.client.from('story_invites').update({ expires_at: '2099-01-01' }).eq('id', late.invite_id), '42501'));
  admin(`update public.story_invites set expires_at = now() - interval '1 second' where id = '${late.invite_id}' returning id`);
  check('an expired link is refused and shows nothing',
    (await join(stranger, late.token, 'Late')) === 'invalid' && empty(await peek(late.token)));
  const race = await inviteTo(otherId, 'Race');
  const raced = await Promise.all([join(stranger, race.token, 'S'), join(jun, race.token, 'J')]);
  check('two people opening one link at once: only one gets in', raced.filter((o) => o === 'joined').length === 1, raced);
  let made = 0;
  let last;
  do {
    last = await owner.client.rpc('create_story_invite', { p_story_id: otherId, p_label: `n${made}` });
    made += last.error ? 0 : 1;
  } while (!last.error && made < 40);
  check('a story stops at 30 people and open invites together', made === 29 && refused(last, 'too_many_invites'), made);

  // -------------------------------------------------------- removal and leaving
  const spare = await inviteTo(storyId, 'Anyone');
  check('owner: removes a member',
    (await owner.client.from('story_members').delete().eq('story_id', storyId).eq('user_id', mei.id).select('user_id')).data?.length === 1);
  check('removed relative: loses the story, photo, people and everyone’s memories at once',
    empty(await mei.client.from('archive_stories').select('id')) &&
    empty(await mei.client.from('archive_story_photos').select('story_id')) &&
    empty(await mei.client.from('story_members').select('user_id')) &&
    (await mei.client.from('story_contributions').select('author_id')).data?.every((c) => c.author_id === mei.id));
  check('removed relative: their memory is off the story',
    (await owner.client.from('story_contributions').select('author_id').eq('story_id', storyId)).data?.every((c) => c.author_id !== mei.id));
  check('removed relative: cannot edit it back in, or rejoin with the old link',
    empty(await mei.client.from('story_contributions').update({ body: 'x' }).eq('id', memoryId).select('id')) &&
    (await join(mei, invite.token, 'Mei')) === 'invalid');
  check('removed relative: cannot rejoin with another link that was still open',
    (await join(mei, spare.token, 'Mei')) === 'invalid' && (await join(mei, open.token, 'Mei')) === 'invalid');
  check('removing someone leaves another story’s links alone',
    admin(`select count(*) as n from public.story_invites where story_id = '${otherId}' and used_at is null`)[0].n === '29');
  check('removed relative: can still delete their own words',
    (await mei.client.from('story_contributions').delete().eq('id', memoryId).select('id')).data?.length === 1);
  const afterwards = await inviteTo(storyId, 'After');
  check('a member can leave, and no longer sees the story',
    (await jun.client.from('story_members').delete().eq('story_id', storyId).eq('user_id', jun.id).select('user_id')).data?.length === 1 &&
    empty(await jun.client.from('archive_stories').select('id').eq('id', storyId)));
  check('someone leaving doesn’t close the owner’s links', (await peek(afterwards.token)).data?.length === 1);

  // -------------------------------------------------------- limits
  check('a photo over the size limit is refused',
    breaks(await save(owner, storyArgs('big', { p_photo: `data:image/jpeg;base64,${'A'.repeat(300_000)}` })), 'archive_story_photos'));
  check('a picture that isn’t a JPEG data URL is refused',
    breaks(await save(owner, storyArgs('svg', { p_photo: 'data:image/svg+xml;base64,PHN2Zz4=' })), 'archive_story_photos') &&
    breaks(await save(owner, storyArgs('url', { p_photo: null, p_stock_image_path: 'https://evil.example/x.jpg' })), 'stock_image_path'));
  // The limit is 6,000 bytes, and é is two: 3,001 of them are refused though they are only 3,001 characters.
  for (const list of ['people', 'places']) {
    const withNames = (names) => save(owner, storyArgs('names', { [`p_${list}`]: names }));
    check(`${list}: 6,002 bytes in 3,001 characters is refused`, breaks(await withNames(['é'.repeat(3001)]), `archive_stories_${list}_limit`));
    check(`${list}: 61 short names is refused`, breaks(await withNames(Array(61).fill('x')), `archive_stories_${list}_limit`));
    const fits = await withNames(['é'.repeat(3000)]);
    check(`${list}: exactly 6,000 bytes is kept`, Boolean(fits.data), fits);
    await owner.client.from('archive_stories').delete().eq('local_id', 'names');
  }
  check('a refused save leaves nothing behind',
    empty(await owner.client.from('archive_stories').select('id').in('local_id', ['big', 'svg', 'url'])));
  // Two stories so far: 20 requests of 5 at once would make 102.
  await Promise.all(Array.from({ length: 20 }, (_, i) =>
    owner.client.from('archive_stories').insert(Array.from({ length: 5 }, (_, j) => bareStory(`fill-${i}-${j}`)))));
  const kept = Number(admin(`select count(*) as n from public.archive_stories where owner_id = '${owner.id}'`)[0].n);
  check('parallel requests can’t pass 50 stories', kept === 47, kept);
  check('one account can keep 50 stories, and no more',
    !(await owner.client.from('archive_stories').insert(['a', 'b', 'c'].map(bareStory))).error &&
    refused(await owner.client.from('archive_stories').insert(bareStory('d')), 'archive_full'));

  // -------------------------------------------------------- deleting
  check('owner: deleting the story deletes everything on it',
    (await owner.client.from('archive_stories').delete().eq('id', storyId).select('id')).data?.length === 1 &&
    admin(`select (select count(*) from public.story_contributions where story_id = '${storyId}')
                + (select count(*) from public.story_members where story_id = '${storyId}')
                + (select count(*) from public.story_invites where story_id = '${storyId}')
                + (select count(*) from public.archive_story_photos where story_id = '${storyId}')
                + (select count(*) from public.archive_story_snapshots where story_id = '${storyId}') as n`)[0].n === '0');
}

/** Checks that don't depend on the rules --mutate changes. */
async function once() {
  const email = `family-check-unconfirmed-${Date.now()}@example.com`;
  const client = createClient(URL_, KEY);
  const signUp = await client.auth.signUp.email({ email, password, name: 'Unconfirmed' });
  emails.push(email);
  check('signing up gives no session until the address is confirmed', !signUp.error && signUp.data.session === null, signUp);
  const signIn = await client.auth.signIn.email({ email, password });
  check('an unconfirmed address cannot sign in', signIn.error?.code === 'EMAIL_NOT_VERIFIED', signIn.error);

  const samples = [
    STORY_BODY,
    'I don’t think Mr. Lee lost it. J. Tan did.',
    'I never said... maybe I lost it.',
    '“It rained.” She laughed!  Then we left',
    'One.\r\n\r\n Two \nthree? Four (really.) Five',
    '今天下雨了。明天呢？ Yes! No. Not really',
  ];
  for (const sample of samples) {
    const fromDatabase = admin(`select line from private.story_lines($sample$${sample}$sample$) as line`).map((r) => r.line);
    check(`page and database split the same lines: ${JSON.stringify(sample.slice(0, 32))}`,
      JSON.stringify(fromDatabase) === JSON.stringify(splitIntoLines(sample)), { fromDatabase, page: splitIntoLines(sample) });
  }

  const isBuilt = existsSync('dist/assets');
  check('there is a build to inspect (npm run build)', isBuilt);
  if (isBuilt) {
    const bundle = readdirSync('dist/assets').map((f) => readFileSync(`dist/assets/${f}`, 'latin1')).join('');
    const dbPassword = readFileSync('.secrets/db_password', 'utf8').trim();
    check('the built site holds no database password or connection string',
      !bundle.includes(dbPassword) && !/postgres(ql)?:\/\//.test(bundle));
  }
}

// ------------------------------------------------------------------ breaking each rule on purpose

/** Every rule worth breaking, as the SQL that breaks it and the SQL that puts it back. */
function mutations() {
  const list = [];
  const policies = admin(`select policyname, tablename, cmd, qual, with_check from pg_policies where schemaname = 'public' order by tablename, policyname`);
  for (const p of policies) {
    const create = (using, withCheck) =>
      `create policy "${p.policyname}" on public.${p.tablename} for ${p.cmd} to authenticated` +
      `${p.qual ? ` using (${using})` : ''}${p.with_check ? ` with check (${withCheck})` : ''};`;
    const drop = `drop policy if exists "${p.policyname}" on public.${p.tablename};`;
    const restore = `${drop} ${create(p.qual, p.with_check)}`;
    list.push({ name: `${p.policyname}: dropped`, apply: drop, restore, rank: 2 });
    list.push({ name: `${p.policyname}: open to everyone signed in`, apply: `${drop} ${create('true', 'true')}`, restore, rank: 0 });
  }
  const triggers = admin(`select t.tgname, c.relname, pg_get_triggerdef(t.oid) as def from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and t.tgname <> 'archive_stories_touch' order by 1`);
  for (const t of triggers) {
    list.push({ name: `${t.tgname}: dropped`, apply: `drop trigger ${t.tgname} on public.${t.relname};`, restore: `${t.def};`, rank: 1 });
  }
  // An opened policy is the dangerous mistake, so those go first. A dropped one mostly locks people out.
  return list.sort((a, b) => a.rank - b.rank);
}

async function mutate(users) {
  const list = mutations();
  console.log(`\nBreaking ${list.length} rules, one at a time. Each should make a check fail.`);
  const unnoticed = [];
  const skipped = [];
  const limit = Number(process.argv[process.argv.indexOf('--minutes') + 1]);
  const until = process.argv.includes('--minutes') && limit > 0 ? Date.now() + limit * 60_000 : Infinity;
  for (const { name, apply, restore } of list) {
    if (Date.now() > until) {
      skipped.push(name);
      continue;
    }
    results = [];
    adminDo(apply);
    try {
      isQuiet = true;
      stopAtFirstFailure = true;
      await main(users);
    } catch (error) {
      if (!(error instanceof Caught)) results.push({ name: `stopped: ${error.message}`, ok: false });
    } finally {
      isQuiet = false;
      stopAtFirstFailure = false;
      adminDo(restore);
    }
    const caught = results.filter((r) => !r.ok).map((r) => r.name);
    if (caught.length === 0) unnoticed.push(name);
    console.log(`${caught.length ? 'CAUGHT    ' : 'UNNOTICED '} ${name}${caught.length ? `\n            by: ${caught[0]}` : ''}`);
  }
  if (skipped.length) console.log(`\nOut of time. Not tried (${skipped.length}): ${skipped.join('; ')}`);
  return unnoticed;
}

let exitCode = 1;
try {
  const users = {
    owner: await createUser('owner'),
    mei: await createUser('relative'),
    jun: await createUser('second-relative'),
    stranger: await createUser('stranger'),
  };
  await once();
  const startedAt = Date.now();
  await main(users);
  console.log(`\nOne pass of the checks took ${Math.round((Date.now() - startedAt) / 1000)} seconds.`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} passed, ${failed} failed`);
  exitCode = failed ? 1 : 0;
  if (process.argv.includes('--mutate') && !failed) {
    const unnoticed = await mutate(users);
    results = [];
    isQuiet = true;
    await main(users);
    isQuiet = false;
    const broken = results.filter((r) => !r.ok).length;
    console.log(`\nRules broken without any check noticing: ${unnoticed.length ? unnoticed.join('; ') : 'none'}`);
    console.log(`With every rule put back: ${results.length - broken} passed, ${broken} failed`);
    exitCode = unnoticed.length || broken ? 1 : 0;
  }
} catch (error) {
  isQuiet = false;
  console.log(`FAIL  the run stopped: ${error.message}`);
} finally {
  // Their stories, memories and memberships are deleted with them.
  for (const email of emails) cli(['backend', 'user', 'delete', '--email', email, '--yes']);
  console.log(`Deleted ${emails.length} test users.`);
}
process.exitCode = exitCode;
