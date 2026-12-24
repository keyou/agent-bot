// One JSON request carries all attachments. Only encode the small gaps between
// Base64 strings to account for UTF-8 prompt text and file names.
function fileRanges(json, files) {
  const marker = '"data":"', encoder = new TextEncoder();
  let cursor = 0, bytes = 0;
  return files.map(({data}) => {
    const start = json.indexOf(marker,cursor) + marker.length;
    const offset = bytes + encoder.encode(json.slice(cursor,start)).length;
    cursor = start + data.length;
    bytes = offset + data.length;
    return {offset,length:data.length};
  });
}

const percent = (loaded,length) => loaded < 0 ? 0 : loaded >= length ? 100 : Math.floor(loaded*100/length);

export class FileUpload {
  meters = new Map();
  values = [];
  total = 0;

  attach(parent, name, index) {
    this.meters.get(index)?.remove();
    const meter = document.createElement('span');
    meter.className = 'session-file-progress';
    meter.setAttribute('role','progressbar');
    meter.setAttribute('aria-label','上传 '+name);
    this.meters.set(index,meter);
    this.update(index,index === undefined ? this.total : this.values[index] ?? 0);
    parent.append(meter);
  }

  update(index,value) {
    const meter = this.meters.get(index);
    if (!meter || meter.getAttribute('aria-valuenow') === String(value)) return;
    meter.setAttribute('aria-valuenow',String(value));
    meter.style.setProperty('--uploaded',value+'%');
  }

  track(json,files) {
    const ranges = fileRanges(json,files);
    const size = ranges.reduce((sum,file) => sum+file.length,0);
    let index = 0, completed = 0;
    return loaded => {
      while (index < ranges.length) {
        const {offset,length} = ranges[index];
        if (loaded < offset) return;
        const value = percent(loaded-offset,length);
        if (this.values[index] !== value) {
          this.values[index] = value;
          this.update(index,value);
        }
        this.total = percent(completed+Math.min(loaded-offset,length),size);
        this.update(undefined,this.total);
        if (value < 100) return;
        completed += length;
        index++;
      }
    };
  }

  finish() {
    for (const meter of this.meters.values()) meter.remove();
    this.meters.clear();
  }
}
