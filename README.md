<p align="center"><img src="packages/web/public/icon.svg" width="72" alt=""></p>

<h1 align="center">envx</h1>

<p align="center"><strong>Every <code>.env</code>, one click away.</strong></p>

<p align="center">
  <a href="https://github.com/ItsDEFAULT/env-x/actions/workflows/ci.yml"><img src="https://github.com/ItsDEFAULT/env-x/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

<p align="center"><a href="https://itsdefault.github.io/env-x/"><strong>Try it in your browser</strong></a> · no install, works in Chrome and Edge</p>

Stop commenting and uncommenting variables to change environments. envx imports the `.env` files from all your projects, turns the commented-out alternatives inside them into real environments, and switches with one click, one command, or by asking your AI agent. Everything stays on your machine.

![envx web app](docs/assets/screenshot.png)

## Quick start

**Ask your agent.** Paste this into Claude Code, Codex or Cursor:

> Install @env-x/cli from npm, run `envx guide`, and follow it to set up envx for my projects.

**Or do it yourself:**

```sh
npm install -g @env-x/cli

cd ~/code/my-app
envx import                        # .env, .env.staging… → environments; offers to split a commented .env
envx use staging                   # switch .env to staging
envx run staging -- npm run dev    # or run one command in staging, without touching .env
envx app                           # install the desktop app and open it
```

Requires Node.js 20 or later.

## Docs

- [Getting started](docs/getting-started.md): install, import, switch
- [CLI reference](docs/cli.md): every command and flag
- [Web app](docs/web-app.md): the GUI, installing it as an app, hosting it
- [AI agents](docs/ai-agents.md): let Claude Code, Cursor and others switch environments
- [How it works](docs/how-it-works.md): switching, hand edits, storage, security
- [Troubleshooting](docs/troubleshooting.md)
- [Architecture](docs/architecture.md): how the system is built, for contributors

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
