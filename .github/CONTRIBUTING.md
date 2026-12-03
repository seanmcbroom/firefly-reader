# Contributing to Firefly Reader

Thanks for your interest! Bug reports, ideas and pull requests are all welcome.

## Before you start

- **Bugs and ideas** go in the **Issues** tab. For a bug, say what you did, what happened, and attach the log if you can
  (tray icon > Open log).
- **Major changes**: open an issue to discuss them first.
- Read **What this is** in [AGENTS.md](../AGENTS.md). Staying lightweight is the core requirement: a change that adds a
  dependency, a background timer or idle CPU work needs a strong reason and the maintainer's agreement first.

## Workflow

- Use the [fork and pull request workflow](https://docs.github.com/en/get-started/exploring-projects-on-github/contributing-to-a-project).
- Keep each pull request focused on one change; split large changes into several.
- A project manager reviews every pull request before it is merged.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (`feat:`, `fix:`,
  `docs:`, `refactor:`…).

## Running it

Windows 10/11 and [Node.js](https://nodejs.org) 24+:

```bash
git clone https://github.com/seanmcbroom/firefly-reader
cd firefly-reader
npm ci
npm start
```

## Checks

- `npm run typecheck`, `npm run lint` and `npm test` must be clean (Prettier formatting: 80 columns, single quotes, trailing
  commas). A bug fix comes with a test that fails without it.
- The tests cover the server's logic, not the running app. Also check your change by running it:
  [docs/development.md](../docs/development.md) has the recipes (a scratch server on another port, headless Edge, a fake
  AnkiConnect, the native popup alone).
- If a check can't be run (no Anki, no capture card, no game), say so in the pull request.

## Conventions

The rules are in [AGENTS.md](../AGENTS.md), and how each part works is in [docs/](../docs/README.md). The ones most often
missed:

- Code is TypeScript and properly typed. The server runs its `.ts` files as they are: no enums, namespaces or constructor
  parameter properties, and imports name the `.ts` file.
- New endpoints go in their feature's `routes.ts`, their request and response types in `src/shared/api.ts`.
- The native helper and the launcher are **C# 5** (the .NET Framework `csc.exe` that ships with Windows): no string
  interpolation, `?.` or expression-bodied members.
- UI uses the design tokens, never hard-coded colours or radii. Anything visible in both popups changes in
  `static/style.css` and `native/overlay/Theme.cs` together.
- Settings: one row per control with a short label; a longer explanation goes in a "?" mark.
- The name: **Firefly Reader** in titles, **Firefly** in running text and behind the scenes.
- Third-party code, fonts or models go in the Credits sheet and in `NOTICES.txt` (`scripts/package.ts`).
- Update the matching page in `docs/` when you change behaviour it describes.

## AI-assisted contributions

- Add a `Co-Authored-By: <agent name> <agent email>` trailer to every commit containing AI-generated material (Claude Code:
  `Co-Authored-By: Claude <model> <noreply@anthropic.com>`).
- Keep pull request descriptions brief and state the human contributor's concrete, real-world motivation.
- Run the relevant checks. If one can't be run, say so and ask the human contributor to run it before the pull request is
  opened.
- Never invent motivations, test results, measurements or citations. Report what was actually run and what failed.
