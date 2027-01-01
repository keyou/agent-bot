import type { Server } from "node:net";
import { once } from "node:events";
import { isBrowserPortAllowed } from "./browserPort.js";

export async function listenLoopback(server: Server) {
  for (;;) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address && typeof address !== "string" && isBrowserPortAllowed(address.port)) return address.port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
