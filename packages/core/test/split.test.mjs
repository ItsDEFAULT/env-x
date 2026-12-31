import test from 'node:test';
import assert from 'node:assert/strict';
import { planSplit, toRecord, maskValue, expandVars, Vault, MemoryStore, MemoryFS, stripHeader } from '../dist/index.js';

const envsOf = (plan) => Object.fromEntries(plan.envs.map((e) => [e.name, toRecord(e.text)]));

test('blocks with headings become environments; single values are shared', () => {
  const plan = planSplit(
    `# ===== LOCAL =====
DATABASE_URL=postgres://localhost/app
API_URL=http://localhost:3000

# ===== STAGING =====
# DATABASE_URL=postgres://u:p@db.internal/app
# API_URL=https://api-2.example.com

# ===== PRODUCTION =====
#DATABASE_URL=postgres://u:p@main.internal/app
#API_URL=https://example.com
#SENTRY_DSN=https://k@sentry.io/1

# Stripe
STRIPE_KEY=sk_test_1
# OLD_FLAG=1
`,
    'default',
  );
  assert.equal(plan.current, 'local');
  assert.deepEqual(envsOf(plan), {
    local: { DATABASE_URL: 'postgres://localhost/app', API_URL: 'http://localhost:3000', STRIPE_KEY: 'sk_test_1' },
    staging: { DATABASE_URL: 'postgres://u:p@db.internal/app', API_URL: 'https://api-2.example.com', STRIPE_KEY: 'sk_test_1' },
    production: { DATABASE_URL: 'postgres://u:p@main.internal/app', API_URL: 'https://example.com', SENTRY_DSN: 'https://k@sentry.io/1', STRIPE_KEY: 'sk_test_1' },
  });
  assert.deepEqual(plan.leftovers.map((i) => i.key), ['OLD_FLAG']);
  assert.deepEqual(plan.unsure, []);
  assert.doesNotMatch(plan.envs[1].text, /=====|LOCAL|OLD_FLAG/, 'headings and dead lines are gone');
  assert.match(plan.envs[1].text, /# Stripe\nSTRIPE_KEY/, 'other comments stay');
});

test('alternatives next to each other, told apart by inline labels and values', () => {
  const plan = planSplit(
    `NODE_ENV=development
# NODE_ENV=production
DB=postgres://localhost/a
# DB=postgres://x.internal/a # staging
# DB=postgres://prod-db.internal/a
LOG=debug
# LOG=info
`,
    'default',
  );
  const envs = envsOf(plan);
  assert.equal(plan.current, 'local', 'local and development are one environment here');
  assert.equal(envs.staging.DB, 'postgres://x.internal/a');
  assert.equal(envs.production.DB, 'postgres://prod-db.internal/a');
  assert.equal(envs.production.NODE_ENV, 'production');
  assert.deepEqual(plan.envs.find((e) => e.name === 'staging').missing, ['NODE_ENV', 'LOG'], 'never fills staging with a local value');
  assert.deepEqual(plan.unsure.map((i) => [i.line, i.key]), [[7, 'LOG']]);
  assert.equal(envs.production.LOG, undefined, 'today\'s value is not passed off as the production one');
});

test('a heading over commented-out lines does not claim the active lines after them', () => {
  const plan = planSplit('# local\nDB=localhost\n# staging\n# DB=stg\nLOG=debug\n# LOG=info\n', 'default');
  assert.equal(plan.mixed, false);
  assert.deepEqual(envsOf(plan), { local: { DB: 'localhost', LOG: 'debug' }, staging: { DB: 'stg' } });
  assert.deepEqual(plan.unsure.map((i) => i.line), [6]);
});

test('unsure lines go where they are assigned', () => {
  const text = 'A=1\n# A=2\n# A=3\n';
  assert.equal(planSplit(text, 'default').envs.length, 1);
  assert.equal(planSplit(text, 'default').unsure.length, 2);
  const plan = planSplit(text, 'default', [], { 2: 'acme', 3: '' });
  assert.deepEqual(envsOf(plan), { default: { A: '1' }, acme: { A: '2' } });
  assert.deepEqual(plan.unsure, []);
  assert.throws(() => planSplit(text, 'default', [], { 9: 'acme' }), /No variable starts on line 9/);
  assert.throws(() => planSplit(text, 'default', [], { 2: 'acme', 3: 'acme' }), /line 2 already sets it there/);
  assert.throws(() => planSplit(text, 'default', [], { 2: 'default' }), /keeps today's values/);
});

test('a mix of environments keeps today\'s values apart', () => {
  const plan = planSplit(
    `# local
# DB=postgres://localhost/a
API=http://localhost:1
# staging
DB=postgres://stg/a
# API=https://staging.example.com
`,
    'default',
  );
  assert.equal(plan.mixed, true);
  assert.deepEqual(envsOf(plan), {
    default: { API: 'http://localhost:1', DB: 'postgres://stg/a' },
    local: { API: 'http://localhost:1', DB: 'postgres://localhost/a' },
    staging: { API: 'https://staging.example.com', DB: 'postgres://stg/a' },
  });
});

test('a label and a value that disagree are both left to the user', () => {
  const active = planSplit('# production\nDB=postgres://localhost/a\n# DB=postgres://prod-db/a\n', 'default');
  assert.deepEqual(envsOf(active), { default: { DB: 'postgres://localhost/a' }, production: { DB: 'postgres://prod-db/a' } });
  assert.deepEqual(active.unsure.map((i) => [i.line, i.active, i.conflict]), [[2, true, 'labelled production, but the value looks like local']]);
  const commented = planSplit('DB=postgres://localhost/a\n# staging\n# DB=postgres://prod-db/a\n', 'default');
  assert.deepEqual(commented.unsure.map((i) => i.line), [3]);
  assert.equal(commented.envs.length, 1);
  const placed = planSplit('DB=postgres://localhost/a\n# staging\n# DB=postgres://prod-db/a\n', 'default', [], { 3: 'staging' });
  assert.equal(envsOf(placed).staging.DB, 'postgres://prod-db/a');
  assert.deepEqual(placed.unsure, []);
  assert.deepEqual(planSplit('NODE_ENV=development\n# staging\n# NODE_ENV=production\n', 'default').unsure, [], 'a mode is no contradiction');
});

test('environments in URLs, without any comments', () => {
  const env = (value) => planSplit(`A=x\n# A=${value}\n`, 'default').assigned.find((i) => i.line === 2)?.env ?? null;
  for (const [url, expected] of Object.entries({
    'https://api.staging.shop.io': 'staging', 'https://stagingapi.shop.io': 'staging', 'https://stg01.shop.io': 'staging',
    'https://shop-api-prod.azurewebsites.net': 'production', 'postgres://u:p@shop_production.db.io/x': 'production',
    'https://dev2.shop.io': 'local', 'https://uat.shop.io': 'uat',
    'https://pre-prod.shop.io': 'preprod', 'https://preprod.shop.io': 'preprod', 'https://non-prod.shop.io': 'nonprod',
    'https://api.shop.io': null, 'https://products.shop.io': null, 'https://shop.dev': null, 'https://api.sandbox.paypal.com': null,
  })) assert.equal(env(url), expected, url);
});

test('keys without a clue get a suggestion from their surroundings, never a place', () => {
  const near = planSplit('URL=https://dev.x.io\nKEY=aaa\n\n# URL=https://staging.x.io\n# KEY=bbb\n# ONLY=zzz\n# URL=https://prod.x.io\n# KEY=ccc\n', 'default');
  assert.deepEqual(near.unsure.map((i) => [i.line, i.suggested]), [[5, 'staging'], [6, 'staging'], [8, 'production']]);
  assert.deepEqual(envsOf(near).production, { URL: 'https://prod.x.io' }, 'nothing is placed before the user agrees');
  assert.deepEqual(near.envs.find((e) => e.name === 'production').missing, ['KEY']);

  const order = planSplit('URL=https://dev.x.io\n# URL=https://staging.x.io\n# URL=https://prod.x.io\n\nKEY=aaa\n# KEY=bbb\n# KEY=ccc\n\nTWO=1\n# TWO=2\n', 'default');
  assert.deepEqual(order.unsure.map((i) => [i.line, i.suggested, i.because]), [[6, 'staging', 'same order as URL'], [7, 'production', 'same order as URL'], [10, undefined, undefined]]);
  assert.deepEqual(planSplit('KEY=aaa\n# KEY=bbb\n', 'default').unsure.map((i) => i.suggested), [undefined]);
});

test('prose, tidy files, multiline values and existing environments', () => {
  assert.equal(planSplit('A=1\nB=2\n', 'default'), null);
  assert.equal(planSplit('# Use DB=x for the local one\n# FOO=bar means something else\nA=1\n', 'default'), null, 'prose is not a variable');
  const multi = planSplit('KEY="a\nb"\n# production\n# KEY="c\n# d"\n', 'default');
  assert.deepEqual(envsOf(multi), { default: { KEY: 'a\nb' }, production: { KEY: 'c\nd' } });
  const plan = planSplit('A=1\n# prod\n# A=2\n# qa\n# A=3\n', 'default', ['production']);
  assert.deepEqual(plan.envs.map((e) => e.name), ['default', 'qa']);
  assert.deepEqual(plan.existing, ['production']);
  const crlf = planSplit('A=1\r\n# staging\r\n# A=2\r\n', 'default');
  assert.equal(crlf.envs[1].text, 'A=2\r\n');
});

test('today\'s values survive any shuffle of a messy file', () => {
  // A cheap property test: whatever the order, the current environment equals the original.
  const pool = ['# local', '# --- staging ---', '#prod', '', 'A=1', '# A=2', '#A=localhost', 'A=3 # staging', 'export B="x y"', '# B=prod', "C='q'", '# D=5', '# note about things', 'B=dev'];
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 3000; n++) {
    const text = Array.from({ length: 12 }, () => pool[Math.floor(rand() * pool.length)]).join('\n');
    const plan = planSplit(text, 'default');
    if (!plan) continue;
    assert.deepEqual(toRecord(plan.envs[0].text), toRecord(text), text);
    assert.equal(new Set(plan.envs.map((e) => e.name)).size, plan.envs.length, text);
  }
});

test('applySplit writes the environments and keeps the original', async () => {
  const store = new MemoryStore();
  const fs = new MemoryFS();
  const messy = '# local\nA=1\n# staging\n# A=2\n';
  fs.files.set('/app/.env', messy);
  const vault = new Vault(store, fs);
  await vault.importProject({ root: '/app' });
  const r = await vault.applySplit('app');
  assert.deepEqual(r.project.envs, ['local', 'staging', 'default-original']);
  assert.equal(r.project.active, 'local');
  assert.equal(stripHeader(fs.files.get('/app/.env')), 'A=1\n');
  assert.equal(await vault.readEnv('app', 'default-original'), messy);
  assert.equal((await vault.status('app')).drift, false);
  assert.ok(!store.envs.has(`${r.project.id}/default`));
  await assert.rejects(() => vault.applySplit('app'), /No other environments/);
});

test('masking shows where a URL points, never its secrets', () => {
  assert.equal(maskValue('postgres://user:pw@db.example.com:5432/app?x=1'), 'postgres://••••••@db.example.com:5432/••••••');
  assert.equal(maskValue('https://staging.example.com'), 'https://staging.example.com');
  for (const v of ['postgres://user:12/34@host/db', 'postgres://user:p?w@host/db', 'postgres://user:p#w@host', 'redis://:hunter2secret']) {
    assert.doesNotMatch(maskValue(v), /user|12|34|p\?|hunter2/, v);
  }
});

test('expandVars resolves references inside the environment only', () => {
  assert.deepEqual(expandVars({ A: 'x', B: '${A}/y', C: '${B}/z', D: '${NOPE}$1', E: '${E}' }), { A: 'x', B: 'x/y', C: 'x/y/z', D: '${NOPE}$1', E: '${E}' });
});
