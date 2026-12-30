import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { EnvxError } from '@envx/core';
import { daemonToken, envxHome } from './node.js';
import { VERSION } from './version.js';

/**
 * `envx app`: envx as a desktop app. An entry in the system's app menu starts the server and opens a
 * window; the server stops once the last window is closed (see server.ts). A window pinned to the
 * taskbar or installed from the browser can't start anything, so the web app shows a button for that,
 * which opens an envx:// link that this command registers.
 */

export const DEFAULT_PORT = 4280;
const SCRIPT = fileURLToPath(import.meta.url); // the bundled CLI
const ICONS = fileURLToPath(new URL('../web/icons/', import.meta.url));

export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

/** Version of the envx server on `port`, or null when there is none. */
export async function serverVersion(port: number): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    const body = (await res.json()) as { app?: string; version?: string };
    return body.app === 'envx' ? (body.version ?? '') : null;
  } catch {
    return null;
  }
}

/** Ask a background server to stop. One started in a terminal ignores this. */
async function stopServer(port: number): Promise<void> {
  const headers = { authorization: `Bearer ${await daemonToken()}` };
  await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST', headers, signal: AbortSignal.timeout(1000) }).catch(() => {});
  for (let i = 0; i < 20 && (await serverVersion(port)) !== null; i++) await new Promise((r) => setTimeout(r, 100));
}

async function ensureServer(port: number): Promise<void> {
  const running = await serverVersion(port);
  if (running === VERSION) return;
  // Left over from before an update: it would answer the new app with old code.
  if (running !== null) await stopServer(port);
  spawn(process.execPath, [SCRIPT, 'serve', '--background', '--port', String(port)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  for (let i = 0; i < 50; i++) {
    if ((await serverVersion(port)) !== null) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new EnvxError('INVALID', `envx could not start on port ${port}; another program may be using it. Try --port <n>.`);
}

/** A Chromium browser, which can show a page in a window without tabs or address bar. */
function appBrowser(): string | null {
  const env = process.env;
  const candidates =
    process.platform === 'win32'
      ? ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'].flatMap((p) =>
          [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((d) => d !== undefined).map((d) => join(d, p)),
        )
      : process.platform === 'darwin'
        ? ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].map((n) => `/Applications/${n}.app/Contents/MacOS/${n}`)
        : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'].flatMap((n) =>
            (env.PATH ?? '').split(delimiter).map((d) => join(d, n)),
          );
  return candidates.find((p) => existsSync(p)) ?? null;
}

/** Where this system keeps app menu entries. */
function launcherPath(): string {
  const home = homedir();
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'envx.lnk');
  if (process.platform === 'darwin') return join(home, 'Applications', 'envx.app');
  return join(process.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'applications', 'envx.desktop');
}

/** Run a PowerShell script. Values go through the environment, so nothing has to be quoted into it. */
const powershell = (script: string, vars: Record<string, string> = {}) =>
  promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, env: { ...process.env, ...vars } });

const LINK_KEY = 'HKCU:\\Software\\Classes\\envx';

/** A Windows .ico or macOS .icns holding one PNG; both formats are a small header around it. */
function wrapIcon(png: Buffer, size: number): Buffer {
  if (process.platform === 'win32') {
    const head = Buffer.alloc(22);
    head.writeUInt16LE(1, 2); // icon
    head.writeUInt16LE(1, 4); // one image
    head[6] = head[7] = size % 256;
    head.writeUInt16LE(1, 10);
    head.writeUInt16LE(32, 12);
    head.writeUInt32LE(png.length, 14);
    head.writeUInt32LE(head.length, 18);
    return Buffer.concat([head, png]);
  }
  const head = Buffer.alloc(16);
  head.write('icns', 0);
  head.writeUInt32BE(png.length + 16, 4);
  head.write('ic09', 8); // 512 × 512
  head.writeUInt32BE(png.length + 8, 12);
  return Buffer.concat([head, png]);
}

async function writeWindowsEntry(path: string, command: string[], withLink: boolean): Promise<void> {
  const icon = join(envxHome(), 'envx.ico');
  await mkdir(envxHome(), { recursive: true, mode: 0o700 });
  await writeFile(icon, wrapIcon(await readFile(join(ICONS, 'icon-192.png')), 192));
  // conhost --headless runs node without flashing a console window.
  const conhost = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'conhost.exe');
  const args = ['--headless', ...command.map((a) => `"${a}"`)].join(' ');
  let script = '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath = $env:LNK_TARGET; $s.Arguments = $env:LNK_ARGS; $s.IconLocation = $env:LNK_ICON; $s.Description = "Switch between .env environments"; $s.Save();';
  // The link itself is not passed on, so a website can at most start envx, never tell it anything.
  if (withLink) script += `New-Item -Force '${LINK_KEY}\\shell\\open\\command' -Value $env:LINK_COMMAND | Out-Null; Set-ItemProperty '${LINK_KEY}' '(default)' 'URL:envx'; Set-ItemProperty '${LINK_KEY}' 'URL Protocol' ''`;
  await powershell(script, { LNK: path, LNK_TARGET: conhost, LNK_ARGS: args, LNK_ICON: icon, LINK_COMMAND: `"${conhost}" ${args} "--no-open"` });
}

async function writeMacApp(path: string, command: string[], withLink: boolean): Promise<void> {
  const inside = join(path, 'Contents');
  await mkdir(join(inside, 'MacOS'), { recursive: true });
  await mkdir(join(inside, 'Resources'), { recursive: true });
  await writeFile(join(inside, 'Resources', 'envx.icns'), wrapIcon(await readFile(join(ICONS, 'icon-512.png')), 512));
  const keys = { CFBundleName: 'envx', CFBundleIdentifier: 'dev.env-x.app', CFBundleExecutable: 'envx', CFBundleIconFile: 'envx', CFBundlePackageType: 'APPL', CFBundleVersion: VERSION };
  const link = '  <key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>envx</string><key>CFBundleURLSchemes</key><array><string>envx</string></array></dict></array>\n';
  await writeFile(
    join(inside, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n${Object.entries(keys).map(([k, v]) => `  <key>${k}</key><string>${v}</string>\n`).join('')}${withLink ? link : ''}  <key>LSUIElement</key><true/>\n</dict></plist>\n`,
  );
  const run = join(inside, 'MacOS', 'envx');
  await writeFile(run, `#!/bin/sh\nexec ${command.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ')}\n`);
  await chmod(run, 0o755);
}

async function writeLinuxEntry(path: string, command: string[], withLink: boolean): Promise<void> {
  const exec = command.map((a) => `"${a.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`).join(' ');
  const link = withLink ? 'MimeType=x-scheme-handler/envx;\n' : '';
  await writeFile(path, `[Desktop Entry]\nType=Application\nName=envx\nComment=Switch between .env environments\nExec=${exec}\nIcon=${join(ICONS, 'icon-512.png')}\nCategories=Development;\nTerminal=false\n${link}`);
  if (withLink) await promisify(execFile)('xdg-mime', ['default', 'envx.desktop', 'x-scheme-handler/envx']).catch(() => {});
}

async function writeLauncher(port: number): Promise<string> {
  const path = launcherPath();
  const command = [process.execPath, SCRIPT, 'app', '--port', String(port)];
  // There is one envx:// per user, so it belongs to the usual port.
  const withLink = port === DEFAULT_PORT;
  await mkdir(dirname(path), { recursive: true });
  if (process.platform === 'win32') await writeWindowsEntry(path, command, withLink);
  else if (process.platform === 'darwin') await writeMacApp(path, command, withLink);
  else await writeLinuxEntry(path, command, withLink);
  return path;
}

/** Add envx to the app menu (or refresh the entry) and open its window. The menu entry runs this same command. */
export async function openApp(port: number, open = true): Promise<{ launcher: string; url: string }> {
  if (/[\\/]_npx[\\/]/.test(SCRIPT)) throw new EnvxError('INVALID', 'The app needs envx to stay installed. Run `npm install -g @env-x/cli` first, then `envx app`.');
  const launcher = await writeLauncher(port);
  await ensureServer(port);
  const url = `http://127.0.0.1:${port}`;
  if (open) {
    const link = `${url}/#token=${await daemonToken()}`;
    const browser = appBrowser();
    if (browser) spawn(browser, [`--app=${link}`, '--window-size=1200,820'], { stdio: 'ignore', detached: true }).on('error', () => openBrowser(link)).unref();
    else openBrowser(link);
  }
  return { launcher, url };
}

export async function removeApp(port: number): Promise<string> {
  await stopServer(port);
  const launcher = launcherPath();
  await rm(launcher, { recursive: true, force: true });
  await rm(join(envxHome(), 'envx.ico'), { force: true });
  if (process.platform === 'win32' && port === DEFAULT_PORT) await powershell(`Remove-Item -Recurse -Force -ErrorAction SilentlyContinue '${LINK_KEY}'; exit 0`);
  return launcher;
}
