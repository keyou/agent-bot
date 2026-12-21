import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

export const appIconSizes = [32, 48, 64, 96, 128, 192, 256, 384, 512, 1024];
const faviconSizes = [16, 24, 32, 48, 64, 128, 256];

export function rasterizeAppIcon(source, size) {
  return sharp(source, { density: 72 * size / 200 }).resize(size, size).png();
}

export async function buildAppIcons(directory) {
  const rasterize = size => rasterizeAppIcon('assets/kaka.svg', size);
  await fs.mkdir(directory, { recursive: true });
  await Promise.all([...appIconSizes, 180].map(size => rasterize(size)
    .toFile(path.join(directory, 'app-icon-' + (size === 180 ? 'touch' : size) + '.png'))));

  // Rasterize each compatibility size directly from the vector artwork.
  const frames = await Promise.all(faviconSizes.map(size => rasterize(size).toBuffer()));
  const header = Buffer.alloc(6 + frames.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach((frame, index) => {
    const entry = 6 + index * 16, size = faviconSizes[index];
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(frame.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += frame.length;
  });
  await fs.writeFile(path.join(directory, 'agent-bot.ico'), Buffer.concat([header, ...frames]));
}
