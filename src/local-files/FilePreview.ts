import fs from "node:fs";

export const VIDEO_CONTENT_TYPES = new Map([
  [".mp4", "video/mp4"], [".m4v", "video/mp4"], [".webm", "video/webm"],
  [".mov", "video/quicktime"], [".ogv", "video/ogg"], [".mkv", "video/x-matroska"],
  [".avi", "video/x-msvideo"], [".mpeg", "video/mpeg"], [".mpg", "video/mpeg"],
  [".3gp", "video/3gpp"], [".3g2", "video/3gpp2"], [".flv", "video/x-flv"],
  [".wmv", "video/x-ms-wmv"], [".m2ts", "video/mp2t"], [".vob", "video/mpeg"],
]);

export const ZIP_EXTENSIONS = [".zip", ".zipx", ".whl", ".egg", ".pyz", ".jar", ".war", ".ear", ".apk", ".aab", ".aar", ".ipa",
  ".xpi", ".vsix", ".nupkg", ".epub", ".cbz", ".kmz", ".odt", ".ods", ".odp", ".docx", ".xlsx", ".pptx", ".npz"];

export const FILE_PREVIEW_SCRIPT = `\nconst workspaceVideoTypes = new Map(${JSON.stringify([...VIDEO_CONTENT_TYPES])});
const workspaceZipExtensions = new Set(${JSON.stringify(ZIP_EXTENSIONS)});\n`
  + fs.readFileSync(new URL("../../assets/archive-preview.js", import.meta.url), "utf8") + "\n"
  + fs.readFileSync(new URL("../../assets/file-preview.js", import.meta.url), "utf8") + "\n";
export const FILE_PREVIEW_CSS = fs.readFileSync(new URL("../../assets/file-preview.css", import.meta.url), "utf8");

export function hasZipSignature(bytes: Buffer): boolean {
  return bytes.length >= 4 && [0x04034b50, 0x06054b50].includes(bytes.readUInt32LE());
}
