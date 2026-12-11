# MyCodeSpace

A VS Code extension that gives a developer one place to find, clone and understand every project in a team's environment.

The name is provisional. The project is in early development and is not on the marketplace yet. See the [v1 specification](docs/specs/v1.md) for where it is going.

## What works today

- Add an **environment** from a git repository, or a local folder, that holds a manifest.
- See its projects in a panel, with what is cloned and what is open.
- Clone projects one at a time, clone all the required ones, or link clones you already have.
- Choose which projects are open in the workspace.

The extension never deletes a clone, and it never stores passwords or tokens. Git uses the credentials already set up on your machine.

## Describe your environment

Create a git repository with a `mycodespace.yaml` file at its root:

```yaml
version: 1
name: Example Shop
projects:
  - id: orders-api
    name: Orders API
    repo: https://example.com/shop/orders-api.git
    required: true
    tags: [backend]
  - id: web
    name: Web Store
    repo: git@example.com:shop/web.git
    branch: develop
```

Then run **MyCodeSpace: Add Environment** and give it that repository's URL.

This repository is also the place for the environment's agent instructions and skills. It is always the first folder of the workspace.

## Develop

You need Node.js 24 or later, git and VS Code.

| Command | What it does |
| --- | --- |
| `npm install` | Installs the dependencies |
| `npm run check` | Checks the types |
| `npm test` | Runs the unit tests |
| `npm run test:integration` | Runs the extension in a real VS Code, downloading one unless `VSCODE_PATH` points to it |
| `npm run package` | Builds the `.vsix` file |

To try the extension, open this folder in VS Code and press F5.

Code in `src/core` does not depend on VS Code. Keep it that way, so it stays quick to test. Every message needs a Portuguese translation, and a unit test checks for it.

This is a generic tool: never add names, URLs or rules of a real company, not even in tests.

## Licence

[MIT](LICENSE)
