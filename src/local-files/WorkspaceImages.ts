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

export const WORKSPACE_PNG_HEADER_BYTES = 64 * 1024;

export function workspacePngDisplaySize(view: DataView): [number, number] | undefined {
  if (view.byteLength < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a
    || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return;
  const width = view.getUint32(16), height = view.getUint32(20);
  if (!width || !height || Math.max(width, height) > 1_000_000) return;
  for (let offset = 33; offset + 12 <= view.byteLength;) {
    const length = view.getUint32(offset), type = view.getUint32(offset + 4), data = offset + 8;
    if (type === 0x49444154 || type === 0x49454e44 || data + length + 4 > view.byteLength) return;
    if (type === 0x70485973) { // pHYs specifies physical density when its unit is meters.
      if (length !== 9 || view.getUint8(data + 8) !== 1) return;
      const pixelsPerMeter = view.getUint32(data);
      if (pixelsPerMeter !== view.getUint32(data + 4)) return;
      const dpi = Math.round(pixelsPerMeter * 0.0254);
      if (dpi <= 96) return;
      return [Math.max(1, Math.round(width * 96 / dpi)), Math.max(1, Math.round(height * 96 / dpi))];
    }
    offset = data + length + 4;
  }
}

export const WORKSPACE_IMAGE_CLIENT_SCRIPT = `const workspacePngHeaderBytes = ${WORKSPACE_PNG_HEADER_BYTES};
const workspacePngDisplaySize = ${workspacePngDisplaySize.toString()};\n`;
