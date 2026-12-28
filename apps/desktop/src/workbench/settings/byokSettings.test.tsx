import { expect, test } from "vitest";
import { buildByokModelOptions } from "./byokModel.ts";
import { emptyFilter, filterModels, modelFamily } from "./byokModelBrowser.ts";
import { addByokModels, selectByokActiveModel } from "./byokSettings.ts";
import { byokSettingsStore, resetByokSettingsStoreForTest } from "./byokSettingsStore.ts";

test("batch additions deduplicate both lists, preserve the default and never submit a query", () => {
  resetByokSettingsStoreForTest();
  addByokModels(["alpha", "alpha", " beta "]);
  expect(byokSettingsStore.getState()).toMatchObject({ models: ["alpha", "beta"], activeModel: "alpha" });
  selectByokActiveModel("beta");
  addByokModels(["alpha", "new", "new", " "]);
  expect(byokSettingsStore.getState()).toMatchObject({ models: ["new", "alpha", "beta"], activeModel: "beta" });
  resetByokSettingsStoreForTest();
});

test("multi-word search spans names and IDs, including routed models beyond the old cutoff", () => {
  const last = "gateway/openai/gpt-5.4-mini";
  const options = buildByokModelOptions({
    live: [...Array.from({ length: 1000 }, (_, i) => "model-" + i), last, last],
    catalog: [{ id: last, name: "Custom deployment", context: 0, reasoning: true }],
    added: [last], bundled: [],
  });
  const filter = { ...emptyFilter, query: "Mini  CUSTOM GPT54", family: "GPT" };
  const find = (patch = {}) => filterModels(options, { ...filter, ...patch }, "openai-compatible", "");
  expect(find().map(m => m.id)).toEqual([last]);
  expect(find({ hideAdded: true })).toEqual([]);
  expect(find({ family: "Qwen" })).toEqual([]);
  expect(modelFamily("proxy/anthropic/claude-sonnet-4")).toBe("Claude");
  expect(modelFamily("vendor/deepseek-r1-distill-qwen-32b")).toBe("DeepSeek");
});
