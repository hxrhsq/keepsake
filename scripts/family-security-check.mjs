/**
 * Tests the family archive's access rules as real users, through the Data API, with no page
 * in between. Local stack only: it signs up four throwaway users and deletes them at the end.
 *
 *   aws amplifygen3 local run          (in another terminal)
 *   npm run build                      (the last check reads dist/)
 *   npm run test:family
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createClient } from '@aws-amplifygen3/backend-client-js';

const URL_ = process.env.AMPLIFY_BACKEND_URL ?? JSON.parse(readFileSync('amplify.local.json', 'utf8')).local.endpoint;
const KEY = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? 'hpk_v1.local';
if (!['localhost', '127.0.0.1'].includes(new URL(URL_).hostname)) {
  throw new Error(`This check signs up test users, so it only runs against the local stack, not ${URL_}`);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${JSON.stringify(detail)}`}`);
}
const empty = (r) => !r.error && Array.isArray(r.data) && r.data.length === 0;
/** Refused for the reason we expect: an error code, or the message of a function's own error. */
function refused(r, expected) {
  const got = r.error ? [r.error.code, r.error.message] : ['allowed'];
  if (got.includes(expected)) return true;
  console.log(`      expected ${expected}, got ${got.join(' ')}`);
  return false;
}

/** Refused by one named check on a table, not by some other limit. */
function breaks(r, constraint) {
  return refused(r, '23514') && (r.error.message.includes(constraint) || (console.log(`      expected ${constraint}, got ${r.error.message}`), false));
}

function cli(...args) {
  const run = spawnSync('aws', ['amplifygen3', 'local', ...args], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`aws amplifygen3 local ${args[0]} failed: ${run.stderr || run.error}`);
  return run.stdout;
}
/** Runs as the database admin, to set up or confirm what no user is able to. */
const admin = (sql) => JSON.parse(cli('db', 'query', sql, '--output', 'json') || '[]');

const password = randomBytes(18).toString('base64url');
const users = [];
async function signUp(tag) {
  const client = createClient(URL_, KEY);
  const email = `family-check-${tag}-${Date.now()}@example.com`;
  const { data, error } = await client.auth.signUp.email({ email, password, name: tag });
  if (error) throw new Error(`${tag}: ${error.code} ${error.message}`);
  users.push(email);
  return { client, id: data.user.id, jwt: data.session.access_token, email };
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

const JPEG = `data:image/jpeg;base64,${Buffer.from('not really a photo').toString('base64')}`;
const SECRET_LINE = 'Interview only: I never told my brother I lost the first one.';
const storyArgs = (localId, overrides = {}) => ({
  p_local_id: localId,
  p_owner_name: 'Dad',
  p_object_name: 'Old camera',
  p_title: 'The camera from Big Sur',
  p_introduction: 'A camera that went everywhere.',
  p_body: 'We drove to Big Sur in 1984. It rained the whole week.\n\nI kept the camera under my coat.',
  p_people: ['My brother'],
  p_places: ['Big Sur'],
  p_edited_by_owner: false,
  p_told_at: '2027-01-01T10:00:00Z',
  p_source_updated_at: '2027-01-01T10:00:00Z',
  p_stock_image_path: null,
  p_photo: JPEG,
  p_snapshot: { conversation: [{ id: 'm1', sender: 'person', text: SECRET_LINE }] },
  p_base_version: null,
  ...overrides,
});
const TABLES = [
  'archive_stories',
  'archive_story_photos',
  'archive_story_snapshots',
  'story_members',
  'story_invites',
  'story_contributions',
];

async function main() {
  const owner = await signUp('owner');
  const mei = await signUp('relative');
  const jun = await signUp('second-relative');
  const stranger = await signUp('stranger');
  const anon = createClient(URL_, KEY);

  // ------------------------------------------------------------ owner
  const saved = await owner.client.rpc('save_archive_story', storyArgs('story-1'));
  const storyId = saved.data;
  check('owner can add a story', !saved.error && Boolean(storyId), saved.error);
  const other = await owner.client.rpc('save_archive_story', storyArgs('story-2', { p_title: 'A second, private story' }));
  const otherId = other.data;
  const again = await owner.client.rpc('save_archive_story', storyArgs('story-1', {
    p_photo: null, p_base_version: '2027-01-01T10:00:00Z', p_source_updated_at: '2027-01-01T11:00:00Z',
  }));
  check('owner can update their archive copy', again.data === storyId, again);
  const stale = { p_body: 'An older version.', p_source_updated_at: '2027-01-01T12:00:00Z' };
  check('a device with an old version cannot replace a newer one',
    refused(await owner.client.rpc('save_archive_story', storyArgs('story-1', { ...stale, p_base_version: '2027-01-01T10:00:00Z' })), 'archive_changed') &&
    refused(await owner.client.rpc('save_archive_story', storyArgs('story-1', stale)), 'archive_changed') &&
    admin(`select body from public.archive_stories where id = '${storyId}'`)[0].body === storyArgs('').p_body);
  const photo = await owner.client.from('archive_story_photos').select('data_url').eq('story_id', storyId);
  check('updating without a photo keeps the photo already there', photo.data?.[0]?.data_url === JPEG, photo);

  const invite = (await owner.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'Aunt Mei' })).data?.[0];
  check('invite token is 64 hex characters', /^[0-9a-f]{64}$/.test(invite?.token ?? ''));
  const days = (Date.parse(invite.expires_at) - Date.now()) / 86_400_000;
  check('invite expires in 7 days', days > 6.9 && days <= 7.01, days);
  const stored = admin(`select encode(token_hash, 'hex') as hash, to_jsonb(i)::text as row from public.story_invites i where id = '${invite.invite_id}'`)[0];
  check('only the SHA-256 of the token is stored',
    stored.hash === createHash('sha256').update(invite.token).digest('hex') && !stored.row.includes(invite.token));
  check('not even the owner can read the token hash',
    refused(await owner.client.from('story_invites').select('token_hash'), '42501'));

  // ------------------------------------------------------------ signed out
  for (const table of TABLES) {
    const r = await raw('GET', `/rest/${table}?select=*`);
    check(`signed out: ${table} is refused`, r.status === 401 && r.json?.code === '42501', r);
  }
  check('signed out: peek with a made-up token returns nothing',
    empty(await anon.rpc('peek_story_invite', { p_token: randomBytes(32).toString('hex') })));
  const peek = await anon.rpc('peek_story_invite', { p_token: invite.token });
  check('signed out with the link: sees only the two names, the label and the end date',
    Object.keys(peek.data?.[0] ?? {}).sort().join() === 'expires_at,label,object_name,owner_name', peek);
  for (const [fn, args] of [
    ['accept_story_invite', { p_token: invite.token, p_display_name: 'X', p_relation: '' }],
    ['create_story_invite', { p_story_id: storyId, p_label: 'X' }],
    ['save_archive_story', storyArgs('story-1')],
  ]) {
    check(`signed out: ${fn} is refused`, refused(await anon.rpc(fn, args), '42501'));
  }

  // ------------------------------------------------------------ stranger, knowing every id
  for (const table of TABLES) {
    const columns = table === 'story_invites' ? 'id,story_id' : '*';
    check(`stranger: ${table} is empty`, empty(await stranger.client.from(table).select(columns)));
    const key = table === 'archive_stories' ? 'id' : 'story_id';
    const r = await raw('GET', `/rest/${table}?select=${columns}&${key}=eq.${storyId}`, { jwt: stranger.jwt });
    check(`stranger: ${table} by guessed story id is empty`, rawEmpty(r), r);
  }
  const embed = `/rest/archive_stories?select=id,archive_story_photos(data_url)&id=eq.${storyId}`;
  check('the same request with the photo embedded works for the owner',
    (await raw('GET', embed, { jwt: owner.jwt })).json?.[0]?.archive_story_photos?.data_url === JPEG);
  const embedded = await raw('GET', embed, { jwt: stranger.jwt });
  check('stranger: cannot reach the photo by embedding it', rawEmpty(embedded), embedded);
  const counted = await raw('HEAD', '/rest/archive_stories?select=id', { jwt: stranger.jwt, headers: { Prefer: 'count=exact' } });
  check('stranger: a count gives away nothing', counted.status === 200 && counted.range === '*/0', counted);
  check('stranger: cannot invite themselves',
    refused(await stranger.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'me' }), 'story_not_found'));
  check('stranger: cannot insert a membership row',
    refused(await stranger.client.from('story_members').insert({ story_id: storyId, user_id: stranger.id, display_name: 'me' }), '42501'));
  check('stranger: cannot insert an invite row with a token of their own',
    refused(await stranger.client.from('story_invites').insert({ story_id: storyId, token_hash: '\\x00', expires_at: '2099-01-01' }), '42501'));
  check('stranger: cannot add a memory',
    refused(await stranger.client.from('story_contributions').insert({ story_id: storyId, body: 'hi' }), 'WRITE_CONFLICT'));
  check('stranger: cannot change the story',
    empty(await stranger.client.from('archive_stories').update({ title: 'hacked' }).eq('id', storyId).select('id')));
  check('stranger: cannot delete the story',
    empty(await stranger.client.from('archive_stories').delete().eq('id', storyId).select('id')));
  check('stranger: cannot attach a photo or an interview',
    refused(await stranger.client.from('archive_story_photos').insert({ story_id: storyId, data_url: JPEG }), 'WRITE_CONFLICT') &&
    refused(await stranger.client.from('archive_story_snapshots').insert({ story_id: storyId, snapshot: {} }), 'WRITE_CONFLICT'));
  check('stranger: cannot create a story in the owner’s name',
    refused(await stranger.client.from('archive_stories').insert({
      owner_id: owner.id, local_id: 'x', owner_name: 'Dad', object_name: 'x', title: 'x', body: 'x',
      told_at: '2027-01-01', source_updated_at: '2027-01-01',
    }), '42501'));
  const sameLocalId = await stranger.client.rpc('save_archive_story', storyArgs('story-1', { p_owner_name: 'Stranger' }));
  check('stranger: reusing the owner’s browser id makes their own story, not a change to the owner’s',
    Boolean(sameLocalId.data) && sameLocalId.data !== storyId, sameLocalId);
  check('stranger: a wrong token is refused',
    (await stranger.client.rpc('accept_story_invite', { p_token: randomBytes(32).toString('hex'), p_display_name: 'S', p_relation: '' })).data?.[0]?.outcome === 'invalid');
  check('stranger: an invite id or its hash is not a token',
    (await stranger.client.rpc('accept_story_invite', { p_token: invite.invite_id, p_display_name: 'S', p_relation: '' })).data?.[0]?.outcome === 'invalid' &&
    (await stranger.client.rpc('accept_story_invite', { p_token: stored.hash, p_display_name: 'S', p_relation: '' })).data?.[0]?.outcome === 'invalid');
  const privateSchema = await raw('POST', '/rest/rpc/my_story_ids', { jwt: stranger.jwt, body: {}, headers: { 'Content-Profile': 'private' } });
  // PGRST106: the schema isn't served. PGRST202: no such function in the schemas that are.
  check('stranger: helper functions in the private schema are not served',
    ['PGRST106', 'PGRST202'].includes(privateSchema.json?.code), privateSchema);
  const servedFunction = await raw('POST', '/rest/rpc/peek_story_invite', { jwt: stranger.jwt, body: { p_token: 'x' } });
  check('the same kind of call reaches a function that is served', rawEmpty(servedFunction), servedFunction);
  check('nothing the stranger tried changed the story', admin(`select title from public.archive_stories where id = '${storyId}'`)[0].title === storyArgs('').p_title);

  // ------------------------------------------------------------ joining
  const join = (user, token, name, relation = '') =>
    user.client.rpc('accept_story_invite', { p_token: token, p_display_name: name, p_relation: relation }).then((r) => r.data?.[0]?.outcome);
  check('relative: cannot take the owner’s name', (await join(mei, invite.token, ' dad ')) === 'name_taken');
  check('relative: cannot take it with invisible characters or wide letters',
    (await join(mei, invite.token, 'D\u200Bad')) === 'name_taken' && (await join(mei, invite.token, 'Ｄａｄ')) === 'name_taken');
  check('relative: joins with the link', (await join(mei, invite.token, 'Mei', 'His little sister')) === 'joined');
  check('a used link does not admit anyone else', (await join(stranger, invite.token, 'S')) === 'invalid');
  check('a used link shows nothing', empty(await anon.rpc('peek_story_invite', { p_token: invite.token })));

  const visible = await mei.client.from('archive_stories').select('id, title');
  check('relative: sees that story and no other', visible.data?.length === 1 && visible.data[0].id === storyId, visible);
  check('relative: sees its photo', (await mei.client.from('archive_story_photos').select('story_id')).data?.length === 1);
  check('relative: cannot read the interview', empty(await mei.client.from('archive_story_snapshots').select('*')));
  const people = await mei.client.from('story_members').select('*');
  check('relative: the member list holds no email address',
    people.data?.length === 1 && Object.keys(people.data[0]).sort().join() === 'display_name,joined_at,relation,story_id,user_id', people);
  check('relative: cannot list invites', empty(await mei.client.from('story_invites').select('id')));
  check('relative: cannot invite others', refused(await mei.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'x' }), 'story_not_found'));
  check('relative: cannot edit the story, its photo, or delete it',
    empty(await mei.client.from('archive_stories').update({ body: 'mine now' }).eq('id', storyId).select('id')) &&
    empty(await mei.client.from('archive_story_photos').update({ data_url: JPEG }).eq('story_id', storyId).select('story_id')) &&
    empty(await mei.client.from('archive_stories').delete().eq('id', storyId).select('id')));
  check('relative: cannot rename themselves past the checks',
    refused(await mei.client.from('story_members').update({ display_name: 'Dad' }).eq('user_id', mei.id).select('user_id'), '42501'));

  // ------------------------------------------------------------ memories
  const words = '  No.  It was ’86 — and it never rained!\n\n\tI have the sunburn to prove it 🌞 <b>really</b>  ';
  const quote = 'It rained the whole week.';
  const added = await mei.client.from('story_contributions').insert({ story_id: storyId, body: words, quoted_line: quote }).select().single();
  check('relative: adds a memory with a line they remember differently', !added.error, added.error);
  const seen = await owner.client.from('story_contributions').select('*').eq('story_id', storyId);
  check('owner reads it exactly as typed, under the relative’s id',
    seen.data?.[0]?.body === words && seen.data[0].author_id === mei.id, seen);
  const original = await owner.client.from('archive_stories').select('body').eq('id', storyId).single();
  check('the owner’s story is unchanged beside it', original.data?.body === storyArgs('').p_body);
  check('a made-up quote can’t be pinned on the owner',
    refused(await mei.client.from('story_contributions').update({ quoted_line: 'I was wrong about everything.' }).eq('id', added.data.id), 'quote_not_in_story'));
  check('relative: cannot sign a memory as the owner',
    refused(await mei.client.from('story_contributions').insert({ story_id: storyId, body: 'x', author_id: owner.id }), '42501'));
  check('relative: cannot hand their memory to someone else or backdate it',
    refused(await mei.client.from('story_contributions').update({ author_id: owner.id }).eq('id', added.data.id), '42501') &&
    refused(await mei.client.from('story_contributions').update({ created_at: '1990-01-01' }).eq('id', added.data.id), '42501'));
  check('relative: cannot move it to another story',
    refused(await mei.client.from('story_contributions').update({ story_id: otherId }).eq('id', added.data.id), '42501'));
  check('relative: cannot add a memory to the owner’s other story',
    refused(await mei.client.from('story_contributions').insert({ story_id: otherId, body: 'x' }), 'WRITE_CONFLICT'));
  check('owner: cannot write a memory, or sign one as a relative',
    refused(await owner.client.from('story_contributions').insert({ story_id: storyId, body: 'x' }), 'WRITE_CONFLICT') &&
    refused(await owner.client.from('story_contributions').insert({ story_id: storyId, body: 'x', author_id: mei.id }), '42501'));
  check('owner: cannot add a member without an invite',
    refused(await owner.client.from('story_members').insert({ story_id: storyId, user_id: stranger.id, display_name: 'Made up' }), '42501'));
  check('owner: cannot edit a relative’s memory',
    empty(await owner.client.from('story_contributions').update({ body: 'It did rain.' }).eq('id', added.data.id).select('id')));
  check('owner: cannot delete a relative’s memory',
    empty(await owner.client.from('story_contributions').delete().eq('id', added.data.id).select('id')));

  const junInvite = (await owner.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'Jun' })).data[0];
  check('second relative: cannot use a name already on the story', (await join(jun, junInvite.token, 'mei')) === 'name_taken');
  check('second relative: joins', (await join(jun, junInvite.token, 'Jun')) === 'joined');
  const edit = await raw('PATCH', `/rest/story_contributions?id=eq.${added.data.id}`, { jwt: jun.jwt, body: { body: 'changed' } });
  check('second relative: cannot change someone else’s memory', rawEmpty(edit), edit);
  const del = await raw('DELETE', `/rest/story_contributions?id=eq.${added.data.id}`, { jwt: jun.jwt });
  check('second relative: cannot delete someone else’s memory', rawEmpty(del), del);
  check('second relative: cannot remove another member',
    empty(await jun.client.from('story_members').delete().eq('user_id', mei.id).select('user_id')));
  const disagree = await jun.client.from('story_contributions').insert({ story_id: storyId, body: 'It rained, but only at night.', quoted_line: quote }).select('id');
  check('two people can differ on the same line, and both stay',
    !disagree.error && (await owner.client.from('story_contributions').select('id').eq('story_id', storyId)).data?.length === 2);
  check('the memory is still word for word', admin(`select body from public.story_contributions where id = '${added.data.id}'`)[0].body === words);

  // ------------------------------------------------------------ revoking, expiry, removal
  const revoked = (await owner.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'Sam' })).data[0];
  check('relative: cannot revoke an invite', empty(await mei.client.from('story_invites').delete().eq('id', revoked.invite_id).select('id')));
  check('owner: revokes an invite', (await owner.client.from('story_invites').delete().eq('id', revoked.invite_id).select('id')).data?.length === 1);
  check('a revoked link is refused', (await join(stranger, revoked.token, 'Sam')) === 'invalid');
  check('a revoked link shows nothing', empty(await anon.rpc('peek_story_invite', { p_token: revoked.token })));

  const late = (await owner.client.rpc('create_story_invite', { p_story_id: storyId, p_label: 'Late' })).data[0];
  check('owner: cannot extend an invite', refused(await owner.client.from('story_invites').update({ expires_at: '2099-01-01' }).eq('id', late.invite_id), '42501'));
  admin(`update public.story_invites set expires_at = now() - interval '1 second' where id = '${late.invite_id}' returning id`);
  check('an expired link is refused', (await join(stranger, late.token, 'Late')) === 'invalid');

  const race = (await owner.client.rpc('create_story_invite', { p_story_id: otherId, p_label: 'Race' })).data[0];
  const outcomes = await Promise.all([join(stranger, race.token, 'S'), join(jun, race.token, 'J')]);
  check('two people opening one link at once: only one gets in', outcomes.filter((o) => o === 'joined').length === 1, outcomes);

  check('owner: removes a member',
    (await owner.client.from('story_members').delete().eq('story_id', storyId).eq('user_id', mei.id).select('user_id')).data?.length === 1);
  check('removed relative: loses the story, photo and everyone’s memories at once',
    empty(await mei.client.from('archive_stories').select('id')) &&
    empty(await mei.client.from('archive_story_photos').select('story_id')) &&
    (await mei.client.from('story_contributions').select('author_id')).data?.every((c) => c.author_id === mei.id));
  check('removed relative: their memory is off the story',
    (await owner.client.from('story_contributions').select('author_id').eq('story_id', storyId)).data?.every((c) => c.author_id !== mei.id));
  check('removed relative: cannot edit it back in or rejoin with the old link',
    empty(await mei.client.from('story_contributions').update({ body: 'x' }).eq('id', added.data.id).select('id')) &&
    (await join(mei, invite.token, 'Mei')) === 'invalid');
  check('removed relative: can still delete their own words',
    (await mei.client.from('story_contributions').delete().eq('id', added.data.id).select('id')).data?.length === 1);

  // ------------------------------------------------------------ limits
  check('a photo over the size limit is refused',
    refused(await owner.client.rpc('save_archive_story', storyArgs('big', { p_photo: `data:image/jpeg;base64,${'A'.repeat(300_000)}` })), '23514'));
  check('a picture that isn’t a JPEG data URL is refused',
    refused(await owner.client.rpc('save_archive_story', storyArgs('svg', { p_photo: 'data:image/svg+xml;base64,PHN2Zz4=' })), '23514') &&
    refused(await owner.client.rpc('save_archive_story', storyArgs('url', { p_photo: null, p_stock_image_path: 'https://evil.example/x.jpg' })), '23514'));
  // The limit is 6,000 bytes, and é is two: 3,001 of them are refused though they are only 3,001 characters.
  for (const list of ['people', 'places']) {
    const withNames = (names) => owner.client.rpc('save_archive_story', storyArgs('names', { [`p_${list}`]: names }));
    check(`${list}: 6,002 bytes in 3,001 characters is refused`, breaks(await withNames(['é'.repeat(3001)]), `archive_stories_${list}_limit`));
    check(`${list}: 61 short names is refused`, breaks(await withNames(Array(61).fill('x')), `archive_stories_${list}_limit`));
    const fits = await withNames(['é'.repeat(3000)]);
    check(`${list}: exactly 6,000 bytes is kept`, Boolean(fits.data), fits);
    await owner.client.from('archive_stories').delete().eq('local_id', 'names');
  }
  check('a refused save leaves nothing behind',
    empty(await owner.client.from('archive_stories').select('id').in('local_id', ['big', 'svg', 'url'])));
  const fill = Array.from({ length: 49 }, (_, i) => ({
    local_id: `fill-${i}`, owner_name: 'Dad', object_name: 'x', title: 'x', body: 'x', told_at: '2027-01-01', source_updated_at: '2027-01-01',
  }));
  check('one account can keep 50 stories', !(await owner.client.from('archive_stories').insert(fill.slice(0, 48))).error);
  check('one account can’t keep a 51st', refused(await owner.client.from('archive_stories').insert(fill[48]), 'archive_full'));

  // ------------------------------------------------------------ what ships to the browser
  const isBuilt = existsSync('dist/assets');
  check('there is a build to inspect (npm run build)', isBuilt);
  if (isBuilt) {
    const bundle = readdirSync('dist/assets').map((f) => readFileSync(`dist/assets/${f}`, 'latin1')).join('');
    const dbPassword = readFileSync('.secrets/db_password', 'utf8').trim();
    check('the built site holds no database password or connection string',
      !bundle.includes(dbPassword) && !/postgres(ql)?:\/\//.test(bundle));
  }

  // ------------------------------------------------------------ deleting
  check('owner: deleting the story deletes everything on it',
    (await owner.client.from('archive_stories').delete().eq('id', storyId).select('id')).data?.length === 1 &&
    admin(`select (select count(*) from public.story_contributions where story_id = '${storyId}')
                + (select count(*) from public.story_members where story_id = '${storyId}')
                + (select count(*) from public.story_invites where story_id = '${storyId}')
                + (select count(*) from public.archive_story_photos where story_id = '${storyId}')
                + (select count(*) from public.archive_story_snapshots where story_id = '${storyId}') as n`)[0].n === '0');
  check('an unknown story id gives the same answer as a hidden one',
    empty(await stranger.client.from('archive_stories').select('id').eq('id', randomUUID())));
}

try {
  await main();
} catch (error) {
  check(`the run finished (${error.message})`, false);
} finally {
  // Their stories, memories and memberships are deleted with them.
  for (const email of users) cli('backend', 'user', 'delete', '--email', email, '--yes');
  console.log(`\nDeleted ${users.length} test users.`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
