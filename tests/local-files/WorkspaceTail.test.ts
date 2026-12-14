import { expect, test } from "vitest";
import { applyWorkspaceTailEdit, workspaceTailEdit } from "../../src/local-files/WorkspaceTail.js";

test("a small live edit preserves text boundaries, array indices and the previous snapshot", () => {
  const text = "🍃工作台".repeat(3000);
  const a = { task: { tokens: 7, obsolete: true }, turn: { answer: { html: text + "🍏</p>" },
    timeline: [{ id: "keep" }, { summary: text }, { id: "drop" }] }, plan: [] };
  const b = { task: { tokens: 8, title: null }, turn: { answer: { html: text + "🍊完成</p>" },
    timeline: [{ id: "keep" }, { summary: text + "!" }] }, plan: [{ step: "verify" }] };
  for (const [before, after] of [[a,b],[b,a]]) {
    const baseline = JSON.stringify(before);
    const delta = workspaceTailEdit(baseline, JSON.stringify(after));
    expect(JSON.stringify(delta).length).toBeLessThan(300);
    expect(applyWorkspaceTailEdit(before, JSON.parse(JSON.stringify(delta)))).toEqual(after);
    expect(JSON.stringify(before)).toBe(baseline);
  }
});

test("keeps complete frames for tiny or unrelated replacements", () => {
  expect(workspaceTailEdit("null", "{}")).toBeUndefined();
  expect(workspaceTailEdit('{"id":1}', JSON.stringify({ text: "x".repeat(1000) }))).toBeUndefined();
});
