(() => {
  const nodeKey = (node) => {
    if (node.nodeType !== 1) return undefined;
    for (const attribute of ["data-preview-key", "data-activity", "data-activity-id", "data-scroll-id", "data-reasoning-field", "data-reasoning-part"]) {
      if (node.hasAttribute(attribute)) return attribute + ":" + node.getAttribute(attribute);
    }
    if (node.tagName === "IMG") return "image:" + node.getAttribute("src");
    // Keep Markdown image paragraphs/links anchored when text is inserted before them.
    if (["P", "A", "FIGURE", "PICTURE"].includes(node.tagName)) {
      const image = node.querySelector("img");
      if (image) return node.tagName + ":image:" + image.getAttribute("src");
    }
    for (const name of ["markdown", "tool-command", "tool-image", "files", "tool-header", "tool-body", "tool-footer"]) {
      if (node.classList.contains(name)) return node.tagName + ":" + name;
    }
    return undefined;
  };
  const compatible = (current, next) => current.nodeType === next.nodeType && current.nodeName === next.nodeName;
  const patchNode = (current, next) => {
    if (!compatible(current, next)) {
      current.replaceWith(next.cloneNode(true));
      return;
    }
    // Summary snapshots never own a detail body that has already been fetched.
    if (current.nodeType === 1 && current.hasAttribute("data-detail-body") && next.hasAttribute("data-detail-body")) return;
    if (current.isEqualNode(next)) return;
    if (current.nodeType !== 1) {
      if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
      return;
    }
    if (current.hasAttribute("data-diagram") && next.hasAttribute("data-diagram")) {
      const code = current.querySelector(".diagram-source code");
      const nextCode = next.querySelector(".diagram-source code");
      if (code && nextCode && code.textContent !== nextCode.textContent) {
        patchNode(code, nextCode);
        window.agentBotDiagrams.refresh(current);
      }
      return;
    }
    const preserveOpen = current.tagName === "DETAILS";
    for (const attribute of Array.from(current.attributes)) {
      if (preserveOpen && attribute.name === "open") continue;
      if (attribute.name === "height" && current.tagName === "IFRAME" && current.classList.contains("workspace-visualization")) continue;
      if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
    }
    for (const attribute of Array.from(next.attributes)) {
      if (preserveOpen && attribute.name === "open") continue;
      if (current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
    }
    patchChildren(current, next);
  };
  const patchChildren = (parent, next) => {
    const nextChildren = Array.from(next.childNodes);
    const nextKeys = new Set(nextChildren.map(nodeKey).filter((key) => key !== undefined));
    const remaining = new Set(Array.from(parent.childNodes));
    const keyed = new Map();
    for (const child of remaining) {
      const key = nodeKey(child);
      if (key === undefined) continue;
      if (!nextKeys.has(key)) {
        child.remove();
        remaining.delete(child);
        continue;
      }
      const matches = keyed.get(key) || [];
      matches.push(child);
      keyed.set(key, matches);
    }
    let cursor = parent.firstChild;
    for (const child of nextChildren) {
      const key = nodeKey(child);
      const matches = key === undefined ? undefined : keyed.get(key);
      const current = key === undefined
        ? cursor && nodeKey(cursor) === undefined && compatible(cursor, child) ? cursor : undefined
        : matches?.find((candidate) => remaining.has(candidate) && compatible(candidate, child));
      if (current) {
        remaining.delete(current);
        // Drop obsolete text/markup before a retained block without detaching that block.
        while (cursor && cursor !== current && nodeKey(cursor) === undefined) {
          const obsolete = cursor;
          cursor = cursor.nextSibling;
          remaining.delete(obsolete);
          obsolete.remove();
        }
        if (current !== cursor) {
          if (typeof parent.moveBefore === "function" && current.isConnected) parent.moveBefore(current, cursor);
          else parent.insertBefore(current, cursor);
        }
        patchNode(current, child);
        cursor = current.nextSibling;
      } else {
        const added = child.cloneNode(true);
        parent.insertBefore(added, cursor);
      }
    }
    for (const child of remaining) child.remove();
  };
  const patchMarkup = (element, markup) => {
    const template = document.createElement("template");
    template.innerHTML = markup;
    patchChildren(element, template.content);
  };
  window.agentBotLiveMarkup = { nodeKey, patchMarkup, patchNode };
})();

export {  };
