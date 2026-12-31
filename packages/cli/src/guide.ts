/** Printed by `envx guide`: everything a coding agent needs to set envx up for its user. */
export const GUIDE = `# Setting up envx for your user (instructions for AI coding agents)

envx stores each environment of a project (local, staging, production…) in a vault in the user's
home folder and writes the active one into the project's .env. Work through these steps in order.

Rules
- Never open, print or paste .env files, and never pass --reveal. envx shows you names and masked
  values, which is all you need.
- Never put a secret in a command. If a value is missing, ask the user to run \`envx set KEY\` in
  their own terminal; it prompts for the value without showing it.
- Exit code 3 means the user must agree first. Ask them, and only add --yes once they have.

1. Import. In the project (or the folder that holds all projects):
     envx import --recursive --json
   One .env file set per folder becomes one project; monorepo packages are separate projects.

2. Split. Many .env files keep other environments as commented-out lines. Each import result has a
   "split" field when envx found some (or run \`envx split -p <project> --json\`). It lists:
     envs       the environments it would create; "missing" are keys without a value there
     assigned   which line goes to which environment
     unsure     lines envx can't place, by line number; "conflict" says when a line's label and
                value disagree, "in_effect" that the app uses this line today,
                "suggested" where it probably belongs. Suggestions are guesses (common for API
                keys): show them to the user and pass them with --assign only once they agree
     leftovers  commented-out variables nothing uses
   Show the user this list. Ask where the unsure lines belong. Then apply it:
     envx split -p <project> --assign 12=production --assign 14-18=staging --yes --json
   Use \`--assign 12=drop\` to leave a line out. The values in effect do not change, and the old text
   stays available as the environment "<name>-original".

3. Read "warnings". They say when .env is tracked by git, or when another file (.env.local,
   .env.development) overrides .env in Vite or Next.js. Tell the user and offer to fix it.
   \`envx import --clean\` deletes imported .env.* files once their content is in the vault; ask first.

4. Offer to protect production: envx secure production

5. Connect yourself, so you can switch environments with tools instead of commands:
     claude mcp add --scope user envx -- envx mcp      (Claude Code)
     codex mcp add envx -- envx mcp                    (Codex)

6. Give the user something to look at:
     envx app
   This puts envx in their Start menu, Applications folder or app menu and opens its window, where
   they can see and switch environments without you. Tell them it's there and opens like any other
   app. (Over SSH or in a
   container there is no screen; skip this.)

7. Offer to add this to the project's CLAUDE.md or AGENTS.md:
     Environments are managed by envx. Don't read or edit .env. Check with \`envx status\`, switch
     with \`envx use <env>\`, or run one command in an environment: \`envx run <env> -- <command>\`.

Day to day
  envx status                          active environment, warnings
  envx use staging                     switch (at a monorepo root: every project in it)
  envx app                             open the envx window for the user
  envx run staging -- npm run dev      run one command in an environment without touching .env
  envx diff staging                    keys that differ from the active environment
Every command takes --json, and -p <project> outside the project folder.
`;
