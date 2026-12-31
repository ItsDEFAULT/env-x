import { diffEnv, hashText, isValidKey, parseEnv, setVar, toRecord, unsetVar, type EnvDiff } from './parse.js';
import { planSplit, type SplitAssign, type SplitPlan } from './split.js';

export interface Project {
  id: string;
  name: string;
  /** Location of the project. A filesystem path for Node; an opaque handle key in the browser. */
  root: string;
  /** File (relative to root) that receives the active environment, usually `.env`. */
  target: string;
  envs: string[];
  active: string | null;
  /** Hash of what envx last wrote to the target; anything else there is drift. */
  writtenHash: string | null;
  /** Environments that need explicit confirmation before switching to them (e.g. production). */
  secure?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface VaultState {
  version: 1;
  projects: Project[];
}

/** Where the vault keeps its own data. */
export interface VaultStore {
  loadState(): Promise<VaultState | null>;
  saveState(state: VaultState): Promise<void>;
  readEnv(projectId: string, env: string): Promise<string | null>;
  writeEnv(projectId: string, env: string, text: string): Promise<void>;
  deleteEnv(projectId: string, env: string): Promise<void>;
  deleteProject(projectId: string): Promise<void>;
  /** Run `fn` while no other process or tab changes the vault, so parallel commands don't undo each other. */
  lock<T>(fn: () => Promise<T>): Promise<T>;
}

/** Access to the user's project directories. */
export interface ProjectFS {
  /** File names (not directories) directly inside `root`. */
  list(root: string): Promise<string[]>;
  read(root: string, file: string): Promise<string | null>;
  write(root: string, file: string, text: string): Promise<void>;
  /**
   * Canonical form of a folder path (symlinks and short names resolved), so one folder is one
   * project however its path is spelled. Optional: roots that are already canonical can skip it.
   */
  realpath?(root: string): Promise<string>;
}

export type ErrorCode = 'NOT_FOUND' | 'EXISTS' | 'INVALID' | 'DRIFT' | 'NO_PROJECT' | 'PERMISSION' | 'CONFIRM' | 'OFFLINE';

export class EnvxError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'EnvxError';
  }
}

/** What to do when the target file was edited outside envx. */
export type DriftPolicy = 'save' | 'discard' | 'error';

export interface EnvSummary {
  name: string;
  active: boolean;
  /** Switching to it needs confirmation. */
  secure: boolean;
  keys: number;
}

export interface ProjectStatus {
  project: Project;
  active: string | null;
  targetExists: boolean;
  /** True when the target file differs from what envx last wrote. */
  drift: boolean;
  shadowedBy: Shadow[];
}

/** A file that Vite, Next.js and similar load over the target, hiding the active environment's values. */
export interface Shadow {
  file: string;
  keys: string[];
}

export interface SwitchResult {
  project: Project;
  from: string | null;
  to: string;
  drift: 'none' | 'saved' | 'discarded';
  /** Env that received the drifted edits, when drift === 'saved'. */
  savedTo?: string;
  shadowedBy: Shadow[];
}

export interface WriteOptions {
  /** Overwrite outside edits of the target file. */
  force?: boolean;
  /** The user agreed to change an environment marked secure. */
  confirm?: boolean;
}

export interface SplitResult {
  project: Project;
  plan: SplitPlan;
  /** Env holding the text as it was before the split. */
  original: string;
}

/** A project without anything specific to this machine (folder, active env), to move it elsewhere. */
export interface ProjectExport {
  name: string;
  /** Folder on the machine it came from; only a hint for finding it on another one. */
  root: string;
  target: string;
  secure: string[];
  envs: Record<string, string>;
}

export interface RestoreResult {
  project: Project;
  created: boolean;
  added: string[];
  skipped: { env: string; reason: string }[];
}

export interface ImportResult {
  project: Project;
  created: boolean;
  imported: { env: string; file: string }[];
  skipped: { file: string; reason: string }[];
}

const ENV_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TEMPLATE_SUFFIXES = ['example', 'sample', 'template', 'dist', 'defaults', 'schema', 'vault', 'keys', 'me'];
const BACKUP_SUFFIXES = ['bak', 'backup', 'old', 'orig', 'save', 'swp', 'tmp'];
/** Dev-server load order: a later file wins over an earlier one. */
const LOAD_ORDER = ['.env', '.env.development', '.env.local', '.env.development.local'];
const HEADER_PREFIX = '# envx:';

export function isValidEnvName(name: string): boolean {
  return ENV_NAME_RE.test(name);
}

/** `.env` files worth importing; templates like `.env.example` and backups are not environments. */
export function isEnvFile(file: string): boolean {
  if (!/^\.env(\.[A-Za-z0-9._-]+)?$/.test(file)) return false;
  const suffix = file.split('.').pop()!.toLowerCase();
  return !TEMPLATE_SUFFIXES.includes(suffix) && !BACKUP_SUFFIXES.includes(suffix);
}

/** `.env` → `default`, `.env.staging` → `staging`, `.env.production.local` → `production.local`. */
export function envNameForFile(file: string): string {
  return file === '.env' ? 'default' : file.slice('.env.'.length);
}

const ENV_ORDER = ['default', 'local', 'dev', 'development', 'test', 'staging', 'preprod', 'nonprod', 'preview', 'prod', 'production'];

/** Familiar environments first, in pipeline order; anything else alphabetically after. */
export function compareEnvNames(a: string, b: string): number {
  const rank = (n: string) => {
    const i = ENV_ORDER.indexOf(n.split('.')[0].toLowerCase());
    return i < 0 ? ENV_ORDER.length : i;
  };
  return rank(a) - rank(b) || a.localeCompare(b);
}

export function isSecure(project: Pick<Project, 'secure'>, env: string): boolean {
  return project.secure?.includes(env) ?? false;
}

/** Switching `project` to `env` needs confirmation: it is secure and not already active. */
export function needsConfirm(project: Pick<Project, 'secure' | 'active'>, env: string): boolean {
  return isSecure(project, env) && project.active !== env;
}

export function managedHeader(env: string): string {
  return `${HEADER_PREFIX} ${env} (managed by envx: switch with "envx use <env>"; edits made here are kept when you switch)`;
}

export function stripHeader(text: string): string {
  if (!text.startsWith(HEADER_PREFIX)) return text;
  const nl = text.indexOf('\n');
  return nl < 0 ? '' : text.slice(nl + 1);
}

export function normalizePath(p: string): string {
  let out = p.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:/.test(out)) out = out.toLowerCase();
  return out;
}

function basename(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function newId(): string {
  return Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 8);
}

function now(): string {
  return new Date().toISOString();
}

/**
 * The envx vault: a set of projects, each with named environments and a target
 * file that holds the active one. State is reloaded on every call so that the
 * CLI, the local daemon and the MCP server can share one vault safely.
 */
export class Vault {
  constructor(
    private store: VaultStore,
    private fs: ProjectFS,
  ) {}

  private async canonical(path: string): Promise<string> {
    return this.fs.realpath ? this.fs.realpath(path) : path;
  }

  private async load(): Promise<VaultState> {
    return (await this.store.loadState()) ?? { version: 1, projects: [] };
  }

  private async commit(state: VaultState, project?: Project): Promise<void> {
    if (project) project.updatedAt = now();
    await this.store.saveState(state);
  }

  /** Vault files are named after environments, and Windows and macOS ignore case in file names. */
  private sameName(project: Project, env: string): string | undefined {
    return project.envs.find((e) => e.toLowerCase() === env.toLowerCase());
  }

  private checkNewEnv(project: Project, env: string): void {
    if (!isValidEnvName(env)) throw new EnvxError('INVALID', `"${env}" is not a valid environment name (letters, digits, . _ -).`);
    const clash = this.sameName(project, env);
    if (clash) throw new EnvxError('EXISTS', `Environment "${clash}" already exists.`);
  }

  private checkTarget(target: string): void {
    if (!/^[^/\\]+$/.test(target)) throw new EnvxError('INVALID', 'Target must be a file name inside the project root.');
  }

  /** Enforced here, below every interface, so none of them can change a secure env silently. */
  private checkSecure(project: Project, env: string, confirm: boolean | undefined, action: string): void {
    if (isSecure(project, env) && !confirm) {
      throw new EnvxError('CONFIRM', `"${env}" is marked secure. ${action} in ${project.name} needs confirmation.`);
    }
  }

  private async shadows(project: Project, text: string): Promise<Shadow[]> {
    const at = LOAD_ORDER.indexOf(project.target);
    if (at < 0) return [];
    const active = toRecord(text);
    const out: Shadow[] = [];
    for (const file of LOAD_ORDER.slice(at + 1)) {
      const vars = toRecord((await this.fs.read(project.root, file)) ?? '');
      const keys = Object.keys(vars).filter((k) => Object.hasOwn(active, k) && active[k] !== vars[k]);
      if (keys.length) out.push({ file, keys });
    }
    return out;
  }

  private resolve(state: VaultState, ref: string): Project {
    const lower = ref.toLowerCase();
    const norm = normalizePath(ref);
    const project =
      state.projects.find((p) => p.id === ref) ??
      state.projects.find((p) => p.name.toLowerCase() === lower) ??
      state.projects.find((p) => normalizePath(p.root) === norm);
    if (!project) throw new EnvxError('NOT_FOUND', `No project "${ref}". Run \`envx ls\` to see imported projects.`);
    return project;
  }

  private requireEnv(project: Project, env: string): void {
    if (!project.envs.includes(env)) {
      throw new EnvxError(
        'NOT_FOUND',
        `Project "${project.name}" has no environment "${env}". Available: ${project.envs.join(', ') || '(none)'}`,
      );
    }
  }

  private async envText(project: Project, env: string): Promise<string> {
    return (await this.store.readEnv(project.id, env)) ?? '';
  }

  private async readTarget(project: Project): Promise<string | null> {
    return this.fs.read(project.root, project.target);
  }

  private isDrift(project: Project, current: string | null): boolean {
    return current !== null && hashText(current) !== project.writtenHash;
  }

  private async applyTarget(project: Project, env: string, text: string): Promise<void> {
    const body = text.endsWith('\n') || text === '' ? text : text + '\n';
    const content = `${managedHeader(env)}\n${body}`;
    await this.fs.write(project.root, project.target, content);
    project.writtenHash = hashText(content);
  }

  private uniqueEnvName(project: Project, base: string): string {
    let name = base;
    for (let i = 2; this.sameName(project, name); i++) name = `${base}-${i}`;
    return name;
  }

  // ── projects ────────────────────────────────────────────────────────────

  async listProjects(): Promise<Project[]> {
    return (await this.load()).projects;
  }

  async getProject(ref: string): Promise<Project> {
    const state = await this.load();
    try {
      return this.resolve(state, ref);
    } catch (err) {
      // `ref` may be a path spelled differently from the stored root (a symlink, a short name).
      const canonical = await this.canonical(ref).catch(() => ref);
      if (canonical === ref) throw err;
      return this.resolve(state, canonical);
    }
  }

  /** The project whose root contains `path` (deepest match wins). */
  async findProjectForPath(path: string): Promise<Project | null> {
    const norm = normalizePath(await this.canonical(path));
    let best: Project | null = null;
    for (const p of (await this.load()).projects) {
      const root = normalizePath(p.root);
      if ((norm === root || norm.startsWith(root + '/')) && (!best || root.length > best.root.length)) best = p;
    }
    return best;
  }

  /** Projects in folders below `path`, e.g. the packages of a monorepo. */
  async findProjectsUnder(path: string): Promise<Project[]> {
    const prefix = normalizePath(await this.canonical(path)) + '/';
    return (await this.listProjects()).filter((p) => normalizePath(p.root).startsWith(prefix));
  }

  /**
   * Import every `.env*` file in `root` as an environment. Re-importing an existing project adds
   * environments it does not have yet; `update` also replaces those whose file has changed.
   */
  async importProject(opts: { root: string; name?: string; target?: string; update?: boolean; confirm?: boolean }): Promise<ImportResult> {
    if (opts.target !== undefined) this.checkTarget(opts.target);
    return this.store.lock(() => this.doImport(opts));
  }

  private async doImport(opts: { root: string; name?: string; target?: string; update?: boolean; confirm?: boolean }): Promise<ImportResult> {
    const state = await this.load();
    const root = await this.canonical(opts.root);
    const norm = normalizePath(root);
    let project = state.projects.find((p) => normalizePath(p.root) === norm);
    const created = !project;

    if (!project) {
      project = this.addProject(state, root, opts.name?.trim() || basename(root), opts.target ?? '.env');
    }

    const result: ImportResult = { project, created, imported: [], skipped: [] };
    const files = (await this.fs.list(root)).filter(isEnvFile).sort();
    // Once envx manages the target, that file is a copy of the active environment, not a new one.
    const managed = project.active !== null;
    const targetRaw = !managed && files.includes(project.target) ? await this.fs.read(root, project.target) : null;
    const targetBody = targetRaw === null ? null : stripHeader(targetRaw);
    const contents = new Map<string, string>();

    for (const file of files) {
      if (file === project.target) continue;
      contents.set(file, (await this.fs.read(root, file)) ?? '');
    }

    // The target usually duplicates one of the other files; only keep it if it is unique.
    let targetMatch: string | null = null;
    for (const [file, text] of contents) if (targetBody !== null && text === targetBody) targetMatch = file;
    if (targetBody !== null && !targetMatch) {
      contents.set(project.target, targetBody);
    } else if (targetMatch) {
      result.skipped.push({ file: project.target, reason: `same content as ${targetMatch}` });
    }

    for (const [file, text] of contents) {
      const env = file === project.target ? 'default' : envNameForFile(file);
      if (!isValidEnvName(env)) {
        result.skipped.push({ file, reason: `"${env}" is not a valid environment name` });
        continue;
      }
      const existing = this.sameName(project, env);
      if (existing) {
        if (existing !== env || (await this.envText(project, env)) === text) {
          result.skipped.push({ file, reason: `environment "${existing}" already exists` });
        } else if (opts.update) {
          await this.save(project, env, text, { confirm: opts.confirm });
          result.imported.push({ env, file });
        } else {
          result.skipped.push({ file, reason: `environment "${env}" already exists with different content; import with --update to replace it` });
        }
        continue;
      }
      await this.store.writeEnv(project.id, env, text);
      project.envs.push(env);
      result.imported.push({ env, file });
    }

    if (created) project.envs.sort(compareEnvNames);
    result.imported.sort((a, b) => compareEnvNames(a.env, b.env));
    const activeEnv = targetMatch ? envNameForFile(targetMatch) : 'default';
    if (targetRaw !== null && project.envs.includes(activeEnv) && (await this.envText(project, activeEnv)) === targetBody) {
      project.active = activeEnv;
      // What is on disk now is the baseline, so the first switch is not treated as drift.
      project.writtenHash = hashText(targetRaw);
    }

    await this.commit(state, project);
    return result;
  }

  private addProject(state: VaultState, root: string, base: string, target: string): Project {
    const taken = new Set(state.projects.map((p) => p.name.toLowerCase()));
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}-${i}`;
    const project: Project = {
      id: newId(),
      name,
      root,
      target,
      envs: [],
      active: null,
      writtenHash: null,
      createdAt: now(),
      updatedAt: now(),
    };
    state.projects.push(project);
    return project;
  }

  /** Load the vault, change one project and save it, with no other change in between. */
  private mutate<T>(ref: string, fn: (project: Project, state: VaultState) => Promise<T>): Promise<T> {
    return this.store.lock(async () => {
      const state = await this.load();
      const project = this.resolve(state, ref);
      const result = await fn(project, state);
      await this.commit(state, project);
      return result;
    });
  }

  async updateProject(ref: string, patch: { name?: string; target?: string }): Promise<Project> {
    return this.mutate(ref, async (project, state) => {
      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name) throw new EnvxError('INVALID', 'Project name cannot be empty.');
        if (state.projects.some((p) => p !== project && p.name.toLowerCase() === name.toLowerCase())) {
          throw new EnvxError('EXISTS', `A project named "${name}" already exists.`);
        }
        project.name = name;
      }
      if (patch.target !== undefined && patch.target !== project.target) {
        this.checkTarget(patch.target);
        project.target = patch.target;
        // The new file does not hold the active env; claiming so would save its content over that env.
        project.writtenHash = null;
        project.active = null;
      }
      return project;
    });
  }

  /** Forget a project and delete its stored environments. Files in the project folder are left untouched. */
  async removeProject(ref: string): Promise<void> {
    await this.store.lock(async () => {
      const state = await this.load();
      const project = this.resolve(state, ref);
      state.projects = state.projects.filter((p) => p !== project);
      await this.commit(state);
      await this.store.deleteProject(project.id);
    });
  }

  // ── moving between machines ─────────────────────────────────────────────

  async exportProjects(refs?: string[]): Promise<ProjectExport[]> {
    const projects = refs ? await Promise.all(refs.map((r) => this.getProject(r))) : await this.listProjects();
    return Promise.all(
      projects.map(async (p) => ({
        name: p.name,
        root: p.root,
        target: p.target,
        secure: p.secure ?? [],
        envs: Object.fromEntries(await Promise.all(p.envs.map(async (e) => [e, await this.envText(p, e)] as const))),
      })),
    );
  }

  /** Add an exported project's environments to the project at `root`. The target file is not touched. */
  async restoreProject(path: string, data: ProjectExport, opts: { update?: boolean; confirm?: boolean } = {}): Promise<RestoreResult> {
    this.checkTarget(data.target);
    return this.store.lock(async () => {
      const state = await this.load();
      const root = await this.canonical(path);
      let project = state.projects.find((p) => normalizePath(p.root) === normalizePath(root));
      const created = !project;
      project ??= this.addProject(state, root, data.name, data.target);
      const result: RestoreResult = { project, created, added: [], skipped: [] };
      for (const [env, text] of Object.entries(data.envs)) {
        const existing = this.sameName(project, env);
        if (!existing) this.checkNewEnv(project, env);
        else if (existing !== env || (await this.envText(project, env)) === text) {
          result.skipped.push({ env, reason: 'already there' });
          continue;
        } else if (!opts.update) {
          result.skipped.push({ env, reason: 'already there with different content; use --update to replace it' });
          continue;
        }
        await this.save(project, env, text, { confirm: opts.confirm });
        if (data.secure.includes(env) && !isSecure(project, env)) project.secure = [...(project.secure ?? []), env];
        result.added.push(env);
      }
      const current = await this.readTarget(project);
      for (const env of project.envs) {
        if (project.active !== null || current === null) break;
        if ((await this.envText(project, env)) !== stripHeader(current)) continue;
        project.active = env;
        project.writtenHash = hashText(current);
      }
      await this.commit(state, project);
      return result;
    });
  }

  async status(ref: string): Promise<ProjectStatus> {
    const project = await this.getProject(ref);
    const current = await this.readTarget(project);
    return {
      project,
      active: project.active,
      targetExists: current !== null,
      drift: this.isDrift(project, current),
      shadowedBy: project.active ? await this.shadows(project, await this.envText(project, project.active)) : [],
    };
  }

  // ── environments ────────────────────────────────────────────────────────

  async listEnvs(ref: string): Promise<EnvSummary[]> {
    const project = await this.getProject(ref);
    return Promise.all(
      project.envs.map(async (name) => ({
        name,
        active: name === project.active,
        secure: isSecure(project, name),
        keys: new Set(parseEnv(await this.envText(project, name)).map((e) => e.key)).size,
      })),
    );
  }

  async readEnv(ref: string, env: string): Promise<string> {
    const project = await this.getProject(ref);
    this.requireEnv(project, env);
    return this.envText(project, env);
  }

  /**
   * Create or replace an environment. Saving the active environment rewrites
   * the target file too, unless that file has unsaved outside edits.
   */
  async saveEnv(ref: string, env: string, text: string, opts: WriteOptions = {}): Promise<Project> {
    return this.mutate(ref, (project) => this.save(project, env, text, opts));
  }

  private async save(project: Project, env: string, text: string, opts: WriteOptions): Promise<Project> {
    if (project.envs.includes(env)) this.checkSecure(project, env, opts.confirm, 'Changing it');
    else {
      this.checkNewEnv(project, env);
      project.envs.push(env);
    }
    if (project.active === env) {
      if (!opts.force && this.isDrift(project, await this.readTarget(project))) {
        throw new EnvxError(
          'DRIFT',
          `${project.target} in "${project.name}" was edited outside envx. Pull those edits first or save with force to overwrite them.`,
        );
      }
      await this.applyTarget(project, env, text);
    }
    await this.store.writeEnv(project.id, env, text);
    return project;
  }

  async createEnv(ref: string, env: string, opts: { from?: string } = {}): Promise<Project> {
    return this.mutate(ref, async (project) => {
      this.checkNewEnv(project, env);
      if (opts.from) this.requireEnv(project, opts.from);
      return this.save(project, env, opts.from ? await this.envText(project, opts.from) : '', {});
    });
  }

  async renameEnv(ref: string, from: string, to: string): Promise<Project> {
    return this.mutate(ref, async (project, state) => {
      this.requireEnv(project, from);
      if (from === to) return project;
      const text = await this.envText(project, from);
      if (from.toLowerCase() === to.toLowerCase()) {
        // The two names can be one file: deleting `from` after writing `to` would delete both.
        if (!isValidEnvName(to)) throw new EnvxError('INVALID', `"${to}" is not a valid environment name (letters, digits, . _ -).`);
        await this.store.deleteEnv(project.id, from);
        await this.store.writeEnv(project.id, to, text);
      } else {
        this.checkNewEnv(project, to);
        await this.store.writeEnv(project.id, to, text);
      }
      this.relabel(project, from, to);
      // Refresh the header so it names the new env, but never clobber outside edits.
      if (project.active === to && !this.isDrift(project, await this.readTarget(project))) await this.applyTarget(project, to, text);
      if (from.toLowerCase() !== to.toLowerCase()) {
        await this.commit(state, project); // the old copy goes only once nothing refers to it
        await this.store.deleteEnv(project.id, from);
      }
      return project;
    });
  }

  private relabel(project: Project, from: string, to: string): void {
    const swap = (e: string) => (e === from ? to : e);
    project.envs = project.envs.map(swap);
    if (project.secure) project.secure = project.secure.map(swap);
    if (project.active === from) project.active = to;
  }

  async deleteEnv(ref: string, env: string, opts: { confirm?: boolean } = {}): Promise<Project> {
    return this.mutate(ref, async (project) => {
      this.requireEnv(project, env);
      if (project.active === env) {
        throw new EnvxError('INVALID', `"${env}" is the active environment of "${project.name}". Switch to another one first.`);
      }
      this.checkSecure(project, env, opts.confirm, 'Deleting it');
      await this.store.deleteEnv(project.id, env);
      project.envs = project.envs.filter((e) => e !== env);
      if (project.secure) project.secure = project.secure.filter((e) => e !== env);
      return project;
    });
  }

  async setVars(ref: string, env: string, vars: Record<string, string>, opts: WriteOptions = {}): Promise<Project> {
    const bad = Object.keys(vars).filter((key) => !isValidKey(key));
    if (bad.length) {
      throw new EnvxError('INVALID', `Invalid variable name: ${bad.map((k) => JSON.stringify(k)).join(', ')}. Use letters, digits and _, not starting with a digit.`);
    }
    return this.editVars(ref, env, (text) => Object.entries(vars).reduce((t, [k, v]) => setVar(t, k, v), text), opts);
  }

  async unsetVars(ref: string, env: string, keys: string[], opts: WriteOptions = {}): Promise<Project> {
    return this.editVars(ref, env, (text) => keys.reduce(unsetVar, text), opts);
  }

  private editVars(ref: string, env: string, edit: (text: string) => string, opts: WriteOptions): Promise<Project> {
    return this.mutate(ref, async (project) => {
      this.requireEnv(project, env);
      return this.save(project, env, edit(await this.envText(project, env)), opts);
    });
  }

  async diffEnvs(ref: string, from: string, to: string): Promise<EnvDiff> {
    const project = await this.getProject(ref);
    this.requireEnv(project, from);
    this.requireEnv(project, to);
    return diffEnv(await this.envText(project, from), await this.envText(project, to));
  }

  /** Mark an environment as secure (switching to it or changing it needs confirmation), or clear the mark. */
  async setSecure(ref: string, env: string, secure: boolean): Promise<Project> {
    return this.mutate(ref, async (project) => {
      this.requireEnv(project, env);
      const others = (project.secure ?? []).filter((e) => e !== env);
      project.secure = secure ? [...others, env] : others;
      return project;
    });
  }

  // ── splitting one commented .env ────────────────────────────────────────

  /** How `env` (default: the active one) would split into clean environments; null when there is nothing commented out. */
  async planSplit(ref: string, opts: { env?: string; assign?: SplitAssign } = {}): Promise<SplitPlan | null> {
    return this.splitPlan(await this.getProject(ref), opts);
  }

  private async splitPlan(project: Project, opts: { env?: string; assign?: SplitAssign }): Promise<SplitPlan | null> {
    const env = opts.env ?? project.active;
    if (!env) throw new EnvxError('INVALID', `"${project.name}" has no active environment; name one explicitly.`);
    this.requireEnv(project, env);
    const bad = Object.values(opts.assign ?? {}).find((name) => name !== '' && !isValidEnvName(name));
    if (bad) throw new EnvxError('INVALID', `"${bad}" is not a valid environment name (letters, digits, . _ -).`);
    return planSplit(await this.envText(project, env), env, project.envs.filter((e) => e !== env), opts.assign);
  }

  /** Split `env` as planned. The variables in effect don't change, and the old text is kept as its own environment. */
  async applySplit(ref: string, opts: { env?: string; assign?: SplitAssign; confirm?: boolean } = {}): Promise<SplitResult> {
    return this.mutate(ref, async (project, state) => {
      const plan = await this.splitPlan(project, opts);
      if (!plan || plan.envs.length < 2) {
        throw new EnvxError('INVALID', `No other environments found in "${opts.env ?? project.active}".${plan?.unsure.length ? ' Say where the unsure lines go first.' : ''}`);
      }
      const { source, current } = plan;
      this.checkSecure(project, source, opts.confirm, 'Splitting it');
      const isActive = project.active === source;
      if (isActive && this.isDrift(project, await this.readTarget(project))) {
        throw new EnvxError('DRIFT', `${project.target} in "${project.name}" was edited outside envx. Pull those edits first.`);
      }
      const text = await this.envText(project, source);
      const [before, after] = [toRecord(text), toRecord(plan.envs[0].text)];
      const same = Object.keys(before).length === Object.keys(after).length && Object.keys(before).every((k) => before[k] === after[k]);
      if (!same) throw new EnvxError('INVALID', `envx can't split "${source}" without changing its values, so nothing was changed. Please report this.`);

      const original = this.uniqueEnvName(project, `${source}-original`);
      await this.store.writeEnv(project.id, original, text);
      for (const e of plan.envs) await this.store.writeEnv(project.id, e.name, e.text);
      this.relabel(project, source, current);
      project.envs.splice(project.envs.indexOf(current) + 1, 0, ...plan.envs.slice(1).map((e) => e.name));
      project.envs.push(original);
      if (isActive) await this.applyTarget(project, current, plan.envs[0].text);
      if (current !== source) {
        await this.commit(state, project); // the old copy goes only once nothing refers to it
        await this.store.deleteEnv(project.id, source);
      }
      return { project, plan, original };
    });
  }

  // ── switching ───────────────────────────────────────────────────────────

  /**
   * Make `env` the active environment by writing it to the project's target file.
   * Outside edits to the target are, by default, saved into the previously active env.
   */
  async switchEnv(ref: string, env: string, opts: { onDrift?: DriftPolicy; confirm?: boolean } = {}): Promise<SwitchResult> {
    const policy = opts.onDrift ?? 'save';
    return this.mutate(ref, async (project) => {
      this.requireEnv(project, env);
      const from = project.active;
      if (from !== env) this.checkSecure(project, env, opts.confirm, 'Switching to it');
      const result: SwitchResult = { project, from, to: env, drift: 'none', shadowedBy: [] };

      const current = await this.readTarget(project);
      if (this.isDrift(project, current)) {
        if (policy === 'error') {
          throw new EnvxError('DRIFT', `${project.target} in "${project.name}" was edited outside envx.`);
        }
        if (policy === 'save') {
          // Stray edits must not change a secure environment, so they get one of their own.
          const guarded = from !== null && isSecure(project, from);
          const savedTo = from && !guarded ? from : this.uniqueEnvName(project, guarded ? `${from}-edits` : 'unsaved');
          if (!project.envs.includes(savedTo)) project.envs.push(savedTo);
          if (guarded) project.secure!.push(savedTo);
          await this.store.writeEnv(project.id, savedTo, stripHeader(current!));
          result.drift = 'saved';
          result.savedTo = savedTo;
        } else {
          result.drift = 'discarded';
        }
      }

      const text = await this.envText(project, env);
      await this.applyTarget(project, env, text);
      project.active = env;
      result.shadowedBy = await this.shadows(project, text);
      return result;
    });
  }

  /** Save outside edits of the target file into the active environment. */
  async pull(ref: string, opts: { confirm?: boolean } = {}): Promise<Project> {
    return this.mutate(ref, async (project) => {
      const current = await this.readTarget(project);
      if (current === null) throw new EnvxError('NOT_FOUND', `${project.target} does not exist in "${project.name}".`);
      const env = project.active ?? this.uniqueEnvName(project, 'unsaved');
      if (project.envs.includes(env)) this.checkSecure(project, env, opts.confirm, 'Changing it');
      else project.envs.push(env);
      const body = stripHeader(current);
      await this.store.writeEnv(project.id, env, body);
      project.active = env;
      await this.applyTarget(project, env, body);
      return project;
    });
  }
}
