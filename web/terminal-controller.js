import { TerminalClient } from './client/TerminalClient.js';
import { reconnectDelay, retryAfterMs } from '../src/protocol/RetryPolicy.js';
export function mountTerminal({Terminal, FitAddon, workspaceClient, launchPath = location.pathname}) {
  const base = document.body.dataset.base;
  const client = new TerminalClient(workspaceClient,base);
  const status = document.getElementById('status');
  const connect = document.getElementById('connect');
  const welcomeConnect = document.getElementById('welcome-connect');
  const close = document.getElementById('close');
  const interrupt = document.getElementById('interrupt');
  const screen = document.getElementById('terminal');
  const storageKey = 'agentbot-terminal:' + location.pathname;
  const recovery = document.body.dataset.recovery === 'true';
  const autoResume = recovery && document.body.dataset.resume === 'true';
  const workspace = document.body.dataset.workspace === 'true';
  if (autoResume) document.getElementById('welcome').hidden = true;
  if (recovery) document.querySelector('#welcome h1').textContent = '恢复已有终端';
  let session, ws, term, observer, retryTimer, socketTimer, checking, visibilityTimer, opening;
  let socketReady = false, startRequested = false;
  let epoch = 0, failures = 0, stopped = false, pageHidden = false, offline = false, busy = false, closing = false, connectedAt, retryDue = 0;
  try { session = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch {}
  let parentVisible = window.parent === window;
  const awake = () => parentVisible && !pageHidden && !document.hidden && !offline;
  const post = async (route, data, controller = new AbortController()) => {
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await client.post(route,data,controller.signal);
      let value;
      try { value = await response.json(); } catch {
        throw Object.assign(new Error('服务返回了非 JSON 响应'), {httpStatus:response.status,retryAfterMs:retryAfterMs(response.headers.get('retry-after'))});
      }
      if (!response.ok) throw Object.assign(new Error(value.error || '请求失败'), {httpStatus:response.status,retryAfterMs:retryAfterMs(response.headers.get('retry-after'))});
      return value;
    } finally { clearTimeout(timer); }
  };
  function message(error) {
    if (error?.name === 'AbortError') return '请求超时';
    if (!error?.httpStatus && (error?.name === 'TypeError' || error?.message === 'Failed to fetch')) return '网络暂时不可用';
    return error?.message || String(error);
  }
  function setStatus(text,notice = false) {
    if (status) status.textContent = text;
    else if (notice && term) term.write('\r\n'+text+'\r\n');
    else if (notice) screen.textContent = text;
  }
  function buttons(retry = false) {
    for (const button of [connect, welcomeConnect]) {
      if (!button) continue;
      button.textContent = session ? '重新连接' : recovery ? '恢复连接' : '连接';
      button.disabled = busy || (!!session && !retry);
    }
    if (close) close.disabled = busy || !session;
  }
  function invalidate() {
    epoch++; clearTimeout(retryTimer); clearTimeout(socketTimer);
    clearTimeout(visibilityTimer); socketReady = false;
    checking?.abort(); checking = undefined;
    const old = ws; ws = undefined; old?.close(); if (interrupt) interrupt.disabled = true;
    if (term) term.options.disableStdin = true;
  }
  function forget() {
    session = undefined; sessionStorage.removeItem(storageKey);
    buttons(true);
  }
  function end(text, clear = false) {
    stopped = true; invalidate(); forget();
    if (clear) {
      observer?.disconnect(); term?.dispose(); term = undefined;
      document.body.classList.remove('connected');
    }
    setStatus(text,true);
  }
  function fail(text) { stopped = true; invalidate(); setStatus(text,true); buttons(true); }
  function schedule(delay) {
    clearTimeout(retryTimer);
    if (!stopped && awake() && session) retryTimer = setTimeout(check, delay);
  }
  function retry(stage, error) {
    if (stopped || !session) return;
    if (connectedAt !== undefined && Date.now()-connectedAt >= 30_000) failures = 0;
    connectedAt = undefined;
    const delay = reconnectDelay(failures++,error?.retryAfterMs), seconds = Math.ceil(delay/1000);
    retryDue = Date.now()+delay;
    setStatus(stage + '：' + message(error) + '，' + seconds + ' 秒后自动重试');
    buttons(true); schedule(delay);
  }
  function sendSize(cols, rows) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'resize',cols:Math.max(2,Math.min(500,cols)),rows:Math.max(2,Math.min(200,rows))}));
  }
  function reportVisibility() {
    clearTimeout(visibilityTimer);
    if (stopped || !socketReady || ws?.readyState !== WebSocket.OPEN) return;
    const foreground = awake();
    ws.send(JSON.stringify({type:'visibility',foreground}));
    if (foreground) visibilityTimer = setTimeout(reportVisibility, 30000);
  }
  function openSocket() {
    if (stopped || closing || !awake() || ws || !session) return;
    const current = session, generation = epoch;
    let socket;
    try { socket = client.socket(); } catch (error) { retry('WebSocket 连接失败', error); return; }
    ws = socket; setStatus(workspace ? '正在连接终端…' : '授权已通过，正在连接终端…'); buttons();
    const valid = () => ws === socket && generation === epoch && session === current && !stopped;
    socketTimer = setTimeout(() => {
      if (!valid()) return;
      invalidate(); retry('WebSocket 连接超时', new Error('请检查网络是否支持 WebSocket'));
    }, 15000);
    socket.onopen = () => { if (valid()) socket.send(JSON.stringify({type:'auth',requestId:current.requestId,browserKey:current.browserKey})); };
    socket.onmessage = (event) => {
      if (!valid()) return;
      try {
        const result = JSON.parse(event.data);
        if (result.type === 'ready') {
          connectedAt = Date.now(); retryDue = 0;
          clearTimeout(socketTimer);
          socketReady = true; reportVisibility();
          document.body.classList.add('connected');
          observer?.disconnect(); term?.dispose();
          const terminal = new Terminal({cursorBlink:true,fontSize:workspace?13:14,scrollback:5000,disableStdin:result.replay === true,
            ...(workspace?{fontFamily:'ui-monospace, "Cascadia Mono", Consolas, monospace'}:{}),theme:{background:'#10141b'}});
          term = terminal;
          const active = () => valid() && term === terminal;
          terminal.attachCustomKeyEventHandler((event) => {
            if (event.altKey || event.shiftKey || event.ctrlKey === event.metaKey) return true;
            const key = event.key.toLowerCase();
            // Let the browser dispatch native clipboard events, including on HTTP.
            // xterm handles the selected text and bracketed paste without sending ^C/^V.
            return !(key === 'v' || (key === 'c' && terminal.hasSelection()));
          });
          // FitAddon measures its parent, so mount inside the padded terminal container.
          const mount = document.createElement('div'); mount.className = 'terminal-mount';
          const fit = new FitAddon(); terminal.loadAddon(fit); screen.replaceChildren(mount); terminal.open(mount);
          terminal.onData((data) => {
            if (active() && !terminal.options.disableStdin && socket.readyState === WebSocket.OPEN) for (let i=0; i<data.length; i+=4096) socket.send(JSON.stringify({type:'input',data:data.slice(i,i+4096)}));
          });
          terminal.onResize(({cols,rows}) => { if (active()) sendSize(cols,rows); });
          observer = new ResizeObserver(() => { if (active() && mount.clientHeight > 0) fit.fit(); });
          observer.observe(mount);
          fit.fit(); sendSize(terminal.cols,terminal.rows); if (interrupt) interrupt.disabled = true;
          setStatus('正在恢复终端画面…');
          const restored = () => {
            if (!active()) return;
            terminal.options.disableStdin = false; if (awake()) terminal.focus();
            if (status) {
              status.textContent = '已连接 · ';
              const directory = document.createElement('span');
              directory.className = 'terminal-directory'; directory.textContent = result.cwd; directory.title = result.cwd;
              status.append(directory);
            }
            if (interrupt) interrupt.disabled = false; buttons();
          };
          // xterm parses asynchronously. Keep replay silent until its write callback,
          // before subsequently queued live output is parsed. Startup output is live.
          if (result.output) terminal.write(result.output, restored); else restored();
        } else if (result.type === 'data') term?.write(result.data);
        else if (result.type === 'exit') end(result.message || '终端已结束', workspace && result.clear === true);
        else if (result.type === 'error') fail((result.stage === 'spawn' ? 'Shell 启动失败：' : '终端连接被拒绝：') + result.message);
      } catch (error) { fail('终端界面初始化或消息处理失败：' + message(error)); }
    };
    socket.onclose = (event) => {
      if (!valid()) return;
      if (event.reason === 'Reconnected from another page') { fail('该终端已在另一页面连接，点击重新连接可恢复。'); return; }
      invalidate(); retry('WebSocket 已断开', new Error('连接关闭' + (event.code ? '（' + event.code + '）' : '')));
    };
    socket.onerror = () => {
      if (!valid()) return;
      invalidate(); retry('WebSocket 连接失败', new Error('请检查网络是否支持 WebSocket'));
    };
  }
  async function check() {
    if (retryDue > Date.now()) { schedule(retryDue-Date.now()); return; }
    if (stopped || closing || !awake() || !session || checking || ws || busy) return;
    clearTimeout(retryTimer);
    const current = session, generation = epoch, controller = new AbortController(); checking = controller;
    try {
      const result = await post('status', current, controller);
      if (generation !== epoch || current !== session || stopped || !awake()) return;
      if (result.state === 'approved' || result.state === 'running') openSocket();
      else end(result.message || '授权已失效，请重新请求连接');
    } catch (error) {
      if (generation !== epoch || current !== session || stopped || !awake()) return;
      if ([400,401,404,410].includes(error.httpStatus)) end('连接状态查询失败：' + message(error) + '。请重新请求连接。', workspace && error.httpStatus === 401);
      else if (error.httpStatus === 403) fail('授权状态查询被拒绝：' + message(error));
      else retry('暂时无法查询授权状态', error);
    } finally { if (checking === controller) checking = undefined; }
  }
  async function start() {
    if (busy || closing) return;
    stopped = false; failures = 0; invalidate();
    if (session) { setStatus('正在恢复已有终端授权…'); buttons(); check(); return; }
    document.body.classList.remove('connected');
    if (workspace) { observer?.disconnect(); term?.dispose(); term = undefined; screen.replaceChildren(); }
    busy = true; buttons(); setStatus(workspace ? '正在打开终端…' : autoResume ? '正在恢复原终端…' : '正在打开终端…');
    try {
      if (!globalThis.crypto?.getRandomValues) throw new Error('浏览器不支持安全随机数，请使用新版浏览器。');
      const browserKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2,'0')).join('');
      opening = post('request', {launch:launchPath,browserKey});
      const result = await opening;
      session = {requestId:result.requestId,browserKey}; sessionStorage.setItem(storageKey,JSON.stringify(session));
      setStatus(workspace ? '正在连接终端…' : autoResume ? '正在恢复原终端…' : '正在连接终端…');
    } catch (error) { setStatus('连接失败：' + message(error) + (workspace ? '。点击终端重试。' : ''),true); }
    finally { opening = undefined; busy = false; buttons(!session); }
    // A new Workspace grant is ready to authenticate on the socket immediately.
    if (workspace) openSocket();
    else void check();
  }
  if (connect && welcomeConnect) connect.onclick = welcomeConnect.onclick = start;
  if (workspace) {
    window.agentbotTerminalCommandRunning = async () => {
      const current = session;
      if (!current || stopped || closing || !socketReady) return false;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1400);
      try {
        const result = await post('status', current, controller);
        return current === session && socketReady && !closing && result.state === 'running' && result.commandStatus === 'running';
      } catch {
        return false;
      } finally {
        clearTimeout(timeout);
      }
    };
    window.agentbotCloseWorkspaceTerminal = async () => {
      closing = true; startRequested = false;
      try {
        await opening?.catch(() => {});
        if (!session) return;
        await post('close',session);
        end('终端已关闭');
      } catch (error) {
        if (![401,404,410].includes(error.httpStatus)) {
          setStatus('关闭终端失败：'+message(error),true);
          throw new Error(message(error));
        }
        end('终端已关闭');
      } finally {
        closing = false; resume();
      }
    };
    const reconnect = () => { if (awake() && (stopped || !session)) void start(); };
    screen.addEventListener('click',reconnect);
    screen.addEventListener('keydown',event => { if (event.target === screen && event.key === 'Enter') reconnect(); });
  }
  if (interrupt) interrupt.onclick = () => { if (ws?.readyState === WebSocket.OPEN && !interrupt.disabled) ws.send(JSON.stringify({type:'input',data:String.fromCharCode(3)})); };
  if (close) close.onclick = async () => {
    if (busy || !session || !confirm('关闭该终端和 Shell？\n' + close.title + '\n已脱离终端的后台进程可能继续运行。')) return;
    busy = true; stopped = true; invalidate(); buttons();
    try { await post('close',session); end('终端已关闭'); }
    catch (error) {
      if ([400,401,404,410].includes(error.httpStatus)) end('终端已失效或结束');
      else setStatus('关闭请求失败：' + message(error) + '；未确认关闭，请重试');
    } finally { busy = false; buttons(true); }
  };
  function suspend() {
    invalidate();
    if (session && !stopped) { setStatus('连接已暂停，返回网页或网络恢复后自动重连'); buttons(true); }
  }
  function resume() {
    if (!awake() || busy || closing) return;
    if (startRequested) {
      startRequested = false;
      if (!session || stopped) { void start(); return; }
    }
    if (session) { clearTimeout(retryTimer); check(); }
  }
  window.addEventListener('pagehide', () => { pageHidden = true; suspend(); });
  window.addEventListener('pageshow', () => { pageHidden = false; resume(); });
  document.addEventListener('visibilitychange', () => { reportVisibility(); if (document.hidden) { if (!ws) suspend(); } else resume(); });
  window.addEventListener('offline', () => { offline = true; suspend(); });
  window.addEventListener('online', () => { offline = false; resume(); });
  window.addEventListener('focus', resume);
  if (workspace && window.parent !== window) window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.key?.toLowerCase() !== 'p') return;
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat) window.parent.postMessage({type:'agentbot-workspace-open-file-search',commands:event.shiftKey === true},location.origin);
  }, true);
  window.addEventListener('message', event => {
    if (window.parent === window || event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'agentbot-workspace-visibility' || typeof event.data.visible !== 'boolean') return;
    if (workspace && typeof event.data.scrollbar === 'string') document.documentElement.style.setProperty('--workspace-scrollbar',event.data.scrollbar);
    if (workspace && !closing && event.data.start === true) startRequested = true;
    parentVisible = event.data.visible; reportVisibility();
    if (parentVisible) resume(); else if (!ws) suspend();
  });
  buttons();
  if (!session && autoResume) void start();
  else check();
}
