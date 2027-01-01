import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createPlatform} from "../../web/platform/PlatformServices.js";
import vm from "node:vm";
import { DesktopDrafts, draftScope } from "../dist/drafts.js";

function profile(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-drafts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test("desktop drafts survive restart, stay scoped and can be cleared", async (t) => {
  const root = profile(t);
  const target = { home: root, localProfileId: "main" };
  const scope = draftScope(target);
  assert.equal(scope, draftScope({ ...target, key: "another-runtime" }));
  assert.notEqual(scope, draftScope({ ...target, localProfileId: "other" }));
  const store = new DesktopDrafts(root, scope, 0);
  const data = { tasks: [["task", "text"]], selected: "task", fresh: '{"drafts":[]}' };
  store.save(data);
  const files = [{ blob: { name: "notes", bytes: new Uint8Array([12, 34, 56]).buffer } }];
  await store.saveAttachments("task", files);
  const reopened = new DesktopDrafts(root, scope, 0);
  assert.deepEqual(reopened.load(), data);
  assert.deepEqual(await reopened.readAttachments("task"), files);
  for (const other of [new DesktopDrafts(root, scope, 1), new DesktopDrafts(root, "remote", 0)]) {
    assert.deepEqual(other.load(), { tasks: [] });
    assert.equal(await other.readAttachments("task"), undefined);
  }
  assert.throws(() => store.save({ tasks: [["sess_tmp_private", "private"]] }));
  await assert.rejects(store.saveAttachments("sess_tmp_private", files));
  reopened.save({ tasks: [] });
  await reopened.saveAttachments("task", null);
  assert.deepEqual(store.load(), { tasks: [] });
  assert.equal(await store.readAttachments("task"), undefined);
});

test("failed draft writes retry on quit, and removing a file takes precedence over a pending paste", async (t) => {
  const root = profile(t);
  const store = new DesktopDrafts(root, "scope", 0);
  let full = true;
  const calls = [];
  const window = {
    agentbotDesktop: {
      draftChanged() {},
      writeDraftFiles: async (id, value) => {
        calls.push(id);
        if (id === "pending" && full) throw new Error("ENOSPC");
        await store.saveAttachments(id, value);
      },
    },
  };
  const platform=createPlatform({desktop:window.agentbotDesktop});
  const source=fs.readFileSync(new URL("../../assets/workspace-drafts.js",import.meta.url),"utf8");
  vm.runInNewContext(source.replace(/^import .*PlatformServices\.js['"];\r?\n/m,""), {window,platform});
  const files = new window.AgentBotWorkspaceDraftFiles("test", () => "tab");
  const draft = { draft: [{ reference: { quote: "content" } }] };
  await files.mirrorDrafts([
    ["pending", draft],
    ["sess_tmp_private", draft],
    ["stash:task", draft],
  ]);
  await files.mirrorDrafts([["other", draft]]);
  assert.equal(await files.flushDesktop(), false);
  assert.deepEqual(calls, ["pending", "other", "pending"]);
  full = false;
  assert.equal(await files.flushDesktop(), true);
  assert.deepEqual(await store.readAttachments("pending"), draft.draft);
  const paste = files.mirrorDrafts([["pending", { draft: [{ file: new File(["data"], "notes.txt") }] }]]);
  const remove = files.mirrorDrafts([["pending", null]]);
  assert.equal(await files.flushDesktop(), true);
  await Promise.all([paste, remove]);
  assert.equal(await store.readAttachments("pending"), undefined);
});
