import { readSearchEvents } from "../../assets/workspace-search.js";

// A task request is relative to one Workspace session, including streamed search results.
export class TaskClient {
  constructor(client, base) {
    this.client = client;
    this.base = base;
  }
  async request(route, { params, body, upload, onResults, onHeaders }, signal, csrf) {
    const url = this.client.url(this.base + route);
    for (const [name, value] of Object.entries(params || {}))
      if (value !== undefined) url.searchParams.set(name, value);
    const init = { cache: "no-store", signal };
    if (body !== undefined)
      Object.assign(init, {
        method: "POST",
        headers: { "content-type": "application/json", "x-workspace-csrf": csrf || "" },
        body: JSON.stringify(body),
      });
    if (upload) init.onUploadProgress = upload.track(init.body, (body.attachments ?? body).files);
    if (!onResults) return this.client.readJson(url, init, onHeaders);
    url.searchParams.set("stream", "1");
    const response = await this.client.fetch(url, init);
    if (!response.ok || !response.headers.get("content-type")?.includes("application/x-ndjson"))
      return { response, data: await response.json() };
    const data = await readSearchEvents(response, signal, (event) => {
      if (event.type === "results") onResults(event.data);
    });
    signal.throwIfAborted();
    return { response, data };
  }
  subscribe(page) {
    const url = this.client.url(this.base + "/events");
    url.searchParams.set("page", page);
    url.searchParams.set("delta", "1");
    return this.client.events(url, { status: true });
  }
}
