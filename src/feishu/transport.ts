import type { AppConfig } from "../config/schema.js";

type FeishuTransportConfig = Pick<
  AppConfig["feishu"],
  "appId" | "appSecret"
>;

export function requireServerFeishuTransport(config: FeishuTransportConfig): "sdk" | "disabled" {
  if (!config.appId && !config.appSecret) return "disabled";
  if (!config.appId || !config.appSecret) {
    throw new Error(
      "Lark credentials are incomplete. Configure both appId and appSecret, or remove both to run locally.",
    );
  }
  return "sdk";
}
