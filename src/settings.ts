import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, saveConfig } from "./config.js";

export function registerSettingsCommand(pi: ExtensionAPI) {
  pi.registerCommand("nvim-approve-off", {
    description: "Disable nvim-approve — edit/write changes apply directly without review",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      await saveConfig({ autoApprove: true, editor: "nvim" });
      ctx.ui.notify("nvim-approve: off — changes apply directly", "info");
    },
  });

  pi.registerCommand("nvim-approve-on", {
    description: "Enable nvim-approve — edit/write changes open in nvim for review",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      await saveConfig({ autoApprove: false, editor: "nvim" });
      ctx.ui.notify("nvim-approve: on — changes open in nvim for review", "info");
    },
  });
}
