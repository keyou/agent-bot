import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Logger } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AppConfig } from "../../src/config/schema.js";
import { FeishuApiError, FeishuMessageClient } from "../../src/feishu/FeishuMessageClient.js";
import { CardRenderer } from "../../src/feishu/CardRenderer.js";
import { createTurnViewState } from "../../src/presentation/TurnStateReducer.js";

const originalFetch = globalThis.fetch;
const temporaryDirectories: string[] = [];
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("FeishuMessageClient", () => {
  test.each([1, 2])("stops pagination when a known message is encountered on page %i", async (boundaryPage) => {
    const row = (id: string, time: number, msg_type = "text") => ({
      message_id: id, chat_id: "chat", thread_id: "topic", create_time: String(time), msg_type,
      sender: { id: "member", sender_type: "user" }, body: { content: JSON.stringify({ text: id }) },
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }));
    const boundary = [row("known", 2_000, "file"), row("older", 1_000)];
    fetchMock.mockResolvedValueOnce(response({ code: 0, data: { has_more: true, page_token: "next",
      items: [row("mention", 4_000), row("recent", 3_000), ...(boundaryPage === 1 ? boundary : [])],
    } }));
    if (boundaryPage === 2) fetchMock.mockResolvedValueOnce(response({ code: 0, data: { has_more: true, page_token: "older-page", items: boundary } }));
    globalThis.fetch = fetchMock;
    const result = await new FeishuMessageClient(config(), logger()).readRecentMessages({
      chatId: "chat", threadId: "topic", beforeMessageId: "mention", beforeTimestamp: 4_000, stopBeforeMessageIds: ["known"],
    });
    expect(result.map((message) => message.messageId)).toEqual(["recent"]);
    expect(fetchMock).toHaveBeenCalledTimes(boundaryPage + 1);
    for (const call of fetchMock.mock.calls.slice(1)) expect(String(call[0])).not.toContain("known");
  });


  test("reads only bounded thread pages, filters newer replies, and preserves image references", async () => {
    const row = (id: string, time: number, msg_type = "text") => ({
      message_id: id, thread_id: "topic", chat_id: "chat", create_time: String(time), msg_type,
      sender: { id: "member", sender_type: "user" }, body: { content: JSON.stringify(msg_type === "image" ? { image_key: "img" } : { text: id }) },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, data: { has_more: true, page_token: "next", items: [row("newer", 4_000), row("mention", 3_000), row("image", 2_000, "image")] } }))
      .mockResolvedValueOnce(response({ code: 0, data: { has_more: true, page_token: "ignored", items: [row("older", 1_000)] } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const result = await client.readRecentMessages({ chatId: "chat", threadId: "topic", beforeMessageId: "mention", beforeTimestamp: 3_000 });
    expect(result.map((message) => message.messageId)).toEqual(["older", "image"]);
    expect(result[1]?.images).toEqual([{ messageId: "image", imageKey: "img" }]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls.slice(1)) {
      const url = new URL(String(call[0]));
      expect(url.searchParams.get("container_id_type")).toBe("thread");
      expect(url.searchParams.get("container_id")).toBe("topic");
      expect(url.searchParams.get("page_size")).toBe("30");
      expect(url.searchParams.get("sort_type")).toBe("ByCreateTimeDesc");
      expect(url.searchParams.has("end_time")).toBe(false);
    }
    expect(new URL(String(fetchMock.mock.calls[2]?.[0])).searchParams.get("page_token")).toBe("next");
  });

  test("bounds ordinary-group reads to the incoming message time", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, data: { items: [] } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    await expect(client.readRecentMessages({ chatId: "chat", beforeMessageId: "mention", beforeTimestamp: 12_345 })).resolves.toEqual([]);
    const url = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(url.searchParams.get("container_id_type")).toBe("chat");
    expect(url.searchParams.get("end_time")).toBe("13");
  });

  test("reports context permission errors without retrying a different conversation", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 99991672, msg: "permission denied" }));
    globalThis.fetch = fetchMock;
    await expect(new FeishuMessageClient(config(), logger()).readRecentMessages({ chatId: "chat", threadId: "topic", beforeMessageId: "mention", beforeTimestamp: 3_000 }))
      .rejects.toThrow("permission denied");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });


  test("creates a private Feishu group and invites the current user", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { chat_id: "oc_new_group" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.createGroup({
      name: "[codex] 广州天气",
      userOpenId: "ou_current_user",
      idempotencyKey: "workspace-group-key",
    })).resolves.toEqual({
      chatId: "oc_new_group",
      name: "[codex] 广州天气",
    });

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/chats?user_id_type=open_id&uuid=workspace-group-key",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      chat_mode: "group",
      chat_type: "private",
      name: "[codex] 广州天气",
      user_id_list: ["ou_current_user"],
    });
  });

  test("renames a group with a name-only update and surfaces missing permissions", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok" }))
      .mockResolvedValueOnce(response({ code: 99991672, msg: "permission denied" }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    await client.renameGroup("oc_group/id", "New title");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://open.feishu.cn/open-apis/im/v1/chats/oc_group%2Fid");
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "PUT", body: JSON.stringify({ name: "New title" }),
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    });
    await expect(client.renameGroup("oc_group/id", "Again")).rejects.toMatchObject({ code: 99991672 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test("only trusts the current app's initial group creation notice for older groups", async () => {
    const system = { message_id: "sys", msg_type: "system", chat_id: "oc_old", create_time: "123" };
    const welcome = { ...system, message_id: "notice", msg_type: "text", sender: { sender_type: "app", id: "cli_app" },
      body: { content: JSON.stringify({ text: "群和新任务已创建。\n当前任务：Task" }) } };
    const page = (...items: unknown[]) => response({ code: 0, data: { items: [system, ...items] } });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(page(welcome))
      .mockResolvedValueOnce(page({ ...welcome, body: { content: JSON.stringify({ text: "已从话题原始轮次创建分支。\n当前任务：Task" }) } }))
      .mockResolvedValueOnce(page({ ...welcome, sender: { sender_type: "app", id: "cli_other" } }))
      .mockResolvedValueOnce(page({ ...welcome, sender: { sender_type: "user", id: "ou_user" } }, welcome))
      .mockResolvedValueOnce(page({ ...welcome, body: { content: JSON.stringify({ text: "普通消息" }) } }))
      .mockResolvedValueOnce(page({ ...welcome, root_id: "reply" }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    for (const expected of [true, true, false, false, false, false]) {
      expect(await client.hasGroupWelcome("oc_old")).toBe(expected);
    }
    const url = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ sort_type: "ByCreateTimeAsc", container_id: "oc_old", page_size: "5" });
  });

  test("dissolves a Feishu group by chat ID", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: {} }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.deleteGroup("oc_group/id")).resolves.toBeUndefined();

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/chats/oc_group%2Fid",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "DELETE",
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    });
  });

  test("uploads and assigns an avatar while creating a Feishu group", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_avatar" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { chat_id: "oc_avatar_group" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await client.createGroup({
      name: "Avatar group",
      userOpenId: "ou_current_user",
      avatarPng: new Uint8Array([137, 80, 78, 71]),
    });

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://open.feishu.cn/open-apis/im/v1/images");
    const form = fetchMock.mock.calls[1]?.[1]?.body as FormData;
    expect(form.get("image_type")).toBe("avatar");
    expect(form.get("image")).toBeInstanceOf(Blob);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      chat_mode: "group",
      chat_type: "private",
      name: "Avatar group",
      user_id_list: ["ou_current_user"],
      avatar: "img_avatar",
    });
  });

  test("downloads a Feishu message image into the bot data directory and caches it", async () => {
    const clientConfig = config();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "image/png" },
      }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(clientConfig, logger());

    const first = await client.downloadImage("om_input", "img_input");
    const second = await client.downloadImage("om_input", "img_input");

    expect(first).toBe(second);
    expect(path.dirname(first)).toBe(path.join(path.dirname(clientConfig.storage.sqlitePath), "inbound-images"));
    expect(path.extname(first)).toBe(".png");
    expect([...fs.readFileSync(first)]).toEqual([1, 2, 3, 4]);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/messages/om_input/resources/img_input?type=image",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("downloads a Feishu message file into the bot data directory with a safe name and caches it", async () => {
    const clientConfig = config();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([5, 6, 7, 8]), { status: 200 }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(clientConfig, logger());

    const first = await client.downloadFile("om_file_input", "file_input", "../report?.pdf");
    const second = await client.downloadFile("om_file_input", "file_input", "ignored.pdf");

    expect(first).toBe(second);
    expect(path.dirname(first)).toBe(path.join(path.dirname(clientConfig.storage.sqlitePath), "inbound-files"));
    expect(path.basename(first)).toMatch(/^[a-f0-9]{16}-report_\.pdf$/u);
    expect([...fs.readFileSync(first)]).toEqual([5, 6, 7, 8]);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/messages/om_file_input/resources/file_input?type=file",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("reads and renders the child messages of a merged-forward message", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({
        code: 0,
        msg: "ok",
        data: {
          items: [
            { message_id: "om_merged", msg_type: "merge_forward" },
            {
              message_id: "om_child",
              upper_message_id: "om_merged",
              msg_type: "text",
              sender: { id: "ou_member", sender_type: "user" },
              body: { content: JSON.stringify({ text: "merged child text" }) },
            },
            {
              message_id: "om_image_child",
              upper_message_id: "om_merged",
              msg_type: "image",
              sender: { id: "ou_member", sender_type: "user" },
              body: { content: JSON.stringify({ image_key: "img_child" }) },
            },
            {
              message_id: "om_file_child",
              upper_message_id: "om_merged",
              msg_type: "file",
              sender: { id: "ou_member", sender_type: "user" },
              body: { content: JSON.stringify({ file_key: "file_child", file_name: "notes.txt" }) },
            },
          ],
        },
      }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.readMergedForward("om_merged")).resolves.toMatchObject({
      messageCount: 3,
      truncated: false,
      text: expect.stringContaining("merged child text"),
      images: [{ messageId: "om_merged", imageKey: "img_child" }],
      files: [{ messageId: "om_merged", fileKey: "file_child", fileName: "notes.txt" }],
    });

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/messages/om_merged?card_msg_content_type=user_card_content",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      headers: { Authorization: "Bearer token" },
    });
  });

  test("reads and renders a referenced Feishu message", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({
        code: 0,
        msg: "ok",
        data: {
          items: [{
            message_id: "om_quoted_image",
            msg_type: "image",
            body: { content: JSON.stringify({ image_key: "img_quoted" }) },
          }],
        },
      }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.readReferencedMessage("om_quoted_image")).resolves.toEqual({
      text: "[消息类型：图片]\n[图片 1]",
      messageType: "image",
      images: [{ messageId: "om_quoted_image", imageKey: "img_quoted" }],
      files: [],
    });
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/messages/om_quoted_image?card_msg_content_type=user_card_content",
    );
  });

  test.each(["readMergedForward", "readReferencedMessage"] as const)(
    "%s downloads merged-forward images and files through the container message",
    async (read) => {
      const imageBytes = new Uint8Array([1, 2, 3, 4]);
      const fileText = "# Task background\nForwarded research notes.\n";
      const fetchMock = vi.fn<typeof fetch>(async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname.endsWith("/tenant_access_token/internal")) {
          return Response.json({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 });
        }
        if (url.pathname.endsWith("/messages/om_merged")) {
          return Response.json({ code: 0, msg: "ok", data: { items: [
            { message_id: "om_merged", msg_type: "merge_forward", body: { content: "Merged and Forwarded Message" } },
            {
              message_id: "om_image_child", upper_message_id: "om_merged", msg_type: "image",
              body: { content: JSON.stringify({ image_key: "img_child" }) },
            },
            {
              message_id: "om_file_child", upper_message_id: "om_merged", msg_type: "file",
              body: { content: JSON.stringify({ file_key: "file_child", file_name: "research.md" }) },
            },
          ] } });
        }
        if (url.pathname.endsWith("/messages/om_merged/resources/img_child") && url.searchParams.get("type") === "image") {
          return new Response(imageBytes, { headers: { "content-type": "image/png" } });
        }
        if (url.pathname.endsWith("/messages/om_merged/resources/file_child") && url.searchParams.get("type") === "file") {
          return new Response(fileText, { headers: { "content-type": "text/markdown" } });
        }
        return Response.json({ code: 234003, msg: "File not in msg." }, { status: 400 });
      });
      globalThis.fetch = fetchMock;
      const client = new FeishuMessageClient(config(), logger());

      const content = await client[read]("om_merged");
      const image = content.images[0]!;
      const file = content.files[0]!;
      const imagePath = await client.downloadImage(image.messageId, image.imageKey);
      const filePath = await client.downloadFile(file.messageId, file.fileKey, file.fileName);

      expect(content.text).toContain("[图片 1]");
      expect(content.text).toContain("[文件 1：research.md]");
      expect(fs.readFileSync(imagePath)).toEqual(Buffer.from(imageBytes));
      expect(fs.readFileSync(filePath, "utf8")).toBe(fileText);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(fetchMock.mock.calls.every(([url]) => !String(url).includes("_child/resources/"))).toBe(true);
    },
  );

  test("reads original Card 2.0 text and images instead of the compatibility placeholder", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockImplementationOnce(async (input: string | URL) => {
        const originalCard = new URL(input).searchParams.get("card_msg_content_type") === "user_card_content";
        return response({
          code: 0,
          msg: "ok",
          data: { items: [{
            message_id: "om_quoted_card",
            msg_type: "interactive",
            body: { content: JSON.stringify(originalCard ? {
              schema: "2.0",
              header: { title: { tag: "plain_text", content: "Diagnostic report" } },
              body: { elements: [
                { tag: "markdown", content: "**Provider error**\nThe configured API key is missing." },
                { tag: "column_set", columns: [{ tag: "column", elements: [
                  { tag: "markdown", content: "Check the Provider environment." },
                  { tag: "img", img_key: "img_diagnostic", alt: { tag: "plain_text", content: "Screenshot" } },
                ] }] },
              ] },
            } : {
              title: null,
              elements: [[
                { tag: "img", image_key: "img_diagnostic" },
                { tag: "text", text: "请升级至最新版本客户端，以查看内容" },
              ]],
            }) },
          }] },
        });
      });
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.readReferencedMessage("om_quoted_card")).resolves.toEqual({
      text: "[消息类型：卡片]\nDiagnostic report\n**Provider error**\nThe configured API key is missing.\nCheck the Provider environment.\n[图片 1]\nScreenshot",
      messageType: "interactive",
      images: [{ messageId: "om_quoted_card", imageKey: "img_diagnostic" }],
      files: [],
    });
  });

  test("uploads a local file and sends it as a Feishu file message", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-send-file-"));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, "report.txt");
    fs.writeFileSync(filePath, "report contents");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { file_key: "file_report" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_file" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.sendFile("chat_id:c1", filePath)).resolves.toBe("om_file");

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://open.feishu.cn/open-apis/im/v1/files");
    const form = fetchMock.mock.calls[1]?.[1]?.body as FormData;
    expect(form.get("file_type")).toBe("stream");
    expect(form.get("file_name")).toBe("report.txt");
    expect(form.get("file")).toBeInstanceOf(Blob);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      receive_id: "c1",
      msg_type: "file",
      content: JSON.stringify({ file_key: "file_report" }),
    });
  });

  test("uploads a selected file and replies inside the originating topic", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-reply-file-"));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, "topic.txt");
    fs.writeFileSync(filePath, "topic contents");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { file_key: "file_topic" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_topic_file" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.replyFile(
      "chat_id:c1:thread_id:omt_topic",
      { messageId: "om_browser_card", replyInThread: true },
      filePath,
    )).resolves.toBe("om_topic_file");

    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/messages/om_browser_card/reply");
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      msg_type: "file",
      content: JSON.stringify({ file_key: "file_topic" }),
      reply_in_thread: true,
    });
  });

  test("posts text and uploaded images together in the originating topic", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-workspace-post-"));
    temporaryDirectories.push(directory);
    const file = path.join(directory, "draft.png");
    fs.writeFileSync(file, Buffer.from("89504e470d0a1a0a", "hex"));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_draft" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_draft" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    await expect(client.sendPromptImages("chat_id:c1:thread_id:omt_topic", "Look here", [file],
      { messageId: "om_previous", replyInThread: true })).resolves.toBe("om_draft");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/im/v1/images");
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/messages/om_previous/reply");
    const post = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(post).toMatchObject({ msg_type: "post", reply_in_thread: true });
    expect(JSON.parse(post.content)).toEqual({ zh_cn: { content: [[{ tag: "text", text: "Look here" }], [{ tag: "img", image_key: "img_draft" }]] } });
  });

  test("keeps the text, topic and other images when one Workspace image exceeds the Feishu limit", async () => {
    const large = createImage("large.png"), small = createImage("small.png");
    fs.truncateSync(large, 10 * 1024 * 1024 + 1);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, data: { image_key: "img_small" } }))
      .mockResolvedValueOnce(response({ code: 0, data: { message_id: "om_partial" } }));
    globalThis.fetch = fetchMock;
    const log = logger(), client = new FeishuMessageClient(config(), log);
    await expect(client.sendPromptImages("chat_id:c1:thread_id:omt_topic", "Review", [large, small],
      { messageId: "om_previous", replyInThread: true })).resolves.toBe("om_partial");
    expect(log.warn).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/messages/om_previous/reply");
    const post = JSON.parse(fetchMock.mock.calls[2]![1].body);
    expect(JSON.parse(post.content).zh_cn.content).toEqual([
      [{ tag: "text", text: "Review" }], [{ tag: "text", text: expect.stringContaining("未上传到飞书") }],
      [{ tag: "img", image_key: "img_small" }],
    ]);
  });

  test("sends a nonempty notice for an image-only prompt rejected by Feishu", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 234001, msg: "bad image" }))
      .mockResolvedValueOnce(response({ code: 0, data: { message_id: "om_notice" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    await expect(client.sendPromptImages("chat_id:c1", "", [createImage("bad.png")])).resolves.toBe("om_notice");
    expect(JSON.parse(fetchMock.mock.calls[2]![1].body).content).toContain("未上传到飞书");
  });

  test("adds an OnIt reaction to acknowledge an incoming message", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { reaction_id: "reaction_1" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.addReaction("om_received", "OnIt")).resolves.toBe("reaction_1");

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/messages/om_received/reactions",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      reaction_type: { emoji_type: "OnIt" },
    });
  });

  test("deletes the previous reaction when replacing a message status", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok" }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await client.deleteReaction("om_received", "reaction_1");

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/messages/om_received/reactions/reaction_1",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "DELETE",
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    });
  });

  test("passes a stable UUID with an idempotent final message", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_1" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    await client.sendMarkdown("chat_id:c1", "answer", "stable-uuid");
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(body.uuid).toBe("stable-uuid");
    expect(JSON.parse(String(body.content))).toMatchObject({
      schema: "2.0",
      body: {
        elements: [{ tag: "markdown", content: "answer" }],
      },
    });
  });

  test("renders final-answer branding after a divider in notation-sized text", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_1" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await client.sendMarkdown(
      "chat_id:c1",
      "answer\n\n----\n\n> Powered by [AgentBot](https://keyou.github.io/agent-bot/)",
    );

    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(body.msg_type).toBe("interactive");
    expect(JSON.parse(String(body.content))).toMatchObject({
      body: {
        elements: [
          { tag: "markdown", content: "answer" },
          { tag: "hr" },
          {
            tag: "markdown",
            content:
              "> Powered by [AgentBot](https://keyou.github.io/agent-bot/)",
            text_size: "notation",
          },
        ],
      },
    });
  });

  test("keeps a branded plain-text message as plain text", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_1" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const text = "answer\n\n----\n\nPowered by AgentBot";

    await client.sendText("chat_id:c1", text);

    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(body.msg_type).toBe("text");
    expect(JSON.parse(String(body.content))).toEqual({ text });
  });

  test.each(["EMAIL_ADDRESS", "明文存储电子邮箱"])("retries a rejected final message with audit-safe email text (%s)", async reason => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({
        code: 230028,
        msg: "The messages do NOT pass the audit, ext=contain sensitive data: " + reason,
      }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_safe" } }));
    globalThis.fetch = fetchMock;
    const testLogger = logger();
    const client = new FeishuMessageClient(config(), testLogger);

    await expect(client.sendMarkdown(
      "chat_id:c1",
      "Remote: git@github.com:keyou/agent-bot.git",
      "audit-safe-uuid",
    )).resolves.toBe("om_safe");

    const rejected = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { content: string; uuid: string };
    const retried = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { content: string; uuid: string };
    expect(rejected.content).toContain("git@github.com:keyou/agent-bot.git");
    expect(retried.content).toContain("git [at] github.com:keyou/agent-bot.git");
    expect(retried.content).not.toContain("git@github.com");
    expect(retried.uuid).toBe(rejected.uuid);
    expect(testLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 230028 }),
      expect.stringContaining("audit-safe text"),
    );
  });

  test.each(["EMAIL_ADDRESS", "明文存储电子邮箱"])("retries a rejected thread reply with audit-safe email text (%s)", async reason => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({
        code: 230028,
        msg: "The messages do NOT pass the audit, ext=contain sensitive data: " + reason,
      }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_reply_safe" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.replyMarkdown(
      "chat_id:c1",
      { messageId: "om_source", replyInThread: true },
      "Contact user@example.com",
      "reply-audit-safe-uuid",
    )).resolves.toBe("om_reply_safe");

    const retried = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { content: string; uuid: string };
    expect(retried.content).toContain("user [at] example.com");
    expect(retried.content).not.toContain("user@example.com");
    expect(retried.uuid).toBe("reply-audit-safe-uuid");
  });

  test("falls back to text when a final card exceeds the Feishu table limit", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({
        code: 230099,
        msg: "Failed to create card content, ext=ErrCode: 11310; ErrMsg: card table number over limit; ErrorValue: table;",
      }, 400))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_text" } }));
    globalThis.fetch = fetchMock;
    const testLogger = logger();
    const client = new FeishuMessageClient(config(), testLogger);
    const markdown = "| A | B |\n| --- | --- |\n| 1 | 2 |";

    await expect(client.sendMarkdown("chat_id:c1", markdown, "table-fallback-uuid"))
      .resolves.toBe("om_text");

    const rejected = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    const fallback = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as Record<string, unknown>;
    expect(rejected.msg_type).toBe("interactive");
    expect(fallback).toMatchObject({ msg_type: "text", uuid: "table-fallback-uuid" });
    expect(JSON.parse(String(fallback.content))).toEqual({ text: markdown });
    expect(testLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 230099, contextKey: "chat_id:c1" }),
      expect.stringContaining("retrying as text"),
    );
  });

  test("falls back to a text reply when a thread card exceeds the Feishu table limit", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({
        code: 230099,
        msg: "Failed to create card content, ext=ErrCode: 11310; ErrMsg: card table number over limit; ErrorValue: table;",
      }, 400))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_reply_text" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const target = { messageId: "om_source", replyInThread: true as const };
    const markdown = "| A | B |\n| --- | --- |\n| 1 | 2 |";

    await expect(client.replyMarkdown(
      "chat_id:c1",
      target,
      markdown,
      "reply-table-fallback-uuid",
    )).resolves.toBe("om_reply_text");

    const fallback = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as Record<string, unknown>;
    expect(fallback).toMatchObject({
      msg_type: "text",
      reply_in_thread: true,
      uuid: "reply-table-fallback-uuid",
    });
    expect(JSON.parse(String(fallback.content))).toEqual({ text: markdown });
  });

  test.each(["EMAIL_ADDRESS", "明文存储电子邮箱"])("retries a rejected card update with audit-safe email text (%s)", async reason => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({
        code: 230028,
        msg: "The messages do NOT pass the audit, ext=contain sensitive data: " + reason,
      }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok" }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.updateInteractiveCard("om_progress", {
      schema: "2.0",
      body: { elements: [{ tag: "markdown", content: "Remote: git@github.com:keyou/project.git" }] },
    })).resolves.toBeUndefined();

    const retried = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { content: string };
    expect(retried.content).toContain("git [at] github.com:keyou/project.git");
    expect(retried.content).not.toContain("git@github.com");
  });

  test.each([
    [230028, "contain sensitive data: other category", false],
    [230099, "电子邮箱", false],
    [230028, "contain sensitive data: 明文存儲電子郵箱", true],
  ])("recognizes email audit failures without broadening other rejections (%i, %s)", (code, msg, expected) => {
    expect(new FeishuApiError(msg, code, { code, msg }).isEmailAddressAuditFailure).toBe(expected);
  });

  test("does not retry indefinitely when Feishu rejects the email fallback too", async () => {
    const rejection = { code: 230028, msg: "contain sensitive data: 明文存储电子邮箱" };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValue(response(rejection));
    globalThis.fetch = fetchMock;
    await expect(new FeishuMessageClient(config(), logger()).updateInteractiveCard("om_progress", {
      schema: "2.0", body: { elements: [{ tag: "markdown", content: "user@example.com" }] },
    })).rejects.toMatchObject({ code: 230028 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test("serializes updates to the same interactive card", async () => {
    let finishFirstUpdate!: (value: ReturnType<typeof response>) => void;
    const firstUpdate = new Promise<ReturnType<typeof response>>((resolve) => {
      finishFirstUpdate = resolve;
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockImplementationOnce(() => firstUpdate)
      .mockResolvedValueOnce(response({ code: 0, msg: "ok" }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    const first = client.updateInteractiveCard("om_progress", { sequence: 1 });
    const second = client.updateInteractiveCard("om_progress", { sequence: 2 });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      content: JSON.stringify({ sequence: 1 }),
    });

    finishFirstUpdate(response({ code: 0, msg: "ok" }));
    await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      content: JSON.stringify({ sequence: 2 }),
    });
  });

  test("uses the base chat id when sending for a thread-scoped task context", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_1" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await client.sendText("chat_id:oc_private:thread_id:omt_topic", "fallback");

    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(body.receive_id).toBe("oc_private");
  });

  test("replies with an interactive card inside the source message thread", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_progress" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await expect(client.replyInteractiveCard(
      "chat_id:oc_group",
      { messageId: "om_question", replyInThread: true },
      { schema: "2.0", body: { elements: [] } },
      "stable-progress-uuid",
    )).resolves.toBe("om_progress");

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://open.feishu.cn/open-apis/im/v1/messages/om_question/reply",
    );
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      msg_type: "interactive",
      reply_in_thread: true,
      uuid: "stable-progress-uuid",
    });
    expect(JSON.parse(String(body.content))).toEqual({ schema: "2.0", body: { elements: [] } });
  });

  test("uses a Card 2.0 markdown component for final answers in message threads", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_final" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const markdown = "调用 `/fork <任务 ID>`，并检查 `aria_role`。";

    await client.replyMarkdown(
      "chat_id:oc_group",
      { messageId: "om_question", replyInThread: true },
      markdown,
      "stable-final-uuid",
    );

    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    const card = JSON.parse(String(body.content)) as {
      schema: string;
      body: { elements: Array<Record<string, unknown>> };
    };
    expect(card).toEqual({
      schema: "2.0",
      config: { update_multi: true, width_mode: "fill" },
      body: { elements: [{ tag: "markdown", content: markdown }] },
    });
  });

  test("makes fenced code blocks nested under list items visible in Feishu cards", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_final" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const markdown = [
      "1. Actor 错误全部转为：",
      "",
      "   ```cpp",
      "   BuaRendererActionError::kActionFailed",
      "   ```",
    ].join("\n");

    await client.sendMarkdown("chat_id:c1", markdown);

    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    const card = JSON.parse(String(body.content)) as {
      body: { elements: Array<Record<string, unknown>> };
    };
    expect(card.body.elements).toEqual([{
      tag: "markdown",
      content: [
        "1. Actor 错误全部转为：",
        "",
        "```cpp",
        "BuaRendererActionError::kActionFailed",
        "```",
      ].join("\n"),
    }]);
  });

  test("classifies network failures during card update as retryable", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockRejectedValueOnce(new Error("socket reset"));
    const client = new FeishuMessageClient(config(), logger());
    const error = await client.updateInteractiveCard("om_1", {}).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(FeishuApiError);
    expect((error as FeishuApiError).isRetryable).toBe(true);
  });

  test("uploads local screenshots and sends previewable image elements with the stable UUID", async () => {
    const imagePath = createImage("screen.png");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_screen" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_image" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await client.sendMarkdown("chat_id:c1", `前文\n[屏幕截图](${markdownPath(imagePath)})\n后文`, "image-uuid");

    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/open-apis/im/v1/images");
    const uploadBody = fetchMock.mock.calls[1]?.[1]?.body;
    expect(uploadBody).toBeInstanceOf(FormData);
    expect((uploadBody as FormData).get("image_type")).toBe("message");
    const messageBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as Record<string, unknown>;
    const card = JSON.parse(String(messageBody.content)) as { body: { elements: Array<Record<string, unknown>> } };
    expect(messageBody.uuid).toBe("image-uuid");
    expect(card.body.elements.map((element) => element.tag)).toEqual(["markdown", "img", "markdown"]);
    expect(card.body.elements[1]).toEqual(expect.objectContaining({ img_key: "img_screen", preview: true }));
  });

  test("uploads angle-wrapped slash-prefixed Windows screenshot paths from restored Codex answers", async () => {
    const imagePath = createImage("restored.png");
    const slashPrefixedPath = `/${markdownPath(imagePath)}`;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_restored" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_restored" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await client.sendMarkdown(
      "chat_id:c1",
      `截图：\n\n![恢复截图](<${slashPrefixedPath}>)`,
      "restored-image-uuid",
    );

    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/open-apis/im/v1/images");
    const messageBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as Record<string, unknown>;
    const card = JSON.parse(String(messageBody.content)) as { body: { elements: Array<Record<string, unknown>> } };
    expect(card.body.elements.at(-1)).toEqual(expect.objectContaining({ tag: "img", img_key: "img_restored" }));
    expect(messageBody.uuid).toBe("restored-image-uuid");
  });

  test("removes unsupported image syntax before sending a Feishu card", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_fallback" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());

    await client.sendMarkdown(
      "chat_id:c1",
      "截图：![已删除](</D:/missing/screenshot.png>)，远程图：![查看](https://example.com/image.png)",
    );

    const messageBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    const content = String(messageBody.content);
    expect(content).toContain("图片不可用：已删除");
    expect(content).toContain("[查看](https://example.com/image.png)");
    expect(content).not.toContain("![");
    expect(content).not.toContain('"tag":"img"');
  });

  test("sends private update cards with a durable idempotency key", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_update" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    await expect(client.sendInteractiveCard("open_id:ou_owner", { schema: "2.0", body: { elements: [] } }, "update-uuid"))
      .resolves.toBe("om_update");
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ receive_id: "ou_owner", uuid: "update-uuid", msg_type: "interactive" });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("receive_id_type=open_id");
  });

  test.each(["send", "reply", "update"] as const)("prepares images in every card on %s without opt-in flags", async (operation) => {
    const imagePath = createImage("progress.png");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, data: { image_key: "img_progress" } }))
      .mockResolvedValueOnce(response({ code: 0, data: { message_id: "om_progress" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const callback = { action: "refresh", groups: [["a", "b"]], data: { tag: "markdown", content: `![payload](${markdownPath(imagePath)})` } };
    const card = { schema: "2.0", body: { elements: [
      { tag: "column_set", columns: [{ tag: "column", elements: [
        { tag: "markdown", element_id: "progress_text", text_size: "notation", content: `Before\n![Screenshot](${markdownPath(imagePath)})\nAfter` },
        { tag: "collapsible_panel", expanded: false, elements: [{ tag: "markdown", content: `[Again](${markdownPath(imagePath)})` }] },
      ] }] },
      { tag: "button", text: { tag: "plain_text", content: "Refresh" }, value: callback },
    ] } };
    const original = JSON.stringify(card);
    if (operation === "send") await client.sendInteractiveCard("chat_id:c1", card, "image-uuid");
    else if (operation === "reply") await client.replyInteractiveCard("chat_id:c1", { messageId: "anchor", replyInThread: true }, card, "image-uuid");
    else await client.updateInteractiveCard("om_progress", card);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).includes("/im/v1/images"))).toHaveLength(1);
    const body = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    const prepared = JSON.parse(body.content);
    const elements = prepared.body.elements[0].columns[0].elements;
    expect(elements[0]).toMatchObject({ tag: "markdown", content: "Before\n", element_id: "progress_text", text_size: "notation" });
    expect(elements[1]).toMatchObject({ tag: "img", img_key: "img_progress" });
    expect(elements[2]).toMatchObject({ tag: "markdown", content: "\nAfter", text_size: "notation" });
    expect(elements.filter((element: Record<string, unknown>) => element.element_id === "progress_text")).toHaveLength(1);
    expect(elements[3].elements).toEqual([expect.objectContaining({ tag: "img", img_key: "img_progress" })]);
    expect(prepared.body.elements[1].value).toEqual(callback);
    expect(JSON.stringify(card)).toBe(original);
    if (operation !== "update") expect(body.uuid).toBe("image-uuid");
    if (operation === "reply") expect(body.reply_in_thread).toBe(true);
  });

  test("uploads commentary screenshots in rendered thinking cards without losing Stop and Preview", async () => {
    const imagePath = createImage("authorization-status.png");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, data: { image_key: "img_authorization" } }))
      .mockResolvedValueOnce(response({ code: 0 }));
    globalThis.fetch = fetchMock;
    const state = createTurnViewState("session", "turn", Date.now());
    state.status = "running";
    state.activities = [{ kind: "assistant", id: "commentary:screenshot", text: `Before\n![Authorization](${markdownPath(imagePath)})\nAfter` }];
    const card = new CardRenderer().renderTurn(state, "https://example.com/preview");
    expect(JSON.stringify(card)).toContain(markdownPath(imagePath));
    await new FeishuMessageClient(config(), logger()).updateInteractiveCard("om_progress", card);
    const body = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    expect(body.content).toContain('"img_key":"img_authorization"');
    expect(body.content).toContain("Before");
    expect(body.content).toContain("After");
    expect(body.content).toContain('"action":"turn_cancel"');
    expect(body.content).toContain("https://example.com/preview");
    expect(body.content).not.toContain(markdownPath(imagePath));
  });

  test("prepares scalar and legacy Markdown fields without changing their component shape", async () => {
    const imagePath = createImage("legacy.png");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, data: { image_key: "img_legacy" } }))
      .mockResolvedValueOnce(response({ code: 0, data: { message_id: "om_legacy" } }));
    globalThis.fetch = fetchMock;
    const content = `Before\n![Screenshot](${markdownPath(imagePath)})\nAfter`;
    await new FeishuMessageClient(config(), logger()).sendInteractiveCard("chat_id:c1", { elements: [
      { tag: "div", text: { tag: "lark_md", content } },
      { tag: "note", elements: [{ tag: "lark_md", content, text_size: "notation" }] },
      { tag: "div", text: { tag: "markdown", content } },
    ] });
    const body = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    expect(JSON.parse(body.content).elements).toEqual([
      { tag: "div", text: { tag: "lark_md", content: "Before\n![Screenshot](img_legacy)\nAfter" } },
      { tag: "note", elements: [{ tag: "lark_md", content: "Before\n![Screenshot](img_legacy)\nAfter", text_size: "notation" }] },
      { tag: "div", text: { tag: "markdown", content: "Before\n![Screenshot](img_legacy)\nAfter" } },
    ]);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).includes("/im/v1/images"))).toHaveLength(1);
  });

  test.each(["missing", "upload-failed"] as const)("degrades images in ordinary progress cards when %s", async (failure) => {
    const imagePath = createImage("progress-unavailable.png");
    if (failure === "missing") fs.unlinkSync(imagePath);
    const fetchMock = vi.fn().mockResolvedValueOnce(response({ code: 0, tenant_access_token: "token", expire: 7200 }));
    if (failure === "upload-failed") fetchMock.mockResolvedValueOnce(response({ code: 234001, msg: "bad image" }));
    fetchMock.mockResolvedValueOnce(response({ code: 0 }));
    globalThis.fetch = fetchMock;
    await new FeishuMessageClient(config(), logger()).updateInteractiveCard("om_progress", {
      body: { elements: [{ tag: "markdown", content: `Before\n![Screenshot](${markdownPath(imagePath)})\nAfter` }] },
    });
    const body = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    expect(body.content).toContain(failure === "missing" ? "图片不可用：Screenshot" : "图片上传失败：Screenshot");
    expect(body.content).toContain("Before");
    expect(body.content).toContain("After");
    expect(body.content).not.toContain("![");
  });

  test("shares cached uploads across progress cards, replies and final answers", async () => {
    const imagePath = createImage("shared.png");
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("tenant_access_token")) return response({ code: 0, tenant_access_token: "token", expire: 7200 });
      if (url.includes("/im/v1/images")) return response({ code: 0, data: { image_key: "img_shared" } });
      return response({ code: 0, data: { message_id: "om_shared" } });
    });
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const content = `![Shared](${markdownPath(imagePath)})`;
    const card = { body: { elements: [{ tag: "markdown", content }] } };
    await client.sendInteractiveCard("chat_id:c1", card);
    await client.updateInteractiveCard("om_shared", card);
    await client.replyMarkdown("chat_id:c2", { messageId: "anchor", replyInThread: true }, content);
    await client.sendMarkdown("chat_id:c3", content);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).includes("/im/v1/images"))).toHaveLength(1);
    for (const [, options] of fetchMock.mock.calls.filter(call => String(call[0]).includes("/im/v1/messages"))) {
      const body = JSON.parse(String(options.body));
      expect(body.content).toContain('"img_key":"img_shared"');
      expect(body.content).not.toContain(markdownPath(imagePath));
    }
  });

  test.each(["send", "reply", "update"] as const)("uploads local Markdown images in status sections on %s without losing controls", async (operation) => {
    const imagePath = createImage("status-result.png");
    const markdown = `结果前文\n![结果截图](${markdownPath(imagePath)})\n结果后文`;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_status_result" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_status" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const card = new CardRenderer().renderSectionsCard("Agent 状态", [
      { title: "指定任务", lines: ["只读状态"] },
      { title: "最终结果", lines: [markdown] },
      { title: "执行详情", lines: [markdown], collapsible: true, elementId: "status_execution_details" },
    ], [{ text: "Refresh", value: { action: "session_status_refresh", sessionId: "target" } }]);
    if (operation === "send") await client.sendInteractiveCard("chat_id:c1", card, "status-uuid");
    else if (operation === "reply") await client.replyInteractiveCard("chat_id:c1", { messageId: "anchor", replyInThread: true }, card, "status-uuid");
    else await client.updateInteractiveCard("om_status", card);

    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/im/v1/images"))).toHaveLength(1);
    const body = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { content: string; reply_in_thread?: boolean; uuid?: string };
    const prepared = JSON.parse(body.content) as { body: { elements: Array<Record<string, unknown>> } };
    expect(prepared.body.elements).toContainEqual(expect.objectContaining({ tag: "img", img_key: "img_status_result" }));
    expect(prepared.body.elements.find((element) => element.tag === "collapsible_panel")).toMatchObject({
      element_id: "status_execution_details", expanded: false,
      elements: expect.arrayContaining([expect.objectContaining({ tag: "img", img_key: "img_status_result" })]),
    });
    expect(body.content).toContain("结果前文");
    expect(body.content).toContain("结果后文");
    expect(body.content).toContain('"action":"session_status_refresh"');
    expect(body.content).not.toContain("![");
    expect(body.content).not.toContain("__acp_local_markdown_images");
    expect(body.content).not.toContain(markdownPath(imagePath));
    expect(JSON.stringify(card)).toContain(markdownPath(imagePath));
    if (operation === "reply") {
      expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/messages/anchor/reply");
      expect(body.reply_in_thread).toBe(true);
    }
    if (operation !== "update") expect(body.uuid).toBe("status-uuid");
  });

  test.each(["missing", "upload-failed"] as const)("keeps status cards readable when their Markdown image is %s", async (failure) => {
    const imagePath = createImage("status-unavailable.png");
    if (failure === "missing") fs.unlinkSync(imagePath);
    const testLogger = logger();
    const fetchMock = vi.fn().mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }));
    if (failure === "upload-failed") fetchMock.mockResolvedValueOnce(response({ code: 234001, msg: "bad image" }));
    fetchMock.mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_status" } }));
    globalThis.fetch = fetchMock;
    const card = new CardRenderer().renderSectionsCard("Agent 状态", [{
      title: "最终结果", lines: [`结论\n![截图](${markdownPath(imagePath)})\n后续说明`],
    }]);
    await expect(new FeishuMessageClient(config(), testLogger).sendInteractiveCard("chat_id:c1", card)).resolves.toBe("om_status");
    const sent = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as { content: string };
    expect(sent.content).toContain(failure === "missing" ? "图片不可用：截图" : "图片上传失败：截图");
    expect(sent.content).toContain("结论");
    expect(sent.content).toContain("后续说明");
    expect(sent.content).not.toContain("![");
    expect(sent.content).not.toContain('"tag":"img"');
    expect(sent.content).not.toContain("__acp_local_markdown_images");
    if (failure === "upload-failed") expect(testLogger.warn).toHaveBeenCalledTimes(1);
  });

  test("preserves Markdown formatting, unique element IDs and native image keys", async () => {
    const imagePath = createImage("status-format.png");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_status" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_status" } }));
    globalThis.fetch = fetchMock;
    const unchanged = { tag: "markdown", content: "原生图片：![图](img_existing_key)" };
    const card = { schema: "2.0", body: { elements: [
      { tag: "markdown", content: `前文\n![图](${markdownPath(imagePath)})\n后文`, element_id: "status_result", text_size: "notation" },
      { tag: "markdown", content: " ", element_id: "empty_result" },
      unchanged,
      { tag: "button", text: { tag: "plain_text", content: "Refresh" }, value: { action: "refresh", groups: [["a", "b"]] } },
    ] } };
    await new FeishuMessageClient(config(), logger()).sendInteractiveCard("chat_id:c1", card);
    const sent = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as { content: string };
    const elements = (JSON.parse(sent.content) as { body: { elements: Array<Record<string, unknown>> } }).body.elements;
    expect(elements[0]).toMatchObject({ tag: "markdown", element_id: "status_result", text_size: "notation" });
    expect(elements[2]).toMatchObject({ tag: "markdown", content: "\n后文", text_size: "notation" });
    expect(elements.filter((element) => element.element_id === "status_result")).toHaveLength(1);
    expect(elements).toContainEqual({ tag: "markdown", content: " ", element_id: "empty_result" });
    expect(elements).toContainEqual(unchanged);
    expect(elements.at(-1)).toMatchObject({ value: { action: "refresh", groups: [["a", "b"]] } });
    expect(sent.content).not.toContain("__acp_local_markdown_images");
  });

  test("uploads view_image previews in cards once and reuses the image key on updates", async () => {
    const imagePath = createImage("view.png");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_view" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_view" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok" }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const card = {
      schema: "2.0",
      body: {
        elements: [{
          tag: "collapsible_panel",
          expanded: false,
          elements: [{
            tag: "img",
            img_key: "",
            __acp_local_image_path: imagePath,
            alt: { tag: "plain_text", content: "view_image 图片" },
            preview: true,
          }],
        }],
      },
    };

    await client.sendInteractiveCard("chat_id:c1", card);
    await client.updateInteractiveCard("om_view", card);

    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/im/v1/images"))).toHaveLength(1);
    const sent = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { content: string };
    const updated = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body)) as { content: string };
    for (const content of [sent.content, updated.content]) {
      expect(content).toContain('"img_key":"img_view"');
      expect(content).not.toContain("__acp_local_image_path");
    }
  });

  test("uploads a replacement image when the same file path has a newer modification time", async () => {
    const imagePath = createImage("replaced-view.png");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_old" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_replaced_view" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { image_key: "img_new" } }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok" }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), logger());
    const card = {
      schema: "2.0",
      body: {
        elements: [{
          tag: "img",
          img_key: "",
          __acp_local_image_path: imagePath,
          alt: { tag: "plain_text", content: "view_image 图片" },
          preview: true,
        }],
      },
    };

    await client.sendInteractiveCard("chat_id:c1", card);
    fs.writeFileSync(imagePath, "replacement image");
    const newer = new Date(Date.now() + 2_000);
    fs.utimesSync(imagePath, newer, newer);
    await client.updateInteractiveCard("om_replaced_view", card);

    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/im/v1/images"))).toHaveLength(2);
    const sent = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { content: string };
    const updated = JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body)) as { content: string };
    expect(sent.content).toContain('"img_key":"img_old"');
    expect(updated.content).toContain('"img_key":"img_new"');
  });

  test("keeps the tool card usable when a view_image preview cannot be uploaded", async () => {
    const imagePath = createImage("unavailable.png");
    const testLogger = logger();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 234001, msg: "bad image" }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_fallback" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), testLogger);

    await client.sendInteractiveCard("chat_id:c1", {
      schema: "2.0",
      body: {
        elements: [{
          tag: "collapsible_panel",
          elements: [{
            tag: "img",
            img_key: "",
            __acp_local_image_path: imagePath,
            alt: { tag: "plain_text", content: "view_image 图片" },
          }],
        }],
      },
    });

    const sent = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as { content: string };
    expect(sent.content).toContain("图片加载失败：view_image 图片");
    expect(sent.content).not.toContain("__acp_local_image_path");
    expect(testLogger.warn).toHaveBeenCalled();
  });

  test("sends the remaining answer with a visible notice when image upload fails", async () => {
    const imagePath = createImage("failed.png");
    const testLogger = logger();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", tenant_access_token: "token", expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 234001, msg: "bad image" }))
      .mockResolvedValueOnce(response({ code: 0, msg: "ok", data: { message_id: "om_fallback" } }));
    globalThis.fetch = fetchMock;
    const client = new FeishuMessageClient(config(), testLogger);

    await client.sendMarkdown("chat_id:c1", `答案 [失败截图](${markdownPath(imagePath)}) 继续`, "fallback-uuid");

    const messageBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as Record<string, unknown>;
    expect(String(messageBody.content)).toContain("图片上传失败：失败截图");
    expect(String(messageBody.content)).toContain("答案");
    expect(String(messageBody.content)).toContain("继续");
    expect(testLogger.warn).toHaveBeenCalled();
  });
});

function response(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Bad Request",
    json: async () => payload,
  };
}

function config(): AppConfig {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-client-data-"));
  temporaryDirectories.push(directory);
  return {
    feishu: { appId: "cli_app", appSecret: "secret" },
    storage: { sqlitePath: path.join(directory, "state.sqlite") },
  } as unknown as AppConfig;
}

function logger(): Logger {
  return { error: vi.fn(), warn: vi.fn() } as unknown as Logger;
}

function createImage(name: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-client-image-"));
  temporaryDirectories.push(directory);
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, "fake image");
  return filePath;
}

function markdownPath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}
