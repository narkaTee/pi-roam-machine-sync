import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SWITCHES, SyncTools } from "./contract.ts";
import { machineSync } from "./plugin.ts";

const Switches = machineSync.thingValue(SyncTools, "switches", switchesValue(SWITCHES));
export default defineFacet((host) => serveToolSwitches(host, SyncTools, SWITCHES, Switches));
