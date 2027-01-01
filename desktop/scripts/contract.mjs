import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
copyFileSync("../src/protocol/DesktopContract.ts", "src/DesktopContract.ts");
copyFileSync("../src/config/paths.ts", "src/profilePaths.ts");
copyFileSync("../src/utils/browserPort.ts", "src/browserPort.ts");

for (const file of ["WorkspaceAttachments", "StreamLimits"])
  copyFileSync("../src/protocol/" + file + ".ts", "src/" + file + ".ts");

copyFileSync("../src/utils/loopback.ts", "src/loopback.ts");
writeFileSync(
  "src/ProfileVault.ts",
  readFileSync("../src/connection/ProfileVault.ts", "utf8").replace(
    "../protocol/DesktopContract.js",
    "./DesktopContract.js",
  ),
);
writeFileSync(
  "src/ProfileCloud.ts",
  readFileSync("../src/connection/ProfileCloud.ts", "utf8")
    .replace("../utils/loopback.js", "./loopback.js")
    .replace("../protocol/DesktopContract.js", "./DesktopContract.js"),
);
copyFileSync("../src/protocol/Lan.ts", "src/Lan.ts");
writeFileSync(
  "src/LanClient.ts",
  readFileSync("../src/connection/LanClient.ts", "utf8").replace("../protocol/Lan.js", "./Lan.js"),
);
