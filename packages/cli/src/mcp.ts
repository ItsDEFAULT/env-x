import { createInterface } from 'node:readline';
import { resolve as resolvePath } from 'node:path';
import { EnvxError, isSecure, maskValue, needsConfirm, parseEnv, type Project, type SplitAssign, type Vault } from '@envx/core';
import { DEFAULT_PORT, openApp } from './app.js';
import { describePlan, importFolders, noProject, parseAssign, warningsFor, withinRange, worthSplitting } from './actions.js';
import { VERSION } from './version.js';

/**
 * Minimal Model Context Protocol server over stdio (newline-delimited JSON-RPC).
 * Exposes setup, switching and inspection tools. Variable values are masked unless the
 * user opts in with ENVX_MCP_REVEAL=1, so secrets do not leak into model context.
 */

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const projectProp = {
  project: {
    type: 'string',
    description: 'Project name, id or path. Defaults to the project containing the current working directory.',
  },
};

const INSTRUCTIONS = `envx manages the .env files of the user's projects.
- To change what a project runs against, call envx_switch_environment, or run one command in an environment from the shell: \`envx run <env> -- <command>\`. Don't edit or read .env files yourself.
- To set a project up: envx_import, then for each result with a "split" call envx_split to preview, show the user the environments and ask where the unsure lines belong, and call envx_split with apply: true.
- Finish every setup by calling envx_open_app, so the user has a window to see and switch environments in. Call it too when they want to look or switch themselves.
- Pass on "warnings" to the user, and offer to protect production: \`envx secure production -p <project>\`.
- Values are masked. Don't ask for secrets in the chat: have the user run \`envx set KEY -p <project> -e <env>\` in their terminal, which prompts without echo.`;

/** Hints for clients that decide from them when to ask the user before a call. */
const READS = { readOnlyHint: true, openWorldHint: false };
const ADDS = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const CHANGES = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

const OPEN_APP_NEXT = 'Once every project is set up, call envx_open_app so the user can see and switch their environments.';

const TOOLS = [
  {
    name: 'envx_import',
    annotations: ADDS,
    description:
      'Add projects to envx: each .env, .env.staging, .env.production… in a folder becomes an environment. Nothing on disk changes. ' +
      'If a .env keeps other environments as commented-out lines, the result has a "split" proposal; go through it with envx_split.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder to import. Defaults to the current working directory.' },
        recursive: { type: 'boolean', description: 'Also import every folder below it that has .env files (monorepos, a folder of repos).' },
        target: { type: 'string', description: 'File the app reads, if not .env (e.g. .env.local).' },
        update: { type: 'boolean', description: 'Replace stored environments whose .env.* file has changed since the last import.' },
      },
    },
  },
  {
    name: 'envx_split',
    annotations: ADDS,
    description:
      'Turn commented-out alternatives in one environment (e.g. "# DATABASE_URL=…" under "# staging") into separate environments. ' +
      'Previews by default: "unsure" lines need the user to say which environment they belong to ("conflict" says why a label wasn\'t trusted; "suggested" is a guess from the lines around it, so confirm it with the user before passing it in assign), "leftovers" are commented-out variables nothing uses. ' +
      'With apply: true it creates the environments. The values in effect do not change and the old text is kept as "<name>-original".',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', description: 'Environment to split. Defaults to the active one.' },
        assign: {
          type: 'array',
          items: { type: 'string' },
          description: 'Where lines go: "12=production", "14-18=staging", or "20=drop" to leave a line out. Pass the same list again when applying.',
        },
        apply: { type: 'boolean', description: 'Create the environments. Only after the user has seen the preview.' },
        ...projectProp,
      },
    },
  },
  {
    name: 'envx_create_environment',
    annotations: ADDS,
    description: 'Create an environment, copied from another one (default: the active one).',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', description: 'Name of the new environment.' },
        from: { type: 'string', description: 'Environment to copy. Pass "" to start empty.' },
        ...projectProp,
      },
      required: ['environment'],
    },
  },
  {
    name: 'envx_set_variables',
    annotations: CHANGES,
    description:
      'Set or remove variables of an environment. For values that are not secret (URLs, flags, ports). ' +
      'For secrets, ask the user to run `envx set KEY` in their terminal instead, so the value never enters this conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        variables: { type: 'object', additionalProperties: { type: ['string', 'null'] }, description: 'KEY: "value" to set, KEY: null to remove.' },
        environment: { type: 'string', description: 'Defaults to the active environment.' },
        ...projectProp,
      },
      required: ['variables'],
    },
  },
  {
    name: 'envx_open_app',
    annotations: ADDS,
    description:
      "Open the envx window on the user's screen, where they can see, switch and edit environments themselves. The first time, this also adds envx to their Start menu, Applications folder or app menu. Tell the user it opens like any other app.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'envx_list_projects',
    annotations: READS,
    description: 'List every project in the envx vault with its environments and which one is active.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'envx_status',
    annotations: READS,
    description: 'Show the active environment of a project and whether its .env file has edits made outside envx.',
    inputSchema: { type: 'object', properties: { ...projectProp } },
  },
  {
    name: 'envx_switch_environment',
    annotations: CHANGES,
    description:
      "Switch a project to another environment (e.g. development, staging, production) by rewriting its .env file. Outside edits to the .env are saved into the previously active environment unless on_drift says otherwise. Environments marked secure need the user's own confirmation: envx asks the user through this app, and an agent cannot confirm on their behalf.",
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', description: 'Environment to activate.' },
        ...projectProp,
        on_drift: {
          type: 'string',
          enum: ['save', 'discard', 'error'],
          description: 'What to do with outside edits to the .env file. Default: save.',
        },
      },
      required: ['environment'],
    },
  },
  {
    name: 'envx_show_environment',
    annotations: READS,
    description: 'List the variables of an environment (defaults to the active one). Values are masked unless the user enabled reveal.',
    inputSchema: {
      type: 'object',
      properties: { environment: { type: 'string' }, ...projectProp },
    },
  },
  {
    name: 'envx_diff_environments',
    annotations: READS,
    description: 'Compare two environments of a project by key: which variables are added, removed or changed.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Base environment. Defaults to the active one.' },
        to: { type: 'string', description: 'Environment to compare against.' },
        ...projectProp,
      },
      required: ['to'],
    },
  },
];

type Args = Record<string, string | undefined> & { recursive?: boolean; update?: boolean; apply?: boolean; assign?: string[]; variables?: Record<string, string | null> };

async function resolveProject(vault: Vault, ref: string | undefined): Promise<string> {
  if (ref) return (await vault.getProject(ref)).id;
  const found = await vault.findProjectForPath(process.cwd());
  if (!found) throw await noProject(vault, process.cwd(), 'Pass "project", or call envx_import first.');
  return found.id;
}

/** Asks the human (not the agent) a yes/no question through the client, or null if the client can't. */
type AskUser = ((message: string, label: string) => Promise<boolean>) | null;

/** Only the user can agree to touch a secure environment; the agent has no argument for it. */
async function userAgrees(askUser: AskUser, project: Project, env: string, action: string, command: string): Promise<true> {
  if (!askUser) {
    throw new EnvxError(
      'CONFIRM',
      `"${env}" is marked secure, so this needs the user's confirmation, and this app can't ask them. ` +
        `Don't retry: ask the user to do it themselves (\`${command}\` in the project, or the envx app).`,
    );
  }
  if (!(await askUser(`"${env}" is marked secure. Allow your AI agent to ${action}?`, `Yes, ${action}`))) {
    throw new EnvxError('CONFIRM', `The user did not confirm: ${action}. Don't retry unless they ask.`);
  }
  return true;
}

async function callTool(vault: Vault, name: string, args: Args, askUser: AskUser): Promise<unknown> {
  const reveal = process.env.ENVX_MCP_REVEAL === '1';
  switch (name) {
    case 'envx_import': {
      const results = await importFolders(vault, resolvePath(args.path ?? '.'), { recursive: args.recursive, target: args.target, update: args.update });
      return results.map((r) => ({
        project: r.project.name,
        root: r.project.root,
        created: r.created,
        active: r.project.active,
        environments: r.project.envs,
        imported: r.imported,
        skipped: r.skipped,
        split: worthSplitting(r.plan) ? describePlan(r.plan) : null,
        warnings: r.warnings,
        next: worthSplitting(r.plan) ? 'Preview the split with envx_split.' : OPEN_APP_NEXT,
      }));
    }
    case 'envx_split': {
      const id = await resolveProject(vault, args.project);
      const project = await vault.getProject(id);
      const env = args.environment;
      const specs = args.assign ?? [];
      const assign: SplitAssign = withinRange(specs, parseAssign(specs), await vault.planSplit(id, { env }));
      const plan = await vault.planSplit(id, { env, assign });
      if (!worthSplitting(plan)) return { project: project.name, applied: false, split: null, note: 'No commented-out environments here.' };
      if (!args.apply) return { project: project.name, applied: false, split: describePlan(plan), note: 'Show this to the user, then call again with apply: true.' };
      const confirm = isSecure(project, plan.source) && (await userAgrees(askUser, project, plan.source, `split ${plan.source} in ${project.name}`, `envx split ${plan.source}`));
      const r = await vault.applySplit(id, { env, assign, confirm });
      return {
        project: project.name,
        applied: true,
        active: r.project.active,
        environments: r.project.envs,
        original_kept_as: r.original,
        split: describePlan(r.plan),
        next: OPEN_APP_NEXT,
      };
    }
    case 'envx_create_environment': {
      if (!args.environment) throw new EnvxError('INVALID', '"environment" is required.');
      const id = await resolveProject(vault, args.project);
      const from = args.from ?? (await vault.getProject(id)).active ?? undefined;
      const p = await vault.createEnv(id, args.environment, { from: from || undefined });
      return { project: p.name, created: args.environment, copied_from: from || null, environments: p.envs };
    }
    case 'envx_set_variables': {
      const id = await resolveProject(vault, args.project);
      const project = await vault.getProject(id);
      const env = args.environment ?? project.active;
      const entries = Object.entries(args.variables ?? {});
      if (!env || !entries.length) throw new EnvxError('INVALID', 'Need "variables", and "environment" if none is active.');
      const set = Object.fromEntries(entries.filter((e): e is [string, string] => e[1] !== null).map(([k, v]) => [k, String(v)]));
      const unset = entries.filter((e) => e[1] === null).map((e) => e[0]);
      const keys = entries.map((e) => e[0]).join(', ');
      const confirm = isSecure(project, env) && (await userAgrees(askUser, project, env, `change ${keys} in ${env} of ${project.name}`, `envx edit ${env}`));
      if (Object.keys(set).length) await vault.setVars(id, env, set, { confirm });
      if (unset.length) await vault.unsetVars(id, env, unset, { confirm });
      return { project: project.name, environment: env, set: Object.keys(set), removed: unset, file_updated: env === project.active ? project.target : null };
    }
    case 'envx_open_app': {
      const app = await openApp(Number(process.env.ENVX_PORT ?? DEFAULT_PORT));
      return { opened: true, app_menu_entry: app.launcher, url: app.url };
    }
    case 'envx_list_projects': {
      const projects = await vault.listProjects();
      return projects.map((p) => ({
        name: p.name,
        root: p.root,
        target: p.target,
        active: p.active,
        environments: p.envs,
        secure_environments: p.secure ?? [],
      }));
    }
    case 'envx_status': {
      const s = await vault.status(await resolveProject(vault, args.project));
      return {
        project: s.project.name,
        root: s.project.root,
        target: s.project.target,
        active: s.active,
        environments: s.project.envs,
        secure_environments: s.project.secure ?? [],
        outside_edits: s.drift,
        warnings: await warningsFor(s.project, s.shadowedBy),
      };
    }
    case 'envx_switch_environment': {
      if (!args.environment) throw new EnvxError('INVALID', '"environment" is required.');
      const policy = (args.on_drift ?? 'save') as 'save' | 'discard' | 'error';
      const id = await resolveProject(vault, args.project);
      const project = await vault.getProject(id);
      const env = args.environment;
      const confirm = needsConfirm(project, env) && (await userAgrees(askUser, project, env, `switch ${project.name} to ${env}`, `envx use ${env}`));
      const r = await vault.switchEnv(id, env, { onDrift: policy, confirm });
      return {
        project: r.project.name,
        from: r.from,
        to: r.to,
        file: r.project.target,
        outside_edits: r.drift,
        ...(r.savedTo ? { outside_edits_saved_to: r.savedTo } : {}),
        warnings: await warningsFor(r.project, r.shadowedBy),
        note: 'Restart running dev servers if they do not reload .env automatically.',
      };
    }
    case 'envx_show_environment': {
      const id = await resolveProject(vault, args.project);
      const project = await vault.getProject(id);
      const env = args.environment ?? project.active;
      if (!env) throw new EnvxError('INVALID', 'No active environment; pass "environment".');
      const vars: Record<string, string> = {};
      for (const e of parseEnv(await vault.readEnv(id, env))) vars[e.key] = reveal ? e.value : maskValue(e.value);
      return { project: project.name, environment: env, active: env === project.active, masked: !reveal, variables: vars };
    }
    case 'envx_diff_environments': {
      const id = await resolveProject(vault, args.project);
      const project = await vault.getProject(id);
      const from = args.from ?? project.active;
      if (!from || !args.to) throw new EnvxError('INVALID', 'Need both "from" (or an active env) and "to".');
      return { project: project.name, from, to: args.to, ...(await vault.diffEnvs(id, from, args.to)) };
    }
    default:
      throw new EnvxError('INVALID', `Unknown tool ${name}`);
  }
}

export function runMcp(vault: Vault): void {
  const rl = createInterface({ input: process.stdin });
  const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\n');

  // Requests we send to the client (elicitation), waiting for its response.
  const pending = new Map<string, (msg: { result?: unknown; error?: { message?: string } }) => void>();
  let nextRequest = 1;
  let canElicit = false;
  const request = (method: string, params: unknown) =>
    new Promise<{ result?: unknown; error?: { message?: string } }>((resolve) => {
      const id = `envx-${nextRequest++}`;
      pending.set(id, resolve);
      send({ jsonrpc: '2.0', id, method, params });
    });

  /** MCP elicitation: the client shows the question to the user and returns their answer. */
  const askUser = async (message: string, label: string): Promise<boolean> => {
    const res = await request('elicitation/create', {
      message,
      requestedSchema: {
        type: 'object',
        properties: { confirm: { type: 'boolean', title: label, description: 'Tick to confirm.' } },
        required: ['confirm'],
      },
    });
    const result = res.result as { action?: string; content?: { confirm?: unknown } } | undefined;
    return result?.action === 'accept' && result.content?.confirm === true;
  };

  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg: { id?: string | number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(line);
    } catch {
      return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const { id, method, params = {} } = msg;
    if (method === undefined && id !== undefined) {
      // A response to one of our requests.
      const resolve = pending.get(String(id));
      pending.delete(String(id));
      return resolve?.(msg);
    }
    if (id === undefined) return; // notification, e.g. notifications/initialized

    const reply = (result: unknown) => send({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize': {
        const requested = String(params.protocolVersion ?? '');
        canElicit = Boolean((params.capabilities as { elicitation?: unknown } | undefined)?.elicitation);
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'envx', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS });
      case 'tools/call': {
        const name = String(params.name);
        try {
          const result = await callTool(vault, name, (params.arguments ?? {}) as Args, canElicit ? askUser : null);
          return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
        } catch (err) {
          return reply({ content: [{ type: 'text', text: (err as Error).message }], isError: true });
        }
      }
      default:
        return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  });
}
