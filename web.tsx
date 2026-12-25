import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, DescriptionIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { messages, SWITCHES, SyncTools } from "./contract.ts";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  switchesPage(self, SyncTools, {
    makeRow: CheckRow, title: messages.message("title"), icon: DescriptionIcon,
    switches: SWITCHES, note: messages.message("note"), hiddenLine: messages.message("hidden"),
    labels: {
      status: { label: messages.message("status") },
      push: { label: messages.message("push") },
      pull: { label: messages.message("pull") },
    },
  });
});
