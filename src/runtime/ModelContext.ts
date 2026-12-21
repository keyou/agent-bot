import { z } from "zod";
import type { ModelContextOption, ModelOption } from "./types.js";

const key = z.string().trim().min(1).max(256).nullish().catch(undefined);
const tokens = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullish().catch(undefined);
const levels = z.array(z.object({ effort: key, description: z.string().optional() })).nullish().catch(undefined);
const metadata = z.object({
  load: z.object({ load_percent: z.number().finite().nonnegative() }).nullish().catch(undefined),
  variants: z.object({
    standard_key: key, standard_context_window: tokens,
    max_key: key, max_context_window: tokens,
    standard_default_reasoning_level: key, max_default_reasoning_level: key,
    standard_supported_reasoning_levels: levels, max_supported_reasoning_levels: levels,
  }).nullish().catch(undefined),
});

export function modelContextMetadata(raw: unknown): Pick<ModelOption, "loadPercent" | "contextOptions"> {
  const parsed = metadata.safeParse(raw);
  if (!parsed.success) return {};
  const { load, variants: v } = parsed.data;
  const result: Pick<ModelOption, "loadPercent" | "contextOptions"> = {};
  if (load) result.loadPercent = load.load_percent;
  if (v?.standard_key && v.max_key && v.standard_key !== v.max_key && v.standard_context_window
    && v.max_context_window && v.max_context_window > v.standard_context_window) {
    const option = (id: ModelContextOption["id"], modelBackendVariant: string, contextWindow: number): ModelContextOption => {
      const defaultReasoningEffort = v[`${id}_default_reasoning_level`];
      const supported = v[`${id}_supported_reasoning_levels`];
      return {
        id, modelBackendVariant, contextWindow,
        ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
        ...(supported ? { supportedReasoningEfforts: supported.flatMap(level =>
          level.effort ? [{ value: level.effort, description: level.description }] : []) } : {}),
      };
    };
    result.contextOptions = [
      option("standard", v.standard_key, v.standard_context_window),
      option("max", v.max_key, v.max_context_window),
    ];
  }
  return result;
}

export function modelContextOption(model: ModelOption | undefined, variant?: string): ModelContextOption | undefined {
  return model?.contextOptions?.find(option => variant ? option.modelBackendVariant === variant : option.id === "standard");
}

export function modelWithContext(model: ModelOption, variant?: string): ModelOption {
  const option = modelContextOption(model, variant);
  return { ...model, supportedReasoningEfforts: option?.supportedReasoningEfforts ?? model.supportedReasoningEfforts,
    defaultReasoningEffort: option?.defaultReasoningEffort ?? model.defaultReasoningEffort };
}
