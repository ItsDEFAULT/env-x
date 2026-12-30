# Architecture

envx is one piece of logic, the **vault**, reached through four front ends: the CLI, the web app, the local server and the MCP server. Every front end runs the same `Vault` class from `@envx/core`. Only storage and file access change between environments.

```mermaid
flowchart LR
  subgraph machine["Your machine"]
    CLI["envx CLI"]
    MCP["envx mcp<br/>(stdio)"]
    Daemon["envx ui / serve<br/>(HTTP, 127.0.0.1)"]
    NodeVault["Vault<br/>+ NodeStore + NodeFS"]
    Home[("~/.envx")]
    Projects[("project folders<br/>.env")]
    CLI --> NodeVault
    MCP --> NodeVault
    Daemon --> NodeVault
    NodeVault --> Home
    NodeVault --> Projects
  end

  subgraph browser["Browser"]
    Web["Web app (PWA)"]
    Remote["RemoteBackend<br/>(RPC proxy)"]
    BrowserVault["Vault<br/>+ IdbStore + HandleFS"]
    IDB[("IndexedDB")]
    Web -->|CLI vault| Remote
    Web -->|Browser vault| BrowserVault
    BrowserVault --> IDB
  end

  Agent["AI agent"] -->|MCP tools| MCP
  Remote -->|"POST /api/rpc + token"| Daemon
  BrowserVault -->|File System Access API| Projects
```

## Packages

| Package | Runs in | Responsibility | Runtime deps |
| --- | --- | --- | --- |
| [`packages/core`](../packages/core/src) | anywhere | Dotenv parser, `Vault`, data model, errors | none |
| [`packages/cli`](../packages/cli/src) | Node ≥ 20 | Node adapters, CLI, local server, MCP server | `@envx/core` |
| [`packages/web`](../packages/web/src) | browser | React UI, browser adapters, remote backend, PWA | `@envx/core`, React |

The CLI bundles the built web app (`packages/cli/web`), so `envx ui` works offline with nothing else installed.

## Core

### Data model

```ts
interface Project {
  id: string;            // random, stable
  name: string;          // unique, case-insensitive
  root: string;          // folder path (Node) or handle key (browser)
  target: string;        // file holding the active env, e.g. ".env"
  envs: string[];        // environment names, in display order
  active: string | null; // env currently written to target
  writtenHash: string | null; // hash of what envx last wrote to target
  secure?: string[];          // envs that need confirmation before switching to them
  createdAt: string;
  updatedAt: string;
}
```

Projects live in a single `VaultState` (`{ version: 1, projects }`). Each environment's content is stored separately, as **raw text**.

### Ports and adapters

`Vault` depends on two interfaces and nothing else:

```ts
interface VaultStore {   // where the vault keeps its own data
  loadState(); saveState(state);
  readEnv(projectId, env); writeEnv(projectId, env, text);
  deleteEnv(projectId, env); deleteProject(projectId);
  lock(fn);              // run fn while nothing else changes the vault
}
interface ProjectFS {    // access to the user's project folders
  list(root); read(root, file); write(root, file, text);
}
```

| Adapter | `VaultStore` | `ProjectFS` |
| --- | --- | --- |
| Node (CLI, server, MCP) | `NodeStore`: files in `~/.envx` | `NodeFS`: `node:fs` |
| Browser vault | `IdbStore`: IndexedDB | `HandleFS`: `FileSystemDirectoryHandle` |
| Tests | `MemoryStore` | `MemoryFS` |

To add a platform (Electron, a VS Code extension, …), implement these two interfaces.

### Dotenv parser

`parse.ts` never rebuilds a file from key/value pairs. It records the line range of each assignment, and edits (`setVar`, `unsetVar`) splice only those lines. As a result, comments, blank lines, ordering and CRLF endings survive every round trip. Parsing follows the `dotenv` package: last duplicate wins, double quotes expand only `\n` and `\r`, an unquoted value ends at a whitespace-preceded `#`. `formatValue` picks the quoting style that `dotenv` reads back unchanged.

### Splitting

[`split.ts`](../packages/core/src/split.ts) is a pure function from one text to a `SplitPlan`: environments, assigned lines, unsure lines, leftovers. Front ends show the plan and collect `assign` choices by line number; `Vault.applySplit` recomputes the plan, refuses if the current variables would change, and writes it.

### Moving a project

`ProjectExport` is a project without anything specific to one machine (id, active environment, hash). It's what `envx export` encrypts, and the shape to build on for sharing projects between people.

### Switching and hand-edit detection

```mermaid
sequenceDiagram
  participant U as Front end
  participant V as Vault
  participant S as VaultStore
  participant F as ProjectFS
  U->>V: switchEnv(project, "staging", { onDrift: "save" })
  V->>S: loadState()
  V->>F: read(root, ".env")
  alt hash(.env) ≠ writtenHash  (hand edit)
    V->>S: writeEnv(project, previous active, .env minus header)
  end
  V->>S: readEnv(project, "staging")
  V->>F: write(root, ".env", header + text)
  V->>S: saveState(active = "staging", writtenHash = hash(written))
```

- envx writes `# envx: <env> (…)` as the first line of the target, and stores a hash (cyrb53, non-cryptographic) of exactly what it wrote.
- Any later difference between the file and that hash is a **hand edit** (`drift`). Policies: `save` (default: move the edits into the previously active env), `discard`, `error`.
- Saving the *active* env rewrites the target too, but refuses (`DRIFT`) when the target has hand edits, unless `force` is passed. `pull` resolves drift explicitly.
- On import, the current target becomes the baseline hash, so the first switch is not mistaken for drift.
- Edits made while a secure env was active are saved to `<env>-edits` instead.
- Before any of that, switching to an env listed in `project.secure` (other than the active one) throws `CONFIRM`, as do `saveEnv`, `deleteEnv` and `pull` on it. It throws `CONFIRM` unless the caller passes `confirm: true`. Each front end gets that from a human: a dialog, a `y/N` prompt or `--yes`, or MCP elicitation.

### Concurrency

The CLI, the local server and the MCP server can run at the same time against one vault. `Vault` holds no in-memory state: every call reloads `state.json`, applies its change and saves it. `NodeStore` writes through a temp file and `rename`, so readers never see a partial file. Every change runs inside `VaultStore.lock`, from loading the state to saving it, so parallel commands never drop each other's changes. `NodeStore` uses a lock file (taken over after 10 seconds, in case a command crashed); the browser uses the Web Locks API. Reads don't lock.

Environment names are unique ignoring case, because each one is a file name.

### Errors

Domain errors are `EnvxError` with a `code`: `NOT_FOUND`, `EXISTS`, `INVALID`, `DRIFT`, `NO_PROJECT`, `PERMISSION`, `CONFIRM`. Each front end maps them to its own medium: exit codes, JSON-RPC results, MCP `isError`, UI toasts and dialogs.

## CLI

[`index.ts`](../packages/cli/src/index.ts) has a small built-in argument parser and one `switch` over commands. Each command resolves a project (`-p`, or the deepest imported root containing the current directory), calls one or two `Vault` methods, and prints either human output or `--json`. Exit codes: `0` success, `1` error, `2` `NO_PROJECT`.

## Local server

[`server.ts`](../packages/cli/src/server.ts) is a plain `node:http` server started by `envx ui` (API + web app, opens a browser) or `envx serve` (API, for hosted copies).

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | none | `{ app: "envx", version }`. Lets the web app detect a daemon. |
| `GET /api/window` | bearer token | Held open by every open app window. A server started by `envx app` stops 10 seconds after the last one ends. |
| `POST /api/quit` | bearer token | Stops a server started by `envx app`, e.g. to replace it after an update |
| `POST /api/rpc` | bearer token | `{ method, args }` → `{ result }` or `{ error: { code, message } }` |
| `GET /*` | none | Bundled web app, with SPA fallback |

`envx app` ([`app.ts`](../packages/cli/src/app.ts)) starts the server detached, writes an app menu entry that runs `envx app` again, and opens a Chromium window without browser controls (or a normal tab if there is no Chromium browser). It also registers `envx://`, which the web app's **Start envx** button uses when no server answers. The link's content is ignored, so a website can at most start envx.

The RPC surface **is** the `Vault` API: `method` must be in `VAULT_METHODS` (exported by core), and `args` are passed straight to that method. The web app's `RemoteBackend` builds a proxy from the same list, so the browser and the daemon can't drift apart. Domain errors return HTTP 200 with an `error` body; transport problems use HTTP status codes.

The one extra method is `browseFolders(path?)` ([`folders.ts`](../packages/cli/src/folders.ts)), the folder picker for the CLI vault. A browser's own folder picker returns a handle without the folder's real path, which the server needs, so the server lists folders instead. It returns a `FolderListing`: subfolders, which ones hold importable `.env` files or are already projects, breadcrumbs, and shortcuts (home, the folders existing projects live in, Windows drives). It returns names only, never file contents; it skips dot-folders and `node_modules`, and stops at 400 folders.

Security layers, checked in this order:

1. Bind to `127.0.0.1` only.
2. `Host` header must be `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>`, else `421`. This blocks DNS rebinding.
3. A browser `Origin`, if present, must be the server itself or one passed with `--origin` / `ENVX_ORIGINS`, else `403`. CORS headers, including `Access-Control-Allow-Private-Network`, are only sent to allowed origins.
4. `Authorization: Bearer <token>`, compared in constant time, else `401`. The token is 24 random bytes in `~/.envx/token` (`0600`).
5. Method allow-list (`VAULT_METHODS` plus `browseFolders`) and a 5 MB body limit.

## MCP server

[`mcp.ts`](../packages/cli/src/mcp.ts) implements MCP over stdio as newline-delimited JSON-RPC, without the SDK, to keep the CLI dependency-free. It handles `initialize` (negotiating the protocol version), `ping`, `tools/list` and `tools/call`, and ignores notifications.

Each tool is a thin wrapper over `Vault`. The project defaults to the one containing the server's working directory; clients such as Claude Code start it in the user's project. Otherwise the agent passes `project`. Values pass through `maskValue` unless `ENVX_MCP_REVEAL=1`. Tool failures are returned as `isError` results, not protocol errors, so the agent can read and react to them.

Secure environments use MCP elicitation, so the server sends requests as well as answering them. If the client declares the `elicitation` capability in `initialize`, switching to a secure env sends `elicitation/create` with a single boolean field; only an `accept` with that box ticked passes `confirm: true` to the vault. Otherwise the tool refuses. The tool deliberately has no `confirm` argument: the agent must never be able to confirm on the user's behalf.

## Web app

```mermaid
flowchart TD
  Start([Page load]) --> Hash{"Opened from a<br/>connect link?"}
  Hash -->|yes| RemoteMode["Mode = CLI vault<br/>(fragment cleared)"]
  Hash -->|no| Saved{"Saved mode in<br/>localStorage?"}
  Saved -->|yes| Use[Use it]
  Saved -->|no| Daemon{"Served by<br/>envx ui?"}
  Daemon -->|no, and folder<br/>access supported| BrowserMode["Mode = browser vault"]
  Daemon -->|"yes, or Firefox / Safari"| Picker["Vault chooser<br/>(asks for the token)"]
  RemoteMode --> Backend
  Use --> Backend
  BrowserMode --> Backend
  Picker --> Backend["createBackend(mode)"]
  Backend -->|browser| Local["new Vault(IdbStore, HandleFS)"]
  Backend -->|remote| Proxy["RemoteBackend → /api/rpc"]
```

- **No landing page.** The app always opens into a vault. The chooser (`VaultPicker`) only appears when no vault can be picked automatically, and from the vault's name in the sidebar.
- **One interface, two backends.** The UI only talks to `Backend = Pick<Vault, VaultMethod>`. In browser mode that's a real `Vault`; in CLI mode it's the RPC proxy. Components don't know which one they have. Importing is the one place they differ: the browser vault uses the browser's folder picker (`showDirectoryPicker`), the CLI vault uses `browseFolders`.
- **Design system.** [`styles.css`](../packages/web/src/styles.css) starts with its rules and tokens (color, type, size, motion); components use those and nothing else. Hue means environment: `toneOf(env)` picks a `.tone-*` class, read as `--tone`. `useGlide` moves the selection thumb and the live lamp to whichever child carries `data-on` / `data-live`. All motion is off under `prefers-reduced-motion`. The fonts (Atkinson Hyperlegible, made to keep `0`/`O` and `1`/`l`/`I` apart) are bundled, so nothing loads from elsewhere.
- **Theme.** Each color token holds both themes with `light-dark()`. The system decides unless `<html data-theme>` says otherwise; the theme picker sets that attribute and stores the choice, and an inline script in `index.html` applies it before first paint.
- **Browser vault.** IndexedDB database `envx`, store `kv`. Keys: `state`, `env/<projectId>/<env>`, and `handle:<uuid>` for directory handles. A project's `root` is its handle key. Re-picking the same folder reuses its handle (`isSameEntry`). Folder permission must be re-requested inside a user gesture after a restart, which surfaces as a `PERMISSION` error and an **Allow access** banner.
- **Connect links.** `envx ui` opens `/#token=…`; `envx serve --origin <url>` prints `<url>/#connect=<daemon>&token=…`. The app reads the fragment at load and on `hashchange`, then removes it from the address bar.
- **Freshness.** The project list reloads on window focus, so switches made from the CLI or an agent show up when you come back to the app.
- **PWA.** `manifest.webmanifest` plus `sw.js`. Navigations are network-first with a cached `index.html` fallback, so new deploys win; hashed assets are cache-first; `/api/*` is never cached. The build uses relative paths (`base: './'`), so the same bundle runs at a domain root, under a sub-path such as GitHub Pages, and from `envx ui`.

## Storage on disk

```
~/.envx/                         (or $ENVX_HOME)
├── state.json                   VaultState: projects and metadata
├── envs/<projectId>/<env>.env   raw text of each environment
└── token                        local server token
```

Directories are created `0700` and files `0600` on POSIX. Values are not encrypted, matching the `.env` files they come from. Project files are written in place rather than renamed, so dev-server file watchers see an ordinary change.

## Build and CI

```
core (tsc) ──► web (tsc --noEmit, vite build) ──► cli (tsc --noEmit, rolldown, copy web/dist → cli/web)
```

`npm run build` runs the three in that order. The CLI is bundled into one file with core inside, since core isn't published; the npm package has no dependencies. The web app imports core's TypeScript source through a Vite alias, so it has no separate build step for core.

| Workflow | Does |
| --- | --- |
| [`ci.yml`](../.github/workflows/ci.yml) | Build and test on Ubuntu, Windows and macOS |
| [`pages.yml`](../.github/workflows/pages.yml) | Build core + web and deploy `packages/web/dist` to GitHub Pages |

Tests: `packages/core/test` (parser and vault, against the memory adapters) and `packages/cli/test` (the real CLI binary, MCP over stdio, and the HTTP server, in a temporary `ENVX_HOME`).

## Design decisions

| Decision | Why | Trade-off |
| --- | --- | --- |
| Store environments as raw text | Comments and formatting are part of a `.env`; users expect them back | Key-level edits need a line-aware parser |
| One `Vault`, swappable adapters | Behavior is identical across CLI, GUI and agents; tested once | Every front end must go through async, serializable methods |
| Header line + hash for drift | Detects any outside edit without watching files or running a background process | Any byte change counts as drift, even an editor that only rewrites line endings |
| Default drift policy `save` | Never lose a user's edits | Edits land in the env that was active, which may surprise someone who meant to discard them |
| RPC that mirrors `Vault` | No REST layer to keep in sync; one allow-list | The API is internal and versioned with the app, not a public contract |
| Hand-written MCP and argument parsing | Zero runtime dependencies for a tool that handles secrets | Less convenience than a framework, so protocol changes must be tracked by hand |
| No encryption at rest | Same exposure as the `.env` files themselves; nothing to unlock before switching | A stolen disk exposes the vault, as it would the projects |

## Adding a vault operation

1. Add the method to `Vault` in `packages/core/src/vault.ts`, reloading state at the start and calling `commit` at the end.
2. Add its name to `VAULT_METHODS` in `packages/core/src/index.ts`. This exposes it to the web app and the local server.
3. Add tests in `packages/core/test`.
4. Wire it into the front ends that need it: a CLI command, an MCP tool (mask values by default), or the UI.
