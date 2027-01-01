import { build, Platform } from "electron-builder";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { parse } from "yaml";

const config = parse(fs.readFileSync("electron-builder.yml", "utf8"));
const signed = process.env.DESKTOP_RELEASE === "1" && process.platform !== "linux";
if (signed) {
  if (!process.env.CSC_LINK || !process.env.DESKTOP_FEED) throw Error("Missing release certificate or update feed");
  if (
    process.platform === "darwin" &&
    (!process.env.APPLE_ID || !process.env.APPLE_TEAM_ID || !process.env.APPLE_APP_SPECIFIC_PASSWORD)
  )
    throw Error("Missing notarization credentials");
  const url = new URL(process.env.DESKTOP_FEED);
  if (url.protocol !== "https:" || url.password || url.username || url.hash || url.search)
    throw Error("Expected HTTPS release feed");
  config.publish.url = url.href;
  config.forceCodeSigning = true;
} else {
  config.mac.notarize = false;
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
}
const variant = process.env.AGENTBOT_INCLUDE_HOST === "1" ? "complete" : "client";
config.extraMetadata = { desktopUpdates: signed, desktopEdition: variant };
config.artifactName = config.artifactName.replace("Workspace-", "Workspace-" + variant + "-");
config.directories.output = "out/" + variant;
await build({ targets: Platform.current().createTarget(), config, publish: "never" });
const sums = [];
for (const file of fs.readdirSync(config.directories.output)) {
  if (!/\.(exe|dmg|zip|AppImage|blockmap|yml)$/.test(file) || file.startsWith("builder-")) continue;
  const hash = createHash("sha256");
  for await (const data of fs.createReadStream(path.join(config.directories.output, file))) hash.update(data);
  sums.push(hash.digest("hex") + "  " + file);
}
if (!sums.length) throw Error("No installers were built");
fs.writeFileSync(path.join(config.directories.output, "SHA256SUMS"), sums.sort().join("\n") + "\n");
