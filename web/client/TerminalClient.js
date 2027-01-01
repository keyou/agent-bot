export class TerminalClient {
  constructor(client, base) {
    this.client = client;
    this.base = base;
  }
  post(route, data, signal) {
    return this.client.fetch(this.base + "/api/" + route, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal,
    });
  }
  socket() {
    return this.client.socket(this.base + "/socket");
  }
}
