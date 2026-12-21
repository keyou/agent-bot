import sharp from "sharp";
import { HttpError } from "./HttpSecurity.js";
let decoding = 0;
export async function normalizeAvatar(encoded: string): Promise<Buffer> {
  if (encoded.length > 1400_000 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) throw new HttpError(400, "头像必须是小于 1 MB 的图片。");
  if (decoding >= 2) throw new HttpError(429, "头像处理繁忙，请稍后重试。");
  decoding++;
  try {
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length > 1024 * 1024) throw new Error("size");
    const image = sharp(bytes, { limitInputPixels: 16_000_000, animated: false, failOn: "warning" });
    const meta = await image.metadata();
    if (!["png", "jpeg", "webp", "gif", "avif"].includes(meta.format ?? "")) throw new Error("format");
    return await image.rotate().resize(256, 256, { fit: "cover", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  } catch { throw new HttpError(400, "无法读取头像，请使用 PNG、JPEG、WebP、GIF 或 AVIF 图片。"); }
  finally { decoding--; }
}
