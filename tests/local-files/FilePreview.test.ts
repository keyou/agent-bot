import { Script } from "node:vm";
import * as zip from "@zip.js/zip.js";
import { parseHTML } from "linkedom";
import { expect, test, vi } from "vitest";
import { FILE_PREVIEW_SCRIPT } from "../../src/local-files/FilePreview.js";

test("ZIP preview opens implicit directories, renders text literally and handles damaged packages", async () => {
  const { document } = parseHTML('<html><body><div class="file-archive"></div></body></html>');
  const host = document.querySelector<HTMLElement>(".file-archive")!;
  const viewer = new Script(FILE_PREVIEW_SCRIPT + '\nnew ArchivePreview(host,"example.whl","/original")')
    .runInNewContext({ document, host, window:{zip}, AbortController, Intl, Blob, WritableStream, TextDecoder, Uint8Array }) as {
      load(url: undefined, file: Blob): Promise<void>;
    };
  const writer = new zip.ZipWriter(new zip.BlobWriter(), {useWebWorkers:false});
  const text = "<script>unsafe()</script>中文";
  await writer.add("示例/module.py", new zip.TextReader(text));
  await writer.add("data.bin", new zip.Uint8ArrayReader(new Uint8Array([0,8,0])));
  await viewer.load(undefined, await writer.close());
  const click = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!.click();
  expect(host.querySelector(".archive-name")?.textContent).toBe("示例");
  click(".archive-folder");
  click(".archive-row");
  await vi.waitFor(() => expect(host.querySelector(".archive-code")?.textContent).toBe(text));
  expect(host.querySelector("script")).toBeNull();
  click("button.archive-crumb");
  click(".archive-row:not(.archive-folder)");
  await vi.waitFor(() => expect(host.querySelector<HTMLAnchorElement>(".file-download")?.download).toBe("data.bin"));
  await viewer.load(undefined, new Blob(["broken"]));
  expect(host.querySelector(".file-download")?.getAttribute("href")).toBe("/original");
});
