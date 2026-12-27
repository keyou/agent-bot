import { Cable, createElement, FlaskConical, Pencil, Plus, RefreshCw, Trash2 } from 'lucide';
import { workspaceClient } from '../web/client/WorkspaceClient.js';

const node = (tag,text,cls) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const button = (label,icon,action) => {
  const el = node('button');
  el.type = 'button';
  if (icon) el.append(createElement(icon));
  if (icon && icon !== Plus) {
    el.title = label;
    el.setAttribute('aria-label',label);
  } else el.append(label);
  el.onclick = action;
  return el;
};

export function apiCatalog(apis,provider) {
  const available = api => api.models.find(id => !api.unavailable?.includes(id));
  const api = apis.find(item => item.id === provider) ?? apis.find(available) ?? apis[0];
  const efforts = new Map(api.discovered?.map(item => [item.id,item.efforts]));
  const fallback = ['none','minimal','low','medium','high','xhigh'];
  return {responses:true,providers:apis.map(({id,name}) => ({id,displayName:name})),provider:api.id,model:available(api),
    models:api.models.map(id => ({id,displayName:id,unavailable:api.unavailable?.includes(id),
      supportedReasoningEfforts:(efforts.get(id) ?? fallback).map(value => ({value}))}))};
}

export function responsesSettings(dialog,session,read,changed,updated,signal) {
  const section = node('section',null,'workspace-responses');
  const header = node('div',null,'workspace-responses-row');
  const add = button('添加',Plus,() => edit());
  add.setAttribute('aria-label','添加 Responses API');
  header.append(createElement(Cable),node('strong','内置 Agent 接口'),add);
  const status = node('div',null,'workspace-account-hint');
  status.setAttribute('role','status');
  const list = node('div'), editor = node('div');
  section.append(header,list,editor,status);
  dialog.append(section);
  const issue = workspaceClient.capabilityIssue('draft-responses');
  if (issue) {
    add.disabled = true;
    status.textContent = issue;
    return () => Promise.resolve([]);
  }
  const grant = session.csrf;
  let apis = [], busy = false, expanded;
  const refreshing = new Set(), failed = new Set();
  const testing = new Map(), results = new Map();
  const test = async (api,model) => {
    if (testing.has(api) || busy || grant !== session.csrf) return;
    testing.set(api,model);
    const checks = results.get(api) ?? new Map();
    results.set(api,checks);
    checks.delete(model);
    renderList();
    try {
      const {result,api:current} = await session.fetch('/draft-responses',{
        body:{action:'test',id:api.id,model},signal,timeout:25_000,
      });
      if (signal.aborted || grant !== session.csrf || !apis.includes(api)) return;
      checks.set(model,result);
      Object.assign(api,current);
      updated(api.id);
    } catch {
      checks.set(model,{ok:false,message:'测试失败，请稍后重试。'});
    } finally {
      testing.delete(api);
      if (!signal.aborted && grant === session.csrf && apis.includes(api)) renderList();
    }
  };
  const tests = api => {
    const panel = node('div',null,'workspace-model-tests');
    const hint = api.models.length ? '每次测试只发送一条示例消息，可能消耗少量额度。' : '暂无模型，请刷新或手动添加。';
    panel.append(node('small',hint));
    const rows = node('div',null,'workspace-test-models');
    for (const model of api.models) {
      const row = node('div',null,'workspace-test-model');
      const details = node('div');
      const unavailable = api.unavailable?.includes(model);
      const label = node(unavailable ? 's' : 'span',model);
      label.title = model;
      details.append(label);
      const result = results.get(api)?.get(model);
      if (result) {
        const note = node('small',result.ok ? '可用 · '+result.elapsedMs+' ms' : result.message,
          result.ok ? 'workspace-test-ok' : 'workspace-responses-error');
        note.setAttribute('role','status');
        details.append(note);
      } else if (unavailable) details.append(node('small','不可用'));
      else if (api.manualModels?.includes(model)) details.append(node('small','手动添加'));
      const run = button(testing.get(api) === model ? '测试中…' : '测试',null,() => void test(api,model));
      run.setAttribute('aria-label','测试 '+model);
      run.disabled = testing.has(api);
      row.append(details,run);
      rows.append(row);
    }
    panel.append(rows);
    return panel;
  };
  const renderList = () => {
    const top = list.querySelector('.workspace-test-models')?.scrollTop ?? 0;
    list.replaceChildren();
    for (const api of apis) {
      const row = node('div',null,'workspace-responses-row');
      const details = node('div');
      const count = api.models.length+' 个模型'+(api.unavailable?.length ? ' · '+api.unavailable.length+' 不可用' : '');
      const summary = refreshing.has(api) && !api.models.length ? '正在获取模型…' : count;
      details.append(node('span',api.name),node('small',new URL(api.url).host+' · '+summary));
      if (failed.has(api)) details.append(node('small',api.models.length
        ? '刷新失败，已保留可用列表' : '未获取到模型，请重试或手动添加','workspace-responses-error'));
      details.title = api.url;
      const refresh = button('刷新 '+api.name+' 的模型',RefreshCw,() => void discover(api));
      refresh.disabled = refreshing.has(api) || testing.has(api);
      refresh.setAttribute('aria-busy',String(refreshing.has(api)));
      const toggle = button('模型测试',FlaskConical,() => {
        expanded = expanded === api.id ? undefined : api.id;
        renderList();
        list.querySelector('.workspace-model-tests')?.scrollIntoView({block:'nearest'});
      });
      toggle.append('测试');
      toggle.setAttribute('aria-label',api.name+' 模型测试');
      toggle.setAttribute('aria-expanded',String(expanded === api.id));
      const remove = button('删除 '+api.name,Trash2,() => {
        if (!busy && window.confirm('删除 Responses API「'+api.name+'」？')) void save({action:'remove',id:api.id});
      });
      row.append(details,toggle,refresh,button('编辑 '+api.name,Pencil,() => edit(api)),remove);
      list.append(row);
      if (expanded === api.id) {
        const panel = tests(api);
        list.append(panel);
        panel.querySelector('.workspace-test-models').scrollTop = top;
      }
    }
  };
  const render = () => {
    editor.replaceChildren();
    add.disabled = busy;
    status.textContent = '';
    renderList();
  };
  const discover = async api => {
    if (refreshing.has(api) || grant !== session.csrf) return;
    refreshing.add(api);
    failed.delete(api);
    renderList();
    try {
      const data = await session.fetch('/draft-responses',{body:{action:'refresh',id:api.id},timeout:12_000});
      if (grant !== session.csrf || !apis.includes(api)) return;
      if (!data.refreshed) failed.add(api);
      const different = JSON.stringify(api.discovered) !== JSON.stringify(data.api.discovered) ||
        JSON.stringify(api.unavailable) !== JSON.stringify(data.api.unavailable);
      Object.assign(api,data.api);
      if (different) updated(api.id);
    } catch {
      failed.add(api);
    } finally {
      refreshing.delete(api);
      if (grant === session.csrf && apis.includes(api)) renderList();
    }
  };
  const load = (entries,saved) => {
    apis = entries;
    results.clear();
    expanded = undefined;
    failed.clear();
    render();
    for (const api of apis) {
      if (api.stale || api.name === saved) void discover(api);
    }
  };
  const save = async body => {
    if (busy || grant !== session.csrf) return;
    busy = true;
    status.textContent = '正在保存…';
    section.inert = true;
    try {
      const data = await session.fetch('/draft-responses',{body});
      if (grant !== session.csrf) return;
      busy = false;
      load(data.apis,body.name);
      changed(body.id);
    } catch (error) {
      status.textContent = error.message || '保存失败，请重试。';
    } finally { busy = false; section.inert = false; }
  };
  const edit = api => {
    if (busy) return;
    expanded = undefined;
    renderList();
    add.disabled = true;
    status.textContent = '';
    const form = node('form');
    form.append(node('strong',api ? '编辑 Responses API' : '添加 Responses API'));
    form.autocomplete = 'off';
    const field = (label,type,placeholder,value,limit) => {
      const row = node('label',label);
      const input = node('input');
      input.type = type;
      input.maxLength = limit;
      input.placeholder = placeholder;
      input.value = value ?? '';
      input.required = type !== 'password';
      input.spellcheck = false;
      if (type === 'password') input.autocomplete = 'new-password';
      row.append(input); form.append(row);
      return input;
    };
    const name = field('名称','text','例如：我的接口',api?.name,64);
    const url = field('接口地址','url','https://api.openai.com/v1/responses',api?.url,2048);
    const secret = field('API Key','password',api?.hasKey ? '已设置，留空保留原密钥' : '无需鉴权时可留空','',4096);
    const models = field('补充模型 ID（选填）','text','列表里没有的模型，多个用逗号分隔',api?.manualModels?.join(', '),13000);
    models.required = false;
    const actions = node('div',null,'workspace-responses-actions');
    const submit = node('button','保存');
    submit.type = 'submit';
    actions.append(button('取消',null,render),submit);
    form.append(actions);
    form.onsubmit = event => {
      event.preventDefault();
      const parsed = new URL(url.value);
      if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' &&
          ['localhost','127.0.0.1','[::1]'].includes(parsed.hostname))) ||
          parsed.username || parsed.password || parsed.search || parsed.hash) {
        status.textContent = '请使用不含凭据和查询参数的 HTTPS 地址，本机回环地址可用 HTTP。';
        return;
      }
      const ids = [...new Set(models.value.split(/[,，\s]+/).filter(Boolean))];
      if (!name.value.trim()) { status.textContent = '请输入名称。'; return; }
      if (ids.length > 64 || ids.some(id => id.length > 200)) {
        status.textContent = '最多补充 64 个模型，每个 ID 不超过 200 个字符。'; return;
      }
      void save({action:'save',id:api?.id,name:name.value.trim(),url:url.value.trim(),
        models:ids,apiKey:secret.value.trim() || undefined});
    };
    editor.replaceChildren(form);
    name.focus({preventScroll:true});
    actions.scrollIntoView({block:'nearest'});
  };
  add.disabled = true;
  const ready = read('/draft-responses').then(data => {
    if (grant !== session.csrf) return;
    load(data.apis ?? []);
  }).catch(() => { status.textContent = '无法读取接口设置，请稍后重试。'; });
  return async () => { await ready; return apis; };
}
