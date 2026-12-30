# AI agents

Your agent can set envx up, split messy `.env` files and switch environments, without reading your secrets.

## Let the agent set everything up

> Install @env-x/cli from npm, run `envx guide`, and follow it to set up envx for my projects.

`envx guide` prints step-by-step instructions written for agents: import, preview the split, ask you about unclear lines, apply, point out leaks, connect the MCP server, and open the [envx app](web-app.md) so you can see and switch environments yourself.

## Connect the MCP server

envx ships an [MCP](https://modelcontextprotocol.io) server, so agents get tools instead of shell commands.

**Claude Code**

```sh
claude mcp add --scope user envx -- envx mcp
```

**Codex**

```sh
codex mcp add envx -- envx mcp
```

**Cursor, Claude Desktop, Windsurf and other MCP clients.** Add this to the client's MCP config:

```json
{
  "mcpServers": {
    "envx": { "command": "envx", "args": ["mcp"] }
  }
}
```

The agent uses the CLI vault (`~/.envx`). Projects imported only in the web app's browser vault aren't visible to it.

## Tools

| Tool | What it does |
| --- | --- |
| `envx_import` | Import a folder, or everything below it |
| `envx_split` | Preview, then apply, splitting a commented `.env` into environments |
| `envx_create_environment` | Create an environment, copied from another |
| `envx_set_variables` | Set or remove variables that aren't secret |
| `envx_open_app` | Open the envx window on your screen, and add it to your app menu the first time |
| `envx_list_projects` | All projects, their environments and the active one |
| `envx_status` | Active environment and whether `.env` has hand edits |
| `envx_switch_environment` | Switch a project to an environment |
| `envx_show_environment` | Variables of an environment (masked) |
| `envx_diff_environments` | Keys added, removed or changed between two environments |

Each tool takes an optional `project` (name, id or path). Without it, the tool uses the project that contains the agent's working directory.

## Try it

> Import all my projects in ~/code into envx and clean up the messy .env files.

> Switch this project to staging and restart the dev server.

> Which variables are different between staging and production?

> Is any project still pointing at production?

## Secure environments

Environments marked secure (`envx secure production`, or the lock in the web app) can't be switched to or changed by an agent on its own:

- envx asks **you**, through your agent app, using MCP [elicitation](https://modelcontextprotocol.io/specification/draft/client/elicitation). You'll see "Allow your AI agent to switch … to production?" and decide.
- The agent can't answer for you: there is no "confirm" argument it could pass.
- If your agent app can't ask you this way, the switch is refused, and the agent is told to ask you to switch it yourself.
- `envx_list_projects` and `envx_status` list each project's `secure_environments`, so agents know in advance.

Agents that use the CLI instead get exit code `3` and a message to pass `--yes`. Your agent app shows you that command before running it, so the approval is yours there too.

## Secrets

Agents see variable **names**, but values are masked (`sk_••••••`). URLs show their host (`postgres://••••••@db.staging.example.com/••••••`), which is how an agent tells staging from production; credentials, paths and queries stay hidden.

When a secret has to be entered, the agent asks you to run `envx set KEY` in your own terminal. It prompts for the value, so the secret never enters the conversation.

Masking covers what envx prints. An agent that can read your files can still open `.env` itself, so also deny that in the agent's own permissions if it matters to you.

To let agents read real values:

```json
{ "command": "envx", "args": ["mcp"], "env": { "ENVX_MCP_REVEAL": "1" } }
```

## Agents without MCP

Any agent that can run shell commands can use the CLI with `--json`:

```sh
envx status --json
envx use staging --json
envx diff production --json
```

Errors are JSON too (`{"error": {"code": "...", "message": "..."}}`), with a non-zero exit code.
