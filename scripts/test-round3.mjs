// Rule test for must-try food, ticking off tickets and deleting shared ones when a trip is closed:
// node scripts/test-round3.mjs [baseUrl]. Throwaway accounts (new emails each run), deleted at the end.
const B = process.argv[2] || 'http://localhost:5174', A = '/api/auth.php', S = '/spliteasy/api/index.php';
const dev = B.includes('localhost');
function client() {
  let c = '';
  return async (u, b) => {
    const r = await fetch(B + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', cookie: c }, body: JSON.stringify(b) });
    const s = r.headers.get('set-cookie');
    if (s) c = s.split(';')[0];
    const t = await r.text();
    try { return [r.status, JSON.parse(t)]; } catch { return [r.status, t.slice(0, 300)]; }
  };
}
let fails = 0;
const ok = (label, cond, extra = '') => { if (!cond) fails++; console.log(cond ? 'PASS' : 'FAIL', label, cond ? '' : extra); };
const e = (r) => r[0] + ' ' + (r[1].error ?? JSON.stringify(r[1]));
const pw = 'T' + crypto.randomUUID(), d = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}@deploytest.spliteasy.test`;
const o = client(), m = client(), x = client();
try {
  for (const [c, n] of [[o, 'r3owner'], [m, 'r3mate'], [x, 'r3outsider']]) await c(A, { action: 'signup', name: n, email: n + d, password: pw });
  const id = (await o(S, { action: 'create_group', name: 'Round 3 test', currency: 'INR', guests: [] }))[1].groupId;
  const G = async (c = o) => (await c(S, { action: 'group', id }))[1], C = (c, b) => c(S, { groupId: id, ...b });
  await m(S, { action: 'join', token: (await G()).group.inviteToken });
  const [me, mate] = (await G()).members.map((p) => p.id);
  await C(o, { action: 'trip_settings', features: ['budget', 'kitty', 'checklist', 'plan', 'polls', 'quick', 'docs', 'food'], kittyHolder: me });
  let g = await G();
  ok('all 8 tools on', g.group.features.length === 8 && g.group.features.includes('food'), JSON.stringify(g.group.features));

  // must-try food
  const link = 'https://maps.app.goo.gl/AbC123?g_st=aw';
  let r = await C(o, { action: 'save_food', dish: '  Jigar   thanda ', place: 'Famous Jigarthanda', link });
  g = await G(m);
  let f = g.food[0];
  ok('a dish is added and seen by all', r[0] === 200 && f.dish === 'Jigar thanda' && f.place === 'Famous Jigarthanda' && f.link === link && !f.done && f.by === me, e(r));
  ok('only the dish is needed', (await C(m, { action: 'save_food', dish: 'Kari dosa' }))[0] === 200 && (await C(m, { action: 'save_food', dish: ' ' }))[0] === 400);
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://a.b/c', 'https://', 'https://a.b/"onclick', 'maps', `https://a.b/${'x'.repeat(1000)}`]) {
    ok(`link refused: ${bad.slice(0, 24)}`, (await C(o, { action: 'save_food', dish: 'z', link: bad }))[0] === 400);
  }
  await C(m, { action: 'toggle_food', id: f.id, done: true });
  f = (await G()).food[0];
  ok('one shared tick, anyone can tick', f.done && f.doneBy === mate && f.version === 1);
  ok('anyone can edit; the tick stays', (await C(m, { action: 'save_food', id: f.id, version: 1, dish: 'Jigarthanda', place: '', link: '' }))[0] === 200 && (await G()).food[0].done);
  ok('an edit on an old version is refused', (await C(o, { action: 'save_food', id: f.id, version: 1, dish: 'Mine' }))[0] === 409);
  await C(o, { action: 'toggle_food', id: f.id, done: false });
  f = (await G()).food[0];
  ok('untick', !f.done && f.doneBy === null && f.dish === 'Jigarthanda');
  r = await C(o, { action: 'delete_food', id: f.id });
  ok('delete, and once only', r[0] === 200 && (await C(o, { action: 'delete_food', id: f.id }))[0] === 409 && (await G()).food.length === 1);
  const out = await Promise.all(['save_food', 'toggle_food', 'delete_food', 'toggle_doc'].map((action) => C(x, { action, id: 1, dish: 'z' })));
  ok('outsiders are refused', out.every((z) => z[0] >= 403 && z[0] <= 404), out.map(e).join());

  // ticking off tickets
  const pdf = { data: Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF').toString('base64') };
  const add = async (c, title, extra = {}) => { await C(c, { action: 'save_doc', title, kind: 'entry', file: pdf, ...extra }); return (await G(c)).docs.find((z) => z.title === title).id; };
  const mine = await add(o, 'Owner shared'), theirs = await add(m, 'Mate shared'), theirs2 = await add(m, 'Mate shared 2');
  const secretO = await add(o, 'Owner secret', { private: true }), secretM = await add(m, 'Mate secret', { private: true });
  const doc = async (c, did) => (await G(c)).docs.find((z) => z.id === did);
  ok('not ticked at first', (await doc(o, mine)).done === false && (await doc(o, mine)).doneBy === null);
  r = await C(m, { action: 'toggle_doc', id: mine, done: true });
  let k = await doc(o, mine);
  ok('anyone who sees it can tick it', r[0] === 200 && k.done && k.doneBy === mate && k.version === 1, e(r));
  ok('a ticked one still opens', (await C(o, { action: 'doc_file', id: mine }))[0] === 200);
  ok("nobody can tick someone's private one", (await C(o, { action: 'toggle_doc', id: secretM, done: true }))[0] === 409 && !(await doc(m, secretM)).done);
  const at = (await o(S, { action: 'groups' }))[1].groups.find((z) => z.id === id).updatedAt;
  ok('own private one can be ticked', (await C(m, { action: 'toggle_doc', id: secretM, done: true }))[0] === 200 && (await doc(m, secretM)).done && (await o(S, { action: 'groups' }))[1].groups.find((z) => z.id === id).updatedAt === at);
  await C(o, { action: 'toggle_doc', id: mine, done: false });
  ok('untick', !(await doc(m, mine)).done && (await doc(m, mine)).doneBy === null);

  // closing the trip
  const close = (c, b = {}) => c(S, { action: 'close_group', id, closed: true, ...b });
  const titles = async (c) => (await G(c)).docs.map((z) => z.title).sort().join();
  r = await close(o);
  ok('closing keeps everything unless asked', r[0] === 200 && r[1].docsDeleted === 0 && (await G()).group.closedAt > 0 && (await G()).docs.length === 4, e(r));
  await o(S, { action: 'close_group', id, closed: false, deleteDocs: [mine] });
  ok('reopening never deletes', (await G()).docs.length === 4 && (await G()).group.closedAt === 0);
  r = await close(m, { deleteDocs: [mine, theirs, secretO, secretM, 999999, 'x', null] });
  ok('a member deletes only the shared ones they added', r[1].docsDeleted === 1 && (await titles(m)) === 'Mate secret,Mate shared 2,Owner shared' && (await titles(o)) === 'Mate shared 2,Owner secret,Owner shared', e(r));
  await o(S, { action: 'close_group', id, closed: false });
  const late = await add(m, 'Added meanwhile');
  r = await close(o, { deleteDocs: [mine, theirs2, secretO, secretM] });
  ok('the creator deletes all listed shared ones, nothing unlisted or private', r[1].docsDeleted === 2 && (await titles(o)) === 'Added meanwhile,Owner secret' && (await titles(m)) === 'Added meanwhile,Mate secret', e(r));
  ok('their files are gone, the rest open', (await C(o, { action: 'doc_file', id: theirs2 }))[0] === 409 && (await C(o, { action: 'doc_file', id: late }))[0] === 200 && (await C(o, { action: 'doc_file', id: secretO }))[0] === 200);
  const log = (await G()).activity;
  ok('activity says how many, never private titles', log.some((a) => a.type === 'docs_delete' && a.count === 2) && !JSON.stringify(log).includes('secret'));

  if (dev) {
    const admin = client();
    await admin(A, { action: 'login', email: 'demo@spliteasy.test', password: 'demo1234' });
    const set = (name, on) => admin(S, { action: 'admin_set_switch', name, on });
    await C(o, { action: 'toggle_doc', id: late, done: true });
    await set('doc_done', false);
    ok('ticking switched off: nothing looks done, no ticking, no deleting on close', !(await doc(o, late)).done && (await C(o, { action: 'toggle_doc', id: late, done: false }))[0] === 403 && (await close(o, { deleteDocs: [late] }))[0] === 403 && (await close(o))[0] === 200);
    await set('doc_done', true);
    ok('ticks come back', (await doc(o, late)).done);
    await set('food', false);
    ok('food switched off', !(await G()).group.features.includes('food') && (await C(o, { action: 'save_food', dish: 'z' }))[0] === 403);
    await set('food', true);
    ok('food comes back with its dishes', (await G()).group.features.includes('food') && (await G()).food.length === 1);
  }
} catch (err) {
  fails++;
  console.log('CRASHED', err);
}
if (dev) {
  // Even after a crash: these are off for everyone.
  const admin = client();
  await admin(A, { action: 'login', email: 'demo@spliteasy.test', password: 'demo1234' });
  for (const name of ['doc_done', 'food']) await admin(S, { action: 'admin_set_switch', name, on: true });
}
for (const c of [x, m, o]) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
