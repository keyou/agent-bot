import * as zip from "@zip.js/zip.js";
import { gzipSync } from "node:zlib";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

async function fixture(name: string) {
  const { document } = parseHTML('<html><body><div class="file-archive"></div></body></html>');
  const host = document.querySelector<HTMLElement>(".file-archive")!;
  vi.stubGlobal("document", document); vi.stubGlobal("window", {zip});
  // @ts-expect-error The browser module is JavaScript; type its test boundary below.
  const { ArchivePreview } = await import("../../assets/archive-preview.js") as {
    ArchivePreview: new (host: HTMLElement, name: string, download: string) => {load(url?: string, file?: Blob): Promise<void>; cancel(): void};
  };
  const viewer = new ArchivePreview(host, name, "/original");
  const click = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!.click();
  return {host,viewer,click};
}

test("ZIP preview opens implicit directories, renders text literally and handles damaged packages", async () => {
  const { host, viewer, click } = await fixture("example.whl");
  const writer = new zip.ZipWriter(new zip.BlobWriter(), {useWebWorkers:false});
  const text = "def example():\n    return '<script>unsafe()</script>中文'\n";
  await writer.add("示例/module.py", new zip.TextReader(text));
  await writer.add("data.bin", new zip.Uint8ArrayReader(new Uint8Array([0,8,0])));
  await viewer.load(undefined, await writer.close());
  expect(host.querySelector(".archive-name")?.textContent).toBe("示例");
  expect(host.querySelector(".archive-folder > svg.workspace-icon")).not.toBeNull();
  click(".archive-folder");
  expect(host.querySelector(".archive-row > .file-icon")?.getAttribute("data-type")).toBe("python");
  click(".archive-row");
  await vi.waitFor(() => expect(host.querySelector(".archive-code")?.textContent).toBe(text));
  expect(host.querySelector(".archive-code .hljs-keyword")?.textContent).toBe("def");
  expect(host.querySelector("script")).toBeNull();
  click("button.archive-crumb");
  click(".archive-row:not(.archive-folder)");
  await vi.waitFor(() => expect(host.querySelector<HTMLAnchorElement>(".file-download")?.download).toBe("data.bin"));
  await viewer.load(undefined, new Blob(["broken"]));
  expect(host.querySelector(".file-download")?.getAttribute("href")).toBe("/original");
});

function tarEntry(name: string, content: string | Buffer, type = "0") {
  const bytes = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(bytes.length.toString(8).padStart(11,"0"),124);
  header.fill(32,148,156);
  header.write(type,156);
  header.write("ustar",257);
  header.write(header.reduce((a,b) => a+b,0).toString(8).padStart(6,"0")+"\0 ",148);
  return Buffer.concat([header,bytes,Buffer.alloc((512-bytes.length%512)%512)]);
}

test("TGZ uses workspace file types and highlights source without interpreting file contents as HTML", async () => {
  const {host,viewer,click} = await fixture("package.tgz");
  const files = [
    ["admin.example.yaml","config","host: localhost\nport: 1423\n",".hljs-number"],
    ["package.json","package",'{"name":"<img src=x>"}',".hljs-string"],
    ["index.ts","typescript","export const value: number = 3;",".hljs-keyword"],
    ["README.md","readme","# Documentation\n",".hljs-section"],
    ["LICENSE","license","<b>Example</b>",""],
    ["data.unknown","file","<script>unsafe()</script>",""],
    ["large.js","javascript","const text = '"+"文".repeat(180000)+"';",""],
  ] as const;
  const data = Buffer.concat([...files.map(([name,,text]) => tarEntry("package/"+name,text)),Buffer.alloc(1024)]);
  await viewer.load(undefined,new Blob([new Uint8Array(gzipSync(data))]));
  click(".archive-folder");
  for (const [name,type,text,token] of files) {
    const row = [...host.querySelectorAll<HTMLButtonElement>(".archive-row")].find(item => item.querySelector(".archive-name")?.textContent === name)!;
    expect(row.querySelector("svg.file-icon")?.getAttribute("data-type")).toBe(type);
    row.click();
    await vi.waitFor(() => expect(host.querySelector(".archive-code")?.textContent).toBe(text));
    if (token) expect(host.querySelector(".archive-code "+token)).not.toBeNull();
    else expect(host.querySelector(".archive-code *")).toBeNull();
    expect(host.querySelector("script,img")).toBeNull();
    host.querySelectorAll<HTMLButtonElement>("button.archive-crumb")[1]!.click();
  }
});

test("TGZ streams a local draft, respects long names, skips links and displays text literally", async () => {
  const {host,viewer,click} = await fixture("draft.TGZ");
  const long = "目录/"+"中文".repeat(40)+".txt";
  const pair = " path="+long+"\n";
  const data = Buffer.concat([
    tarEntry("./","", "5"), tarEntry("./目录/","", "5"), tarEntry("symlink","", "2"),
    tarEntry("PaxHeader",String(Buffer.byteLength(pair)+3)+pair,"x"),
    tarEntry("short","<script>示例</script>"),
    tarEntry("././@LongLink","目录/示例.bin\0","L"),tarEntry("short2",Buffer.from([0,1])),
    Buffer.alloc(1024),
  ]);
  const file = new Blob([new Uint8Array(gzipSync(data))]);
  vi.spyOn(file,"arrayBuffer").mockRejectedValue(new Error("Do not buffer the archive"));
  await viewer.load(undefined,file);
  expect([...host.querySelectorAll(".archive-name")].map(node => node.textContent)).toEqual(["目录"]);
  click(".archive-folder");
  const entries = [...host.querySelectorAll<HTMLButtonElement>(".archive-row")];
  expect(entries).toHaveLength(2);
  entries.find(row => row.textContent!.includes(long.split("/")[1]!))!.click();
  await vi.waitFor(() => expect(host.querySelector(".archive-code")?.textContent).toBe("<script>示例</script>"));
  expect(host.querySelector("script")).toBeNull();
  host.querySelectorAll<HTMLButtonElement>("button.archive-crumb")[1]!.click();
  [...host.querySelectorAll<HTMLButtonElement>(".archive-row")].find(row => row.textContent!.includes(".bin"))!.click();
  await vi.waitFor(() => expect(decodeURIComponent(host.querySelector<HTMLAnchorElement>(".file-download")?.download ?? "")).toBe("示例.bin"));
});

test("TGZ can browse and read an early file before the remote stream ends and cancels both reads", async () => {
  const {host,viewer,click} = await fixture("remote.tar.gz");
  const data = gzipSync(Buffer.concat([tarEntry("first.txt","early"),tarEntry("later",Buffer.alloc(100000)),Buffer.alloc(1024)]),{level:0});
  const cancel = vi.fn();
  const fetch = vi.fn(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(data.subarray(0,32768)); },
    cancel,
  })));
  vi.stubGlobal("fetch",fetch);
  const loading = viewer.load("/archive");
  await vi.waitFor(() => expect(host.querySelector(".archive-name")?.textContent).toBe("first.txt"));
  click(".archive-row");
  await vi.waitFor(() => expect(host.querySelector(".archive-code")?.textContent).toBe("early"));
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  viewer.cancel();
  await loading;
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
});

test("TGZ skips oversized payloads, reuses small compressed responses and rejects invalid archives", async () => {
  const {host,viewer,click} = await fixture("remote.tgz");
  const data = gzipSync(Buffer.concat([tarEntry("large",Buffer.alloc(17*1024*1024)),tarEntry("small.txt","after"),Buffer.alloc(1024)]));
  const fetch = vi.fn(async () => new Response(new Uint8Array(data)));
  vi.stubGlobal("fetch",fetch);
  await viewer.load("/archive");
  click(".archive-row");
  expect(host.textContent).toContain("16 MiB");
  click("button.archive-crumb");
  host.querySelectorAll<HTMLButtonElement>(".archive-row")[1]!.click();
  await vi.waitFor(() => expect(host.querySelector(".archive-code")?.textContent).toBe("after"));
  expect(fetch).toHaveBeenCalledOnce();
  for (const invalid of [data.subarray(0,data.length-4),gzipSync(Buffer.alloc(1024,1)),gzipSync(tarEntry("broken","abc").subarray(0,512))]) {
    const broken = await fixture("broken.tgz");
    await broken.viewer.load(undefined,new Blob([new Uint8Array(invalid)]));
    expect(broken.host.querySelector(".file-download")?.getAttribute("href")).toBe("/original");
  }
});
