import { getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Container, type SettingItem, SettingsList, Spacer, Text } from "@earendil-works/pi-tui";
import { loadConfig, saveConfig, getConfigPath } from "./config.js";
import type { Config } from "./types.js";

function getSettingsTheme(): ReturnType<typeof getSettingsListTheme> {
  return getSettingsListTheme();
}

export function registerSettingsCommand(pi: ExtensionAPI) {
  pi.registerCommand("nvim-approve", {
    description: "Configure nvim-approve settings (auto-approve, editor)",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      let config = loadConfig();

      await ctx.ui.custom((tui, theme, _kb, done) => {
        const items: SettingItem[] = [
          {
            id: "autoApprove",
            label: "Auto-approve",
            currentValue: config.autoApprove ? "on" : "off",
            values: ["on", "off"],
            description:
              "When on, edit/write changes apply directly. When off, they open in nvim first.",
          },
          {
            id: "editor",
            label: "Editor",
            currentValue: config.editor,
            values: ["change"],
            description: "Editor command used for review (default: nvim).",
          },
        ];

        const container = new Container();
        container.addChild(
          new Text(
            theme.fg("accent", theme.bold("nvim-approve settings")),
            0,
            0,
          ),
        );
        container.addChild(
          new Text(
            `${theme.fg("dim", "Config:")} ${getConfigPath()}`,
            0,
            0,
          ),
        );
        container.addChild(new Spacer(1));

        let settings: SettingsList;
        // @ts-ignore - SDK type variance
        settings = new SettingsList(
            items,
            Math.min(items.length + 2, 12),
            getSettingsListTheme(),
            (id: string, value: string) => {
              void (async () => {
                const current = loadConfig();
                if (id === "autoApprove") {
                  const next: Config = {
                    ...current,
                    autoApprove: value === "on",
                  };
                  await saveConfig(next);
                  config = next;
                  return;
                }

                // Editor: prompt for input
                const editor = await ctx.ui.input(
                  `Editor command (${current.editor}):`,
                );
                if (!editor?.trim()) {
                  settings.updateValue("editor", current.editor);
                  tui.requestRender();
                  return;
                }
                const next: Config = {
                  ...current,
                  editor: editor.trim(),
                };
                config = next;
                settings.updateValue("editor", next.editor);
                await saveConfig(next);
                tui.requestRender();
              })();
            },
            () => done(undefined),
          );
        container.addChild(settings);
        container.addChild(new Spacer(1));

        return {
          render: (w: number) => container.render(w),
          invalidate: () => container.invalidate(),
          handleInput: (data: string) => {
            settings.handleInput?.(data);
            tui.requestRender();
          },
        };
      });
    },
  });
}
