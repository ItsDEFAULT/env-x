import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const BIN = fileURLToPath(new URL('../dist/index.js', import.meta.url));

/** A throwaway vault and folder per test, so tests can't affect each other. */
function sandbox(files) {
  const base = mkdtempSync(join(tmpdir(), 'envx-setup-'));
  const work = join(base, 'work');
  mkdirSync(work);
  const put = (file, text) => {
    mkdirSync(dirname(join(work, file)), { recursive: true });
    writeFileSync(join(work, file), text);
  };
  for (const [file, text] of Object.entries(files)) put(file, text);
  const env = { ...process.env, ENVX_HOME: join(base, 'home'), NO_COLOR: '1', ENVX_PASSPHRASE: 'correct horse' };
  const envx = (args, opts = {}) => {
    const r = spawnSync(process.execPath, [BIN, ...args], { cwd: join(work, opts.cwd ?? '.'), env: { ...env, ...opts.env }, encoding: 'utf8', input: opts.input ?? '' });
    return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
  };
  return { base, work, env, envx, put, read: (file) => readFileSync(join(work, file), 'utf8') };
}

const MESSY = '# local\nDB=postgres://localhost/a\n# staging\n# DB=postgres://u:hunter22@stg.internal/a\nLOG=debug\n# LOG=info\n';

test('commands running at the same time do not undo each other', async () => {
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}/.env`, `N=${i}\n`]));
  const { work, env, envx } = sandbox(files);
  await Promise.all(Object.keys(files).map((f) => promisify(execFile)(process.execPath, [BIN, 'import'], { cwd: join(work, dirname(f)), env })));
  assert.equal(envx(['ls', '--json']).json().length, 12);
});

test('a lock left by a crashed command is taken over', () => {
  const { base, envx } = sandbox({ '.env': 'A=1\n' });
  mkdirSync(join(base, 'home'));
  writeFileSync(join(base, 'home', 'lock'), 'dead');
  utimesSync(join(base, 'home', 'lock'), new Date(0), new Date(0));
  assert.equal(envx(['import']).code, 0);
  assert.equal(existsSync(join(base, 'home', 'lock')), false);
});

test('import points at commented-out environments; split previews, then applies', () => {
  const { envx, read } = sandbox({ '.env': MESSY });
  const [plan, text] = [envx(['import', '--json']), read('.env')];
  assert.deepEqual(plan.json().split.envs.map((e) => e.name), ['local', 'staging']);
  assert.doesNotMatch(plan.out, /hunter22/, 'values stay masked');
  const preview = envx(['split', '--json']).json();
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.split.unsure.map((i) => i.line), [6]);
  assert.equal(read('.env'), text, 'nothing is written before the user agrees');

  const ok = envx(['split', '--assign', '5-6=staging', '--yes', '--json']).json(); // a range skips lines in effect
  assert.equal(ok.applied, true);
  assert.equal(envx(['show', 'staging', '--reveal', '--json']).json().variables.LOG, 'info');
  assert.match(read('.env'), /^# envx: local .*\nDB=postgres:\/\/localhost\/a\nLOG=debug\n$/);
  assert.match(envx(['show', 'local']).out, /DB=postgres:\/\/localhost\/•/);
});

test('recursive import finds monorepo packages; use at the root switches them together', () => {
  const { work, envx, read } = sandbox({
    'shop/apps/api/.env': 'A=1\n', 'shop/apps/api/.env.staging': 'A=2\n',
    'shop/apps/web/.env': 'B=1\n', 'shop/apps/web/.env.staging': 'B=2\n',
    'shop/node_modules/x/.env': 'NO=1\n', 'solo/.env': 'C=1\n',
  });
  execFileSync('git', ['init', '-q'], { cwd: join(work, 'shop') });
  const refused = envx(['import'], { cwd: 'shop' });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /apps.api.*--recursive/);
  const names = envx(['import', '-r', '--json']).json().map((r) => r.project.name);
  assert.deepEqual(names, ['shop/apps/api', 'shop/apps/web', 'solo']);
  assert.match(envx(['status'], { cwd: 'shop' }).err, /Projects in this folder: shop\/apps\/api, shop\/apps\/web/);
  assert.equal(envx(['use', 'staging'], { cwd: 'shop' }).code, 0);
  assert.match(read('shop/apps/api/.env') + read('shop/apps/web/.env'), /A=2[\s\S]*B=2/);
});

test('run passes an environment to a command and leaves .env alone', () => {
  const { envx, read, put } = sandbox({ '.env': 'A=1\n', '.env.staging': 'A=2\nURL=${A}/x\nQ="a b & c"\n' });
  put('print.mjs', 'console.log(JSON.stringify([process.env.A, process.env.URL, process.env.Q, process.env.ENVX_ENV, ...process.argv.slice(2)])); process.exit(7);');
  envx(['import']);
  const before = read('.env');
  const r = envx(['run', 'staging', '--', 'node', 'print.mjs', '--yes', 'x y', 'a&b', '"q"']);
  assert.equal(r.code, 7, 'exit code is passed on');
  assert.deepEqual(r.json(), ['2', '2/x', 'a b & c', 'staging', '--yes', 'x y', 'a&b', '"q"']);
  assert.equal(read('.env'), before);
  // PowerShell removes the first "--".
  assert.equal(envx(['run', 'staging', 'node', 'print.mjs', '--port', '1']).json().at(-2), '--port');
  assert.equal(envx(['run', '--', 'node', 'print.mjs']).json()[0], '1', 'defaults to the active env');
  assert.match(envx(['run', 'stagin', '--', 'node', 'print.mjs']).err, /no environment "stagin"/);
  // npm is a .cmd file on Windows.
  put('package.json', '{"scripts":{"p":"node print.mjs"}}');
  assert.match(envx(['run', 'staging', '--', 'npm', 'run', '-s', 'p', '--', 'a&b (c)']).out, /"2".*"a&b \(c\)"/);
  envx(['secure', 'staging']);
  assert.equal(envx(['run', 'staging', '--', 'node', 'print.mjs']).code, 3);
  assert.equal(envx(['run', 'staging', '--yes', '--', 'node', 'print.mjs']).code, 7);
});

test('export and restore carry projects to a machine with other paths', () => {
  const a = sandbox({ 'code/shop/api/.env': 'A=topsecret\n', 'code/gone/.env': 'B=1\n' });
  a.envx(['import', '-r']);
  const file = join(a.base, 'vault.envx');
  assert.equal(a.envx(['export', file]).code, 0);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /topsecret|shop/);
  assert.match(a.envx(['export', file]).err, /already exists/);

  const b = sandbox({ 'dev/shop/api/README': '' });
  assert.match(b.envx(['restore', file], { env: { ENVX_PASSPHRASE: 'wrong passphrase' } }).err, /Wrong passphrase/);
  // The first machine's folders still exist here, so hide them the way another machine would.
  const moved = JSON.parse(b.envx(['restore', file, '--into', 'dev', '--json']).out);
  assert.equal(moved.restored.length + moved.missing.length, 2);
  assert.match(b.envx(['show', '-p', moved.restored[0].project.name, '--reveal']).out, /topsecret|B=1/);
});

test('nothing is lost silently: edit, forget, typos, stdin values, --clean', () => {
  const { base, envx, put, read, work } = sandbox({ '.env': 'A=1\n', '.env.staging': 'A=2\n' });
  envx(['import']);
  envx(['use', 'staging']);
  assert.match(envx(['new', 'qa', '--form', 'default']).err, /Unknown option --form/);
  assert.equal(envx(['ls', '--json']).json()[0].envs.length, 2);

  // An editor that changes .env behind envx's back while the user is typing.
  put('editor.mjs', `import fs from 'node:fs'; fs.appendFileSync(process.argv[2], 'TYPED=1\\n'); fs.appendFileSync('.env', 'X=1\\n');`);
  const failed = envx(['edit'], { env: { EDITOR: 'node editor.mjs', VISUAL: '' } });
  assert.equal(failed.code, 1);
  const kept = /kept in (.*\.env)/.exec(failed.err)[1];
  assert.match(readFileSync(kept, 'utf8'), /TYPED=1/);
  assert.match(envx(['edit'], { env: { EDITOR: 'node editor.mjs', VISUAL: '' } }).err, /envx pull/, 'refuses before opening the editor');
  envx(['pull']);

  assert.equal(envx(['set', 'TOKEN'], { input: 'from stdin=x\n' }).code, 0);
  assert.match(read('.env'), /TOKEN='from stdin=x'/);

  const refused = envx(['forget']);
  assert.equal(refused.code, 3);
  assert.match(refused.err, /default, staging/);
  assert.equal(readdirSync(join(base, 'home', 'envs')).length, 1);

  writeFileSync(join(work, '.env.staging'), read('.env').replace(/^#.*\n/, ''));
  writeFileSync(join(work, '.env.other'), 'O=1\n');
  writeFileSync(join(work, '.env.default'), 'A=changed\n');
  envx(['import', '--clean']);
  assert.equal(existsSync(join(work, '.env.other')), false, 'stored, so deleted');
  assert.equal(existsSync(join(work, '.env.default')), true, 'differs from the vault, so kept');
  assert.equal(envx(['forget', '--yes']).code, 0);
});

test('envx app adds a launcher, runs a background server, and cleans up after itself', async () => {
  const { base, envx } = sandbox({});
  const env = { APPDATA: join(base, 'roaming'), HOME: base, XDG_DATA_HOME: join(base, 'share') };
  const health = () => fetch('http://127.0.0.1:4397/api/health').then((r) => r.json(), () => null);
  try {
    const { launcher } = envx(['app', '--no-open', '--port', '4397', '--json'], { env }).json();
    assert.ok(launcher.startsWith(base) && existsSync(launcher));
    assert.equal((await health()).app, 'envx');
    if (process.platform === 'darwin') {
      execFileSync('plutil', ['-lint', join(launcher, 'Contents', 'Info.plist')]);
      assert.match(readFileSync(join(launcher, 'Contents', 'MacOS', 'envx'), 'utf8'), /'app' '--port' '4397'/);
    }
    if (process.platform === 'linux') assert.match(readFileSync(launcher, 'utf8'), /Exec=".*" ".*index\.js" "app"/);
    assert.equal((await fetch('http://127.0.0.1:4397/api/quit', { method: 'POST' })).status, 404, 'needs the token');
    assert.equal(envx(['app', '--no-open', '--port', '4397'], { env }).code, 0, 'opening it again reuses the server');
  } finally {
    const { removed } = envx(['app', '--remove', '--port', '4397', '--json'], { env }).json();
    assert.equal(existsSync(removed), false);
  }
  assert.equal(await health(), null, 'the server stopped');
});

test('the background server lives as long as a window is open', { timeout: 40_000 }, async () => {
  const { base, envx } = sandbox({});
  const env = { APPDATA: join(base, 'roaming'), HOME: base, XDG_DATA_HOME: join(base, 'share') };
  const up = () => fetch('http://127.0.0.1:4394/api/health').then(() => true, () => false);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  envx(['app', '--no-open', '--port', '4394'], { env });
  try {
    const open = async () => {
      const window = new AbortController();
      const headers = { authorization: `Bearer ${envx(['token']).out.trim()}` };
      const res = await fetch('http://127.0.0.1:4394/api/window', { headers, signal: window.signal });
      assert.equal(res.status, 200);
      res.text().catch(() => {}); // keep reading, as the app does: an unread response is closed when garbage collected
      return window;
    };
    (await open()).abort();
    await wait(3000);
    const second = await open(); // a reload
    await wait(11_000);
    assert.equal(await up(), true, 'stays while a window is open');
    second.abort();
    await wait(12_000);
    assert.equal(await up(), false, 'stops after the last one closed');
  } finally {
    envx(['app', '--remove', '--port', '4394'], { env });
  }
});

test('warns when git would pick up the secrets', () => {
  const { work, envx, put } = sandbox({ '.env': 'A=1\n', '.env.staging': 'A=2\n' });
  execFileSync('git', ['init', '-q'], { cwd: work });
  assert.match(envx(['import']).out, /not in \.gitignore/);
  put('.gitignore', '.env*\n');
  assert.doesNotMatch(envx(['use', 'staging']).out, /git/);
  execFileSync('git', ['add', '-f', '.env'], { cwd: work });
  assert.match(envx(['use', 'default', '--json']).json()[0].warnings.join(), /tracked by git/);
});
