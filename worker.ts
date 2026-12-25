import { agentTool, contribute, type Context, defineFacet } from "@earendil-works/pi-roam/v1";
import { answered, defineTool, SessionHarness, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Endpoint, Endpoints, Report, SWITCHES, SyncResult, SyncTools } from "./contract.ts";
import { machineSync } from "./plugin.ts";
import { status, sync } from "./sync.ts";

function absolute(folder: string) {
  return /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(folder) && !/[\0\r\n]/.test(folder);
}

export default defineFacet((host, self) => {
  switchesTools(self, SyncTools, {
    description: "Transfer committed Git changes between Pi Roam machines.",
    instructions: "Use machine thing IDs and absolute checkout paths. Set an endpoint’s optional gitPath to an absolute Git executable path when git is not on PATH. Push seeds an existing empty folder or fast-forwards a checkout. Pull merges into local and can report conflicts there. No hosting service is contacted. Resolve or abort an unfinished merge before the next transfer.",
    names: SWITCHES,
    seed: "Machine Sync",
  });
  contribute(host, machineSync.id("agent"), (part) => {
    const harness = part.registry(SessionHarness);
    let transferring = false;
    async function open(endpoint: Endpoint, ctx: Context) {
      if (!absolute(endpoint.folder)) throw new Error("Enter an absolute checkout folder path on each machine.");
      if (endpoint.gitPath !== undefined && !absolute(endpoint.gitPath)) throw new Error("gitPath must be an absolute executable path on its machine.");
      const env = await harness.value?.env(endpoint, ctx);
      if (!env) throw new Error(`No execution environment for ${endpoint.machine}. Check its Work permission, connection, and folder.`);
      return env;
    }
    async function endpoints(args: { local: Endpoint; remote: Endpoint }, ctx: Context) {
      if (args.local.machine === args.remote.machine) throw new Error("Select two different machines.");
      return Promise.all([open(args.local, ctx), open(args.remote, ctx)]);
    }
    const transfer = (mode: "push" | "pull") => defineTool({
      name: agentTool(SyncTools.name, mode),
      description: mode === "push"
        ? "Send committed history from local to remote by Git bundle. Needs clean checkouts; seeds an existing empty remote folder or fast-forwards its current branch. Never force-pushes."
        : "Merge commits from remote into the local checkout by Git bundle. Needs clean checkouts; may return conflicted with paths. Resolve in local with Git before the next pull.",
      parameters: Endpoints,
      structuredOutputSchema: SyncResult,
      execute: async (args, _api, ctx) => {
        if (transferring) throw new Error("A machine sync transfer is already running in this session. Wait for it first.");
        transferring = true;
        try {
          const [local, remote] = await endpoints(args, ctx);
          const paths = (source: Endpoint, destination: Endpoint) => ({
            ...(source.gitPath === undefined ? {} : { source: source.gitPath }),
            ...(destination.gitPath === undefined ? {} : { destination: destination.gitPath }),
          });
          return answered(await (mode === "push"
            ? sync(mode, local, remote, ctx, paths(args.local, args.remote))
            : sync(mode, remote, local, ctx, paths(args.remote, args.local))));
        } finally { transferring = false; }
      },
    });
    switchedTools(part, SyncTools, [
      defineTool({
        name: agentTool(SyncTools.name, "status"),
        description: "Show Git HEAD, branch, dirty state and conflicts on two machines without changing either checkout.",
        parameters: Endpoints,
        structuredOutputSchema: Report,
        replay: "safe",
        execute: async (args, _api, ctx) => {
          const [local, remote] = await endpoints(args, ctx);
          const [localState, remoteState] = await Promise.all([status(local, ctx, args.local.gitPath), status(remote, ctx, args.remote.gitPath)]);
          return answered({ local: localState, remote: remoteState });
        },
      }), transfer("push"), transfer("pull"),
    ]);
  });
});
