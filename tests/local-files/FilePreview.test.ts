import * as zip from "@zip.js/zip.js";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

test("ZIP preview opens implicit directories, renders text literally and handles damaged packages", async () => {
  const { document } = parseHTML('<html><body><div class="file-archive"></div></body></html>');
  const host = document.querySelector<HTMLElement>(".file-archive")!;
  vi.stubGlobal("document", document); vi.stubGlobal("window", {zip});
  // @ts-expect-error The browser module is JavaScript; type its test boundary below.
  const { ArchivePreview } = await import("../../assets/archive-preview.js") as {
    ArchivePreview: new (host: HTMLElement, name: string, download: string) => {load(url: undefined, file: Blob): Promise<void>};
  };
  const viewer = new ArchivePreview(host, "example.whl", "/original");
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
