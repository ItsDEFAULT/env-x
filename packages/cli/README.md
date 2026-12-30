# envx

Switch between `.env` environments with one command, from a GUI, or by asking your AI agent. Everything stays on your machine.

**Ask your agent.** Paste this into Claude Code, Codex or Cursor:

> Install @env-x/cli from npm, run `envx guide`, and follow it to set up envx for my projects.

**Or do it yourself:**

```sh
npm install -g @env-x/cli

cd my-app
envx import                        # .env, .env.staging… become environments; offers to split a commented .env
envx use staging                   # switch .env to staging
envx run staging -- npm run dev    # or run one command in staging, without touching .env
envx app                           # install the desktop app and open it
```

Requires Node.js 20 or later.

[Getting started](https://github.com/ItsDEFAULT/env-x/blob/main/docs/getting-started.md) · [Commands](https://github.com/ItsDEFAULT/env-x/blob/main/docs/cli.md) · [AI agents](https://github.com/ItsDEFAULT/env-x/blob/main/docs/ai-agents.md) · [How it works](https://github.com/ItsDEFAULT/env-x/blob/main/docs/how-it-works.md)
