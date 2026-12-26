# Machine Sync

Transfer committed Git changes between machines in a Pi Roam session. No shared filesystem, direct network connection, or Git hosting service is needed.

## Install

```sh
pi-roam plugin install git:github.com/narkaTee/pi-roam-machine-sync
```

Machine Sync appears under **Agent tools**, where its tools can be switched on or off per place.

## Usage

1. Give the session **Work** access to both machines. Each needs Git 2.36 or newer and a writable temporary directory.
2. On the remote machine, create an empty destination folder or use the root of an existing checkout of the same repository.
3. Ask the agent to push the committed local project to the remote folder. Work and commit on the remote machine, then ask the agent to pull its changes back.
4. If a pull reports conflicts, switch to the local checkout and resolve them before another transfer. Run `git add` and `git merge --continue`, or `git merge --abort`.

For example: “Use Machine Sync to push my local checkout to the empty build folder on my ARM VM.”

### Agent tools

Each operation takes local and remote machine thing IDs and absolute checkout paths:

```js
const endpoints = {
  local: { machine: "<local machine thing ID>", folder: "/home/me/src/project" },
  remote: { machine: "<remote machine thing ID>", folder: "/home/piworker/project" },
};
const state = await tools.narkatee__pi_roam_machine_sync__sync__status(endpoints);
const sent = await tools.narkatee__pi_roam_machine_sync__sync__push(endpoints);
// Once changes are committed on remote:
const received = await tools.narkatee__pi_roam_machine_sync__sync__pull(endpoints);
```

- **`status`** inspects both checkouts without changing them.
- **`push`** seeds an empty remote folder on the `machine-sync` branch or fast-forwards an existing checkout. It refuses divergent history.
- **`pull`** merges remote commits into the local branch and reports whether it was updated, unchanged, or has conflicts.

If Git is not on an endpoint's `PATH`, set that endpoint's `gitPath` to the absolute path of its Git executable.

### Transfer limits

- Both checkouts must be clean. Commit working changes before transferring, and do not run simultaneous Git operations in the same checkout.
- Only the source HEAD's committed history is transferred. This includes older committed files. Untracked and ignored files, other refs, repository configuration, and credentials are not transferred.
- Bundles are limited to 256 MiB. Submodule repositories and Git LFS payloads are not transferred separately.
- A pull may need a Git author identity on the destination. Transfers do not create hosting remotes, force-push, or resolve conflicts automatically.
- Use trusted repositories. Git configuration, hooks, and filters may run on the machine that owns the checkout.

## Development

```sh
npm ci
npm run format
npm run check
npm test
```

Tests run real Git in temporary directories and require Git on the test machine.

## License

[MIT](LICENSE)
