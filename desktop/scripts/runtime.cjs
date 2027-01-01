const fs = require("node:fs");
const path = require("node:path");
module.exports = async function (context) {
  if (context.electronPlatformName === "win32" && context.targets.some((target) => target.name === "nsis")) {
    const { prepareSetup } = await import("../installer/build.mjs");
    await prepareSetup(context);
  }
  if (process.env.AGENTBOT_INCLUDE_HOST !== "1") return;
  const resources =
    context.electronPlatformName === "darwin"
      ? path.join(context.appOutDir, context.packager.appInfo.productFilename + ".app", "Contents", "Resources")
      : path.join(context.appOutDir, "resources");
  if (!fs.existsSync("bundle/runtime.json")) throw new Error("Run npm run bundle first.");
  await fs.promises.cp("bundle", path.join(resources, "host"), { recursive: true, verbatimSymlinks: true });
};
