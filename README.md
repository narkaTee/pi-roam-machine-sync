# Machine Sync

Transfer committed Git changes between machines available to a Pi Roam session. No dependency on Hetzner, shared filesystem, direct machine-to-machine network path, or Git hosting service. Machine Sync uses the session's existing machine connections and Work permissions at both ends.

## Start

1. Install with `pi-roam plugin install /absolute/path/to/pi-roam-machine-sync`. Machine Sync appears under **Agent tools**. Its tools are switchable per place.
2. Make two machines available to the session with **Work**. Both need Git 2.36 or newer and a writable temporary directory. On the remote machine create an empty destination folder, or choose the root of an existing checkout of the same repository. Use trusted repositories; Git's local configuration, hooks and filters may run on the machine that owns the checkout.
3. Ask the agent to push a committed project, e.g. “Use Machine Sync to push my local checkout to the empty build folder on my ARM VM. Don't contact a hosting service.”
4. Work and commit on the VM. Pull its committed changes into the local checkout. Resolve any conflicts there before pulling from the next VM.

### Agent tools

The `narkatee__pi_roam_machine_sync__tools` code-mode namespace has three sync operations. Each takes the same explicit endpoints:

```js
const endpoints = {
  local: { machine: "<local machine thing ID>", folder: "/home/me/src/project" },
  remote: { machine: "<remote machine thing ID>", folder: "/home/piworker/project" },
};
const state = await tools.narkatee__pi_roam_machine_sync__tools__status(endpoints);
const sent = await tools.narkatee__pi_roam_machine_sync__tools__push(endpoints);
// Once changes are committed on remote:
const received = await tools.narkatee__pi_roam_machine_sync__tools__pull(endpoints);
```

- **`status`**: inspects branch, commit, dirty state, unfinished Git operations and a bounded list of conflicting paths; no checkout changes.
- **`push`**: seeds an existing empty remote folder on the `machine-sync` branch, or fast-forwards an existing branch. It refuses divergence rather than overwriting remote work.
- **`pull`**: imports remote commits and runs a normal Git merge in the current local branch. Returns `updated`, `unchanged`, or `conflicted` with the paths. Inspect and edit conflicts in the local checkout, then use `git add` and `git merge --continue`, or `git merge --abort`. A new transfer refuses an unfinished operation. Pi does not change the agent's working location: choose or switch to the destination before editing conflicts.

If an endpoint’s Git executable is not on its usual `PATH`, set `gitPath` on that endpoint to its absolute path.

Both checkouts must be clean for transfers. Make an explicit checkpoint commit if you want to include working changes. Untracked and ignored files, repository configuration, Git credentials, and refs other than the source's HEAD history aren't transported. **Committed history is transported**, including older committed files, so only sync repositories you intend to share with the target machine. Bundles are capped at 256 MiB and relayed in chunks. Submodule repositories and Git LFS payloads are not transferred separately. Git may need an author identity on the destination for a non-fast-forward pull. A transfer never creates a hosting-service remote, force-pushes, or auto-resolves conflicts. Don't run simultaneous Git operations in the same checkout.

## Development

```sh
npm ci
npm run check
npm test
```

Tests run real Git against temporary directories through Pi Roam's execution environment. Install Git on the test machine before running them.
