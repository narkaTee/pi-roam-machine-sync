import { arr, bool, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { machineSync } from "./plugin.ts";

export const SWITCHES = ["status", "push", "pull"] as const;
export const SyncTools = machineSync.thing("tools", toolSwitches(SWITCHES, "Machine Sync"));
export const Endpoint = obj({
  machine: MachineId,
  folder: str({ min: 1, max: 4096 }),
  gitPath: opt(str({ min: 1, max: 4096 })),
});
export type Endpoint = Static<typeof Endpoint>;
export const Endpoints = obj({ local: Endpoint, remote: Endpoint });
export const Checkout = obj({
  kind: oneOf("checkout", "empty"),
  head: opt(str()),
  branch: opt(str()),
  dirty: bool(),
  inProgress: bool(),
  conflicts: arr(str()),
  moreConflicts: bool(),
});
export type Checkout = Static<typeof Checkout>;
export const Report = obj({ local: Checkout, remote: Checkout });
export const SyncResult = obj({
  kind: oneOf("unchanged", "updated", "conflicted"),
  sourceHead: str(),
  destination: Checkout,
  bytes: int({ min: 0 }),
});
export type SyncResult = Static<typeof SyncResult>;

export const messages = machineSync.messages({ en: {
  title: "Machine Sync",
  note: "Agents can transfer committed Git changes between machines where they have Work permission. Pulls can leave a merge to resolve in the destination checkout.",
  hidden: "Agents here cannot use Machine Sync.",
  status: "Check Git checkouts",
  push: "Push commits to another machine",
  pull: "Pull commits into a checkout",
} });
