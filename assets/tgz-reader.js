export const isTgz = name => /\.(?:tgz|tar\.gz)$/iu.test(name);
const block = 512;
const decoder = new TextDecoder();
const invalid = () => { throw new Error('Invalid or unsupported TAR archive'); };
const field = bytes => {
  const nul = bytes.indexOf(0);
  return decoder.decode(nul < 0 ? bytes : bytes.subarray(0,nul));
};

function number(bytes) {
  if (bytes[0] === 0x80) {
    let value = 0;
    for (const byte of bytes.subarray(1)) value = value*256+byte;
    if (!Number.isSafeInteger(value)) invalid();
    return value;
  }
  const value = field(bytes).trim();
  if (!/^[0-7]+$/u.test(value)) invalid();
  return parseInt(value,8);
}

// PAX lengths count bytes, including the length field and the final newline.
function readPax(bytes,extra) {
  for (let start = 0; start < bytes.length;) {
    const space = bytes.indexOf(32,start);
    if (space <= start || space-start > 10) invalid();
    const end = start+Number(decoder.decode(bytes.subarray(start,space)));
    if (!Number.isSafeInteger(end) || end <= space+2 || bytes[end-1] !== 10) invalid();
    const pair = decoder.decode(bytes.subarray(space+1,end-1));
    if (pair.startsWith('path=')) extra.path = pair.slice(5);
    if (pair.startsWith('size=')) {
      extra.size = Number(pair.slice(5));
      if (!Number.isSafeInteger(extra.size) || extra.size < 0) invalid();
    }
    if (pair.startsWith('GNU.sparse.')) extra.sparse = true;
    start = end;
  }
}

// Only headers, extended names and the selected entry need contiguous storage.
async function* scan(stream,signal) {
  const reader = stream.pipeThrough(new DecompressionStream('gzip'),{signal}).getReader();
  let chunk = new Uint8Array(), offset = 0;
  async function take(length,skip = false) {
    const result = skip ? undefined : new Uint8Array(length);
    for (let written = 0; written < length;) {
      if (offset === chunk.length) {
        const next = await reader.read();
        if (next.done) invalid();
        chunk = next.value;
        offset = 0;
      }
      const n = Math.min(length-written,chunk.length-offset);
      if (!skip) result.set(chunk.subarray(offset,offset+n),written);
      offset += n;
      written += n;
    }
    return result;
  }

  try {
    let extra = {}, nameBytes = 0;
    for (let index = 0; ; index++) {
      signal.throwIfAborted();
      const header = await take(block);
      if (header.every(byte => !byte)) {
        // Drain the padding so gzip can validate its trailer.
        while (!(await reader.read()).done) { /* discard */ }
        return;
      }
      if (index >= 200000) invalid();
      const checksum = number(header.subarray(148,156));
      header.fill(32,148,156);
      if (header.reduce((sum,byte) => sum+byte,0) !== checksum) invalid();
      const type = String.fromCharCode(header[156] || 48);
      const size = number(header.subarray(124,136));
      if (type === 'x' || type === 'L') {
        if (size > 1024*1024) invalid();
        const data = await take(size);
        if (type === 'x') readPax(data,extra);
        else extra.path = field(data);
        await take((block-size%block)%block,true);
        continue;
      }
      const meta = type === 'g' || type === 'K';
      const length = meta ? size : extra.size ?? size;
      if (!extra.sparse && (type === '0' || type === '5' || type === '7')) {
        const prefix = header[262] === 0 && field(header.subarray(257,262)) === 'ustar' ? field(header.subarray(345,500)) : '';
        const filename = extra.path ?? (prefix ? prefix+'/' : '')+field(header.subarray(0,100));
        nameBytes += filename.length*2;
        if (!filename || filename.includes('\0') || nameBytes > 32*1024*1024) invalid();
        yield {index,filename,directory:type === '5' || filename.endsWith('/'),uncompressedSize:length,take};
      }
      if (!meta) extra = {};
      await take(length,true);
      await take((block-length%block)%block,true);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export class TgzReader {
  constructor(url,file) {
    this.url = url;
    this.file = file;
  }

  async stream(signal,indexing) {
    if (this.file) return this.file.stream();
    const response = await fetch(this.url,{signal});
    if (!response.ok || !response.body) throw new Error('Archive unavailable');
    if (!indexing) return response.body;
    // Small remote packages can be replayed locally. Never buffer a large package.
    let bytes = 0, chunks = [];
    return response.body.pipeThrough(new TransformStream({
      transform(chunk,controller) {
        bytes += chunk.length;
        if (bytes > 8*1024*1024) chunks = undefined;
        chunks?.push(chunk);
        controller.enqueue(chunk);
      },
      flush:() => { if (chunks) this.file = new Blob(chunks); },
    }),{signal});
  }

  async *entries(signal) {
    for await (const {index,filename,directory,uncompressedSize} of scan(await this.stream(signal,true),signal)) {
      yield {index,filename,directory,uncompressedSize};
    }
  }

  async read(entry,signal) {
    // Gzip has no seek table. Stop this pass as soon as the selected file is complete.
    for await (const item of scan(await this.stream(signal,false),signal)) {
      if (item.index < entry.index) continue;
      if (item.index !== entry.index || item.filename !== entry.filename || item.directory
        || item.uncompressedSize !== entry.uncompressedSize) invalid();
      return await item.take(item.uncompressedSize);
    }
    invalid();
  }
}
