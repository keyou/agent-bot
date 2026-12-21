export function prepareTerminal(config) {
  // Authentication is asynchronous; retain the parent's latest visibility/launch
  // intent until the terminal controller has installed its message listener.
  let pending;
  const record = event => {
    if (event.source === window.parent && event.origin === location.origin && event.data?.type === 'agentbot-workspace-visibility'
      && typeof event.data.visible === 'boolean') pending = {data:{...event.data,start:event.data.start === true || pending?.data.start === true},origin:event.origin,source:event.source};
  };
  window.addEventListener('message', record);
  // A cloud client can still receive the shared page from an older v1 host.
  if (config.workspace && !document.body.hasAttribute('data-workspace')) {
    document.querySelector('header')?.remove(); document.getElementById('welcome')?.remove();
    document.getElementById('terminal').tabIndex = 0; document.getElementById('terminal').setAttribute('aria-label','终端');
  }
  Object.assign(document.body.dataset, { base: config.base, recovery: String(config.recovery), resume: String(config.autoResume),
    directAccess: String(config.directAccess), workspace: String(config.workspace) });
  return (replay = true) => {
    window.removeEventListener('message', record);
    if (replay && pending) window.dispatchEvent(new MessageEvent('message', pending));
    pending = undefined;
  };
}
