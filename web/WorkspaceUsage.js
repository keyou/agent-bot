import { createElement, RefreshCw } from 'lucide';
import { workspaceClient } from './client/WorkspaceClient.js';

const compact = new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1,roundingMode:'trunc'});
const labels = ['使用时长','对话轮数','Token 消耗'];

function node(tag, text = '', className = '') {
  const el = document.createElement(tag);
  el.className = className; el.textContent = text;
  return el;
}

function duration(ms) {
  if (ms < 60000) return ms > 0 && ms < 1000 ? '<1s' : Math.floor(ms/1000)+'s';
  const hours = Math.floor(ms/3600000), minutes = Math.floor(ms/60000)%60;
  return hours ? hours+'h '+String(minutes).padStart(2,'0')+'m' : minutes+'m '+String(Math.floor(ms/1000)%60).padStart(2,'0')+'s';
}

function metrics({durationMs,turns,tokens,reported}) {
  const missing = turns > reported;
  return [
    [duration(durationMs),Math.floor(durationMs/1000).toLocaleString('en-US')+' 秒'],
    [turns.toLocaleString('en-US')],
    [missing && !reported ? '—' : (missing ? '≥' : '') + compact.format(tokens),
      tokens.toLocaleString('en-US')+' tokens'+(missing ? '，'+(turns-reported)+' 轮未上报' : '')],
  ];
}

function render(days) {
  const totals = {durationMs:0, turns:0, tokens:0, reported:0};
  for (const day of days) for (const key of Object.keys(totals)) totals[key] += day[key];
  const summary = node('dl','','workspace-usage-totals');
  metrics(totals).forEach(([value,title],i) => {
    const cell = node('div'), count = node('dd',value);
    if (title) count.title = title;
    cell.append(node('dt',labels[i]),count); summary.append(cell);
  });
  const hint = node('p','统计本机已结束的轮次，并行时长不重复计算。Token 含缓存。','workspace-account-hint');
  if (!totals.turns && !totals.durationMs) return [summary,node('p','这段时间还没有已结束的对话。','workspace-account-hint')];
  const table = node('table');
  table.setAttribute('aria-label','每日使用统计');
  const head = table.createTHead().insertRow();
  for (const label of ['日期',...labels]) head.append(node('th',label));
  const body = table.createTBody();
  const peak = Math.max(...days.map(day => day.durationMs));
  days.forEach((day,index) => {
    const row = body.insertRow();
    const date = node('th',index ? day.date.slice(5).replace('-','/') : '今天');
    date.title = day.date; date.scope = 'row';
    row.append(date);
    metrics(day).forEach(([value,title],i) => {
      const cell = row.insertCell();
      cell.textContent = value;
      if (title) cell.title = title;
      if (!i && day.durationMs) cell.style.setProperty('--usage-width',day.durationMs/peak*100+'%');
    });
  });
  return [summary,hint,table];
}

export function mountWorkspaceUsage(page,dialog,sessions) {
  const issue = workspaceClient.capabilityIssue('usage-statistics');
  if (issue) { page.append(node('p',issue,'workspace-account-hint')); return; }
  const controller = new AbortController(), {signal} = controller;
  dialog.addEventListener('close',() => controller.abort(),{once:true});
  const bar = node('div','','workspace-usage-bar'), periods = node('div');
  const content = node('div','','workspace-usage'), status = node('span','','workspace-account-hint');
  status.setAttribute('role','status');
  let days, range = 7;
  function show() {
    for (const option of periods.children) option.setAttribute('aria-pressed',String(Number(option.value) === range));
    if (days) content.replaceChildren(...render(days.slice(0,range)));
  }
  for (const size of [7,30]) {
    const button = node('button','近 '+size+' 天');
    button.type = 'button'; button.value = String(size);
    button.onclick = () => { range = size; show(); };
    periods.append(button);
  }
  const refresh = node('button');
  refresh.type = 'button'; refresh.title = '刷新使用统计';
  refresh.setAttribute('aria-label',refresh.title); refresh.append(createElement(RefreshCw));
  async function load() {
    if (refresh.disabled || signal.aborted) return;
    refresh.disabled = true;
    status.textContent = '读取中…';
    try {
      const result = await sessions.fetch('/usage-statistics',{signal,timeout:30000});
      if (signal.aborted) return;
      days = result.days;
      show();
      status.textContent = '';
    } catch {
      if (!signal.aborted) status.textContent = '读取失败，请刷新';
    } finally { refresh.disabled = false; }
  }
  refresh.onclick = load;
  page.addEventListener('show',() => { if (!days) void load(); });
  bar.append(page.querySelector('.workspace-pref-title'),periods,status,refresh);
  page.append(bar,content);
  show();
}
