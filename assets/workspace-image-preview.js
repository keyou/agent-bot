class WorkspaceImagePreview {
  constructor(dialog,restoreFocus) {
    this.dialog = dialog;
    this.restoreFocus = restoreFocus;
    this.shade = dialog.querySelector('.session-image-shade');
    this.dismissButton = dialog.querySelector('.session-image-dismiss');
    this.topLayer = typeof dialog.showPopover === 'function';
    if (this.topLayer) dialog.setAttribute('popover','manual');
    dialog.setAttribute('aria-modal','true');
    this.pointers = new Map();
    this.reset();

    dialog.addEventListener('dragstart',event => event.preventDefault());
    dialog.addEventListener('wheel',this.wheel,{passive:false});
    dialog.addEventListener('pointerdown',this.pointerDown);
    dialog.addEventListener('pointermove',this.pointerMove);
    dialog.addEventListener('pointerup',this.pointerEnd);
    dialog.addEventListener('pointercancel',this.pointerEnd);
    dialog.addEventListener('lostpointercapture',this.pointerEnd);
    dialog.addEventListener('touchend',this.touchEnd,{passive:false});
    dialog.addEventListener('click',event => {
      if (!this.gesture || event.detail === 0) this.dismiss();
    });
    dialog.addEventListener('cancel',event => { event.preventDefault(); this.dismiss(); });
    dialog.addEventListener('keydown',event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.dismiss(); }
      if (event.key === 'Tab') { event.preventDefault(); this.dismissButton.focus({preventScroll:true}); }
    });
    dialog.addEventListener('close',() => { if (!dialog.open && this.active) this.reset(); });
  }

  show(image) {
    if (this.dialog.open) return;
    // Keep the decoded image (including animated frames) and reserve its place in chat.
    const origin = document.createElement('span');
    const style = window.getComputedStyle?.(image);
    this.fit = style?.objectFit;
    this.imageWasFocused = document.activeElement === image;
    // A streaming Markdown patch must not repurpose this slot for new text.
    origin.dataset.previewKey = 'image-preview-origin';
    origin.setAttribute('aria-hidden','true');
    if (image.parentElement?.classList.contains('session-message-images')) {
      // Keep the thumbnail background in place while only the image moves.
      origin.className = 'session-image-slot';
    } else {
      const rect = image.getBoundingClientRect();
      Object.assign(origin.style,{display:'inline-block',visibility:'hidden',flex:'none',
        width:rect.width+'px',height:rect.height+'px',verticalAlign:style?.verticalAlign || 'middle'});
    }
    image.replaceWith(origin);
    this.dialog.prepend(image);
    this.image = image;
    this.origin = origin;
    this.active = this.entering = true;
    this.dialog.setAttribute('data-image-entering','');
    // Stay above the scene without making its DOM inert to the pet's hit testing.
    this.dialog.show();
    if (this.topLayer) this.dialog.showPopover();
    window.addEventListener('resize',this.resize);
    this.ready();
  }

  readWorkspace(read) {
    const dialog = this.dialog;
    if (!dialog.open || dialog.hasAttribute('data-image-measuring')) return read();
    // Synchronous scene queries see the workspace; real input still hits the preview.
    dialog.setAttribute('data-image-measuring','');
    try { return read(); }
    finally { dialog.removeAttribute('data-image-measuring'); }
  }

  ready() {
    const {dialog,image} = this;
    if (!dialog.open || !this.entering || !image.complete) return;
    this.entering = false;
    dialog.removeAttribute('data-image-entering');
    if (!image.naturalWidth || !this.canAnimate()) return;

    const start = this.originTransform();
    const timing = {duration:220,easing:'cubic-bezier(.2,.75,.25,1)'};
    this.motion = image.animate([
      {transform:start ?? 'scale(.9)',opacity:start ? 1 : 0},
      {transform:'none',opacity:1},
    ],timing);
    this.fade([0,1],timing);
  }

  fade(opacity,timing) {
    this.fades = [this.shade,this.dismissButton].map(node => node.animate({opacity},timing));
  }

  canAnimate() {
    return this.image.animate && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  originTransform() {
    const {origin,image,dialog} = this;
    if (!origin?.isConnected || !image.clientWidth || !image.clientHeight) return;
    const rect = origin.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0
      || rect.left >= dialog.clientWidth || rect.top >= dialog.clientHeight) return;

    const fit = this.fit;
    let width = rect.width, height = rect.height;
    if ((fit === 'contain' || fit === 'scale-down') && image.naturalWidth && image.naturalHeight) {
      const fitScale = Math.min(width/image.naturalWidth,height/image.naturalHeight,fit === 'scale-down' ? 1 : Infinity);
      width = image.naturalWidth*fitScale;
      height = image.naturalHeight*fitScale;
    }
    const scale = Math.min(width/image.clientWidth,height/image.clientHeight);
    const x = rect.left+rect.width/2-dialog.clientWidth/2;
    const y = rect.top+rect.height/2-dialog.clientHeight/2;
    return this.transform(x,y,scale);
  }

  dismiss() {
    const {dialog,image} = this;
    if (!dialog.open || this.closing) return;
    if (this.entering || !image.naturalWidth || !this.canAnimate()) { this.close(); return; }

    const target = this.originTransform();
    const {transform,opacity} = window.getComputedStyle(image);
    const shadeOpacity = window.getComputedStyle(this.shade).opacity;
    this.cancelMotion();
    this.closing = true;
    const timing = {duration:200,easing:'cubic-bezier(.35,0,.25,1)',fill:'forwards'};
    const motion = this.motion = image.animate([
      {transform,opacity},
      {transform:target ?? this.transform(this.x,this.y,this.scale*.88),opacity:target ? 1 : 0},
    ],timing);
    this.fade([shadeOpacity,0],timing);
    void motion.finished.then(() => { if (this.motion === motion) this.close(); },() => {});
  }

  close({restoreFocus = true} = {}) {
    if (this.dialog.open) this.dialog.close();
    if (this.active) this.reset(restoreFocus);
  }

  reset(restoreFocus = true) {
    if (this.topLayer && this.dialog.matches(':popover-open')) this.dialog.hidePopover();
    this.cancelMotion();
    this.pointers.clear();
    if (this.image) {
      this.image.style.removeProperty('transform');
      if (this.origin.parentNode) this.origin.replaceWith(this.image);
      else this.image.remove();
      if (restoreFocus) this.restoreFocus(this.imageWasFocused ? this.image : undefined);
      this.image = this.origin = undefined;
    }
    this.dialog.removeAttribute('data-image-entering');
    this.dialog.removeAttribute('data-image-dragging');
    window.removeEventListener('resize',this.resize);
    this.active = this.entering = this.closing = this.gesture = false;
    this.touchTap = false;
    this.scale = 1;
    this.x = this.y = 0;
  }

  cancelMotion() {
    this.motion?.cancel();
    this.fades?.forEach(fade => fade.cancel());
    this.motion = this.fades = undefined;
  }

  transform(x,y,scale) {
    return `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
  }

  position() {
    const limit = (viewport,image) => (viewport+image)/2-Math.min(32,viewport/2,image/2);
    const maxX = limit(this.dialog.clientWidth,this.image.clientWidth*this.scale);
    const maxY = limit(this.dialog.clientHeight,this.image.clientHeight*this.scale);
    this.x = Math.min(maxX,Math.max(-maxX,this.x));
    this.y = Math.min(maxY,Math.max(-maxY,this.y));
    this.image.style.transform = this.transform(this.x,this.y,this.scale);
  }

  resize = () => { if (!this.entering && !this.closing) this.position(); };

  zoom(factor,fromX,fromY,toX = fromX,toY = fromY) {
    this.cancelMotion();
    const scale = Math.min(8,Math.max(.25,this.scale*factor));
    const ratio = scale/this.scale;
    const centerX = this.dialog.clientWidth/2, centerY = this.dialog.clientHeight/2;
    this.x = (this.x+centerX-fromX)*ratio+toX-centerX;
    this.y = (this.y+centerY-fromY)*ratio+toY-centerY;
    this.scale = scale;
    this.position();
  }

  wheel = event => {
    event.preventDefault();
    if (this.entering || this.closing || !event.deltaY) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.dialog.clientHeight : 1;
    this.zoom(Math.exp(-event.deltaY*unit*.002),event.clientX,event.clientY);
  };

  pointerDown = event => {
    if (this.closing || event.button !== 0 || this.pointers.size >= 2) return;
    if (!this.pointers.size) this.gesture = this.touchTap = false;
    const {pointerId,clientX:x,clientY:y} = event;
    this.pointers.set(pointerId,{x,y});
    event.target.setPointerCapture?.(pointerId);
    if (this.pointers.size === 2) this.gesture = true;
  };

  pointerMove = event => {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer || this.entering || this.closing) return;
    const {clientX:x,clientY:y} = event;
    if (this.pointers.size === 2) {
      const other = [...this.pointers.values()].find(value => value !== pointer);
      const before = Math.hypot(pointer.x-other.x,pointer.y-other.y);
      const after = Math.hypot(x-other.x,y-other.y);
      this.zoom(before > 1 ? after/before : 1,(pointer.x+other.x)/2,(pointer.y+other.y)/2,(x+other.x)/2,(y+other.y)/2);
    } else {
      const dx = x-pointer.x, dy = y-pointer.y;
      if (!this.gesture && Math.hypot(dx,dy) < 5) return;
      this.gesture = true;
      this.cancelMotion();
      this.x += dx;
      this.y += dy;
      this.position();
    }
    pointer.x = x;
    pointer.y = y;
    this.dialog.setAttribute('data-image-dragging','');
  };

  pointerEnd = event => {
    const pointer = this.pointers.get(event.pointerId);
    if (pointer && event.pointerType === 'touch') {
      this.touchTap = event.type === 'pointerup' && !this.gesture
        && Math.hypot(event.clientX-pointer.x,event.clientY-pointer.y) < 5;
    }
    this.pointers.delete(event.pointerId);
    if (!this.pointers.size) this.dialog.removeAttribute('data-image-dragging');
  };

  touchEnd = event => {
    // A browser can suppress the synthetic click on a tap immediately after a gesture.
    event.preventDefault();
    if (this.touchTap && !this.pointers.size) this.dismiss();
    this.touchTap = false;
  };
}

export { WorkspaceImagePreview };
