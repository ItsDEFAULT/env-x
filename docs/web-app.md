# Web app

The web app does everything the CLI does, with a click: import projects, switch environments, and edit, compare and reveal variables.

## Open it like any other app

```sh
envx app
```

Run this once (or let your AI agent do it). It adds envx to your Start menu, `~/Applications` or Linux app menu, and opens it in its own window, connected to the same vault as the CLI and your AI agents.

From then on, open envx from there, also after a restart. Opening it starts a small local server; closing the last window stops it. Nothing runs in between, and nothing starts at login.

To keep it on your taskbar or Dock, pin the **app menu entry**. If you pin the open window instead, it may only remember the address: envx then shows a **Start envx** button when it isn't running.

`envx app --remove` takes it out again.

## Or in a browser tab

```sh
envx ui
```

It opens at `http://127.0.0.1:4280` and runs until you press Ctrl+C.

## Install the hosted copy

The web app is a Progressive Web App. In Chrome or Edge, click the install icon in the address bar, or the **Install** button in the app. It then opens in its own window and works offline.

## Two ways to store your vault

The web app opens straight into a vault. `envx ui` uses your CLI vault; otherwise Chrome and Edge start with a browser vault. Click the vault's name at the bottom of the sidebar to change it at any time.

| | **Browser vault** | **CLI vault** |
| --- | --- | --- |
| Vault stored in | This browser | `~/.envx` on your machine |
| Needs the CLI | No | Yes, running `envx serve` |
| Shared with terminal and AI agents | No | Yes |
| Browsers | Chrome, Edge, Brave, Arc | Any modern browser |

**Browser vault:** click **Import a project** (or **+**) and pick a project folder. The browser asks for permission to edit that folder. After a restart it may ask again; click **Allow access**.

**CLI vault:** see the next section. In Firefox and Safari, which can't open local folders, this is the only option, so the app asks you to connect when it opens. To import, click **Import a project** and pick the folder in envx's folder browser: browsers never reveal a folder's real path, so envx on your machine lists your folders instead. Folders with `.env` files are marked.

## Connect a hosted copy

To use the hosted web app (or the installed app) with your CLI vault:

```sh
envx serve --origin https://itsdefault.github.io/env-x
```

It prints a link. Open it, or click the vault's name in the sidebar and paste the printed token under **envx CLI**. The connection is remembered in that browser.

The first time, Chrome and Edge ask whether the site may **access other apps and services on this device**. Choose **Allow**: that's how the page reaches envx on your machine.

`--origin` tells the local server which web app may connect. Without it, only `envx ui` can.

## Using it

- **Look at or edit** an environment: click its name. That doesn't switch to it. A dot marks the one in use; edits to that one are written to `.env` immediately.
- **Switch:** open an environment and press **Switch to …**. `.env` is rewritten.
- **Colors** mean the same everywhere: green for local, amber for staging, red for production, teal for test and preview. The project list shows at a glance if something still points at production.
- **Variables:** values are masked; point at a row and click the eye to show one, or the eye above the table to show all.
- **Raw:** edit the file as text. Comments and order are kept. Save with Ctrl/⌘ + S.
- **Compare:** see which keys differ between two environments.
- **Settings:** rename the project, change its target file (e.g. `.env.local`), or remove it.
- **Split:** if your `.env` keeps other environments as commented-out lines, a banner offers to turn them into environments. You approve or reject envx's suggestions, one by one or all at once, and place unclear lines first.
- **Secure environments:** click the lock in an environment's toolbar to mark it secure, for example `production`. Switching to it or changing it then asks for confirmation, in the app, the terminal and AI agents alike. Secure environments show a lock on their card and tab. Removing the mark asks first.
- **Theme:** at the bottom of the sidebar, follow your system or pick light or dark. Your choice is remembered.

If `.env` was edited outside envx, a notice offers **Save edits now** (keep them in the active environment) or **Discard edits**.

## Host your own copy

The app is a static site. To publish it on GitHub Pages:

1. Push the repo to GitHub.
2. In the repo, go to **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Push to `main`. The [Deploy web app](../.github/workflows/pages.yml) workflow publishes it at `https://<user>.github.io/<repo>/`.

Any static host works too: build with `npm run build` and serve `packages/web/dist`. Then pass that URL to `envx serve --origin`.
