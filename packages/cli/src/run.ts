import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { EnvxError } from '@envx/core';

/** Find what Windows would run for `command`, trying each PATHEXT extension. */
async function findOnWindows(command: string): Promise<string | null> {
  const hasPath = isAbsolute(command) || /[\\/]/.test(command);
  const dirs = hasPath ? [''] : ['.', ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)];
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';');
  const names = /\.\w+$/.test(command) ? [command, ...extensions.map((e) => command + e)] : extensions.map((e) => command + e);
  for (const dir of dirs) {
    for (const name of names) {
      const path = hasPath ? resolve(name) : join(dir, name);
      if (await access(path).then(() => true, () => false)) return path;
    }
  }
  return null;
}

/** Quote one argument for cmd.exe; `times` is 2 for npm's .bin shims, which parse their arguments again. */
function quoteForCmd(arg: string, times: number): string {
  let out = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  for (let i = 0; i < times; i++) out = out.replace(/([()\][%!^"`<>&|;, *?])/g, '^$1');
  return out;
}

/** Run `command` with `vars` added to its environment; resolves to its exit code. */
export async function runCommand(command: string[], vars: Record<string, string>): Promise<number> {
  const [name, ...args] = command;
  // Values from the vault win over the shell's, and over any .env file: dotenv, Vite and Next.js
  // all leave variables alone that are already set.
  const options = { stdio: 'inherit' as const, env: { ...process.env, ...vars } };
  let child;
  const found = process.platform === 'win32' ? await findOnWindows(name) : null;
  if (process.platform !== 'win32' || (found && /\.(exe|com)$/i.test(found))) {
    child = spawn(found ?? name, args, options);
  } else {
    // npm, npx, pnpm… are .cmd files, which only cmd.exe can start.
    const times = found && /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(found) ? 2 : 1;
    const line = [(found ?? name).replace(/([()\][%!^"`<>&|;, *?])/g, '^$1'), ...args.map((a) => quoteForCmd(a, times))].join(' ');
    child = spawn(process.env.comspec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true });
  }
  // Ctrl+C reaches the child directly; envx waits for it to finish.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  return new Promise((done, fail) => {
    child.on('error', (err: NodeJS.ErrnoException) => fail(err.code === 'ENOENT' ? new EnvxError('NOT_FOUND', `Command not found: ${name}`) : err));
    child.on('exit', (code, signal) => done(code ?? 128 + (constants.signals[signal!] ?? 0)));
  });
}
