#!/usr/bin/env node
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import {
  EnvxError, expandVars, isSecure, maskValue, needsConfirm, parseEnv, toRecord,
  type DriftPolicy, type Project, type RestoreResult, type SplitItem, type SplitPlan, type SwitchResult, type Vault,
} from '@envx/core';
import { DEFAULT_PORT, openApp, openBrowser, removeApp, serverVersion } from './app.js';
import { describePlan, importFolders, noProject, parseAssign, shadowWarning, warningsFor, withinRange, worthSplitting } from './actions.js';
import { GUIDE } from './guide.js';
import { createVault, daemonToken } from './node.js';
import { runCommand } from './run.js';
import { locate, seal, unseal } from './transfer.js';
import { startServer } from './server.js';
import { runMcp } from './mcp.js';
import { VERSION } from './version.js';

const HELP = `envx ${VERSION}: every .env you have, one command to switch.

Usage: envx <command> [options]

Projects
  import [dir]              Import the .env* files in dir (default: current dir)
      -r, --recursive       Import every folder below dir that has .env files
      --name <name>         Project name (default: folder name)
      --target <file>       File that holds the active env (default: .env)
      --split               Split commented-out environments without asking
      --update              Replace stored envs whose .env.* file has changed
      --clean               Delete .env.* files once their content is stored
  ls                        List projects and their active environment
  forget [project]          Delete a project's stored envs (files in its folder stay)

Environments (in the current project, or -p <project>)
  envs                      List environments
  run [env] -- <command>    Run a command with the variables of an env; .env is not touched
  use <env>                 Switch to <env>: rewrites the target .env file
                            (at a repo root: in every project inside it)
      --all                 Switch every project that has <env>
      --discard             Drop outside edits to .env instead of saving them
      --strict              Fail if .env has outside edits
  status                    Show the active env and outside edits
  show [env]                Show variables (values masked; --reveal to show)
  diff <a> [b]              Compare two envs by key (b defaults to the active env)
  new <env>                 Create an env, copied from the active one
      --from <env>          Copy from another env instead   --empty  start blank
  edit [env]                Open an env in $EDITOR
  split [env]               Turn commented-out alternatives in an env into separate envs
      --assign <line>=<env> Say where a line goes (12=prod, 12-18=prod, 12=drop; repeatable)
  set KEY=VALUE...          Set variables (-e <env>, default: active)
  set KEY                   Same, but asks for the value (or reads it from stdin)
  unset KEY...              Remove variables (-e <env>, default: active)
  rename <old> <new>        Rename an env
  delete <env>              Delete an env
  pull                      Save outside edits of .env into the active env
  secure <env>              Ask for confirmation before using or changing <env>
      --off                 Remove the mark (asks for confirmation; -y to skip)

Moving to another machine
  export <file>             Save all projects (or -p <project>) to an encrypted file
  restore <file>            Add the projects in that file to this machine
      --into <dir>          Folder that holds your projects here (default: current dir)
                            Both ask for a passphrase, or read $ENVX_PASSPHRASE

GUI and agents
  guide                     Setup instructions for AI agents: "run envx guide and follow it"
  app                       Install envx as a desktop app and open it
      --remove              Remove it again
  ui                        Open the web app in your browser, served from this terminal
  serve                     Run the local API so the hosted web app can connect
      --port <n>            Port (default: 4280)
      --origin <url>        Allow a hosted web app URL (repeatable; also $ENVX_ORIGINS)
  token                     Print the token the web app uses to connect
  mcp                       Run the MCP server (stdio) for AI agents

Global
  -p, --project <ref>       Project name, id or path
  -y, --yes                 Confirm: use or change a secure env, forget a project, apply a split
  --json                    Machine-readable output
  -h, --help, -v, --version

Exit codes: 0 ok, 1 error, 2 not in a project, 3 needs confirmation (-y)
`;

// ── args ──────────────────────────────────────────────────────────────────

const BOOL_FLAGS = new Set(['json', 'reveal', 'all', 'discard', 'strict', 'empty', 'force', 'help', 'version', 'no-open', 'yes', 'off', 'recursive', 'split', 'update', 'clean', 'remove', 'background']);
const VALUE_FLAGS = new Set(['project', 'env', 'name', 'target', 'from', 'port', 'origin', 'assign', 'into']);
const ALIASES: Record<string, string> = { p: 'project', e: 'env', h: 'help', v: 'version', y: 'yes', r: 'recursive' };

interface Args {
  positional: string[];
  flags: Record<string, string | boolean>;
  multi: Record<string, string[]>;
}

/** With `leading`, stop at the first argument that is not an option; it and the rest are positional. */
function parseArgs(argv: string[], leading = false): Args {
  const out: Args = { positional: [], flags: {}, multi: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--' && !leading) {
      out.positional.push(...argv.slice(i + 1));
      break;
    }
    const m = /^--?([^=-][^=]*)(?:=([\s\S]*))?$/.exec(arg);
    const flag = m && (ALIASES[m[1]] ?? m[1]);
    // Behind an env name, an option envx doesn't know belongs to the command being run.
    if (!m || (leading && !BOOL_FLAGS.has(flag!) && !VALUE_FLAGS.has(flag!))) {
      if (leading) {
        out.positional = argv.slice(i);
        break;
      }
      out.positional.push(arg);
      continue;
    }
    const name = flag!;
    if (!BOOL_FLAGS.has(name) && !VALUE_FLAGS.has(name)) throw new EnvxError('INVALID', `Unknown option ${arg.split('=')[0]}. Run \`envx help\`.`);
    let value: string | boolean;
    if (m[2] !== undefined) value = m[2];
    else if (BOOL_FLAGS.has(name)) value = true;
    else if (i + 1 < argv.length) value = argv[++i];
    else throw new EnvxError('INVALID', `--${name} needs a value`);
    out.flags[name] = value;
    if (typeof value === 'string') (out.multi[name] ??= []).push(value);
  }
  return out;
}

// ── output ────────────────────────────────────────────────────────────────

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const c = { bold: paint(1), dim: paint(2), red: paint(31), green: paint(32), yellow: paint(33), cyan: paint(36) };

let jsonMode = false;

function print(human: string | (() => string), data?: unknown): void {
  if (jsonMode) {
    if (data !== undefined) console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(typeof human === 'function' ? human() : human);
  }
}

function table(rows: string[][]): string {
  // eslint-disable-next-line no-control-regex
  const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => visible(r[i] ?? ''))));
  return rows.map((r) => r.map((cell, i) => cell + ' '.repeat(widths[i] - visible(cell))).join('  ').trimEnd()).join('\n');
}

// ── helpers ───────────────────────────────────────────────────────────────

async function currentProject(vault: Vault, args: Args): Promise<Project> {
  const ref = args.flags.project;
  if (typeof ref === 'string') return vault.getProject(ref);
  const found = await vault.findProjectForPath(process.cwd());
  if (!found) throw await noProject(vault, process.cwd(), 'Pass -p <project>.');
  return found;
}

function activeOrArg(project: Project, env: string | undefined): string {
  const name = env ?? project.active;
  if (!name) throw new EnvxError('INVALID', `"${project.name}" has no active environment; name one explicitly.`);
  return name;
}

function need(value: string | undefined, usage: string): string {
  if (!value) throw new EnvxError('INVALID', `Usage: envx ${usage}`);
  return value;
}

function driftPolicy(args: Args): DriftPolicy {
  if (args.flags.strict) return 'error';
  if (args.flags.discard) return 'discard';
  return 'save';
}

function editorCommand(): string {
  const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'vi');
  // These return at once unless told to wait, and envx would read the file back before it is edited.
  return /(^|[\\/])(code|code-insiders|cursor|windsurf|subl|zed)(\.cmd|\.exe)?"?$/i.test(editor) ? `${editor} --wait` : editor;
}

const interactive = () => !jsonMode && Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** Ask a question in the terminal; `hidden` does not echo the answer. */
async function ask(question: string, hidden = false): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, done) {
      if (!muted) process.stderr.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  try {
    return await new Promise<string>((done, fail) => {
      rl.on('close', () => fail(new EnvxError('CONFIRM', 'Cancelled.')));
      rl.question(question, done);
      muted = hidden;
    });
  } finally {
    rl.close();
    if (hidden) process.stderr.write('\n');
  }
}

async function readStdin(): Promise<string> {
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk;
  return text.replace(/\r?\n$/, '');
}

async function passphrase(twice: boolean): Promise<string> {
  const given = process.env.ENVX_PASSPHRASE || (interactive() ? await ask('Passphrase: ', true) : '');
  if (given.length < 8) throw new EnvxError('INVALID', 'A passphrase of at least 8 characters is needed. Type it in a terminal, or set ENVX_PASSPHRASE.');
  if (twice && !process.env.ENVX_PASSPHRASE && (await ask('Repeat it: ', true)) !== given) throw new EnvxError('INVALID', 'The passphrases differ.');
  return given;
}

/**
 * Ask before a guarded action. `--yes` confirms up front; otherwise only an interactive
 * terminal can answer, so scripts, `--json` and agents get a CONFIRM error (exit code 3).
 */
async function confirm(args: Args, question: string): Promise<void> {
  if (args.flags.yes) return;
  if (!interactive()) throw new EnvxError('CONFIRM', `${question} Re-run with --yes to confirm.`);
  const answer = await ask(`${c.yellow('?')} ${question} [y/N] `);
  if (!/^y(es)?$/i.test(answer.trim())) throw new EnvxError('CONFIRM', 'Cancelled.');
}

/** Ask before `action` on a secure env. Returns the `confirm` the vault expects. */
async function confirmSecure(args: Args, project: Project, env: string, action: string): Promise<boolean> {
  if (!isSecure(project, env)) return false;
  await confirm(args, `"${env}" is marked secure (${project.name}). ${action}?`);
  return true;
}

const warn = (text: string) => c.yellow(`  ! ${text}`);

function planLines(plan: SplitPlan): string[] {
  const at = (i: SplitItem) => `    line ${String(i.line).padEnd(4)} ${c.cyan(i.key)}=${c.dim(maskValue(i.value))}${i.conflict ? c.yellow(`  ${i.conflict}`) : ''}${i.suggested ? `  probably ${c.cyan(i.suggested)} ${c.dim(`(${i.because})`)}` : ''}`;
  const width = Math.max(...plan.envs.map((e) => e.name.length));
  const lines = plan.envs.map((e) => {
    const own = plan.assigned.filter((i) => i.env === e.name).map((i) => i.key);
    const detail = e.name === plan.current ? `today's values` : `own values for ${own.join(', ')}`;
    return `  ${c.cyan(e.name.padEnd(width))}  ${e.keys} keys, ${detail}${e.missing.length ? c.yellow(`; no value for ${e.missing.join(', ')}`) : ''}`;
  });
  if (plan.mixed) lines.push(warn(`Today's values mix several environments, so "${plan.current}" keeps them as they are.`));
  if (plan.existing.length) lines.push(warn(`Not touched, because they already exist: ${plan.existing.join(', ')}`));
  if (plan.unsure.length) lines.push('  Unsure which environment these belong to (left out unless you say):', ...plan.unsure.map(at));
  if (plan.leftovers.length) lines.push('  Commented-out variables nothing uses (left out):', ...plan.leftovers.map(at));
  return lines;
}

/** Show how an env splits, let the user place what envx couldn't, and apply it once they agree. */
async function split(vault: Vault, project: Project, env: string, args: Args): Promise<void> {
  const specs = args.multi.assign ?? [];
  const base = await vault.planSplit(project.id, { env });
  let assign = withinRange(specs, parseAssign(specs), base);
  let plan = specs.length ? await vault.planSplit(project.id, { env, assign }) : base;
  if (!worthSplitting(plan)) return print(`${env} has no commented-out environments.`, { split: null });

  const sure = Boolean(args.flags.yes || args.flags.split);
  if (!sure) {
    if (!jsonMode) console.log([`${c.bold(project.name)}: "${env}" holds other environments in its comments.`, ...planLines(plan)].join('\n'));
    if (!interactive()) {
      return print(c.dim('  Apply it with `envx split --yes`; place lines with --assign <line>=<env>.'), { applied: false, split: describePlan(plan) });
    }
    const suggested = plan.unsure.filter((i) => i.suggested);
    const bulk = suggested.length > 1 ? (await ask(`${c.yellow('?')} ${suggested.length} suggestions: approve [a]ll, [r]eject all, or Enter to go one by one? `)).trim() : '';
    if (/^(a|r)/i.test(bulk)) {
      const approve = /^a/i.test(bulk);
      assign = { ...assign, ...Object.fromEntries(suggested.map((i) => [i.line, approve ? i.suggested! : ''])) };
    }
    for (const i of plan.unsure) {
      if (Object.hasOwn(assign, i.line)) continue;
      if (i.suggested) {
        const answer = (await ask(`${c.yellow('?')} Line ${i.line}, ${i.key}=${maskValue(i.value)}: probably ${c.cyan(i.suggested)}. Approve? [y/N, or another environment] `)).trim();
        assign = { ...assign, [i.line]: /^y(es)?$/i.test(answer) ? i.suggested : /^(no?)?$/i.test(answer) ? '' : answer };
        continue;
      }
      const to = (await ask(`${c.yellow('?')} Line ${i.line}, ${i.key}=${maskValue(i.value)}: which environment? (Enter to ${i.active ? 'keep it where it is' : 'leave it out'}) `)).trim();
      assign = { ...assign, [i.line]: to };
    }
    if (plan.unsure.length) {
      plan = (await vault.planSplit(project.id, { env, assign }))!;
      console.log(planLines(plan).join('\n'));
    }
    if (plan.envs.length < 2) return print('Nothing to split.');
    if (/^n/i.test((await ask(`${c.yellow('?')} Split it like this? [Y/n] `)).trim())) return print(c.dim('Left as it is. Run `envx split` any time.'));
  }
  const ok = await confirmSecure(args, project, env, 'Split it');
  const r = await vault.applySplit(project.id, { env, assign, confirm: ok });
  print(
    () => [
      `${c.green('✔')} ${c.bold(project.name)} now has ${r.plan.envs.map((e) => c.cyan(e.name)).join(', ')}.`,
      ...(sure ? planLines(r.plan) : []),
      c.dim(`  The old text is kept as "${r.original}". Once you're happy: envx delete ${r.original}`),
    ].join('\n'),
    { applied: true, original: r.original, split: describePlan(r.plan) },
  );
}

/** `envx run [env] -- <command>`. PowerShell swallows the first `--`, so it is optional after an env. */
async function run(vault: Vault, argv: string[]): Promise<void> {
  const args = parseArgs(argv, true);
  let command = args.positional;
  let env: string | undefined;
  if (/^-./.test(command[0] ?? '') && command[0] !== '--') throw new EnvxError('INVALID', `Unknown option ${command[0]}. Run \`envx help\`.`);
  if (command[0] !== '--') {
    const after = parseArgs(command.slice(1), true);
    const merged: Args = { positional: [], flags: { ...args.flags, ...after.flags }, multi: {} };
    const separated = after.positional[0] === '--';
    if (separated || (command.length > 0 && (await currentProject(vault, merged)).envs.includes(command[0]))) {
      env = command[0];
      args.flags = merged.flags;
      command = after.positional;
    }
  }
  if (command[0] === '--') command = command.slice(1);
  if (command.length === 0) throw new EnvxError('INVALID', 'Usage: envx run [env] -- <command>');
  const project = await currentProject(vault, args);
  const name = activeOrArg(project, env);
  const vars = expandVars(toRecord(await vault.readEnv(project.id, name)));
  if (name !== project.active) await confirmSecure(args, project, name, `Run ${command[0]} with it`);
  else if ((await vault.status(project.id)).drift) {
    console.error(warn(`${project.target} has edits envx doesn't know about, so this command won't see them. Keep them with \`envx pull\`.`));
  }
  process.exit(await runCommand(command, { ...vars, ENVX_ENV: name }));
}

// ── commands ──────────────────────────────────────────────────────────────

async function main(argv: string[]): Promise<void> {
  if (argv[0] === 'run') return run(createVault().vault, argv.slice(1));
  const args = parseArgs(argv);
  jsonMode = Boolean(args.flags.json);
  const [command, ...rest] = args.positional;

  if (args.flags.version) return print(VERSION, { version: VERSION });
  if (!command || args.flags.help || command === 'help') return print(HELP);

  const { vault } = createVault();

  switch (command) {
    case 'import': {
      const root = resolve(rest[0] ?? '.');
      const text = (flag: string) => (typeof args.flags[flag] === 'string' ? (args.flags[flag] as string) : undefined);
      const results = await importFolders(vault, root, {
        recursive: Boolean(args.flags.recursive),
        name: text('name'),
        target: text('target'),
        update: Boolean(args.flags.update),
        clean: Boolean(args.flags.clean),
        confirm: Boolean(args.flags.yes),
      });
      if (jsonMode) {
        const data = [];
        for (const { plan, ...r } of results) {
          const applied = args.flags.split && plan && plan.envs.length > 1 ? await vault.applySplit(r.project.id, { confirm: Boolean(args.flags.yes) }) : null;
          data.push({ ...r, ...(applied ? { project: applied.project, original: applied.original } : {}), split: worthSplitting(plan) ? describePlan(applied?.plan ?? plan) : null });
        }
        return print('', args.flags.recursive ? data : data[0]);
      }
      for (const { plan, warnings, ...r } of results) {
        const lines = [`${c.green('✔')} ${r.created ? 'Imported' : 'Updated'} ${c.bold(r.project.name)} ${c.dim(r.project.root)}`];
        for (const i of r.imported) lines.push(`  + ${c.cyan(i.env)} ${c.dim('from ' + i.file)}`);
        for (const s of r.skipped) lines.push(c.dim(`  · skipped ${s.file}: ${s.reason}`));
        if (r.imported.length === 0 && r.created) lines.push(c.yellow('  No .env files found. Create one with `envx new <env> --empty`.'));
        if (r.project.active) lines.push(`  active: ${c.green(r.project.active)} → ${r.project.target}`);
        lines.push(...warnings.map(warn));
        console.log(lines.join('\n'));
        if (!worthSplitting(plan)) continue;
        if (interactive() || (args.flags.split && plan.envs.length > 1)) await split(vault, r.project, plan.source, args);
        else console.log(warn(`"${plan.source}" holds other environments in its comments. See them with: envx split -p ${r.project.name}`));
      }
      return console.log(c.dim('  Switch with `envx use <env>`, or run one command with `envx run <env> -- <command>`.'));
    }

    case 'split': {
      const project = await currentProject(vault, args);
      return split(vault, project, activeOrArg(project, rest[0]), args);
    }

    case 'ls':
    case 'projects': {
      const projects = await vault.listProjects();
      return print(() => {
        if (projects.length === 0) return 'No projects yet. Run `envx import` inside a project.';
        return table([
          [c.dim('PROJECT'), c.dim('ACTIVE'), c.dim('ENVIRONMENTS'), c.dim('PATH')],
          ...projects.map((p) => [c.bold(p.name), p.active ? c.green(p.active) : c.dim('none'), p.envs.join(', '), c.dim(p.root)]),
        ]);
      }, projects);
    }

    case 'envs':
    case 'list': {
      const project = await currentProject(vault, args);
      const envs = await vault.listEnvs(project.id);
      return print(() => {
        if (envs.length === 0) return `${project.name} has no environments. Create one with \`envx new <env>\`.`;
        return [
          c.bold(project.name) + c.dim(` → ${project.target}`),
          ...envs.map(
            (e) =>
              `${e.active ? c.green('●') : ' '} ${e.active ? c.green(e.name) : e.name} ${c.dim(`${e.keys} keys`)}${e.secure ? ` ${c.yellow('secure')}` : ''}`,
          ),
        ].join('\n');
      }, envs);
    }

    case 'use':
    case 'switch': {
      const env = need(rest[0], 'use <env>');
      const onDrift = driftPolicy(args);
      let targets: Project[];
      if (args.flags.all) targets = (await vault.listProjects()).filter((p) => p.envs.includes(env));
      else {
        // At the root of a monorepo, switch the projects inside it together.
        const inside = !args.flags.project && existsSync('.git') && !(await vault.findProjectForPath(process.cwd())) ? await vault.findProjectsUnder(process.cwd()) : [];
        targets = inside.length ? inside.filter((p) => p.envs.includes(env)) : [await currentProject(vault, args)];
      }
      if (targets.length === 0) throw new EnvxError('NOT_FOUND', `No project has an environment named "${env}".`);
      const guarded = targets.filter((p) => needsConfirm(p, env));
      if (guarded.length) {
        const where = guarded.map((p) => p.name).join(', ');
        await confirm(args, `"${env}" is marked secure (${where}). Switch to it?`);
      }
      const results: (SwitchResult & { warnings: string[] })[] = [];
      for (const p of targets) {
        const r = await vault.switchEnv(p.id, env, { onDrift, confirm: guarded.includes(p) });
        results.push({ ...r, warnings: await warningsFor(r.project, r.shadowedBy) });
      }
      return print(
        () =>
          results
            .map((r) => {
              let line = `${c.green('✔')} ${c.bold(r.project.name)}: ${r.from ?? 'none'} → ${c.green(r.to)} ${c.dim(`(${r.project.target})`)}`;
              if (r.drift === 'saved') line += `\n  ${c.yellow('!')} outside edits to ${r.project.target} were saved into "${r.savedTo}"`;
              if (r.drift === 'discarded') line += `\n  ${c.yellow('!')} outside edits to ${r.project.target} were discarded`;
              return [line, ...r.warnings.map(warn)].join('\n');
            })
            .join('\n'),
        results,
      );
    }

    case 'status': {
      const project = await currentProject(vault, args);
      const s = await vault.status(project.id);
      return print(() => {
        const lines = [
          `${c.bold(project.name)} ${c.dim(project.root)}`,
          `  active: ${s.active ? c.green(s.active) : c.dim('none')} → ${project.target}${s.targetExists ? '' : c.dim(' (missing)')}`,
          `  envs:   ${project.envs.map((e) => (isSecure(project, e) ? `${e} ${c.yellow('(secure)')}` : e)).join(', ') || c.dim('none')}`,
        ];
        if (s.drift) {
          const into = s.active === null ? 'unsaved' : isSecure(project, s.active) ? `${s.active}-edits` : s.active;
          lines.push(warn(`${project.target} has edits made outside envx. They will be saved into "${into}" on the next switch (or run \`envx pull\`).`));
        }
        for (const x of s.shadowedBy) lines.push(warn(shadowWarning(project.target, x)));
        return lines.join('\n');
      }, s);
    }

    case 'show': {
      const project = await currentProject(vault, args);
      const env = activeOrArg(project, rest[0]);
      const text = await vault.readEnv(project.id, env);
      const reveal = Boolean(args.flags.reveal);
      if (reveal) await confirmSecure(args, project, env, 'Show its values');
      const entries = parseEnv(text);
      return print(
        () => {
          if (entries.length === 0) return c.dim(`${env} is empty.`);
          return entries.map((e) => `${c.cyan(e.key)}=${reveal ? e.value : c.dim(maskValue(e.value))}`).join('\n');
        },
        { project: project.name, env, variables: Object.fromEntries(entries.map((e) => [e.key, reveal ? e.value : maskValue(e.value)])) },
      );
    }

    case 'diff': {
      const project = await currentProject(vault, args);
      const a = need(rest[0], 'diff <a> [b]');
      const [from, to] = rest[1] ? [a, rest[1]] : [activeOrArg(project, undefined), a];
      const d = await vault.diffEnvs(project.id, from, to);
      const reveal = Boolean(args.flags.reveal);
      if (reveal) for (const e of [from, to]) await confirmSecure(args, project, e, 'Show its values');
      const [va, vb] = [toRecord(await vault.readEnv(project.id, from)), toRecord(await vault.readEnv(project.id, to))];
      const show = (v: string) => (reveal ? v : maskValue(v));
      return print(() => {
        const lines = [c.dim(`${from} → ${to}`)];
        for (const k of d.added) lines.push(c.green(`+ ${k}=${show(vb[k])}`));
        for (const k of d.removed) lines.push(c.red(`- ${k}=${show(va[k])}`));
        for (const k of d.changed) lines.push(c.yellow(`~ ${k}: ${show(va[k])} → ${show(vb[k])}`));
        if (lines.length === 1) lines.push('No differences.');
        else lines.push(c.dim(`${d.unchanged.length} unchanged`));
        return lines.join('\n');
      }, { from, to, ...d });
    }

    case 'new':
    case 'create': {
      const project = await currentProject(vault, args);
      const env = need(rest[0], 'new <env> [--from <env>] [--empty]');
      const from = args.flags.empty ? undefined : typeof args.flags.from === 'string' ? args.flags.from : project.active ?? undefined;
      const p = await vault.createEnv(project.id, env, { from });
      return print(`${c.green('✔')} Created ${c.cyan(env)}${from ? c.dim(` from ${from}`) : ''}. Edit it with \`envx edit ${env}\`.`, p);
    }

    case 'edit': {
      const project = await currentProject(vault, args);
      const env = activeOrArg(project, rest[0]);
      const text = await vault.readEnv(project.id, env);
      if (env === project.active && !args.flags.force && (await vault.status(project.id)).drift) {
        throw new EnvxError('DRIFT', `${project.target} was edited outside envx. Keep those edits with \`envx pull\`, or overwrite them with --force, then edit.`);
      }
      const ok = await confirmSecure(args, project, env, 'Edit it');
      const dir = await mkdtemp(join(tmpdir(), 'envx-'));
      const tmp = join(dir, `${env}.env`);
      await writeFile(tmp, text, { mode: 0o600 });
      let keep = false;
      try {
        const editor = editorCommand();
        const code = await new Promise<number | null>((done, fail) => {
          spawn(`${editor} "${tmp}"`, { stdio: 'inherit', shell: true }).on('exit', done).on('error', fail);
        });
        if (code !== 0) throw new EnvxError('INVALID', `Editor exited with code ${code}; nothing saved.`);
        const edited = await readFile(tmp, 'utf8');
        if (edited === text) return print(c.dim('No changes.'), { changed: false });
        await vault.saveEnv(project.id, env, edited, { force: Boolean(args.flags.force), confirm: ok }).catch((err: Error) => {
          keep = true;
          err.message += ` Your edits are kept in ${tmp}`;
          throw err;
        });
        return print(`${c.green('✔')} Saved ${c.cyan(env)}${env === project.active ? ` and updated ${project.target}` : ''}.`, { changed: true });
      } finally {
        if (!keep) await rm(dir, { recursive: true, force: true });
      }
    }

    case 'set': {
      const project = await currentProject(vault, args);
      const env = activeOrArg(project, typeof args.flags.env === 'string' ? args.flags.env : undefined);
      const vars: Record<string, string> = {};
      for (const pair of rest) {
        const eq = pair.indexOf('=');
        if (eq === 0) throw new EnvxError('INVALID', `Expected KEY=VALUE, got "${pair}"`);
        if (eq < 0) {
          if (!interactive() && rest.length > 1) throw new EnvxError('INVALID', 'Only one value can be read from stdin.');
          const value = interactive() ? await ask(`${pair}: `, true) : process.stdin.isTTY ? '' : await readStdin();
          if (!value) throw new EnvxError('INVALID', `No value given for ${pair}. For an empty value use ${pair}=`);
          vars[pair] = value;
          continue;
        }
        vars[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
      if (Object.keys(vars).length === 0) throw new EnvxError('INVALID', 'Usage: envx set KEY=VALUE... [-e <env>]');
      const confirmed = await confirmSecure(args, project, env, `Set ${Object.keys(vars).join(', ')} in it`);
      await vault.setVars(project.id, env, vars, { force: Boolean(args.flags.force), confirm: confirmed });
      return print(`${c.green('✔')} Set ${Object.keys(vars).join(', ')} in ${c.cyan(env)}.`, { env, keys: Object.keys(vars) });
    }

    case 'unset': {
      const project = await currentProject(vault, args);
      const env = activeOrArg(project, typeof args.flags.env === 'string' ? args.flags.env : undefined);
      if (rest.length === 0) throw new EnvxError('INVALID', 'Usage: envx unset KEY... [-e <env>]');
      const confirmed = await confirmSecure(args, project, env, `Remove ${rest.join(', ')} from it`);
      await vault.unsetVars(project.id, env, rest, { force: Boolean(args.flags.force), confirm: confirmed });
      return print(`${c.green('✔')} Removed ${rest.join(', ')} from ${c.cyan(env)}.`, { env, keys: rest });
    }

    case 'rename': {
      const project = await currentProject(vault, args);
      const p = await vault.renameEnv(project.id, need(rest[0], 'rename <old> <new>'), need(rest[1], 'rename <old> <new>'));
      return print(`${c.green('✔')} Renamed ${rest[0]} → ${c.cyan(rest[1])}.`, p);
    }

    case 'delete':
    case 'rm': {
      const project = await currentProject(vault, args);
      const env = need(rest[0], 'delete <env>');
      const p = await vault.deleteEnv(project.id, env, { confirm: await confirmSecure(args, project, env, 'Delete it') });
      return print(`${c.green('✔')} Deleted ${rest[0]} from ${project.name}.`, p);
    }

    case 'pull': {
      const project = await currentProject(vault, args);
      const ok = project.active !== null && (await confirmSecure(args, project, project.active, `Save the edits of ${project.target} into it`));
      const p = await vault.pull(project.id, { confirm: ok });
      return print(`${c.green('✔')} Saved ${project.target} into ${c.cyan(p.active!)}.`, p);
    }

    case 'secure': {
      const project = await currentProject(vault, args);
      const env = need(rest[0], 'secure <env> [--off]');
      const off = Boolean(args.flags.off);
      if (off && isSecure(project, env)) {
        await confirm(args, `Remove the secure mark from "${env}"? Using or changing it will no longer ask for confirmation.`);
      }
      const p = await vault.setSecure(project.id, env, !off);
      return print(
        off
          ? `${c.green('✔')} ${c.cyan(env)} is no longer marked secure.`
          : `${c.green('✔')} ${c.cyan(env)} is marked secure: using or changing it now asks for confirmation.`,
        { env, secure: !off, project: p.name },
      );
    }

    case 'forget': {
      const project = rest[0] ? await vault.getProject(rest[0]) : await currentProject(vault, args);
      if (project.envs.length) {
        await confirm(args, `Forget ${project.name}? This deletes its stored environments (${project.envs.join(', ')}). Files in its folder stay.`);
      }
      await vault.removeProject(project.id);
      return print(`${c.green('✔')} Forgot ${project.name}. ${project.target} was left as it is.`, { removed: project.id });
    }

    case 'export': {
      const file = resolve(need(rest[0], 'export <file> [-p <project>]'));
      if (existsSync(file) && !args.flags.force) throw new EnvxError('EXISTS', `${file} already exists. Overwrite it with --force.`);
      const projects = await vault.exportProjects(args.flags.project ? [(await currentProject(vault, args)).id] : undefined);
      if (projects.length === 0) throw new EnvxError('NOT_FOUND', 'No projects to export.');
      await writeFile(file, seal(projects, await passphrase(true)), { mode: 0o600 });
      return print(
        `${c.green('✔')} Exported ${projects.length} project(s) to ${file}, encrypted.\n${c.dim('  On the other machine: envx restore <file> --into <folder with your projects>')}`,
        { file, projects: projects.map((p) => p.name) },
      );
    }

    case 'restore': {
      const file = resolve(need(rest[0], 'restore <file> [--into <dir>]'));
      const text = await readFile(file, 'utf8').catch(() => {
        throw new EnvxError('NOT_FOUND', `Can't read ${file}`);
      });
      const into = resolve(typeof args.flags.into === 'string' ? args.flags.into : '.');
      const projects = unseal(text, await passphrase(false));
      const data: RestoreResult[] = [];
      const missing: { name: string; root: string }[] = [];
      for (const p of projects) {
        const root = await locate(p.root, into);
        if (!root) missing.push({ name: p.name, root: p.root });
        else data.push(await vault.restoreProject(root, p, { update: Boolean(args.flags.update), confirm: Boolean(args.flags.yes) }));
      }
      return print(
        () => {
          const lines = data.flatMap((r) => [
            `${c.green('✔')} ${c.bold(r.project.name)} ${c.dim(r.project.root)}${r.added.length ? `\n  + ${c.cyan(r.added.join(', '))}` : ''}`,
            ...r.skipped.map((s) => c.dim(`  · skipped ${s.env}: ${s.reason}`)),
          ]);
          for (const m of missing) lines.push(warn(`${m.name}: no folder for it in ${into} (it was in ${m.root}). Clone it, then run this again.`));
          return lines.join('\n');
        },
        { restored: data, missing },
      );
    }

    case 'guide':
      return console.log(GUIDE);

    case 'token':
      return print(await daemonToken(), { token: await daemonToken() });

    case 'app': {
      const port = Number(args.flags.port ?? process.env.ENVX_PORT ?? DEFAULT_PORT);
      if (args.flags.remove) {
        const launcher = await removeApp(port);
        return print(`${c.green('✔')} Removed the envx app. Your vault is untouched.`, { removed: launcher });
      }
      const app = await openApp(port, !args.flags['no-open']);
      const where = process.platform === 'win32' ? 'the Start menu' : process.platform === 'darwin' ? '~/Applications' : 'your app menu';
      return print(`${c.green('✔')} envx is in ${where}${args.flags['no-open'] ? '.' : ', and open now.'}\n${c.dim('  Nothing keeps running after you close it. Remove it with: envx app --remove')}`, app);
    }

    case 'ui':
    case 'serve': {
      const port = Number(args.flags.port ?? process.env.ENVX_PORT ?? DEFAULT_PORT);
      const token = await daemonToken();
      const origins = [...(args.multi.origin ?? []), ...(process.env.ENVX_ORIGINS?.split(',').filter(Boolean) ?? [])];
      const appUrl = `http://127.0.0.1:${port}/#token=${token}`;
      if (command === 'ui' && (await serverVersion(port)) !== null) {
        console.log(`envx is already running at http://127.0.0.1:${port}`);
        if (!args.flags['no-open']) openBrowser(appUrl);
        return;
      }
      const { url } = await startServer({ vault, token, port, host: '127.0.0.1', origins, web: true, background: Boolean(args.flags.background) });
      console.log(`${c.green('●')} envx is running at ${c.bold(url)}  ${c.dim('(Ctrl+C to stop)')}`);
      if (command === 'ui') {
        console.log(c.dim(`  Opening ${url} …`));
        if (!args.flags['no-open']) openBrowser(appUrl);
      } else {
        console.log(`  Connect the web app with:`);
        console.log(`    URL    ${url}`);
        console.log(`    Token  ${token}`);
        for (const o of origins) console.log(`    Link   ${o.replace(/\/+$/, '')}/#connect=${encodeURIComponent(url)}&token=${token}`);
        if (origins.length === 0) console.log(c.dim('  Using a hosted copy of the web app? Restart with --origin <its URL> to allow it.'));
      }
      return new Promise(() => {}); // run until interrupted
    }

    case 'mcp':
      runMcp(vault);
      return new Promise(() => {});

    default:
      throw new EnvxError('INVALID', `Unknown command "${command}". Run \`envx help\`.`);
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  if (jsonMode) {
    const e = err as EnvxError;
    console.log(JSON.stringify({ error: { code: e.code ?? 'ERROR', message: e.message } }, null, 2));
  } else {
    console.error(`${c.red('✖')} ${(err as Error).message}`);
  }
  const code = err instanceof EnvxError ? err.code : undefined;
  process.exit(code === 'NO_PROJECT' ? 2 : code === 'CONFIRM' ? 3 : 1);
});
