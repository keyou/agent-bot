// These are passive raster formats supported by both Workspace and App Server.
export function workspaceImageExtension(bytes: Buffer): string | undefined {
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    && bytes.toString("ascii", 12, 16) === "IHDR") return ".png";
  if (bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    && bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) > 2) return ".jpg";
  if (bytes.length >= 14 && /^(?:GIF87a|GIF89a)$/u.test(bytes.toString("ascii", 0, 6))) return ".gif";
  if (bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
    && ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("ascii", 12, 16))) return ".webp";
}
