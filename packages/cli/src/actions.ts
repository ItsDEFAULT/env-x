import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { EnvxError, isEnvFile, maskValue, type ImportResult, type Project, type Shadow, type SplitAssign, type SplitItem, type SplitPlan, type Vault } from '@envx/core';
import { findEnvFolders } from './folders.js';
import { gitWarning, NodeFS } from './node.js';

/** What the CLI's --json output and the MCP tools both report, so agents see the same either way. */

export function shadowWarning(target: string, s: Shadow): string {
  return (
    `${s.file} also sets ${s.keys.join(', ')}, and Vite, Next.js and similar load it over ${target}. ` +
    `If this project uses one of those, remove those lines, or start it with \`envx run <env> -- <command>\`.`
  );
}

export async function warningsFor(project: Project, shadowedBy: Shadow[]): Promise<string[]> {
  const git = await gitWarning(project.root, project.target);
  return [...(git ? [git] : []), ...shadowedBy.map((s) => shadowWarning(project.target, s))];
}

export function describePlan(plan: SplitPlan) {
  const masked = (items: SplitItem[]) => items.map((i) => ({ line: i.line, key: i.key, value: maskValue(i.value), ...(i.env ? { env: i.env } : {}), ...(i.conflict ? { conflict: i.conflict } : {}), ...(i.suggested ? { suggested: i.suggested, because: i.because } : {}), ...(i.active ? { in_effect: true } : {}) }));
  return {
    source: plan.source,
    keeps_current_values: plan.current,
    mixed: plan.mixed,
    envs: plan.envs.map(({ name, keys, missing }) => ({ name, keys, missing })),
    assigned: masked(plan.assigned),
    unsure: masked(plan.unsure),
    leftovers: masked(plan.leftovers),
    already_exist: plan.existing,
  };
}

/** Is there anything to ask the user about? Leftover comments alone are not worth a split. */
export const worthSplitting = (plan: SplitPlan | null): plan is SplitPlan => plan !== null && (plan.envs.length > 1 || plan.unsure.length > 0);

/** `["12=production", "14-18=staging", "20=drop"]` → `{ 12: 'production', 14: 'staging', … 20: '' }` */
export function parseAssign(specs: string[]): SplitAssign {
  const out: SplitAssign = {};
  for (const spec of specs) {
    const m = /^(\d+)(?:-(\d+))?=(.*)$/.exec(spec);
    if (!m) throw new EnvxError('INVALID', `Expected --assign <line>=<env>, got "${spec}"`);
    for (let line = Number(m[1]); line <= Number(m[2] ?? m[1]); line++) out[line] = m[3] === 'drop' ? '' : m[3];
  }
  return out;
}

/** Ranges may cover blank lines and headings; only single lines have to be variables. */
export function withinRange(specs: string[], assign: SplitAssign, plan: SplitPlan | null): SplitAssign {
  const known = new Set([...(plan ? [...plan.assigned, ...plan.unsure, ...plan.leftovers] : [])].map((i) => String(i.line)));
  const single = new Set(specs.map((s) => /^(\d+)=/.exec(s)?.[1]).filter(Boolean));
  return Object.fromEntries(Object.entries(assign).filter(([line]) => known.has(line) || single.has(line)));
}

export interface Imported extends ImportResult {
  plan: SplitPlan | null;
  warnings: string[];
}

export async function importFolders(
  vault: Vault,
  root: string,
  opts: { recursive?: boolean; name?: string; target?: string; update?: boolean; clean?: boolean; confirm?: boolean },
): Promise<Imported[]> {
  root = await new NodeFS().realpath(root);
  const here = (await new NodeFS().list(root)).some((f) => isEnvFile(f) || f === opts.target);
  const nested = (await findEnvFolders(root)).filter((f) => f.path !== root);
  let folders: { path: string; name?: string }[] = [{ path: root, name: opts.name }];
  if (opts.recursive) {
    if (opts.name) throw new EnvxError('INVALID', '--name works for a single project, not with --recursive.');
    folders = await findEnvFolders(root);
    if (folders.length === 0) throw new EnvxError('NOT_FOUND', `No .env files in ${root} or the folders below it.`);
  } else if (!here && nested.length && !(await vault.listProjects()).some((p) => p.root === root)) {
    const names = nested.slice(0, 5).map((f) => f.path.slice(root.length + 1));
    throw new EnvxError('NOT_FOUND', `No .env files in ${root}, but there are in ${names.join(', ')}${nested.length > 5 ? '…' : ''}. Import them with --recursive.`);
  }

  const out: Imported[] = [];
  for (const f of folders) {
    const r = await vault.importProject({ root: f.path, name: f.name, target: opts.target, update: opts.update, confirm: opts.confirm });
    if (opts.clean) {
      // Only files whose exact content is in the vault now.
      const [stored] = await vault.exportProjects([r.project.id]);
      for (const file of (await new NodeFS().list(r.project.root)).filter(isEnvFile)) {
        if (file === r.project.target) continue;
        if (stored.envs[file.slice('.env.'.length)] === (await new NodeFS().read(r.project.root, file))) await rm(join(r.project.root, file));
      }
    }
    const status = await vault.status(r.project.id);
    const warnings = r.project.active || here ? await warningsFor(r.project, status.shadowedBy) : [];
    if (!opts.recursive && nested.length) warnings.push(`${nested.length} folder(s) below this one have .env files too. Import them with --recursive.`);
    out.push({ ...r, plan: r.project.active ? await vault.planSplit(r.project.id) : null, warnings });
  }
  return out;
}

/** The error for commands run outside a project, naming the projects the user probably meant. */
export async function noProject(vault: Vault, path: string, hint: string): Promise<EnvxError> {
  const below = await vault.findProjectsUnder(path);
  return new EnvxError(
    'NO_PROJECT',
    below.length ? `Not inside a project. Projects in this folder: ${below.map((p) => p.name).join(', ')}. ${hint}` : `Not inside an imported project. Run \`envx import\` here, or name one. ${hint}`,
  );
}
