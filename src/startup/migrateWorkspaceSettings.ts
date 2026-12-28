import type { SettingsStore } from "../config/SettingsStore.js";
import { predictionSettings, suggestionSettings } from "../config/schema.js";
import type { StateStore } from "../state/StateStore.js";

const legacyAssistant = suggestionSettings.extend({ prediction: predictionSettings.optional() });

export function migrateWorkspaceSettings(store: StateStore, settings: SettingsStore, account?: string): void {
  store.migrateWorkspaceSettings(account ?? "", legacy => {
    if (legacy.assistant === undefined) {
      settings.saveWorkspace({ showSubtitles: legacy.showSubtitles }, true);
      return;
    }
    const { prediction, ...suggestion } = legacyAssistant.parse(legacy.assistant);
    settings.saveWorkspace({ showSubtitles: legacy.showSubtitles, suggestion, prediction }, true);
  });
}
