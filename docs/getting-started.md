# Getting started

## 1. Install

You need Node.js 20 or later.

```sh
npm install -g @env-x/cli
envx --version
```

**Prefer to let your AI agent do it?** Paste this, and skip the rest of this page:

> Install @env-x/cli from npm, run `envx guide`, and follow it to set up envx for my projects.

To **update**, run the install command again. To **uninstall**, run `npm uninstall -g @env-x/cli`. Your vault stays in `~/.envx` until you delete it.

To run envx from source instead, see [CONTRIBUTING.md](../CONTRIBUTING.md).

Prefer not to install anything? The [web app](web-app.md) can manage `.env` files on its own in Chrome or Edge.

## 2. Import a project

Run `envx import` inside a project that has `.env` files:

```sh
cd ~/code/my-app
envx import
```

```
✔ Imported my-app
  + default from .env
  + staging from .env.staging
  + production from .env.production
  active: default → .env
```

Each `.env*` file becomes an environment. Templates such as `.env.example` and backups such as `.env.old` are skipped.

For a monorepo, or a folder that holds all your repos, import everything at once:

```sh
envx import --recursive
```

### One `.env` full of commented-out alternatives?

envx sees them and offers to split the file into environments:

```
my-app: "default" holds other environments in its comments.
  local       5 keys, today's values
  staging     5 keys, own values for DATABASE_URL, REDIS_URL
  production  5 keys, own values for DATABASE_URL, REDIS_URL, STRIPE_KEY
  Unsure which environment these belong to (left out unless you say):
    line 17   LOG_LEVEL=••••••
  Commented-out variables nothing uses (left out):
    line 18   OLD_QUEUE_URL=amqp://old
```

It asks about the lines it can't place. The values your app sees don't change, and the old text is kept as `default-original` until you delete it. Said no at first? Run `envx split` any time. [How it decides](how-it-works.md#splitting-a-commented-env).

## 3. Switch

```sh
envx use staging
```

envx rewrites the project's `.env` with the `staging` values. Restart your dev server if it doesn't reload `.env` on its own.

```sh
envx status             # which env is active
envx envs               # all environments of this project
envx ls                 # all projects
envx use production --all   # switch every project that has "production"
```

At the root of a monorepo, `envx use staging` switches every project inside it.

To run just one command in another environment, without touching `.env`:

```sh
envx run staging -- npm run dev
```

## 4. Open the GUI

```sh
envx app
```

This adds envx to your app menu and opens it in its own window. Click the round button next to an environment to switch to it. (`envx ui` opens it in a browser tab instead.) See [Web app](web-app.md).

## 5. Let your AI agent switch for you

```sh
claude mcp add --scope user envx -- envx mcp   # Claude Code
codex mcp add envx -- envx mcp                 # Codex
```

Then ask: *"switch my-app to staging"*. See [AI agents](ai-agents.md) for other tools.

## Good to know

- **Hand edits are safe.** If you edit `.env` directly, envx saves your edits into the active environment on the next switch. See [How it works](how-it-works.md#hand-edits).
- **Keep `.env` out of git.** envx warns you when git tracks or doesn't ignore it, but never changes your `.gitignore`.
- **New laptop?** `envx export vault.envx` writes an encrypted copy of your vault; `envx restore vault.envx --into ~/code` adds it on the other machine.
- **Different file name?** Use `envx import --target .env.local` for projects that read `.env.local`.
