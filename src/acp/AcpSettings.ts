import { z } from "zod";
import type { ModelOption } from "../runtime/types.js";

const item = z.object({ value: z.string(), name: z.string().optional() });
const select = z.object({
  type: z.literal("select"), id: z.string(), category: z.string().optional(),
  currentValue: z.string(), options: z.array(z.union([item, z.object({ options: z.array(item) })])),
});

// Each ACP response replaces the complete option array. Workspace reads the same snapshot repeatedly.
const settingsBySnapshot = new WeakMap<unknown[], ReturnType<typeof parseSettings>>();
const emptySettings = parseSettings([]);

export function acpSettings(raw: unknown) {
  if (!Array.isArray(raw)) return emptySettings;
  let settings = settingsBySnapshot.get(raw);
  if (!settings) {
    settings = parseSettings(raw);
    settingsBySnapshot.set(raw, settings);
  }
  return settings;
}

function parseSettings(raw: unknown[]) {
  const fields = raw.flatMap(value => {
    const parsed = select.safeParse(value);
    if (!parsed.success) return [];
    const field = parsed.data;
    return [{ ...field, choices: field.options.flatMap(option => "options" in option ? option.options : [option]) }];
  });
  const model = fields.find(field => (field.category ?? field.id) === "model");
  const effort = fields.find(field => (field.category ?? field.id) === "thought_level");
  // ACP options are scoped to the open session. A model change may return a new list of efforts.
  const models: ModelOption[] = (model?.choices ?? []).map(choice => ({
    id: choice.value, displayName: choice.name, isDefault: choice.value === model?.currentValue,
    supportedReasoningEfforts: choice.value === model?.currentValue
      ? effort?.choices.map(option => ({ value: option.value, description: option.name })) ?? [] : [],
    defaultReasoningEffort: choice.value === model?.currentValue ? effort?.currentValue : undefined,
  }));
  return { model, effort, models };
}
