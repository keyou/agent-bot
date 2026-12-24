import { highlightTextLines, MAX_SYNTAX_HIGHLIGHT_BYTES, syntaxLanguageFor } from "../src/rendering/Syntax.js";
import { createIcon, fileIcon } from "../web/shared/file-icons.js";
import { FilePreview } from "./file-preview.js";
import { isTgz, TgzReader } from "./tgz-reader.js";
class ArchivePreview {
  static script = document.currentScript?.src;
  static library() {
    if (window.zip) return Promise.resolve(window.zip);
    return this.loading ??= new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = new URL('zip-reader.js',this.script).href;
      script.onload = () => resolve(window.zip);
      script.onerror = () => { this.loading = undefined; reject(new Error('ZIP reader unavailable')); };
      document.head.append(script);
    });
  }

  constructor(host,name,download) {
    this.host = host;
    this.root = {name,children:new Map()};
    this.download = download;
    this.controller = new AbortController();
  }

  cancel() {
    this.controller.abort();
    this.read?.abort();
    this.tgz = undefined;
  }

  async *zipEntries(url,file,signal) {
    const zip = await ArchivePreview.library();
    if (signal.aborted) return;
    const source = file ? new zip.BlobReader(file) : new zip.HttpRangeReader(new URL(url,location.href).href,{signal});
    // Bound the central directory read before allocating memory for untrusted metadata.
    const read = source.readUint8Array.bind(source);
    source.readUint8Array = (offset,length) => {
      if (length > 32*1024*1024) throw new Error('ZIP directory too large');
      return read(offset,length);
    };
    const reader = new zip.ZipReader(source,{useWebWorkers:false});
    try { yield* reader.getEntriesGenerator(); }
    finally { await reader.close(); }
  }

  async load(url,file) {
    const {signal} = this.controller;
    this.host.textContent = '正在读取压缩包目录…';
    try {
      if (isTgz(this.root.name)) {
        this.tgz = new TgzReader(url,file);
        this.scanning = true;
        this.show(this.root);
      }
      const entries = this.tgz ? this.tgz.entries(signal) : this.zipEntries(url,file,signal);
      let count = 0, nodes = 0;
      for await (const entry of entries) {
        if (signal.aborted) return;
        const parts = entry.filename.replace(/^(?:\.\/)+/u,'').split(/[\\/]/u).filter(Boolean);
        if (++count > 100000 || parts.length > 128) throw new Error('Archive directory too large');
        if (count % 1000 === 0) await new Promise(resolve => setTimeout(resolve,0));
        let node = this.root;
        for (const [index,name] of parts.entries()) {
          const leaf = !entry.directory && index === parts.length-1;
          const key = leaf ? name : name+'/';
          if (!node.children.has(key)) {
            if (++nodes > 150000) throw new Error('Archive directory too large');
            node.children.set(key,{name,parent:node,...(leaf ? {entry} : {children:new Map()})});
          }
          node = node.children.get(key);
        }
        this.refreshDirectory?.();
      }
      if (signal.aborted) return;
      this.scanning = false;
      if (!this.tgz || this.directory) this.show(this.directory || this.root);
    } catch {
      this.read?.abort();
      if (!signal.aborted) FilePreview.unavailable(this.host,'无法读取压缩包，目录过大或格式不受支持。',this.download,this.root.name);
    }
  }

  element(tag,style,text) {
    const node = document.createElement(tag);
    node.className = style;
    if (text != null) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  show(node) {
    this.read?.abort();
    this.directory = node.entry ? undefined : node;
    this.refreshDirectory = undefined;
    const bar = this.element('div','archive-bar');
    const crumbs = this.element('nav','archive-path');
    crumbs.setAttribute('aria-label','压缩包路径');
    for (let part = node; part; part = part.parent) {
      const crumb = this.element(part === node ? 'span' : 'button','archive-crumb',part.name);
      if (part !== node) crumb.onclick = () => this.show(part);
      crumbs.prepend(crumb);
      if (part.parent) crumbs.prepend(this.element('span','archive-divider','/'));
    }
    bar.append(crumbs);
    if (!this.host.closest('dialog')) {
      const link = this.element('a','archive-download','下载原包');
      link.href = this.download; link.download = this.root.name;
      bar.append(link);
    }
    const body = this.element('div','archive-body');
    this.host.replaceChildren(bar,body);
    crumbs.scrollLeft = crumbs.scrollWidth;
    if (node.entry) {
      this.read = new AbortController();
      void this.preview(node,body,this.read.signal);
      return;
    }
    const order = new Intl.Collator(undefined,{numeric:true});
    const rows = this.scanning ? [] : [...node.children.values()].sort((a,b) => Number(!!a.entry)-Number(!!b.entry) || order.compare(a.name,b.name));
    if (!this.scanning && !rows.length) body.append(this.element('div','file-unavailable','空目录'));
    let offset = 0;
    const more = this.element('button','archive-more');
    const append = () => {
      more.remove();
      const fragment = document.createDocumentFragment();
      for (const item of rows.slice(offset,offset+200)) {
        const row = this.element('button','archive-row'+(item.entry?'':' archive-folder'));
        row.append(item.entry ? fileIcon(item.name) : createIcon('folder'),this.element('span','archive-name',item.name));
        const size = item.entry?.uncompressedSize;
        const info = size == null ? item.children.size+' 项' : size < 1024 ? size+' B'
          : size < 1048576 ? (size/1024).toFixed(1)+' KiB' : (size/1048576).toFixed(1)+' MiB';
        row.append(this.element('span','archive-size',info));
        row.onclick = () => this.show(item);
        fragment.append(row);
        offset++;
      }
      body.append(fragment);
      if (offset < rows.length) {
        more.textContent = '显示更多（剩余 '+(rows.length-offset)+' 项）';
        body.append(more);
      }
    };
    if (this.scanning) {
      const pending = node.children.values();
      const notice = this.element('div','archive-size','正在读取压缩包目录…');
      this.refreshDirectory = () => {
        const visible = Math.min(200,node.children.size);
        if (rows.length === visible) return;
        while (rows.length < visible) rows.push(pending.next().value);
        append();
        body.append(notice);
      };
      body.append(notice);
      this.refreshDirectory();
      return;
    }
    more.onclick = append;
    append();
  }

  async preview({entry,name},body,signal) {
    const limit = 16*1024*1024;
    const fallback = message => FilePreview.unavailable(body,message+'，请下载原包后查看。',this.download,this.root.name);
    if (entry.encrypted) return fallback('该文件已加密');
    if (entry.uncompressedSize > limit) return fallback('该文件解压后超过 16 MiB');
    body.textContent = '正在读取文件…';
    try {
      const chunks = [];
      let size = 0;
      if (this.tgz) chunks.push(await this.tgz.read(entry,signal));
      else await entry.getData(new WritableStream({write(chunk) {
        size += chunk.length;
        if (size > limit) throw new Error('ZIP entry too large');
        chunks.push(chunk);
      }}),{signal,checkSignature:true,useWebWorkers:false});
      if (signal.aborted) return;
      const blob = new Blob(chunks,{type:'application/octet-stream'});
      const download = this.element('a','file-download','下载文件');
      download.download = name;
      download.href = '#';
      download.onclick = () => {
        const url = URL.createObjectURL(blob);
        download.href = url;
        setTimeout(() => URL.revokeObjectURL(url),30000);
      };
      const binary = () => {
        const notice = this.element('div','file-unavailable','当前不支持预览此文件。');
        notice.append(download);
        body.replaceChildren(notice);
      };
      if (/\.(png|jpe?g|webp|gif|avif|bmp|ico)$/iu.test(name)) {
        const img = this.element('img','archive-image');
        img.alt = name;
        const url = URL.createObjectURL(blob);
        img.onload = () => URL.revokeObjectURL(url);
        img.onerror = () => { URL.revokeObjectURL(url); binary(); };
        img.src = url;
        body.replaceChildren(img);
      } else {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (signal.aborted) return;
        if (bytes.includes(0)) return binary();
        let text;
        try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { return binary(); }
        const pre = this.element('pre','archive-code');
        const language = syntaxLanguageFor(name);
        if (text && language && bytes.length <= MAX_SYNTAX_HIGHLIGHT_BYTES) {
          const code = this.element('code','code hljs language-'+language);
          code.innerHTML = highlightTextLines(text,name).join('\n');
          pre.append(code);
        } else pre.textContent = text || '空文件';
        body.replaceChildren(pre);
      }
    } catch {
      if (!signal.aborted) fallback('无法解压该文件');
    }
  }
}

export { ArchivePreview };
