export class FileClient {
  constructor(client) {
    this.client = client;
  }
  read(input, signal) {
    return this.client.fetch(input, { cache: "no-store", signal });
  }
  async preview(input) {
    const url = new URL(input);
    url.searchParams.set("format", "workspace-json");
    const response = await this.read(url);
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json"))
      throw new Error("当前设备无法提供预览数据，请更新 AgentBot 或重新打开链接。");
    return { ...(await response.json()), diagramScriptPath: "/assets/mermaid.js" };
  }
}
