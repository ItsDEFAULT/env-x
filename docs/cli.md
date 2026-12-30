# CLI reference

```
envx <command> [options]
```

Most commands act on the project that contains the current directory. Use `-p <project>` (a name, id or path) to target another one.

## Projects

| Command | Description |
| --- | --- |
| `envx import [dir]` | Import the `.env*` files in `dir` (default: current directory). Running it again adds new files only. |
| `envx split [env]` | Turn commented-out alternatives inside an environment into [separate environments](how-it-works.md#splitting-a-commented-env). |
| `envx ls` | List projects with their active environment. |
| `envx forget [project]` | Delete a project's stored environments (asks first). Files in its folder are left untouched. |

`import` options:

| Option | Default | |
| --- | --- | --- |
| `--name <name>` | folder name | Project name |
| `--target <file>` | `.env` | File that receives the active environment |
| `-r, --recursive` | | Import every folder below `dir` that has `.env` files. Inside a git repo, projects are named by path, e.g. `shop/apps/api`. |
| `--split` | | Split commented-out environments without asking |
| `--update` | | Replace stored environments whose `.env.*` file has changed |
| `--clean` | | Delete `.env.*` files once exactly their content is in the vault |

`split` options:

| Option | |
| --- | --- |
| `--assign <line>=<env>` | Say where a line goes: `12=production`, `12-18=staging`, or `12=drop` to leave it out. Repeatable. |
| `-y, --yes` | Apply without asking. Outside a terminal, `split` only previews without it. |

## Environments

| Command | Description |
| --- | --- |
| `envx envs` | List environments; `●` marks the active one. |
| `envx use <env>` | Switch to `<env>`. At the root of a git repo, switches every project inside it. |
| `envx run [env] -- <command>` | Run a command with an environment's variables (default: the active one). `.env` is not touched. Also sets `ENVX_ENV`. |
| `envx status` | Show the active environment and whether `.env` has hand edits. |
| `envx show [env]` | Show variables, masked. Add `--reveal` to show values. |
| `envx diff <a> [b]` | Compare two environments by key. `b` defaults to the active one. Values masked unless `--reveal`. |
| `envx new <env>` | Create an environment as a copy of the active one. `--from <env>` copies another; `--empty` starts blank. |
| `envx edit [env]` | Open an environment in `$VISUAL` / `$EDITOR` (Notepad on Windows, `vi` elsewhere). |
| `envx set KEY=VALUE…` | Set variables. `-e <env>` targets another environment. |
| `envx set KEY` | Same, but prompts for the value without showing it (or reads stdin), so secrets stay out of your shell history. |
| `envx unset KEY…` | Remove variables. `-e <env>` targets another environment. |
| `envx rename <old> <new>` | Rename an environment. |
| `envx delete <env>` | Delete an environment. You can't delete the active one. |
| `envx pull` | Save hand edits of `.env` into the active environment now. |
| `envx secure <env>` | Mark an environment as secure: using, revealing or changing it asks for confirmation. `--off` removes the mark (also asks; `-y` to skip). |

`use` options:

| Option | |
| --- | --- |
| `--all` | Switch every project that has `<env>`. |
| `--discard` | Throw away hand edits to `.env` instead of saving them. |
| `--strict` | Fail if `.env` has hand edits. |

Editing the **active** environment (`set`, `unset`, `edit`) also rewrites `.env` right away. If `.env` has hand edits, the command fails instead of overwriting them. Run `envx pull` first, or add `--force` to overwrite.

## Moving to another machine

| Command | Description |
| --- | --- |
| `envx export <file>` | Save all projects, or one with `-p`, to a file encrypted with a passphrase (scrypt, AES-256-GCM). |
| `envx restore <file>` | Add the projects in that file. Looks for each project's folder at its old path, then under `--into <dir>` (default: current directory). Never overwrites environments unless you pass `--update`. |

Both ask for the passphrase, or read `ENVX_PASSPHRASE`.

## GUI and agents

| Command | Description |
| --- | --- |
| `envx app` | Install envx as a desktop app (Start menu, `~/Applications` or your Linux app menu) and open its window. Its server stops when you close the window. `--remove` takes it out again. |
| `envx ui` | Serve the web app on `http://127.0.0.1:4280` and open it, already connected. |
| `envx serve` | Serve the API only, so a [hosted copy](web-app.md#connect-a-hosted-copy) of the web app can connect. Prints the URL and token. |
| `envx token` | Print the token the web app uses to connect. |
| `envx guide` | Print setup instructions for [AI agents](ai-agents.md). |
| `envx mcp` | Run the MCP server over stdio for [AI agents](ai-agents.md). |

`app` / `ui` / `serve` options:

| Option | Default | |
| --- | --- | --- |
| `--port <n>` | `4280` | Port to listen on |
| `--origin <url>` | none | Allow a hosted web app, e.g. `https://itsdefault.github.io/env-x`. Repeatable. |
| `--no-open` | | `app` and `ui`: don't open a window |

## Global options

| Option | |
| --- | --- |
| `-p, --project <ref>` | Project name, id or path |
| `-y, --yes` | Confirm up front: use or change a secure environment, forget a project, apply a split. In scripts and `--json` mode there is no prompt, so it is required. |
| `--json` | Machine-readable output, including errors |
| `-h, --help` | Help |
| `-v, --version` | Version |

## Environment variables

| Variable | |
| --- | --- |
| `ENVX_HOME` | Vault location. Default: `~/.envx` |
| `ENVX_PORT` | Default port for `ui` / `serve` |
| `ENVX_ORIGINS` | Comma-separated list of extra allowed web app URLs |
| `ENVX_MCP_REVEAL` | Set to `1` to show real values to AI agents |
| `ENVX_PASSPHRASE` | Passphrase for `export` / `restore` |
| `VISUAL`, `EDITOR` | Editor used by `envx edit` |
| `NO_COLOR` | Disable colored output |

## Exit codes

| Code | |
| --- | --- |
| `0` | Success |
| `1` | Error |
| `2` | Not inside an imported project (pass `-p`, or run `envx import`) |
| `3` | Needs confirmation (answer the prompt, or pass `--yes`) |

`envx run` exits with the code of the command it ran.
