import { workspaceVideoTypes, workspaceZipExtensions } from "../web/shared/primitives.js";
import { ArchivePreview } from "./archive-preview.js";
import { isTgz } from "./tgz-reader.js";
class FilePreview {
  static kind(name) {
    const ext = /\.[^.]+$/u.exec(name)?.[0].toLowerCase();
    if (workspaceVideoTypes.has(ext)) return 'video';
    if (workspaceZipExtensions.has(ext) || isTgz(name)) return 'archive';
  }

  static mount(container) {
    const archive = container.querySelector(':scope > .file-archive[data-archive-url]');
    if (archive) {
      const {archiveUrl:url,name} = archive.dataset;
      const preview = new ArchivePreview(archive,name,url+'&download=1');
      void preview.load(url);
      return preview;
    }
    const media = container.querySelector(':scope > :is(.workspace-media,.media) :is(video,audio,img)');
    if (media) this.watch(media,media.getAttribute('src')+'&download=1');
  }

  static watch(media, download, name) {
    const message = media.localName === 'video' ? '视频无法播放，文件可能已损坏或浏览器不支持此编码。' : '浏览器无法预览此文件。';
    const failed = () => this.unavailable(media.parentElement,message,download,name);
    if (media.error || (media.complete && !media.naturalWidth)) failed();
    else media.addEventListener('error',failed,{once:true});
  }

  static unavailable(host, message, href, name = '') {
    const notice = document.createElement('div');
    notice.className = 'file-unavailable';
    notice.setAttribute('role','status');
    notice.textContent = message;
    const link = document.createElement('a');
    link.className = 'file-download';
    link.href = href; link.download = name; link.textContent = '下载文件';
    notice.append(link);
    host.replaceChildren(notice);
  }

  static open(app, {name, url, file}) {
    const isArchive = this.kind(name) === 'archive';
    const label = isArchive ? '压缩包预览' : '视频预览';
    const dialog = document.createElement('dialog');
    dialog.className = 'session-file-dialog';
    dialog.setAttribute('aria-label',label+' · '+name);
    const header = document.createElement('header');
    const title = document.createElement('span');
    title.textContent = name;
    header.append(title);
    if (url) {
      const download = document.createElement('a');
      download.href = url; download.download = name;
      download.setAttribute('aria-label','下载文件');
      download.append(app.createIcon('download'));
      header.append(download);
    }
    const close = document.createElement('button');
    close.type = 'button'; close.autofocus = true;
    close.setAttribute('aria-label','关闭'+label);
    close.append(app.createIcon('close'));
    close.onclick = () => dialog.close();
    header.append(close);
    const body = document.createElement('div');
    dialog.append(header,body);
    const type = workspaceVideoTypes.get(/\.[^.]+$/u.exec(name)?.[0].toLowerCase());
    const objectUrl = file && URL.createObjectURL(type ? file.slice(0,file.size,type) : file);
    let player, archive;
    dialog.addEventListener('click',event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close',() => {
      archive?.cancel();
      player?.pause();
      player?.removeAttribute('src');
      player?.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      dialog.remove();
    },{once:true});
    app.append(dialog);
    dialog.showModal();
    if (isArchive) {
      body.className = 'file-archive';
      archive = new ArchivePreview(body,name,objectUrl || url);
      void archive.load(url,file);
    } else {
      player = document.createElement('video');
      player.controls = true; player.playsInline = true; player.preload = 'metadata';
      player.setAttribute('aria-label',name);
      body.append(player);
      this.watch(player,objectUrl || url,name);
      const source = url ? new URL(url,window.location.href) : undefined;
      source?.searchParams.set('preview','1');
      player.src = objectUrl || source.href;
    }
    return dialog;
  }
}

export { FilePreview };
