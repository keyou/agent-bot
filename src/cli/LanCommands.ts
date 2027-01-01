import { parseArgs } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { z } from "zod";
import { agentBotHome } from "../config/paths.js";
import { loadConfig } from "../config/loadConfig.js";
import { controlEndpoint } from "./controlProtocol.js";
import { sendControlRequest } from "./LocalControlClient.js";
import { lanCommand } from "../protocol/Lan.js";

const usage =
  "agentbot lan enable --host <private-ip> [--port <port>] [--cert <file> --key <file> --hostname <dns>] | status | invite [--browser] [--output <file.png>] [--json] | approve <id> | revoke <id> | disable";
export async function manageLan(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      host: { type: "string" },
      port: { type: "string" },
      cert: { type: "string" },
      key: { type: "string" },
      hostname: { type: "string" },
      output: { type: "string" },
      browser: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const [op, id] = positionals;
  const parsed = lanCommand.safeParse(
    op === "enable"
      ? {
          op,
          options: {
            host: values.host,
            port: Number(values.port ?? 0),
            hostname: values.hostname,
            cert: values.cert && path.resolve(values.cert),
            key: values.key && path.resolve(values.key),
          },
        }
      : id
        ? { op, id }
        : { op },
  );
  if (!parsed.success || positionals.length > 2 || (op === "enable" && id)) throw Error(usage);
  const endpoint = controlEndpoint(loadConfig().storage.sqlitePath);
  const source = path.join(agentBotHome(), "data", "desktop.json");
  if (!fs.existsSync(source)) throw Error("请先启动当前 Profile 的 AgentBot 服务");
  const { proof } = z
    .object({ endpoint: z.literal(endpoint), proof: z.string().length(43) })
    .parse(JSON.parse(fs.readFileSync(source, "utf8")));
  const result = await sendControlRequest(endpoint, { action: "lan", command: parsed.data, proof }, 30000);
  if (!result.ok) throw Error(result.message || "无法管理局域网连接");
  const info = z
    .object({ link: z.string().optional(), browserLink: z.string().optional() })
    .passthrough()
    .parse(result.data);
  if (op === "invite" && !values.json) {
    const link = values.browser ? info.browserLink : info.link;
    if (!link) throw Error("浏览器配对需启用受信任的 HTTPS 证书。");
    const qr = await import("qrcode");
    if (values.output)
      fs.writeFileSync(path.resolve(values.output), await qr.default.toBuffer(link, { width: 800 }), {
        flag: "wx",
        mode: 0o600,
      });
    else process.stdout.write(await qr.default.toString(link, { type: "terminal", small: true }));
    process.stdout.write(
      "\n" + link + "\n有效期 5 分钟。核对配对申请后使用 agentbot lan approve <id> 授予完整工作台权限。\n",
    );
  } else process.stdout.write(JSON.stringify(info) + "\n");
}
