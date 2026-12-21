import { expect, test } from "vitest";
import { modelContextMetadata, modelWithContext } from "../../src/runtime/ModelContext.js";

const variants = {
  standard_key: "model__standard", max_key: "model__max",
  standard_context_window: 256_000, max_context_window: 1_000_000,
  standard_default_reasoning_level: "medium", max_default_reasoning_level: "high",
  standard_supported_reasoning_levels: [{ effort: "medium", description: "Balanced" }],
  max_supported_reasoning_levels: [{ effort: "high" }],
};

test("preserves upstream load above 100 and selects variant-specific reasoning", () => {
  const metadata = modelContextMetadata({ load: { load_percent: 118.4 }, variants });
  expect(metadata.loadPercent).toBe(118.4);
  expect(metadata.contextOptions).toMatchObject([
    { id: "standard", modelBackendVariant: "model__standard", contextWindow: 256_000 },
    { id: "max", modelBackendVariant: "model__max", contextWindow: 1_000_000 },
  ]);
  const model = { id: "model", supportedReasoningEfforts: [{ value: "low" }], ...metadata };
  expect(modelWithContext(model)).toMatchObject({ defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ value: "medium" }] });
  expect(modelWithContext(model, "model__max")).toMatchObject({ defaultReasoningEffort: "high", supportedReasoningEfforts: [{ value: "high" }] });
});

test.each([undefined, null, {}, { load: { load_percent: -1 } }, { load: { load_percent: "50" } }])("omits unavailable or invalid metadata: %j", raw => {
  expect(modelContextMetadata(raw)).toEqual({});
});

test.each([
  { ...variants, max_key: undefined }, { ...variants, max_key: variants.standard_key },
  { ...variants, max_context_window: 200_000 }, { ...variants, standard_context_window: Infinity },
])("omits incomplete context choices without losing valid load: %j", variants => {
  expect(modelContextMetadata({ load: { load_percent: 0 }, variants })).toEqual({ loadPercent: 0 });
});
