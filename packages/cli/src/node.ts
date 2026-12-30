import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { EnvxError, Vault, type ProjectFS, type VaultState, type VaultStore } from '@envx/core';

export function envxHome(): string {
  return process.env.ENVX_HOME || join(homedir(), '.envx');
}

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Write via a temp file + rename so a crash never leaves a half-written vault file. */
async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(tmp, path);
    } catch (err) {
      // Windows refuses while another process has the file open; that lasts milliseconds.
      if (attempt === 10 || !BUSY.has((err as NodeJS.ErrnoException).code ?? '')) {
        await rm(tmp, { force: true });
        throw err;
      }
      await sleep(attempt * 10);
    }
  }
}

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 20_000;

/**
 * Vault data under ~/.envx (or $ENVX_HOME):
 *   state.json               projects and their metadata
 *   envs/<project>/<env>.env one file per environment
 */
export class NodeStore implements VaultStore {
  constructor(private home = envxHome()) {}

  private envDir(projectId: string): string {
    return join(this.home, 'envs', projectId);
  }

  envPath(projectId: string, env: string): string {
    return join(this.envDir(projectId), `${env}.env`);
  }

  async lock<T>(fn: () => Promise<T>): Promise<T> {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    const path = join(this.home, 'lock');
    const owner = randomBytes(8).toString('hex');
    const giveUp = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        await writeFile(path, owner, { flag: 'wx', mode: 0o600 });
        break;
      } catch (err) {
        // On Windows a lock being deleted right now reports EPERM rather than EEXIST.
        const code = (err as NodeJS.ErrnoException).code ?? '';
        if (code !== 'EEXIST' && !BUSY.has(code)) throw err;
        if (Date.now() > giveUp) throw code === 'EEXIST' ? new Error(`Another envx command is holding ${path}. If none is running, delete that file.`) : err;
      }
      // shortcut: a crashed command is detected by age, fine while every vault change takes milliseconds.
      const age = await stat(path).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) await rm(path, { force: true }).catch(() => {});
      else await sleep(10 + Math.random() * 30);
    }
    try {
      return await fn();
    } finally {
      if ((await readOrNull(path).catch(() => null)) === owner) await rm(path, { force: true, maxRetries: 5 }).catch(() => {});
    }
  }

  async loadState(): Promise<VaultState | null> {
    const text = await readOrNull(join(this.home, 'state.json'));
    return text ? (JSON.parse(text) as VaultState) : null;
  }

  async saveState(state: VaultState): Promise<void> {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    await writeAtomic(join(this.home, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  }

  async readEnv(projectId: string, env: string): Promise<string | null> {
    return readOrNull(this.envPath(projectId, env));
  }

  async writeEnv(projectId: string, env: string, text: string): Promise<void> {
    await mkdir(this.envDir(projectId), { recursive: true, mode: 0o700 });
    await writeAtomic(this.envPath(projectId, env), text);
  }

  async deleteEnv(projectId: string, env: string): Promise<void> {
    await rm(this.envPath(projectId, env), { force: true });
  }

  async deleteProject(projectId: string): Promise<void> {
    await rm(this.envDir(projectId), { recursive: true, force: true });
  }
}

export class NodeFS implements ProjectFS {
  async list(root: string): Promise<string[]> {
    try {
      const entries = await readdir(root, { withFileTypes: true });
      return entries.filter((e) => e.isFile()).map((e) => e.name);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') throw new EnvxError('NOT_FOUND', `Folder not found: ${root}`);
      throw err;
    }
  }

  async read(root: string, file: string): Promise<string | null> {
    return readOrNull(join(root, file));
  }

  async write(root: string, file: string, text: string): Promise<void> {
    // Written in place (not renamed) so dev-server file watchers see a normal change.
    await writeFile(join(root, file), text);
  }

  async realpath(root: string): Promise<string> {
    const absolute = resolve(root);
    // Resolves symlinks (macOS /var → /private/var) and Windows short names (RUNNER~1).
    return realpath(absolute).catch(() => absolute);
  }
}

export function createVault(): { vault: Vault; store: NodeStore } {
  const store = new NodeStore();
  return { vault: new Vault(store, new NodeFS()), store };
}

/** Why writing secrets to `file` could leak them through git, or null when it is safe. */
export async function gitWarning(root: string, file: string): Promise<string | null> {
  const git = (...args: string[]) =>
    new Promise<{ code: unknown; out: string }>((done) =>
      execFile('git', ['-C', root, ...args, '--', file], (err, out) => done({ code: err ? err.code : 0, out })),
    );
  if ((await git('ls-files')).out.trim()) return `${file} is tracked by git, so its secrets can end up in a commit. Untrack it: git rm --cached ${file}, then add it to .gitignore.`;
  return (await git('check-ignore', '-q')).code === 1 ? `${file} is not in .gitignore, so its secrets can end up in a commit.` : null;
}

/** Secret shared between the local daemon and the web app. */
export async function daemonToken(): Promise<string> {
  const path = join(envxHome(), 'token');
  const existing = (await readOrNull(path))?.trim();
  if (existing) return existing;
  const token = randomBytes(24).toString('base64url');
  await mkdir(envxHome(), { recursive: true, mode: 0o700 });
  await writeFile(path, token + '\n', { mode: 0o600 });
  return token;
}
