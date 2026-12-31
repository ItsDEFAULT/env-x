# How it works

## Projects and environments

A **project** is a folder envx knows about. It has named **environments** (`default`, `staging`, `production`…) stored in the envx vault, and one **target file**, usually `.env`, that holds the active environment.

Your app keeps reading `.env` as it always has. envx only changes what's in it.

## Import

`envx import` turns each `.env*` file in the folder into an environment:

| File | Environment |
| --- | --- |
| `.env` | `default` |
| `.env.staging` | `staging` |
| `.env.production.local` | `production.local` |
| `.env.example`, `.sample`, `.template`, `.dist`, `.defaults`, `.schema`, `.vault`, `.keys`, `.me` | skipped |
| `.env.bak`, `.backup`, `.old`, `.orig`, `.save`, `.swp`, `.tmp` | skipped |

If `.env` has the same content as another file (say `.env.development`), envx marks `development` active rather than creating a duplicate `default`.

Your original files are not moved or deleted, unless you pass `--clean`.

## Splitting a commented `.env`

Many `.env` files hold every environment at once, all but one commented out. `envx split` (offered by `envx import`) turns that into real environments. For each commented-out variable it looks, in this order, at:

1. a label on the line: `# DB=… # staging`
2. the heading above it: `# ---- staging ----`
3. the value: `localhost` means local, `db.staging.example.com` means staging, `sk_live_…` means production

No comments in your file? Then the value decides on its own. envx reads the full value on your machine; only what it shows you or an AI agent is masked. A URL without an environment in it, like `api.example.com`, is not assumed to be production: envx asks.

Then:

- A variable with a single value goes into every environment.
- If the label and the value name different environments, such as `localhost` under `# production`, envx trusts neither and asks. (`NODE_ENV=production` is fine anywhere.)
- A line it can't place is listed as **unsure**. You say where it goes.
- An API key or password has no environment in it, so envx looks around it: is it right next to `staging` lines, or do its alternatives come in the same order as those of a URL? Then it *suggests* an environment. Suggestions are only used once you agree.
- Commented-out variables nothing else uses are listed as **leftovers** and left out.
- If an environment has no value for a variable, it is left out there and reported, rather than filled with, say, your local database or test key.
- Today's values never change. If they mix several environments, they're kept exactly as they are in an environment of their own.
- The old text is kept as `<name>-original`.

## Switching

`envx use staging` writes the `staging` environment into `.env` with a one-line header:

```
# envx: staging (managed by envx: switch with "envx use <env>"; edits made here are kept when you switch)
DATABASE_URL=postgres://staging-db/acme
```

**Frameworks with several `.env` files.** Vite, Next.js and similar load `.env.local` and `.env.development` over `.env`, so values there win whatever you switch to. envx warns you when that happens.

**Running one command.** `envx run staging -- npm run dev` passes the variables to the command directly. They win over every `.env` file, nothing is written to disk, and two terminals can use two environments at once. References such as `${HOST}` to variables of the same environment are filled in.

Environments are stored as raw text, so comments, blank lines and ordering come through exactly as you wrote them.

## Hand edits

envx remembers what it last wrote to `.env`. If the file changes after that (you edited it, or a tool did), envx treats it as a **hand edit**:

| When | What happens |
| --- | --- |
| You switch (default) | Your edits are saved into the environment that was active, then the new one is written. Nothing is lost. |
| `envx use <env> --discard` | Your edits are thrown away. |
| `envx use <env> --strict` | The switch fails. |
| `envx pull` | Your edits are saved into the active environment now. |
| You edit the active environment through envx | envx refuses to overwrite your edits until you `pull` (or pass `--force`). |

`envx status` and the web app show when `.env` has hand edits.

## Secure environments

Mark an environment as secure (`envx secure production`, or the lock in the web app) and every way of switching to it or changing it asks for confirmation first:

| Where | How it asks |
| --- | --- |
| Web app | A confirmation dialog |
| Terminal | A `y/N` prompt; scripts and `--json` need `--yes`, and get exit code `3` without it |
| AI agents (MCP) | Your agent app asks you; the agent can't confirm by itself |

The check lives in the vault itself, below all of these, so no interface can skip it. Switching away from a secure environment, or re-applying the one that's already active, asks nothing. Removing the mark asks too. In the terminal, so do `envx run` and `--reveal`.

Hand edits made to `.env` while a secure environment is active never end up in it on their own: a switch saves them as `<name>-edits`.

## Storage

The CLI vault lives in `~/.envx` (or `$ENVX_HOME`):

```
~/.envx/
  state.json                 projects, active env, target file
  envs/<project-id>/<env>.env    one file per environment
  token                      secret for the web app connection
```

The browser vault lives in the browser's IndexedDB and never leaves that browser.

A lock file (`~/.envx/lock`) makes simultaneous commands wait for each other.

`envx export` writes the vault to one file, encrypted with your passphrase (scrypt, AES-256-GCM), for another machine.

## Security

- **Values are stored unencrypted**, the same way your `.env` files already are. On macOS and Linux the vault files are readable only by you (`0600`).
- **Nothing is sent anywhere.** There is no envx cloud; the hosted web app only talks to your own machine.
- **The local server** (`envx ui` / `envx serve`):
  - listens on `127.0.0.1` only;
  - requires the token from `~/.envx/token`;
  - rejects requests for unexpected hostnames, which blocks DNS-rebinding attacks;
  - accepts browser requests only from its own page and the URLs you pass with `--origin`;
  - lists folder names (and `.env` file names) for the web app's folder picker, never file contents.
- **AI agents** see variable names but masked values, unless you set `ENVX_MCP_REVEAL=1`.
