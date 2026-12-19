import { ui } from "./i18n";
import { App, PluginSettingTab, type SettingDefinitionItem, Plugin } from "obsidian";

export interface LwvSettings {
  /** 外部連結先跳確認框（顯示完整網址），按「開啟」才交給瀏覽器。 */
  confirmExternal: boolean;
  /** 允許報表頁連外（外部圖片、CDN、API）。關閉時限制一般連線，無法保證完全離線。 */
  allowExternalResources: boolean;
}

export const DEFAULT_SETTINGS: LwvSettings = {
  confirmExternal: true,
  allowExternalResources: false,
};

export class LwvSettingTab extends PluginSettingTab {
  constructor(app: App, plugin: Plugin, private settings: LwvSettings, private save: () => Promise<void>) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem<keyof LwvSettings>[] {
    return [
      { name: ui.confirm, desc: ui.confirmHint, control: { type: "toggle", key: "confirmExternal", defaultValue: DEFAULT_SETTINGS.confirmExternal } },
      { name: ui.network, desc: ui.networkHint, control: { type: "toggle", key: "allowExternalResources", defaultValue: DEFAULT_SETTINGS.allowExternalResources } },
    ];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (typeof value !== "boolean" || (key !== "confirmExternal" && key !== "allowExternalResources")) return;
    this.settings[key] = value;
    await this.save();
  }
}
