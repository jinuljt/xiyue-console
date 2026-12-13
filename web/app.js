'use strict';
const $ = (id) => document.getElementById(id);
let state = {abilities: {}, tasks: [], schedules: [], events: []};
let editingAbility = null;
let refreshActive;
let lastSnapshot = '';
let providerOptions = null;
const settingsDirty = new Set();
const settingsEditCount = {};
const settingsScopes = ['device','voice','model','search','access','privacy'];
let settingsSaving = false;
let settingsRevision = 0;
let savedSettings;
let serverStatus = null;
let consoleView = 'home';
let practiceAvailable = false;
let roomAudio;
let roomAudioDirty = false;
let roomAudioPending = false;
let roomAudioRead = 0;
let roomAudioRefreshing = false;
let lastActivityPage;
const titles = {
  home: ['系统总览', '配置服务、管理能力，了解喜悦的运行情况。'],
  system: ['系统配置', '选择语音与模型服务，配置外部 Agent 和基础设置。'],
  abilities: ['能力中心', '查看和配置音箱提供的能力。'],
  'device-status': ['设备状态', '查看语音助手当前状态和服务最近一次调用结果。'],
  usage: ['用量', '查看第三方服务调用和费用估算。'],
  dialogues: ['对话记录', '按日期范围查看语音对话。'],
  tasks: ['待办', '记录和完成要做的事。'],
  timers: ['倒计时', '开始倒计时、查看剩余时间或停止响铃。'],
  alarms: ['闹钟', '管理响铃时间、重复方式和稍后提醒。'],
  automation: ['自动化', '设置触发条件和动作，查看执行结果。'],
  'automation-editor': ['自动化', '']
};
const statusNames = {waiting: '等待确认', timer: '计时中', paused: '已暂停', done: '已完成', cancelled: '已取消', running: '进行中'};
function el(tag, text, className) {const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (className) e.className = className; return e;}
function button(text, handler, cls = '') {const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', () => handle(handler, b)); return b;}
function toast(text) {$('toast').textContent = text; $('toast').hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => {$('toast').hidden = true;}, 4500);}
async function api(path, method = 'GET', body) {
  const response = await fetch(path, {method, headers: {'Content-Type': 'application/json', 'X-Xiyue-Request': 'console'}, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(path === '/api/settings/verify' ? 50000 : 10000)});
  if (!response.ok) {let message = '操作失败，请重试'; try {message = (await response.json()).error || message;} catch {} throw new Error(message);}
  return response.json();
}
async function handle(fn, b) {if (b) b.disabled = true; try {await fn();} catch (e) {toast(e.message);} finally {if (b) b.disabled = false;}}
function page(name) {
  let settingsTab = name.startsWith('settings/') ? name.slice(9) : 'device';
  if (settingsTab === 'dialogue') settingsTab = 'voice';
  if (!settingsScopes.includes(settingsTab)) settingsTab = 'device';
  if (name.startsWith('settings/')) name = 'system';
  if (name === 'schedules') {
    name = 'automation';
    showAutomation('rules');
  }
  if (name==='automation/edit') name=ruleEditorOpen?'automation-editor':'automation';
  const custom = name.startsWith('capability/') && state.abilities[name.slice('capability/'.length)];
  const customPage = name.startsWith('capability/');
  const target = customPage ? 'capability' : titles[name] ? name : 'home';
  consoleView = target;
  if (Object.hasOwn(clockCapabilities,target) && state.features?.[target] === false) {
    location.hash = 'abilities';
    return;
  }
  const title = customPage ? [custom?.manifest.name || '能力', custom?.manifest.description || ''] : titles[target];
  document.querySelectorAll('.page').forEach(p => {p.hidden = p.id !== target;});
  document.querySelectorAll('[data-page]').forEach(button=>{
    const active=button.dataset.page===(target==='automation-editor'?'automation':name);
    button.classList.toggle('selected',active);
    if(active)button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  $('page-title').textContent = title[0]; $('page-subtitle').textContent = title[1];
  if (target === 'alarms' && state.settings) initializeAlarmTime();
  if (target === 'capability') renderCustomCapability(custom);
  if (target !== 'system' || settingsTab !== 'access') hideCapabilityToken();
  if (target === 'system') {
    for (const panel of document.querySelectorAll('[data-settings-scope]')) panel.hidden = panel.dataset.settingsScope !== settingsTab;
    for (const link of document.querySelectorAll('[data-settings-tab]')) {
      if (link.dataset.settingsTab === settingsTab) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
  }
  $('new-task').hidden = target !== 'tasks';
  $('http-open').hidden = target !== 'abilities';
}
function showAutomation(group) {
  for (const b of document.querySelectorAll('[data-automation]')) {
    const selected = b.dataset.automation === group;
    b.setAttribute('aria-pressed', String(selected));
    $(b.getAttribute('aria-controls')).hidden = !selected;
  }
  if (group === 'runs' && state.settings) handle(loadExternalTasks);
}
const voiceStageLabels = {configuration:'配置不完整', capture:'收音失败', cancelled:'语音已取消', local_task:'本地任务创建失败', confirmed_on_device:'已处理登录指令', conversation_ended:'对话已结束', alarm_stopped:'已停止响铃', asr:'识别失败', model:'模型回复失败', playback:'播报失败', completed:'已处理'};
function when(iso, timeZone = state.settings?.timezone) {
  return new Date(iso).toLocaleString('zh-CN', {timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
}
function active(t) {return !['done', 'cancelled'].includes(t.status);}
function empty(text) {return el('div', text, 'empty');}
function renderTasks() {
  const tasks = [...state.tasks].reverse().filter(task => task.ability_id === 'todo');
  const rows = tasks.map(task => {
    const act = action => async () => {
      await api(`/api/tasks/${task.id}/${action}`, 'POST', {index:task.index,status:task.status});
      await refresh();
    };
    const controls = [];
    if (task.status === 'waiting') controls.push(button('标记完成',act('confirm'),'secondary'));
    if (task.status === 'paused') controls.push(button('继续',act('resume'),'secondary'));
    if (active(task)) controls.push(button('取消',act('cancel'),'secondary'));
    const content = task.steps[0]?.text.replace(/^待办：|。完成后请确认。$/g,'') || task.title;
    return [content,when(task.created_at),task.status === 'waiting' ? '待完成' : statusNames[task.status],controls];
  });
  tableContent('task-list',['事项','创建时间','状态','操作'],rows,'还没有待办。');
}
// System-owned manifests do not represent user-authored workflows.
const builtinAbilityIDs = new Set(['todo', 'reminder', 'quick-timer']);
const clockCapabilities = {
  timers: ['倒计时','按时长倒数，到点响铃。'],
  alarms: ['闹钟','按时间响铃，支持重复与稍后提醒。']
};
function tableContent(id, headings, rows, emptyText, className = '') {
  if (!rows.length) {$(id).replaceChildren(empty(emptyText));return;}
  const wrap = el('div',undefined,'desktop-table');
  const table = el('table',undefined,className);
  const head = table.createTHead().insertRow();
  for (const name of headings) {
    const col = el('th',name);
    col.scope = 'col';
    head.append(col);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (Array.isArray(value)) {
        const actions = el('div',undefined,'table-actions');
        actions.append(...value);
        cell.append(actions);
      } else if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? '—';
    }
  }
  wrap.append(table);
  $(id).replaceChildren(wrap);
}
function capabilityRow(name, description, status, actions) {
  const info = el('div', undefined, 'capability-info');
  info.append(el('strong', name), el('p', description));
  for (const action of actions) action.classList.replace('secondary','table-link');
  return [info, status, actions];
}
function renderCapabilityTable(id, rows, emptyText) {
  tableContent(id,['名称','状态','操作'],rows,emptyText,'capability-table');
}
function setCapabilityStatus(badge, enabled) {
  badge.textContent = enabled === undefined ? '—' : enabled ? '已启用' : '未启用';
  badge.className = enabled === undefined ? '' : enabled ? 'badge' : 'badge paused';
}
function capabilityStatus(enabled) {
  const badge = el('span');
  setCapabilityStatus(badge, enabled);
  return badge;
}
function centerCapabilityRow(name, description, status, actions, runtime = null) {
  const [info, badge, controls] = capabilityRow(name, description, status, actions);
  return [info, badge, runtime, controls];
}
function savedAbilityRow(a) {
  const m = a.manifest;
  const status = capabilityStatus(a.enabled);
  const description = m.id === 'quick-timer' ? '设置倒计时，到点响铃。' : m.description;
  const detail = button('详情', () => openConfig(m.id), 'secondary');
  detail.setAttribute('aria-label', `查看${m.name}详情`);
  return centerCapabilityRow(m.name, description, status, [detail]);
}
function renderAbilities() {
  const abilities = Object.values(state.abilities).sort((a,b) => a.manifest.id.localeCompare(b.manifest.id));
  const custom = abilities.filter(a => a.manifest.menu);
  const roomBadge = capabilityStatus();
  roomBadge.id = 'room-audio-enabled';
  const roomRuntime = el('span');
  roomRuntime.id = 'room-audio-runtime';
  const detail = button('配置与控制', openRoomAudio, 'secondary');
  detail.setAttribute('aria-label', '远程听音配置与控制');
  const roomRow = centerCapabilityRow('远程听音', '在音箱播放局域网收音设备的实时声音。', roomBadge, [detail], roomRuntime);
  const clockRows = Object.entries(clockCapabilities).map(([id,[name,description]]) => {
    const enabled = state.features?.[id] !== false;
    const toggle = button(enabled ? '停用' : '启用',async () => {
      await api('/api/features/'+id,'PUT',{enabled:!enabled});
      await refresh();
    },'secondary');
    const actions = enabled ? [button('管理',() => {location.hash=id;},'secondary'),toggle] : [toggle];
    return centerCapabilityRow(name,description,capabilityStatus(enabled),actions);
  });
  const practice = Boolean(state.settings?.practice_enabled);
  const practiceRow = centerCapabilityRow('外语陪练', '用选定语言练习口语和情景对话。', capabilityStatus(practice),
    [button('配置', openPractice, 'secondary')], practice && !practiceAvailable ? '语音配置不足' : null);
  const haEnabled = networkConfig ? Boolean(networkConfig.home_assistant && networkConfig.ha_key) : undefined;
  const haRow = centerCapabilityRow('Home Assistant', '读取已选择的设备状态，将灯和开关接入自动化。',
    capabilityStatus(haEnabled), [button('配置', () => openHA(), 'secondary')]);
  const tools = (networkConfig?.tools || []).filter(tool=>tool.kind==='http').map(tool=>
    centerCapabilityRow(tool.name,tool.description+' · '+toolChannels(tool),capabilityStatus(true),
      [button('配置',()=>openHTTP(tool),'secondary'),button('移除',()=>removeNetworkTool(tool),'secondary')]));
  tableContent('ability-list',['名称','启用状态','运行情况','操作'],
    [roomRow,...clockRows,practiceRow,haRow,...custom.map(savedAbilityRow),...tools],
    '暂无能力。','capability-table ability-center-table');
  renderCapabilityMenus(custom);
  renderRoomAudioBadge();
}
function navIcon(name) {
  const ns='http://www.w3.org/2000/svg';
  const icon=document.createElementNS(ns,'svg');
  const use=document.createElementNS(ns,'use');
  icon.setAttribute('class','nav-icon');
  icon.setAttribute('aria-hidden','true');
  use.setAttribute('href','#icon-'+name);
  icon.append(use);
  return icon;
}
function renderCapabilityMenus(custom) {
  const routes = Object.entries(clockCapabilities).filter(([id])=>state.features?.[id]!==false)
    .map(([id,[name]])=>[id,name]);
  for (const {manifest,enabled} of custom) {
    if (enabled) routes.push(['capability/'+manifest.id,manifest.name]);
  }
  const links = routes.map(([route,name]) => {
    const link = button('',()=>{location.hash=route;});
    const icon = navIcon({timers:'timer', alarms:'alarm'}[route] || 'abilities');
    link.append(icon, document.createTextNode(' ' + name));
    link.dataset.page=route;
    const selected=location.hash==='#'+route;
    link.classList.toggle('selected',selected);
    if(selected)link.setAttribute('aria-current','page');
    return link;
  });
  $('capability-menu').replaceChildren(...links);
}
function renderCustomCapability(ability) {
  if (!ability?.manifest.menu || !ability.enabled) {
    $('custom-capability-actions').replaceChildren();
    $('custom-capability-runs').replaceChildren(empty('此能力未启用。'));
    return;
  }
  const id=ability.manifest.id;
  $('custom-capability-actions').replaceChildren(button('运行',()=>openTask(id,'flow'),'primary'),
    button('配置',()=>openConfig(id),'secondary'));
  renderFlowRuns('custom-capability-runs',state.tasks.filter(task=>task.ability_id===id));
}
function renderRoomAudioBadge(unavailable = false) {
  const badge = $('room-audio-enabled');
  if (badge) {
    const stages = {stopped:'已停止', connecting:'连接中', connected:'等待音频', playing:'听音中',
      reconnecting:'重连中', paused:'暂时让行', stopping:'停止中'};
    setCapabilityStatus(badge, roomAudio?.listening);
    const runtime = $('room-audio-runtime');
    const label = unavailable ? '暂时无法读取' : !roomAudio ? '—' :
      !roomAudio.available ? '播放不可用' : roomAudio.config.source ? stages[roomAudio.status.stage] : '—';
    runtime.textContent = label || '—';
  }
  $('stat-abilities').textContent = Object.values(state.abilities)
    .filter(a => a.manifest.menu && a.enabled).length +
    Object.keys(clockCapabilities).filter(id=>state.features?.[id]!==false).length +
    Number(Boolean(roomAudio?.available && roomAudio.config.source)) + Number(Boolean(state.settings?.practice_enabled && practiceAvailable));
}
async function openRoomAudio() {
  $('room-audio-dialog').showModal();
  try {await loadRoomAudio();}
  catch (error) {$('room-audio-status').textContent = error.message;}
}
function roomAudioDraft() {
  return {name: $('room-audio-name').value.trim(), source: $('room-audio-source').value.trim(),
    volume: $('room-audio-volume').valueAsNumber, auto_gain: $('room-audio-auto-gain').checked,
    voice_enhancement: $('room-audio-voice-enhancement').checked,
    sound_lighting: $('room-audio-sound-lighting').checked,
    username: $('room-audio-username').value.trim(),
    password: $('room-audio-password').value};
}
function renderRoomAudio() {
  renderRoomAudioBadge();
  if (!roomAudio) return;
  const {available, config, status} = roomAudio;
  if (!roomAudioDirty) {
    $('room-audio-name').value = config.name || '';
    $('room-audio-source').value = config.source;
    $('room-audio-volume').value = config.volume;
    $('room-audio-auto-gain').checked = Boolean(config.auto_gain);
    $('room-audio-voice-enhancement').checked = config.voice_enhancement !== false;
    $('room-audio-sound-lighting').checked = Boolean(config.sound_lighting);
    $('room-audio-username').value = config.username || '';
    $('room-audio-password').value = '';
  }
  const stopping = status.stage === 'stopping';
  for (const field of ['name','volume']) $('room-audio-'+field).disabled = stopping || roomAudioPending;
  for (const field of ['source','voice-enhancement','auto-gain','sound-lighting','username','password']) {
    $('room-audio-'+field).disabled = status.running || roomAudioPending;
  }
  $('room-audio-light-option').hidden = !roomAudio.sound_lighting_available;
  const draft = roomAudioDraft();
  $('room-audio-gain-option').hidden = draft.voice_enhancement;
  const savedPassword = roomAudio.password_configured && draft.source === config.source && draft.username === config.username;
  $('room-audio-password').placeholder = savedPassword ? '已保存，留空沿用' : '';
  $('room-audio-auth-note').textContent = savedPassword
    ? '留空沿用已保存的密码。清空用户名并保存可取消登录。'
    : '按 IP Webcam 中设置的用户名和密码填写。更换地址或用户名后，请重新输入密码。';
  $('room-audio-save').disabled = roomAudioPending || stopping || !roomAudioDirty;
  $('room-audio-verify').disabled = roomAudioPending || status.running || !roomAudioDraft().source;
  const listening = status.running || roomAudio.listening;
  $('room-audio-play').disabled = roomAudioPending || status.stage === 'stopping' ||
    (!listening && (!available || !draft.source));
  $('room-audio-play').textContent = listening ? '停止听音' : '开始听音';
  const labels = {stopped: '已停止', connecting: '正在连接收音设备', connected: '已连接，等待音频数据',
    playing: '正在向音箱送音', reconnecting: '音频流中断或不可用，正在重连',
    paused: '已让行，等待音箱空闲', stopping: '正在停止'};
  const label = available ? [status.running ? status.name : config.name, labels[status.stage] || '状态暂不可用', status.problem].filter(Boolean).join(' · ')
    : '此设备没有可用的本地播放入口';
  if ($('room-audio-status').textContent !== label) $('room-audio-status').textContent = label;
  $('room-audio-last').textContent = status.last_audio_at
    ? '最近收到音频数据 ' + new Date(status.last_audio_at).toLocaleTimeString('zh-CN', {timeZone: state.settings?.timezone}) : '';
  renderRoomAudioLevel(status.input_dbfs);
}
function renderRoomAudioLevel(level) {
  $('room-audio-meter').value = Number.isFinite(level) ? level : -90;
  $('room-audio-level').textContent = !Number.isFinite(level) ? '等待读数' :
    level <= -90 ? '低于 −90 dBFS' : `${level} dBFS`;
}
async function refreshRoomAudioMeter() {
  if (document.hidden || !$('room-audio-dialog').open || roomAudioPending || roomAudioRefreshing ||
      !roomAudio?.status.running) return;
  roomAudioRefreshing = true;
  try {await loadRoomAudio();}
  catch {renderRoomAudioLevel();}
  finally {roomAudioRefreshing = false;}
}
async function loadRoomAudio() {
  const read = ++roomAudioRead;
  const next = await api('/api/room-audio');
  if (read !== roomAudioRead) return;
  roomAudio = next;
  renderRoomAudio();
}
async function roomAudioAction(action) {
  if (roomAudioPending) return;
  roomAudioPending = true;
  roomAudioRead++;
  renderRoomAudio();
  try {await action();}
  finally {roomAudioPending = false; renderRoomAudio();}
}
$('room-audio-form').addEventListener('input', () => {
  roomAudioDirty = true;
  $('room-audio-check').hidden = true;
  renderRoomAudio();
});
function saveRoomAudioDraft() {
  return roomAudioAction(async () => {
    const submitted = roomAudioDraft();
    if (roomAudio.status.running) {
      await api('/api/room-audio', 'PATCH', {name:submitted.name, volume:submitted.volume});
      roomAudioDirty = false;
      await loadRoomAudio();
      return;
    }
    if (submitted.source) await api('/api/room-audio/start', 'POST', {config:submitted});
    else await api('/api/room-audio', 'PUT', submitted);
    roomAudioDirty = false;
    await loadRoomAudio();
    toast(submitted.source ? '配置已保存，正在连接音源' : '远程听音设置已保存');
  });
}
$('room-audio-form').addEventListener('submit', event => {
  event.preventDefault();
  handle(saveRoomAudioDraft);
});
for (const field of ['name','volume']) {
  $('room-audio-'+field).addEventListener('change', () => {
    if (roomAudio?.status.running && roomAudioDirty && $('room-audio-form').reportValidity()) {
      handle(saveRoomAudioDraft);
    }
  });
}
$('room-audio-verify').addEventListener('click', () => handle(() => roomAudioAction(async () => {
  if (!$('room-audio-form').reportValidity()) return;
  const check = $('room-audio-check');
  check.hidden = false;
  check.textContent = '正在检查音频格式和数据';
  try {
    const result = await api('/api/room-audio/verify', 'POST', roomAudioDraft());
    check.textContent = `已收到音频数据 · ${result.sample_rate} Hz · ${result.channels} 声道`;
  } catch (e) {
    check.textContent = e.message;
  }
})));
$('room-audio-play').addEventListener('click', () => handle(() => {
  const action = roomAudio.status.running || roomAudio.listening ? 'stop' : 'start';
  if (action === 'start' && !$('room-audio-form').reportValidity()) return;
  const body = action === 'start' ? {config: roomAudioDraft()} : {};
  return roomAudioAction(async () => {
    await api(`/api/room-audio/${action}`, 'POST', body);
    roomAudioDirty = false;
    await loadRoomAudio();
  });
}));
function localTimeValue(date, timeZone = state.settings?.timezone) {
  const fields = new Intl.DateTimeFormat('en-CA', {
    timeZone, year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  }).formatToParts(date);
  const t=Object.fromEntries(fields.map(field=>[field.type,field.value]));
  return `${t.year}-${t.month}-${t.day}T${t.hour}:${t.minute}`;
}
function futureLocalTime() {return localTimeValue(new Date(Date.now()+3600000));}
function initializeAlarmTime() {
  const date=$('alarm-form').elements.local_time;
  if (!date.value) date.value=futureLocalTime();
}
let editingAlarm = '';
function editAlarm(alarm) {
  const form=$('alarm-form');
  form.reset();
  editingAlarm=alarm?.id||'';
  if(alarm) {
    form.elements.name.value=alarm.alarm_name;
    form.elements.repeat.value=alarm.repeat;
    const next=new Date(alarm.next_at);
    form.elements.local_time.value=next.getTime()>Date.now()?localTimeValue(next):futureLocalTime();
    form.elements.name.focus();
  } else initializeAlarmTime();
  $('alarm-save').textContent=alarm?'保存闹钟':'添加闹钟';
  $('alarm-edit-cancel').hidden=!alarm;
}
function renderClocks() {
  const alertIDs = new Set(state.events.filter(e=>e.clock_id&&e.delivery==='playing').map(e=>e.clock_id));
  const clockAction = (id,action)=>async()=>{await api(`/api/clocks/${id}/${action}`,'POST',{});await refresh();};
  for (const kind of ['timer','alarm']) {
    const rows=[...state.schedules].reverse()
      .filter(sc=>kind==='alarm'?sc.alarm_name:sc.ability_id==='quick-timer')
      .map(sc=>{
        const ringing=alertIDs.has(sc.id);
        let status=ringing?'响铃中':sc.snooze_at?'稍后提醒':sc.enabled?
          (kind==='timer'?'计时中':'已启用'):sc.repeat==='once'&&new Date(sc.next_at)<Date.now()?'已结束':'已停用';
        if (sc.failure) status=sc.failure;
        const actions=[];
        if (ringing) {
          actions.push(button('停止响铃',clockAction(sc.id,'dismiss'),'secondary'));
          if (kind==='alarm') actions.push(button('稍后 5 分钟',clockAction(sc.id,'snooze'),'secondary'));
        }
        if (kind==='alarm'&&!ringing&&status!=='已结束') {
          actions.push(button(sc.enabled?'停用':'启用',clockAction(sc.id,sc.enabled?'disable':'enable'),'secondary'));
        }
        if (kind==='alarm'&&!ringing) actions.push(button('编辑',()=>editAlarm(sc),'secondary'));
        actions.push(button(kind==='timer'&&sc.enabled?'取消':'删除',clockAction(sc.id,'remove'),'secondary'));
        const due = sc.snooze_at || sc.next_at;
        const details = kind==='alarm' ? repeatNames[sc.repeat] : sc.enabled && !ringing ? el('span','') : '—';
        if (details instanceof Node) details.dataset.due=due;
        const name=sc.alarm_name||sc.inputs?.content?.replace(/，?计时结束。$/,'')||'倒计时';
        return [name,when(due,sc.timezone),details,status,actions];
      });
    tableContent(kind+'-list',['名称',kind==='alarm'?'响铃时间':'预计结束',kind==='alarm'?'重复':'剩余','状态','操作'],rows,
      kind==='alarm'?'还没有闹钟。':'还没有倒计时。');
  }
}
$('timer-form').addEventListener('submit',event=>{
  event.preventDefault();
  handle(async()=>{
    const form=$('timer-form').elements;
    const seconds=form.hours.valueAsNumber*3600+form.minutes.valueAsNumber*60+form.seconds.valueAsNumber;
    await api('/api/clocks/timer','POST',{name:form.name.value,seconds});
    await refresh();
  },event.submitter);
});
$('alarm-form').addEventListener('submit',event=>{
  event.preventDefault();
  handle(async()=>{
    const form=$('alarm-form').elements;
    await api('/api/clocks/alarm'+(editingAlarm?'/'+editingAlarm:''),editingAlarm?'PUT':'POST',
      {name:form.name.value,local_time:form.local_time.value,repeat:form.repeat.value});
    editAlarm();
    await refresh();
  },event.submitter);
});
$('alarm-edit-cancel').addEventListener('click',()=>editAlarm());

const repeatNames={once:'一次',daily:'每天',weekdays:'工作日'};
const ruleActions={speak:'播报文字',wait:'等待一段时间',confirm:'播报并等待确认',
  flow:'运行子流程',tool:'调用工具',if:'判断变量',tone:'播放提示音'};
const pastRuleActions={room_start:'远程听音 · 开始',room_stop:'远程听音 · 停止',http_tool:'调用工具',timer:'启动响铃倒计时'};
let automationOptions={tools:[],states:{}};
const automationToolName=id=>automationOptions.tools.find(item=>item.id===id)?.name;
const stateName=id=>Object.hasOwn(automationOptions.states,id)?automationOptions.states[id].name:'不可用的状态来源';
const stateValue=(id,value)=>Object.hasOwn(automationOptions.states,id)?automationOptions.states[id].options?.[value]||value:value;
const stepLabel=step=>step.action==='tool'?automationToolName(step.value)||ruleActions.tool:ruleActions[step.action]||step.action;
const ruleResults={running:'运行中',completed:'已完成',failed:'失败',skipped:'已跳过',interrupted:'已中断',cancelled:'已停止'};
const ruleSources={manual:'手动',scheduled:'定时',entity:'状态变化',state:'状态变化'};
const rulePhases={action:'正在执行动作',speech:'等待音箱播报',wait:'等待计时结束',confirm:'等待确认',child:'等待子流程'};
let selectedAutomationRun;

function renderAutomation() {
  const rules=state.rules||[];
  const rows=rules.map(rule=>{
    const schedule=rule.schedule;
    const latest=rule.runs?.[0];
    const running=latest?.status==='running';
    const timed=!rule.trigger || rule.trigger==='schedule';
    const invoke=action=>async()=>{await api('/api/automation/'+rule.id+'/'+action,'POST',{});await refresh();};
    const actions=[button('编辑',()=>openRule(rule),'secondary'),button('立即运行',async()=>{
      await invoke('run')();
      showAutomationRun(rule.id,state.rules.find(item=>item.id===rule.id)?.runs?.[0]?.id);
    },'secondary'),button(schedule.enabled?'停用':'启用',invoke(schedule.enabled?'disable':'enable'),'secondary'),
    button('删除',async()=>{if(window.confirm('删除这条自动化？'))await invoke('remove')();},'secondary')];
    if (running) actions.forEach(item=>{item.disabled=true;});
    actions.push(button('导出',()=>exportWorkflow(rule),'secondary'));
    if (!timed && !schedule.enabled) actions[1].disabled=true;
    if (latest) actions.unshift(button('查看运行',()=>showAutomationRun(rule.id,latest.id),'secondary'));
    const trigger = timed ? repeatNames[schedule.repeat]+' · '+when(schedule.next_at,schedule.timezone) :
      rule.trigger==='state' ? stateName(rule.state_source)+' 变为 '+stateValue(rule.state_source,rule.to_state) : '手动';
    const result = latest && (rulePhases[latest.phase] && running ? rulePhases[latest.phase] : ruleResults[latest.status]);
    return [rule.name,trigger,rule.actions.map(stepLabel).join(' → '),
      schedule.enabled?'已启用':'已停用',result,actions];
  });
  tableContent('rule-list',['名称','触发','执行步骤','状态','上次执行','操作'],rows,'暂无自动化。点击「新建自动化」配置你的第一个流程。');
  const runs=rules.flatMap(rule=>(rule.runs||[]).map(run=>({run,rule})))
    .sort((a,b)=>b.run.at.localeCompare(a.run.at));
  tableContent('rule-runs',['时间','流程','来源','结果','操作'],runs.map(({run,rule})=>[
    when(run.at),rule.name,ruleSources[run.source],ruleResults[run.status],
    [button('详情',()=>showAutomationRun(rule.id,run.id),'secondary')]
  ]),'还没有运行记录。');
  if ($('rule-run-dialog').open) renderAutomationRun();
}

function showAutomationRun(rule,run) {
  selectedAutomationRun = {rule,run};
  renderAutomationRun();
  $('rule-run-dialog').showModal();
}
function renderAutomationRun() {
  const rule = (state.rules || []).find(item=>item.id===selectedAutomationRun.rule);
  const run = rule?.runs?.find(item=>item.id===selectedAutomationRun.run);
  const body = $('rule-run-body');
  if (!rule || !run) {body.replaceChildren(el('p','运行记录暂不可用'));return;}
  $('rule-run-title').textContent = rule.name+' · 执行详情';
  const steps = el('ol',undefined,'automation-preview-list');
  const results = run.results || [];
  const labels = run.status==='running' ? rule.actions.map(ruleStepDescription) :
    (run.actions?.map(action=>Object.hasOwn(ruleActions,action)?ruleActions[action]:Object.hasOwn(pastRuleActions,action)?pastRuleActions[action]:action) || rule.actions.map(stepLabel));
  steps.append(...labels.map((description,index)=>{
    const active = run.status==='running' && index===run.step-1;
    const label = results[index] || (active ? rulePhases[run.phase] || '即将执行' :
      run.status==='completed' ? '已执行' : '未执行');
    return el('li',description+' · '+label);
  }));
  const content = [el('p', when(run.at)+' · '+(ruleSources[run.source]||'')+' · '+ruleResults[run.status]),steps];
  if (run.error) content.push(el('p',run.error,'form-error'));
  if (run.status==='running' && run.phase==='confirm') {
    const buttonConfirm = button('确认并继续',async()=>{
      await api('/api/automation/'+rule.id+'/confirm','POST',{run_id:run.id,step:run.step});
      await refresh();
    },'primary');
    content.push(el('p','可在控制台确认，或唤醒音箱说「继续下一步」。'),buttonConfirm);
  }
  if (run.status==='running' && run.phase==='child') {
    const child = state.tasks.find(task=>task.id===run.child_task_id);
    if (child) content.push(el('p',child.title+' · '+(statusNames[child.status]||'')));
    if (child?.status==='waiting') {
      content.push(button('确认并继续',async()=>{
        await api('/api/tasks/'+child.id+'/confirm','POST',{index:child.index,status:child.status});
        await refresh();
      },'primary'));
    }
  }
  if (run.status==='running' && ['wait','confirm','child'].includes(run.phase)) {
    content.push(button('停止本次运行',async()=>{
      await api('/api/automation/'+rule.id+'/cancel','POST',{run_id:run.id});
      await refresh();
    },'secondary'));
  }
  body.replaceChildren(...content);
}
function renderFlowRuns(id,tasks) {
  const rows=[...tasks].reverse().map(task=>{
    const invoke=action=>async()=>{
      await api('/api/tasks/'+task.id+'/'+action,'POST',{index:task.index,status:task.status});
      await refresh();
    };
    const actions=[];
    if (task.status==='waiting') actions.push(button('确认并继续',invoke('confirm'),'secondary'));
    if (task.status==='paused') actions.push(button('继续',invoke('resume'),'secondary'));
    if (task.status==='waiting'||task.status==='timer') actions.push(button('暂停',invoke('pause'),'secondary'));
    if (active(task)) actions.push(button('取消',invoke('cancel'),'secondary'));
    return [task.title,when(task.created_at),statusNames[task.status],task.steps[task.index]?.text,actions];
  });
  tableContent(id,['流程','开始时间','状态','当前步骤','操作'],rows,'还没有流程运行记录。');
}
const ruleForm = $('rule-form');
const inlineRuleEditor = matchMedia('(max-width: 920px)');
const ruleStepParts = new WeakMap();
const rulePanelParts = new WeakMap();
let selectedRulePart;
let editingRule = '';
let ruleStepKey = 0;
let ruleEditorOpen = false;
let ruleEditorDirty = false;
let ruleSaving = false;

function registerRulePart(control, panel, slot) {
  const part = {control, panel, slot};
  rulePanelParts.set(panel, part);
  control.onclick=()=>selectRulePart(part);
  return part;
}
const triggerPart=registerRulePart($('rule-trigger-button'),$('rule-trigger-panel'),$('rule-trigger-slot'));
registerRulePart($('rule-condition-button'),$('rule-condition-panel'),$('rule-condition-slot'));

function placeRulePart() {
  if (!selectedRulePart) return;
  const {panel,slot}=selectedRulePart;
  (inlineRuleEditor.matches ? slot : $('rule-detail')).append(panel);
}
inlineRuleEditor.addEventListener('change',placeRulePart);

function selectRulePart(part) {
  if (selectedRulePart) {
    const {control,panel,slot}=selectedRulePart;
    control.setAttribute('aria-expanded','false');
    panel.hidden=true;
    slot.append(panel);
  }
  selectedRulePart=part;
  if (!part) return;
  part.control.setAttribute('aria-expanded','true');
  part.panel.hidden=false;
  placeRulePart();
}

function ruleDuration(seconds, kind, field) {
  const duration=el('input');duration.name=field ? '' : 'seconds';duration.type='number';
  duration.min=kind==='confirm'?0:1;duration.required=true;
  const unit=el('select');unit.dataset.durationUnit='';
  unit.append(new Option('秒','1'),new Option('分钟','60'),new Option('小时','3600'));
  const scale=seconds>=3600&&seconds%3600===0?3600:seconds>=60&&seconds%60===0?60:1;
  unit.value=String(scale);
  duration.value=seconds/scale;
  const updateLimit=()=>{duration.max=Math.floor((field?.max || (kind==='wait'?604800:86400))/Number(unit.value));};
  unit.onchange=updateLimit;
  updateLimit();
  const controls=el('div',undefined,'rule-duration');
  const label=field?.label || (kind==='confirm'?'等待时长（0 表示一直等待）':'等待时长');
  controls.append(inputLabel(label,duration),inputLabel('单位',unit));
  if (field) duration.dataset.toolArgument=field.name;
  return controls;
}

function appendRuleAction(step) {
  const container=$('rule-actions');
  if(container.children.length>=64)return;
  const row=el('li',undefined,'rule-action-row');
  row.dataset.stepKey=String(++ruleStepKey);
  const control=el('button',undefined,'rule-part');
  control.type='button';
  control.setAttribute('aria-controls','rule-step-panel-'+row.dataset.stepKey);
  control.setAttribute('aria-expanded','false');
  const stepTitle=el('strong'), summary=el('small');
  control.append(stepTitle,summary);
  const panel=el('section',undefined,'rule-part-panel');
  panel.id='rule-step-panel-'+row.dataset.stepKey;
  panel.hidden=true;
  const heading=el('h3');
  const choice=el('select');
  choice.setAttribute('aria-label','步骤动作');
  choice.required=true;
  choice.append(new Option('选择动作',''),...Object.entries(ruleActions).filter(([id])=>id!=='flow'||step?.action==='flow').map(([id,label])=>new Option(label,id)));
  const params=el('div',undefined,'rule-params');
  const tools=el('div',undefined,'table-actions');
  function reorderButton(label, change) {
    const item = el('button',label,'secondary');
    item.type='button';
    item.onclick=()=>{change();ruleEditorDirty=true;updateRuleActions();};
    return item;
  }
  const up=reorderButton('上移',()=>row.previousElementSibling?.before(row));
  const down=reorderButton('下移',()=>row.nextElementSibling?.after(row));
  const remove=reorderButton('移除',()=>{
    const neighbor=row.nextElementSibling || row.previousElementSibling;
    selectRulePart(ruleStepParts.get(neighbor) || triggerPart);
    row.remove();
  });
  tools.append(up,down,remove);

  function showParams(initial) {
    params.replaceChildren();
    if (['speak','confirm'].includes(choice.value)) {
      const value=el('input');
      value.name='value';
      value.required=true;
      value.maxLength=1333;
      if (choice.value==='speak'||choice.value==='confirm') value.placeholder='可引用前一步的变量，例如 {{order.status}}';
      value.value=initial?.value||'';
      const labels={speak:'播报内容',confirm:'确认前播报的提示'};
      params.append(inputLabel(labels[choice.value],value));
    }
    if (['wait','confirm'].includes(choice.value)) {
      const seconds=initial ? initial.seconds ?? (choice.value==='confirm'?0:60) : 60;
      params.append(ruleDuration(seconds,choice.value));
    }
    if (choice.value==='confirm') {
      const timeout=el('select');timeout.name='on_timeout';
      timeout.append(new Option('结束流程','stop'),new Option('继续下一步','continue'));
      timeout.value=initial?.on_timeout||'stop';
      const next=el('select');next.dataset.ruleNext='';
      const timeoutLabel=inputLabel('未及时确认时',timeout);
      const duration=params.querySelector('[name=seconds]');
      const showTimeout=()=>{timeoutLabel.hidden=duration.valueAsNumber===0;};
      duration.addEventListener('input',showTimeout);
      showTimeout();
      params.append(inputLabel('确认后',next),timeoutLabel);
    }
    if (choice.value==='tone') {
      const tone=el('select');tone.name='value';
      tone.append(new Option('提示音','cue'),new Option('响铃音','alarm'));
      tone.value=initial?.value||'cue';
      params.append(inputLabel('提示音',tone));
    }
    if (choice.value==='if') {
      const path=el('input');path.name='value';path.required=true;
      path.placeholder='例如 order.status 或 result.items.0.ready';path.value=initial?.value||'';
      const expected=el('input');expected.name='equals';expected.maxLength=1000;
      const comparison=el('select');comparison.name='comparison';
      comparison.append(new Option('文本','text'),new Option('数字、布尔值或空值','json'));
      comparison.value=initial && typeof initial.equals!=='string'?'json':'text';
      if (initial && 'equals' in initial) expected.value=comparison.value==='text'?initial.equals:JSON.stringify(initial.equals);
      const target=el('select');target.dataset.ruleNext='';target.dataset.otherwise='';
      params.append(inputLabel('变量或字段',path),inputLabel('值类型',comparison),inputLabel('等于',expected),
        inputLabel('不相等时',target),el('small','相等时继续执行下一步。','muted'));
    }
    if (choice.value==='tool') {
      const selection=el('select');
      selection.name='value';selection.required=true;
      const options=automationOptions.tools;
      selection.append(new Option('选择工具',''),...options.map(tool=>new Option(tool.name,tool.id)));
      if (initial?.value && !options.some(tool=>tool.id===initial.value)) {
        const missing=new Option('原工具不可用，请重新选择','');
        selection.options[0].replaceWith(missing);
      }
      selection.value=options.some(tool=>tool.id===initial?.value)?initial.value:'';
      const inputs=el('div',undefined,'field-grid');
      const details=el('div');
      const render=()=>{
        const tool=options.find(item=>item.id===selection.value);
        const previous=tool?.id===initial?.value?initial?.parameters:{};
        inputs.replaceChildren(...(tool?.parameters || []).map(param=>{
          if (param.type==='duration') return ruleDuration(Number(previous?.[param.name] || 60),'tool',param);
          const input=el('input');
          input.placeholder=param.type==='boolean'?'true、false 或 {{变量}}':'';
          input.dataset.toolArgument=param.name;
          input.required=param.type!=='optional_text';
          if(param.max) input.maxLength=param.max;
          input.value=previous?.[param.name]??'';
          return inputLabel(param.label||param.name,input);
        }));
        details.replaceChildren();
        if (tool?.result) {
          const saveAs=el('input');saveAs.name='save_as';saveAs.maxLength=32;
          saveAs.pattern='[A-Za-z_][A-Za-z0-9_]{0,31}';saveAs.placeholder='例如 result';
          saveAs.value=tool.id===initial?.value?initial.save_as||'':'';
          details.append(inputLabel('结果变量名（可选）',saveAs));
        }
        for (const text of [tool?.note,tool?.hint]) {
          if (text) details.append(el('p',text,'muted'));
        }
      };
      selection.onchange=render;
      params.append(inputLabel('工具',selection),inputs,details);
      render();
    }
    if (choice.value==='flow') {
      const selection=el('select');
      selection.name='value';selection.required=true;
      selection.append(new Option('选择子流程',''));
      for(const a of Object.values(state.abilities)) {
        if(!a.enabled||builtinAbilityIDs.has(a.manifest.id)||a.manifest.id==='guided-flow'||
          a.manifest.fields.some(f=>f.required&&!a.config?.[f.key]&&!f.default))continue;
        selection.append(new Option(a.manifest.name,a.manifest.id));
      }
      selection.value=initial?.value||'';
      params.append(inputLabel('流程',selection));
      if(selection.options.length===1) params.append(el('p','请启用子流程并填写必填参数。','muted'));
    }
    updateRuleActions();
  }

  choice.onchange=()=>showParams();
  const part=registerRulePart(control,panel,row);
  Object.assign(part,{choice,params,stepTitle,summary,heading,tools:[up,down,remove]});
  ruleStepParts.set(row,part);
  panel.append(heading,inputLabel('步骤动作',choice),params,tools);
  row.append(control,panel);
  container.append(row);
  choice.value=step?.action||'';
  showParams(step);
  return part;
}

function ruleStepDescription(step) {
  let description = stepLabel(step);
  if (step.action==='tool') return description+(step.save_as?' · 保存为 '+step.save_as:'');
  if (step.action==='if') return description+' · '+step.value+' 等于 '+JSON.stringify(step.equals)+(step.next?' · 不等时跳到第 '+step.next+' 步':' · 不等时结束');
  if (step.action==='flow') return description+' · '+(state.abilities[step.value]?.manifest.name || '流程');
  if (step.value) description += ' · '+step.value;
  if (step.seconds) description += ' · '+formatDuration(step.seconds);
  if (step.next) description += ' · 确认后跳到第 '+step.next+' 步';
  if (step.on_timeout && step.seconds) description += step.on_timeout==='stop' ? ' · 超时结束' : ' · 超时继续';
  return description;
}

function stateFields(initial, title) {
  const fields=el('div',undefined,'field-grid rule-state-fields');
  const source=el('select');
  const values=el('div');
  source.dataset.stateSource='';
  source.required=true;
  const options=Object.values(automationOptions.states).sort((a,b)=>a.name.localeCompare(b.name,'zh'));
  const missing=initial?.source && !options.some(item=>item.id===initial.source);
  source.append(new Option(missing?'原状态来源不可用，请重新选择':'选择状态来源',''),
    ...options.map(item=>new Option(item.name,item.id)));
  source.value=missing?'':initial?.source||'';
  const render=value=>{
    const choices=options.find(item=>item.id===source.value)?.options;
    const expected=el(choices?'select':'input');
    expected.dataset.stateValue='';
    expected.required=true;
    if (choices) expected.append(new Option('选择状态',''),...Object.entries(choices).map(([key,label])=>new Option(label,key)));
    else expected.maxLength=80;
    expected.value=value;
    values.replaceChildren(inputLabel(title,expected));
  };
  source.onchange=()=>render('');
  fields.append(inputLabel('状态来源',source),values);
  render(missing?'':initial?.equals||'');
  return fields;
}

function readStateFields(fields) {
  return {source:fields.querySelector('[data-state-source]').value,equals:fields.querySelector('[data-state-value]').value.trim()};
}

function ruleStateConditions() {
  return [...$('rule-state-conditions').querySelectorAll('.rule-state-fields')].map(readStateFields);
}

function updateConditionControls() {
  const count=$('rule-state-conditions').children.length;
  const available=Object.keys(automationOptions.states).length;
  $('rule-add-condition').disabled=count>=Math.min(8,available);
  $('rule-state-note').hidden=available>0;
}

function appendStateCondition(initial) {
  const row=el('div',undefined,'rule-state-condition');
  const remove=el('button','移除条件','secondary');
  remove.type='button';
  remove.onclick=()=>{
    row.remove();
    updateConditionControls();
    ruleEditorDirty=true;
    updateRuleOutline();
  };
  row.append(stateFields(initial,'等于'),remove);
  $('rule-state-conditions').append(row);
  updateConditionControls();
}

$('rule-add-condition').onclick=()=>{
  appendStateCondition();
  $('rule-state-conditions').lastElementChild.querySelector('select').focus();
  ruleEditorDirty=true;
  updateRuleOutline();
};

function describeStateCondition({source,equals}, verb) {
  return [source?stateName(source):'状态来源',verb,source&&equals?stateValue(source,equals):''].filter(Boolean).join(' ');
}

function updateRuleOutline() {
  const {trigger,local_time,repeat,after,before}=ruleForm.elements;
  const parts=trigger.value==='schedule' ? [local_time.value.replace('T',' '),repeatNames[repeat.value]] :
    trigger.value==='state' ? [describeStateCondition(readStateFields($('rule-trigger-state-fields')),'变为')] : ['手动运行'];
  $('rule-trigger-summary').textContent=parts.filter(Boolean).join(' · ') || trigger.selectedOptions[0]?.textContent;
  const conditions=ruleStateConditions().map(item=>describeStateCondition(item,'等于'));
  if ($('rule-use-hours').checked) conditions.push(after.value&&before.value?after.value+'–'+before.value:'指定时段');
  $('rule-condition-summary').textContent=conditions.filter(Boolean).join(' · ') || '无条件';
  const rows=[...$('rule-actions').children];
  rows.forEach((row,index)=>{
    const {choice,params,stepTitle,summary,heading}=ruleStepParts.get(row);
    const action=ruleActions[choice.value] || '选择动作';
    stepTitle.textContent=(index+1)+'. '+action;
    heading.textContent='步骤 '+(index+1);
    const value=params.querySelector('[name=value]');
    const duration=params.querySelector('[name=seconds]');
    const unit=params.querySelector('[data-duration-unit]');
    const detail=value?.type==='select-one'?(value.value?value.selectedOptions[0]?.textContent:''):value?.value;
    const timing=duration?.value && unit ?
      duration.valueAsNumber===0?'一直等待':duration.value+' '+unit.selectedOptions[0].textContent : '';
    summary.textContent=[detail,timing].filter(Boolean).join(' · ');
  });
  $('rule-preview').hidden=true;
}

function updateRuleActions() {
  const rows=[...$('rule-actions').children];
  $('rule-add-action').disabled=rows.length>=64;
  rows.forEach((row,index)=>{
    const part=ruleStepParts.get(row);
    const [up,down,remove]=part.tools;
    up.disabled=index===0;
    down.disabled=index===rows.length-1;
    remove.disabled=rows.length<=1;
    const next=part.params.querySelector('[data-rule-next]');
    if (!next) return;
    const previous=next.value;
    const otherwise = next.hasAttribute('data-otherwise');
    const offset = otherwise?1:2;
    next.replaceChildren(new Option(otherwise?'结束流程':'继续下一步',''),...rows.slice(index+offset).map((target,i)=>
      new Option('跳到第 '+(index+i+offset+1)+' 步',target.dataset.stepKey)));
    if ([...next.options].some(option=>option.value===previous)) next.value=previous;
  });
  updateRuleOutline();
}

function showRuleFields() {
  const fields=ruleForm.elements;
  const trigger=fields.trigger.value;
  const sections=[['rule-schedule-fields',trigger==='schedule'],['rule-state-trigger',trigger==='state'],
    ['rule-hours',$('rule-use-hours').checked]];
  for (const [id,visible] of sections) {
    $(id).hidden=!visible;
    for (const input of $(id).querySelectorAll('input,select')) {
      input.disabled=!visible;
      input.required=visible;
    }
  }
}
async function openRule(rule, draft, toolNames = {}) {
  automationOptions=await api('/api/automation/options');
  selectRulePart(null);
  ruleForm.reset();
  const fields=ruleForm.elements;
  editingRule=rule?.id||'';
  $('rule-title').textContent=rule?'编辑自动化':draft?'编辑导入的流程':'新建自动化';
  const note=$('rule-import-note');
  note.hidden=!draft;
  note.textContent='检查流程后保存。导入文件不会立即启动流程。';
  const next=new Date(rule?.schedule.next_at||0);
  fields.local_time.value=next.getTime()>Date.now()?localTimeValue(next):futureLocalTime();
  const states=Object.values(automationOptions.states);
  if (draft) {
    const missing=[];
    const resolve=(id, choices)=>{
      if (choices.some(item=>item.id===id)) return id;
      const name=Object.hasOwn(toolNames,id)?toolNames[id]:'';
      const matches=choices.filter(item=>item.name===name);
      if (matches.length===1) return matches[0].id;
      missing.push(name||'未安装或未授权的来源');
      return id;
    };
    draft.actions=draft.actions.map(step=>step.action==='tool'?{...step,value:resolve(step.value,automationOptions.tools)}:step);
    if (draft.trigger==='state') draft.state_source=resolve(draft.state_source,states);
    for (const condition of draft.state_conditions||[]) condition.source=resolve(condition.source,states);
    if (missing.length) note.textContent+=' 请重新选择 '+[...new Set(missing)].join('、')+'。';
    fields.local_time.value=draft.local_time||'';
  }
  const source = rule || draft;
  $('rule-trigger-state-fields').replaceChildren(stateFields(source?.trigger==='state'?{source:source.state_source,equals:source.to_state}:null,'变为此状态时触发'));
  $('rule-state-conditions').replaceChildren();
  for (const condition of source?.state_conditions||[]) appendStateCondition(condition);
  updateConditionControls();
  $('rule-use-hours').checked=Boolean(source?.after);
  if(source) {
    fields.name.value=source.name;
    fields.trigger.value=source.trigger||'schedule';
    fields.repeat.value=source.schedule?.repeat||source.repeat||'daily';
    fields.after.value=source.after||'';
    fields.before.value=source.before||'';
  }
  showRuleFields();
  ruleForm.querySelector('.form-error').textContent='';
  $('rule-actions').replaceChildren();
  if(source) {
    source.actions.forEach(appendRuleAction);
    const rows=[...$('rule-actions').children];
    source.actions.forEach((step,index)=>{
      const next=ruleStepParts.get(rows[index]).params.querySelector('[data-rule-next]');
      if (step.next && next) next.value=rows[step.next-1]?.dataset.stepKey || '';
    });
  } else appendRuleAction();
  selectRulePart(triggerPart);
  ruleEditorOpen=true;
  ruleEditorDirty=false;
  location.hash='automation/edit';
  page('automation/edit');
  window.scrollTo(0,0);
  $('rule-title').focus();
}

function readRule() {
  const fields=ruleForm.elements;
  const rows=[...$('rule-actions').children];
  const actions=rows.map(row=>{
    const {choice,params}=ruleStepParts.get(row);
    const step={action:choice.value};
    for (const key of ['value','on_timeout','save_as']) {
      const field=params.querySelector('[name='+key+']');
      if(field)step[key]=field.value;
    }
    const seconds=params.querySelector('[name=seconds]');
    if(seconds)step.seconds=seconds.valueAsNumber*Number(params.querySelector('[data-duration-unit]').value);
    const next=params.querySelector('[data-rule-next]')?.value;
    if(next)step.next=rows.findIndex(target=>target.dataset.stepKey===next)+1;
    if(step.action==='if') {
      const literal=params.querySelector('[name=equals]').value;
      try {step.equals=params.querySelector('[name=comparison]').value==='json'?JSON.parse(literal):literal;}
      catch {throw new Error('判断值请输入有效数字、true、false 或 null');}
    }
    if(step.action==='tool')step.parameters=Object.fromEntries([...params.querySelectorAll('[data-tool-argument]')].map(input=>{
      const unit=input.closest('.rule-duration')?.querySelector('[data-duration-unit]');
      return [input.dataset.toolArgument,unit?String(input.valueAsNumber*Number(unit.value)):input.value];
    }));
    return step;
  });
  const payload={name:fields.name.value, trigger:fields.trigger.value, state_conditions:ruleStateConditions(), actions};
  if (payload.trigger==='schedule') Object.assign(payload,{local_time:fields.local_time.value,repeat:fields.repeat.value});
  if (payload.trigger==='state') {
    const selected=readStateFields($('rule-trigger-state-fields'));
    Object.assign(payload,{state_source:selected.source,to_state:selected.equals});
  }
  if ($('rule-use-hours').checked) Object.assign(payload,{after:fields.after.value,before:fields.before.value});
  return payload;
}
ruleForm.elements.trigger.onchange=showRuleFields;
$('rule-use-hours').onchange=showRuleFields;
for (const event of ['input','change']) {
  ruleForm.addEventListener(event,()=>{
    ruleEditorDirty=true;
    showRuleFields();
    updateRuleOutline();
  });
}
let revealingInvalidField=false;
ruleForm.addEventListener('invalid',event=>{
  if (revealingInvalidField) return;
  revealingInvalidField=true;
  queueMicrotask(()=>{revealingInvalidField=false;});
  const part=rulePanelParts.get(event.target.closest('.rule-part-panel'));
  if (part) selectRulePart(part);
},true);
$('rule-add-action').addEventListener('click',()=>{
  const part=appendRuleAction();
  if (part) {
    selectRulePart(part);
    part.choice.focus();
    ruleEditorDirty=true;
  }
});
$('rule-preview-button').onclick=()=>handle(()=>{
  if (!ruleForm.reportValidity()) return;
  const draft=readRule();
  const list=el('ol',undefined,'automation-preview-list');
  list.append(...draft.actions.map(step=>el('li',ruleStepDescription(step))));
  const trigger={manual:'手动运行',schedule:'到指定时间',state:describeStateCondition({source:draft.state_source,equals:draft.to_state},'变为')}[draft.trigger];
  const preview=$('rule-preview');
  const conditions=draft.state_conditions.map(item=>describeStateCondition(item,'等于'));
  if (draft.after) conditions.push(draft.after+' 至 '+draft.before);
  preview.replaceChildren(el('h4','执行顺序预览'),el('p',[trigger,...conditions].join(' · ')),
    list,el('small','此处只显示流程，保存后可在列表中立即运行。','muted'));
  preview.hidden=false;
  preview.scrollIntoView({block:'nearest'});
});
ruleForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if (ruleSaving) return;
  const submit=event.submitter || ruleForm.querySelector('[type=submit]');
  const error=ruleForm.querySelector('.form-error');
  error.textContent='';
  submit.disabled=true;
  ruleSaving=true;
  try {
    await api(editingRule?'/api/automation/'+editingRule:'/api/automation',editingRule?'PUT':'POST',readRule());
    ruleEditorDirty=false;
    location.hash='automation';
    toast('已保存');
  } catch (err) {
    error.textContent=err.message;
  } finally {
    ruleSaving=false;
    submit.disabled=false;
  }
});

function renderEvents() {
  const events = [...state.events].reverse().slice(0, 15);
  $('home-events').replaceChildren(...(events.length ? events.map(event => {
    const box = el('div', undefined, 'event'); const time = el('time', when(event.at)); time.dateTime = event.at;
    box.append(time, el('p', event.text));
    const delivery = {
      pending:'待播报', playing:'正在播报', delivered:'已播报', failed:'播报失败',
      interrupted:'播报被中断', alarm_stopped:'响铃已停止', expired:'提醒已过期', skipped:'任务已暂停或取消',
      queue_full:'播报队列已满', unavailable:'播报服务未就绪'
    }[event.delivery];
    if (delivery) box.append(el('small', delivery, 'muted'));
    return box;
  }) : [empty('任务开始后，喜悦的提示会出现在这里。')]));
}
function updateCountdowns() {document.querySelectorAll('[data-due]').forEach(e => {const remaining = Math.max(0, Math.ceil((new Date(e.dataset.due) - Date.now()) / 1000)); e.textContent = remaining ? `剩余 ${Math.floor(remaining / 60)} 分 ${remaining % 60} 秒` : '计时到期，正在更新…';});}
function refresh(afterLogin = false) {
  if (refreshActive) return afterLogin ? refreshActive.then(() => refresh()) : refreshActive;
  refreshActive = refreshConsole().finally(() => { refreshActive = null; });
  return refreshActive;
}
async function refreshConsole() {
  try {
    const view=consoleView, hash=location.hash;
    const query=new URLSearchParams({view});
    if (view==='system' && (!providerOptions || !dialogueCatalog)) query.set('catalog','1');
    const frame=await api('/api/console?'+query);
    const session=frame.session;
    const paired = session.authenticated;
    $('connection-error').hidden = true;
    $('owner-logout').hidden = $('owner-management').hidden = !session.required || !paired;
    document.querySelector('body > main').hidden = !paired;
    document.querySelector('body > aside').hidden = !paired;
    if (!paired) {
      hideCapabilityToken();
      serverStatus=null;
      lastActivityPage=undefined;
      lastSnapshot='';
      roomAudioRead++;
      roomAudio = undefined;
      roomAudioDirty = false;
      $('room-audio-source').value = '';
      $('room-audio-name').value = '';
      $('room-audio-username').value = $('room-audio-password').value = '';
      $('room-audio-check').hidden = true;
      if ($('room-audio-dialog').open) $('room-audio-dialog').close();
      $('device-login').hidden = !session.device_voice && !session.device_button;
      $('device-voice').hidden = !session.device_voice;
      $('device-button').hidden = !session.device_button;
      const setup = !session.configured && session.setup_available;
      $('pair-title').textContent = session.configured ? '登录喜悦 Voice' : '设置管理员';
      $('pair-form').hidden = !session.configured && !setup;
      $('owner-install-needed').hidden = session.configured || setup;
      $('pair-form').dataset.mode = setup ? 'setup' : 'login';
      $('setup-repeat-field').hidden = !setup;
      $('setup-repeat-password').required = setup;
      $('owner-password').autocomplete = setup ? 'new-password' : 'current-password';
      $('pair-submit').textContent = setup ? '保存并登录' : '登录';
      if (!setup) $('setup-strength').hidden = true;
      if (!$('pair-dialog').open) $('pair-dialog').showModal();
      return;
    }
    if ($('pair-dialog').open) $('pair-dialog').close();
    if (frame.providers) providerOptions=frame.providers;
    if (frame.languages) dialogueCatalog=frame.languages;
    const optionsChanged=frame.automation_options && JSON.stringify(frame.automation_options)!==JSON.stringify(automationOptions);
    if (frame.automation_options) automationOptions=frame.automation_options;
    const next=frame.state;
    serverStatus=frame.status;
    practiceAvailable=frame.practice_available;
    if (view==='home' && consoleView==='home') displayOverviewUsage(frame.usage);
    const snapshot = JSON.stringify(next);
    // Preserve button focus and click targets while polling unchanged state.
    if (snapshot !== lastSnapshot) {state = next; lastSnapshot = snapshot; renderTasks(); renderAbilities(); renderClocks(); renderAutomation(); renderEvents(); if (!$("capability").hidden) page(location.hash.slice(1));}
    else if (optionsChanged) renderAutomation();
    renderManagement(); updateCountdowns();
    if (hash === location.hash && lastActivityPage !== hash) {lastActivityPage=hash;loadViewData();}
    if (!$("alarms").hidden) initializeAlarmTime();
    if (consoleView==='abilities' && !roomAudioPending &&
        !($('room-audio-dialog').open && roomAudio?.status.running)) {
      loadRoomAudio().catch(()=>{
        renderRoomAudioBadge(true);
        $('room-audio-status').textContent = '暂时无法获取听音状态';
      });
    }
    if (consoleView==='automation' && !$('automation-runs').hidden)
      handle(loadExternalTasks);
  }
  catch {
    $('connection-error').hidden = false;
    $('runtime-state').textContent = '状态暂不可用';
    $('runtime-uptime').textContent = '';
    $('status-uptime').textContent = '—';
    $('status-memory').textContent = '—';
  }
}
function fieldsFor(ability, container, mode) {
  container.replaceChildren();
  for (const f of ability.manifest.fields) {
    if (mode === 'task' && ['credential_ref', 'secret'].includes(f.kind)) continue;
    const label = el('label', f.label + (f.required ? ' *' : ''));
    const input = el('input'); input.name = f.key; input.type = f.kind === 'number' ? 'number' : f.kind === 'secret' ? 'password' : 'text'; input.dataset.kind = f.kind; input.maxLength = 2000;
    if (input.type === 'number') input.step = 'any';
    input.value = ability.config[f.key] ?? f.default ?? ''; input.required = mode === 'task' && f.required;
    if (f.kind === 'credential_ref') {input.placeholder = 'bitwarden:item:条目UUID'; input.pattern = 'bitwarden:item:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';}
    if (f.kind === 'secret') {input.value = ''; input.autocomplete = 'new-password'; input.placeholder = ability.config[f.key] ? '已配置，留空保留' : '请输入密钥';}
    label.append(input);
    if (f.kind === 'secret' && ability.config[f.key]) {const clear=el('input');clear.type='checkbox';clear.dataset.clearSecret=f.key;const clearLabel=el('label','清除此密钥','check-label');clearLabel.append(clear);container.append(clearLabel);}
    if (f.kind === 'credential_ref') label.append(el('small', '首版只保存 Bitwarden 条目引用，不读取凭证、不接受明文密钥。', 'muted'));
    container.append(label);
  }
}
function fieldValues(container) {return Object.fromEntries([...container.querySelectorAll('input:not([data-kind=secret]):not([data-clear-secret])')].map(i => [i.name, i.value]));}
function openTask(abilityID = 'todo', context = 'task') {
  const flow = context === 'flow';
  const choices = Object.values(state.abilities).filter(a => a.enabled && a.manifest.id === abilityID);
  if (!choices.length) {toast('请先启用所选能力'); return;}
  $('task-ability').value = abilityID;
  $('task-form').querySelector('.form-error').textContent = '';
  $('task-title').textContent = flow ? '运行流程' : '添加待办';
  fieldsFor(choices[0], $('task-fields'), 'task');
  $('task-dialog').showModal();
}
function openConfig(id) {
  editingAbility = id; const a = state.abilities[id];
  const flow = !builtinAbilityIDs.has(id);
  $('config-title').textContent = a.manifest.name;
  $('config-description').textContent = id === 'quick-timer' ? '设置倒计时，到点响铃。' : a.manifest.description;
  $('config-enable-label').textContent = flow ? '启用此流程' : '启用此能力';
  $('flow-steps').hidden = !flow;
  const kinds = {say:'播报',ask:'提问并等待确认',confirm:'等待确认',tone:'提示音',timer:'计时'};
  $('flow-steps').replaceChildren(...(flow ? a.manifest.steps.map(step =>
    el('li', [kinds[step.kind], step.seconds ? formatDuration(step.seconds) : '', step.text].filter(Boolean).join(' · '))) : []));
  $('config-run').hidden = !a.enabled;
  $('config-run').disabled = false;
  $('config-run').textContent = flow ? '运行流程' : '创建任务';
  $('config-enabled').checked = a.enabled; fieldsFor(a, $('config-fields'), 'config');
  $('config-form').querySelector('.form-error').textContent = ''; $('config-dialog').showModal();
}
async function submitForm(event, fn) {
  event.preventDefault(); const form = event.currentTarget; const b = form.querySelector('[type=submit]'); b.disabled = true;
  try {await fn(); form.closest('dialog').close(); await refresh(); toast('已保存');}
  catch (e) {form.querySelector('.form-error').textContent = e.message;}
  finally {b.disabled = false;}
}
$('task-form').addEventListener('submit', e => submitForm(e, () => api('/api/tasks','POST',{
  ability_id:$('task-ability').value,inputs:fieldValues($('task-fields'))
})));
$('config-form').addEventListener('submit', e => submitForm(e, () => api(`/api/abilities/${editingAbility}`, 'PUT', {enabled: $('config-enabled').checked, config: fieldValues($('config-fields')), secrets: Object.fromEntries([...$('config-fields').querySelectorAll('input[data-kind=secret]')].filter(i => i.value).map(i => [i.name,i.value])), clear_secrets: [...$('config-fields').querySelectorAll('input[data-clear-secret]:checked')].map(i=>i.dataset.clearSecret)})));
$('config-run').addEventListener('click', () => {
  $('config-dialog').close();
  openTask(editingAbility, builtinAbilityIDs.has(editingAbility) ? 'task' : 'flow');
});
$('config-form').addEventListener('input', () => {$('config-run').disabled = true;});
$('new-task').addEventListener('click', () => openTask());
$('new-schedule').addEventListener('click', event => handle(() => openRule(),event.currentTarget));
function exportWorkflow(rule) {
  const trigger=rule.trigger||'schedule';
  const workflow={name:rule.name,trigger,state_conditions:rule.state_conditions||[],after:rule.after||'',before:rule.before||'',actions:rule.actions};
  if(trigger==='schedule') Object.assign(workflow,{
    local_time:localTimeValue(new Date(rule.schedule.next_at),rule.schedule.timezone),repeat:rule.schedule.repeat
  });
  if(trigger==='state') Object.assign(workflow,{state_source:rule.state_source,to_state:rule.to_state});
  const used=new Set([rule.state_source,...workflow.state_conditions.map(condition=>condition.source),...rule.actions.filter(step=>step.action==='tool').map(step=>step.value)]);
  const options=[...automationOptions.tools,...Object.values(automationOptions.states)];
  const tools=Object.fromEntries(options.filter(item=>used.has(item.id)).map(item=>[item.id,item.name]));
  const blob=new Blob([JSON.stringify({format:'xiyue-automation',version:2,workflow,tools},null,2)+'\n'],{type:'application/json'});
  const link=el('a');
  link.href=URL.createObjectURL(blob);
  link.download='喜悦流程-'+rule.name.replace(/[\\/:*?"<>|]/g,'-')+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

$('import-ability').addEventListener('click', () => $('ability-file').click());
$('ability-file').addEventListener('change', () => handle(async () => {
  const file = $('ability-file').files[0]; if (!file) return;
  try {
    if (file.size > 128 * 1024) throw new Error('流程文件不能超过 128 KB');
    const data = JSON.parse(await file.text());
    let draft;
    if (data?.format==='xiyue-automation') {
      if (![1,2].includes(data.version)) throw new Error('此流程文件的版本暂不支持');
      draft=data.version===1?await api('/api/automation/normalize','POST',data.workflow):data.workflow;
    } else if (Array.isArray(data?.steps)) {
      draft=await api('/api/automation/convert-legacy','POST',data);
    }
    if (!draft || typeof draft.name!=='string' || !['manual','schedule','state'].includes(draft.trigger) ||
      (draft.state_conditions !== undefined && (!Array.isArray(draft.state_conditions) || draft.state_conditions.length>8 ||
        draft.state_conditions.some(condition=>!condition || typeof condition.source!=='string' || typeof condition.equals!=='string'))) ||
      !Array.isArray(draft.actions) || draft.actions.length<1 || draft.actions.length>64 ||
      draft.actions.some(step=>!step || !Object.hasOwn(ruleActions,step.action)))
      throw new Error('文件不符合喜悦流程格式');
    await openRule(null,draft,data.tools||{});
  } finally {$('ability-file').value = '';}
}));
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
document.querySelectorAll('[data-page]').forEach(b => b.addEventListener('click', () => {location.hash = b.dataset.page;}));
document.querySelectorAll('[data-automation]').forEach(b => b.addEventListener('click', () => showAutomation(b.dataset.automation)));
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => {location.hash = b.dataset.go;}));
const mobileNav=$('mobile-nav-toggle');
function setMobileNav(expanded) {
  mobileNav.setAttribute('aria-expanded',String(expanded));
  $('console-nav').classList.toggle('is-expanded',expanded);
}
mobileNav.addEventListener('click',()=>setMobileNav(mobileNav.getAttribute('aria-expanded')!=='true'));
$('console-nav').addEventListener('click',event=>{
  if(event.target.closest('[data-page]'))setMobileNav(false);
});
window.addEventListener('hashchange',()=>{
  const target=location.hash.slice(1);
  if (target!=='automation/edit' && ruleEditorOpen) {
    if (ruleSaving || (ruleEditorDirty && !confirm('离开后，本次未保存的修改会丢失。继续离开？'))) {
      location.hash='automation/edit';
      return;
    }
    ruleEditorOpen=false;
    ruleEditorDirty=false;
  }
  page(target);
  refresh(true);
});
window.addEventListener('beforeunload',event=>{
  if (!ruleEditorOpen || !ruleEditorDirty) return;
  event.preventDefault();
  event.returnValue='';
});

const serviceNames = {asr:'语音识别 ASR',llm:'大模型 LLM',tts:'语音合成 TTS',external:'外部 Agent'};
function formatDuration(seconds) {return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds/60)} 分 ${seconds%60} 秒`;}
function renderManagement() {
  const config = state.settings; if (!config) return;
  const device = serverStatus.device;
  $('device-name').textContent = device?.name || device?.model || '喜悦音箱';
  $('setting-device').textContent = [device?.name, device?.model, device?.firmware].filter(Boolean).join(' · ') || '型号待确认';
  $('asr-unavailable').textContent = serverStatus.voice?.available ? '' : '自动唤醒尚未接通，可单独验证识别。';
  $('tts-system-summary').textContent = serverStatus.voice?.available ? '' : '自动唤醒尚未接通，可单独验证播报。';
  $('runtime-version').textContent = `版本 ${serverStatus.version}`;
  $('runtime-state').textContent = '运行中';
  $('runtime-uptime').textContent = `已运行 ${formatDuration(serverStatus.uptime_seconds)}`;
  $('status-uptime').textContent = formatDuration(serverStatus.uptime_seconds);
  if (serverStatus.memory_bytes!==undefined)
    $('status-memory').textContent = `${(serverStatus.memory_bytes / 1024 / 1024).toFixed(1)} MiB（非进程总内存 / 整机内存）`;
  const services = serverStatus.services || {};
  const rows = ['asr','llm','tts','external'].filter(name => services[name]).map(name => {
    const value = services[name];
    const use = value.last_use;
    const configured = value.state === 'disabled' ? '设备未启用语音'
      : value.state === 'not_configured' ? '未配置' : '已配置';
    const outcome = !use ? '无使用记录'
      : use.success ? (name === 'tts' && value.provider === 'system' ? '已交给系统播报' : '成功') : '失败';
    return [serviceNames[name], configured, use ? outcome + (use.current_config ? '' : '（配置变更前）') : outcome,
      use ? when(use.at) : '—'];
  });
  tableContent('service-status',['服务','配置','最近实际调用','时间'],rows,'暂无服务状态。');
  const voice = serverStatus.voice;
  $('voice-monitor').hidden = !voice?.available;
  if (voice?.available) {
    const last = voice.last_turn?.revision === config.revision ? voice.last_turn : null;
    const stage = voiceStageLabels;
    const current = voice.alarm_ringing ? '正在响铃' : voice.listening_followup ? '等待你继续说话' : voice.busy
      ? '正在处理语音' : voice.wake_detector_ready ? '待唤醒 · 说「' + config.wake_word + '」' : '唤醒检测未就绪';
    $('voice-state').textContent = current;
    $('voice-timing').textContent = last
      ? '最近一轮：' + (stage[last.stage] || '已结束') + ' · ' + (last.capture_ms ? '收音 ' + last.capture_ms + ' ms · ' : '') + '识别 ' + last.asr_ms + ' ms · 模型 ' + last.model_ms + ' ms · 播报 ' + last.playback_ms + ' ms'
      : '本次启动后暂无当前配置的语音记录。';
  }
  const step = serverStatus.setup_stage;
  $('first-setup').hidden = !step;
  const service = config.mode === 'external' ? '外部助手' : '大模型';
  const instructions = {
    verify: '已保存配置。点击验证，确认' + service + '能正常回复。',
    verify_device: '对音箱喊「' + config.wake_word + '」并说一句话。成功播报后引导会收起。',
    configure_asr: '配置语音识别服务，再用音箱完成首次语音验证。',
    configure_tts: '补全语音合成配置，或选用音箱系统语音。',
    configure_external: '填写外部 Agent 的连接地址并保存。',
    configure: '选择大模型厂商，填写模型 ID 和 API Key，然后保存。'
  };
  $('setup-next').textContent = instructions[step] || '';
  $('setup-action').hidden = step === 'verify_device';
  $('setup-action').textContent = {verify:'验证服务',configure_asr:'配置语音识别',configure_tts:'配置语音合成',configure_external:'配置外部 Agent',configure:'配置大模型'}[step] || '';
  if (providerOptions && dialogueCatalog && !settingsSaving && settingsDirty.size===0 && settingsRevision!==config.revision) fillSettings(config);
}
function inputLabel(title,input) {const label=el('label',title);label.append(input);return label;}
function updateASRFields() {
  const cloud = $('asr-provider').value === 'doubao';
  $('asr-endpoint-field').hidden = cloud;
  $('asr-endpoint').disabled = cloud;
  $('asr-key-title').textContent = cloud ? '豆包语音 API Key' : '访问凭证（可选）';
  $('asr-cloud-note').hidden = !cloud;
  $('asr-guide').href = '/help.html#' + (cloud ? 'asr-doubao' : 'asr-sensevoice');
}
$('asr-provider').addEventListener('change', () => {
  updateASRFields();
  updateDialogueOptions();
});
let dialogueCatalog;
let dialogueProbeRunning=false;
let previousTTSProvider = '';
function draftTTSVoice() {
  const provider = $('tts-provider').value;
  if (provider === 'doubao') return $('tts-voice-preset').value==='custom' ? $('tts-voice').value.trim() : $('tts-voice-preset').value;
  if (provider === 'deepseek') return $('tts-deepseek-voice').value;
  return '';
}
function updateTTSFields() {
  const provider = $('tts-provider').value;
  const cloud = provider !== 'system';
  const switched = previousTTSProvider && previousTTSProvider !== provider;
  previousTTSProvider = provider;
  if (switched) $('tts-key').value = '';
  $('tts-voice-field').hidden = provider !== 'doubao';
  $('tts-deepseek-field').hidden = provider !== 'deepseek';
  $('tts-key-field').hidden = !cloud;
  $('tts-cloud-note').hidden = !cloud;
  $('tts-clear-label').hidden = !savedSettings.tts.key_configured;
  if (switched) $('tts-clear').checked = false;
  $('tts-key-configured').textContent = savedSettings.tts.key_configured
    ? (provider === savedSettings.tts.provider ? '已保存，留空则保留。' : '更换服务时请填写新密钥，或清除原有密钥。') : '';
  $('tts-key-title').textContent = (provider === 'deepseek' ? 'DeepSeek' : '豆包语音')+' API Key';
  $('tts-cloud-note').textContent = cloud ? '回复和提醒的文字会发送给' + (provider === 'deepseek' ? ' DeepSeek。' : '豆包语音。') : '';
  updateDialogueOptions();
}
function updateDialogueOptions() {
  if (!dialogueCatalog || !savedSettings) return;
  const language = $('dialogue-language');
  const selected = language.value || 'zh';
  const provider = $('tts-provider').value;
  const presets = dialogueCatalog.presets[provider] || [];
  const allTTS = new Set([...(dialogueCatalog.tts[provider]||[]),
    ...presets.flatMap(voice=>dialogueCatalog.voices[provider]?.[voice.id] || [])]);
  const asr = dialogueCatalog.asr[$('asr-provider').value]||[];
  const external = savedSettings.mode==='external';
  const reason = id => {
    if (id==='zh') return '';
    if (external) return '当前为仅外部 Agent 模式';
    const unavailable = [];
    if (!asr.includes(id)) unavailable.push('当前识别不支持');
    if (!allTTS.has(id)) unavailable.push('当前播报不支持');
    return unavailable.join('、');
  };
  language.replaceChildren(...dialogueCatalog.languages.map(item=>{
    const problem=reason(item.id);
    const option=new Option(item.name+(problem?'（'+problem+'）':''),item.id);
    option.disabled=Boolean(problem);
    return option;
  }));
  language.value = dialogueCatalog.languages.some(item=>item.id===selected)?selected:'zh';
  language.setCustomValidity(reason(language.value)?'请选择当前识别和播报同时支持的对话语言':'');
  const asrName=$('asr-provider').selectedOptions[0]?.textContent;
  const ttsName=$('tts-provider').selectedOptions[0]?.textContent;
  $('dialogue-language-note').textContent = reason(language.value) ?
    '当前语言不可用，请更换服务或选择其它语言。' :
    (external?'仅外部 Agent 模式按普通话配置。试说一句需要直连大模型。':
      '当前使用 '+asrName+'听写，'+ttsName+'播报。');
  const choice=$('tts-voice-preset');
  const previous=choice.value;
  const compatible=presets.filter(voice=>(dialogueCatalog.voices[provider]?.[voice.id] || []).includes(language.value));
  if (provider==='doubao') {
    const customVoice=new Option('自定义音色…','custom');
    customVoice.disabled=language.value!=='zh';
    choice.replaceChildren(...compatible.map(voice=>new Option(voice.name,voice.id)),customVoice);
    const keep=compatible.some(voice=>voice.id===previous) || (previous==='custom' && language.value==='zh');
    choice.value=keep?previous:compatible[0]?.id||'custom';
  }
  const custom = provider==='doubao' && choice.value==='custom';
  $('tts-voice-advanced').hidden = !custom;
  $('tts-voice').required = custom;
  $('tts-voice').disabled = !custom;
  if (custom) $('tts-voice-advanced').open = true;
  const currentTTS = dialogueCatalog.voices[provider]?.[draftTTSVoice()] || dialogueCatalog.tts[provider] || [];
  const unsupported = !currentTTS.includes(language.value);
  choice.setCustomValidity(provider==='doubao' && unsupported && !reason(language.value) ? '请选择支持此语言的豆包音色' : '');
  $('dialogue-probe').disabled = dialogueProbeRunning || external || Boolean(reason(language.value)) || unsupported;
  $('tts-verify').disabled = unsupported;
  renderDialogueGuide();
}

function renderDialogueGuide() {
  if (!dialogueCatalog || !savedSettings) return;
  const target = $('dialogue-guide-language');
  if (target.options.length === 0) {
    target.append(new Option('选择语言',''),...dialogueCatalog.languages.filter(item=>item.id!=='zh')
      .map(item=>new Option(item.name,item.id)));
  }
  const language = target.value;
  const output = $('dialogue-guide-steps');
  output.replaceChildren();
  if (!language) return;

  const name = target.selectedOptions[0].textContent;
  if (savedSettings.mode==='external') {
    output.append(el('p','在大模型设置中选择直连大模型或混合模式，再配置'+name+'对话。'),
      button('去配置大模型',()=>{location.hash='settings/model';},'secondary'));
    return;
  }
  const asr = $('asr-provider');
  const matchingASR = [...asr.options].filter(option=>dialogueCatalog.asr[option.value]?.includes(language));
  if (!matchingASR.length) {
    output.append(el('p','喜悦暂未接入支持'+name+'的识别接口，此语言暂无法开启。'));
    return;
  }
  const actions = el('div',undefined,'service-actions');
  const step = (message, label, field, guide) => {
    output.append(el('p',message));
    actions.append(button(label,() => $(field).focus(),'secondary'));
    if (guide) {
      const link=el('a','查看 SenseVoice 搭建指南');
      link.href='/help.html#asr-sensevoice';
      actions.append(link);
    }
  };
  const keyReady = (service, provider) => Boolean($(service+'-key').value.trim()) ||
    (!$(service+'-clear').checked && savedSettings[service].provider===provider && savedSettings[service].key_configured);
  const hasASR = matchingASR.some(option=>option.value===asr.value);
  if (!hasASR) {
    step('把语音识别改为 '+matchingASR.map(option=>option.textContent).join('或')+'，然后填写连接信息。',
      '去配置识别','asr-provider',matchingASR.some(option=>option.value==='sensevoice'));
  } else if (asr.value==='sensevoice' && !$('asr-endpoint').value.trim()) {
    step('填写 SenseVoice 服务地址。','填写服务地址','asr-endpoint',true);
  } else if (asr.value==='sensevoice' && savedSettings.asr.provider==='sensevoice' &&
      savedSettings.asr.key_configured && $('asr-endpoint').value.trim()!==savedSettings.asr.endpoint &&
      !$('asr-key').value.trim() && !$('asr-clear').checked) {
    step('SenseVoice 地址已更改，请填写新地址的凭证，或清除旧凭证。','去配置识别凭证','asr-key');
  } else if (asr.value==='doubao' && !keyReady('asr','doubao')) {
    step('填写豆包语音识别 API Key。','填写识别密钥','asr-key');
  }

  const tts = $('tts-provider');
  const matchingTTS = [...tts.options].flatMap(option=>{
    const provider=option.value;
    const voice=dialogueCatalog.presets[provider]?.find(preset=>
      (dialogueCatalog.voices[provider]?.[preset.id] || dialogueCatalog.tts[provider] || []).includes(language));
    return voice?[{provider, label:option.textContent+'「'+voice.name+'」'}]:[];
  });
  if (!matchingTTS.length) {
    output.append(el('p','喜悦暂未接入支持'+name+'的播报音色。'));
  } else if (!matchingTTS.some(option=>option.provider===tts.value)) {
    step('把语音合成改为 '+matchingTTS.map(option=>option.label).join('，或选用')+'，然后填写对应的 API Key。',
      '去配置播报','tts-provider');
  } else if (!keyReady('tts',tts.value)) {
    step('填写所选播报服务的 API Key。','填写播报密钥','tts-key');
  }

  if (!output.children.length) {
    output.append(el('p','可以选择'+name+'对话。先试说一句，再保存语音设置。'));
    actions.append(button('用'+name+'试说',()=>{
      const selection=$('dialogue-language');
      selection.value=language;
      selection.dispatchEvent(new Event('change',{bubbles:true}));
      $('dialogue-probe').click();
    },'secondary'));
  }
  if (actions.children.length) output.append(actions);
}
$('dialogue-guide-language').addEventListener('change',renderDialogueGuide);
for (const id of ['asr-endpoint','asr-key','asr-clear','tts-key','tts-clear']) {
  $(id).addEventListener('input',renderDialogueGuide);
}
$('tts-provider').addEventListener('change', updateTTSFields);
for (const id of ['dialogue-language','tts-voice-preset','tts-deepseek-voice','tts-voice']) {
  $(id).addEventListener('change', updateDialogueOptions);
}
const timezoneLabels = {'Asia/Shanghai':'中国 · 北京、上海','Asia/Hong_Kong':'香港','Asia/Taipei':'台北',
  'Asia/Tokyo':'东京','Asia/Singapore':'新加坡','Europe/London':'伦敦','America/New_York':'纽约',
  'America/Los_Angeles':'洛杉矶','UTC':'协调世界时'};
const timezoneInput = $('setting-timezone');
const timezoneList = $('timezone-list');
let chosenTimezone = '';
let matchedTimezones = [];
let highlightedTimezone = -1;

function timezoneText(zone) {
  return timezoneLabels[zone] ? `${timezoneLabels[zone]} · ${zone}` : zone;
}
function closeTimezoneList() {
  timezoneList.hidden = true;
  timezoneInput.setAttribute('aria-expanded', 'false');
  timezoneInput.removeAttribute('aria-activedescendant');
  timezoneInput.value = timezoneText(chosenTimezone);
}
function highlightTimezone(index) {
  if (!matchedTimezones.length) return;
  highlightedTimezone = Math.max(0, Math.min(index, matchedTimezones.length - 1));
  const option = timezoneList.children[highlightedTimezone];
  timezoneInput.setAttribute('aria-activedescendant', option.id);
  for (const [i, row] of Array.from(timezoneList.children).entries()) {
    row.setAttribute('aria-selected', String(i === highlightedTimezone));
  }
  option.scrollIntoView({block:'nearest', inline:'nearest'});
}
function showTimezoneList(query = '') {
  const zones = new Set([...Object.keys(timezoneLabels), ...(Intl.supportedValuesOf?.('timeZone') || []), chosenTimezone].filter(Boolean));
  const term = query.trim().toLowerCase().replaceAll('_', ' ');
  matchedTimezones = [...zones].filter(zone => timezoneText(zone).toLowerCase().replaceAll('_', ' ').includes(term));
  timezoneList.replaceChildren(...matchedTimezones.map((zone, index) => {
    const row = el('li', timezoneText(zone));
    row.id = 'timezone-option-' + index;
    row.setAttribute('role', 'option');
    row.dataset.index = index;
    return row;
  }));
  timezoneList.hidden = false;
  timezoneInput.setAttribute('aria-expanded', 'true');
  timezoneInput.removeAttribute('aria-activedescendant');
  highlightedTimezone = -1;
  if (matchedTimezones.length) highlightTimezone(query ? 0 : matchedTimezones.indexOf(chosenTimezone));
  else timezoneList.append(el('li', '没有匹配的时区', 'timezone-empty'));
}
function chooseTimezone(index) {
  const zone = matchedTimezones[index];
  if (!zone) return;
  const changed = chosenTimezone !== zone;
  chosenTimezone = zone;
  closeTimezoneList();
  if (changed) timezoneInput.dispatchEvent(new Event('change', {bubbles:true}));
}
timezoneInput.addEventListener('focus', () => {
  timezoneInput.select();
  showTimezoneList();
});
timezoneInput.addEventListener('pointerdown', event => {
  if (document.activeElement !== timezoneInput) {
    event.preventDefault();
    timezoneInput.focus();
  }
});
timezoneInput.addEventListener('click', () => {
  if (timezoneList.hidden) {
    timezoneInput.select();
    showTimezoneList();
  }
});
timezoneInput.addEventListener('input', event => {
  if (!event.isComposing) showTimezoneList(timezoneInput.value);
});
timezoneInput.addEventListener('compositionend', () => showTimezoneList(timezoneInput.value));
timezoneInput.addEventListener('blur', closeTimezoneList);
timezoneInput.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (timezoneList.hidden) showTimezoneList();
    else highlightTimezone(highlightedTimezone + (event.key === 'ArrowDown' ? 1 : -1));
  } else if (event.key === 'Enter' && !timezoneList.hidden) {
    event.preventDefault();
    chooseTimezone(highlightedTimezone);
  } else if (event.key === 'Escape' && !timezoneList.hidden) {
    event.preventDefault();
    closeTimezoneList();
  }
});
timezoneList.addEventListener('pointerdown', event => {
  if (event.target.closest('[role="option"]')) event.preventDefault();
});
timezoneList.addEventListener('click', event => {
  const row = event.target.closest('[role="option"]');
  if (row) chooseTimezone(Number(row.dataset.index));
});
$('timezone-toggle').addEventListener('pointerdown', event => event.preventDefault());
$('timezone-toggle').addEventListener('click', () => {
  if (!timezoneList.hidden) closeTimezoneList();
  else if (document.activeElement !== timezoneInput) timezoneInput.focus();
  else {
    timezoneInput.select();
    showTimezoneList();
  }
});
function fillSettings(config, scope) {
  settingsRevision=config.revision;
  savedSettings=config;
  if (!scope || scope === 'voice') {
    $('device-asr-fields').hidden = false;
    $('device-tts-fields').hidden = false;
    $('tts-provider').value = ['doubao','deepseek'].includes(config.tts.provider) ? config.tts.provider : 'system';
    previousTTSProvider = $('tts-provider').value;
    $('tts-deepseek-voice').value = config.tts.model === 'tide' ? 'tide' : 'stella';
    const doubaoVoice = config.tts.provider==='doubao'?config.tts.model:'';
    const knownVoice = dialogueCatalog.presets.doubao.some(preset=>preset.id===doubaoVoice);
    $('tts-voice').value = knownVoice?'':doubaoVoice;
    $('tts-voice-preset').replaceChildren(new Option('',knownVoice?doubaoVoice:doubaoVoice?'custom':''));
    $('tts-key').value = '';
    $('tts-clear').checked = false;
    $('tts-key-configured').textContent = config.tts.key_configured ? '已保存，留空则保留。' : '';
    $('asr-provider').value = config.asr.provider === 'sensevoice' ? 'sensevoice' : 'doubao';
    $('asr-endpoint').value = config.asr.provider === 'sensevoice' ? config.asr.endpoint : '';
    updateASRFields();
    $('asr-key').value = '';
    $('asr-clear').checked = false;
    $('asr-clear-label').hidden = !config.asr.key_configured;
    $('asr-key-configured').textContent = config.asr.key_configured ? '已保存凭证，留空则保留。' : '';
    $('dialogue-language').replaceChildren(new Option('', config.reply_language || 'zh'));
    updateTTSFields();
  }
  if (!scope || scope === 'device') {
    $('setting-wake').value = config.wake_word;
    chosenTimezone = config.timezone;
    closeTimezoneList();
  }
  updateSettingsSaveBars();
  if (scope && scope !== 'model') return;
  $('setting-mode').value = config.mode;
  if (config.mode !== 'direct') $('advanced-settings').open = true;
  for (const name of ['llm', 'external']) {
    const current = config[name];
    const isModel = name === 'llm';
    const panel = el('section', undefined, isModel ? 'settings-panel' : '');
    panel.id = `settings-${name}`;
    if (isModel) panel.append(el('h2', '大模型 LLM'));
    const grid = el('div', undefined, 'field-grid');

    const provider = el('select');
    provider.id = `${name}-provider`;
    for (const option of providerOptions[name]) {
      const opt = el('option', option.name);
      opt.value = option.id;
      provider.append(opt);
    }
    provider.value = current.provider;

    const endpoint = el('input');
    endpoint.id = `${name}-endpoint`;
    endpoint.type = 'url';
    endpoint.value = current.endpoint;
    endpoint.maxLength = 2000;
    endpoint.placeholder = isModel ? 'https://服务地址/版本前缀' : 'https://连接器地址/v1/chat';

    const model = el('input');
    model.id = `${name}-model`;
    model.value = current.model;
    model.maxLength = 200;
    model.placeholder = '选择预设或输入服务商提供的模型 ID';
    const preset = el('select');
    preset.id = 'llm-model-preset';
    const presetLabel = inputLabel('模型预设', preset);
    function selectMatchingPreset() {
      preset.value = [...preset.options].some(option => option.value === model.value) ? model.value : '';
    }
    preset.addEventListener('change', () => {
      if (preset.value) model.value = preset.value;
      else model.focus();
    });
    model.addEventListener('input', selectMatchingPreset);

    const key = el('input');
    key.id = `${name}-key`;
    key.type = 'password';
    key.autocomplete = 'new-password';
    key.maxLength = 8192;
    key.placeholder = current.key_configured ? '已保存，留空保留' : '';
    const clear = el('input');
    clear.type = 'checkbox';
    clear.id = `${name}-clear`;
    const clearLabel = inputLabel('清除已保存的密钥', clear);
    clearLabel.className = 'check-label';
    clearLabel.hidden = !current.key_configured;

    const note = el('p', undefined, 'muted');
    const help = el('a', '查看配置指南', 'text-button');
    function update() {
      const selected = providerOptions[name].find(option => option.id === provider.value);
      if (isModel) {
        const manual = el('option', '请选择预设，或手动填写模型 ID');
        manual.value = '';
        const options = selected?.models || [];
        preset.replaceChildren(manual, ...options.map(value => {
          const option = el('option', value);
          option.value = value;
          return option;
        }));
        presetLabel.hidden = !options.length;
        selectMatchingPreset();
        help.href = `/help.html#${selected?.id || 'llm'}`;
        note.textContent = selected?.note || '';
      }
    }
    provider.addEventListener('change', () => {
      const selected = providerOptions[name].find(option => option.id === provider.value);
      endpoint.value = selected?.endpoint || '';
      model.value = selected?.model || '';
      key.value = '';
      update();
    });
    if (isModel) {
      grid.append(inputLabel('大模型厂商', provider), presetLabel, inputLabel('模型 ID', model));
    } else {
      provider.hidden = true;
      model.hidden = true;
      grid.append(provider, model);
    }
    grid.append(inputLabel(isModel ? '服务地址（Base URL）' : '连接器调用地址', endpoint),
      inputLabel(isModel ? 'API Key' : '连接器凭证', key));
    const result = el('p', '', 'muted');
    result.setAttribute('role', 'status');
    const verify = button('验证', () => verifySettings(name, result), 'secondary');
    const actions = el('div', undefined, 'service-actions');
    if (isModel) actions.append(help);
    actions.append(verify);
    panel.append(grid, clearLabel, note, actions, result);
    $(isModel ? 'model-settings' : 'external-settings').replaceChildren(panel);
    update();
  }
  updateModeActions();
}
function updateModeActions() {
  const mode = $('setting-mode').value;
  const external = $('external-settings');
  external.hidden = mode === 'direct';
  $('external-endpoint').disabled = external.hidden;
}
$('setting-mode').addEventListener('change', updateModeActions);
$('setup-action').addEventListener('click', () => {
  const step = serverStatus?.setup_stage;
  const voice = step === 'configure_asr' || step === 'configure_tts';
  location.hash = voice ? 'settings/voice' : 'settings/model';
  if (voice) setTimeout(() => $(step === 'configure_asr'?'asr-provider':'tts-provider').focus(), 0);
  if (step==='configure_external') setTimeout(() => $('external-endpoint')?.focus(),0);
});
function serviceFormValues(name) {
  if (name === 'asr') {
    const provider = $('asr-provider').value;
    return {provider, endpoint: provider === 'sensevoice' ? $('asr-endpoint').value : '',
      model: provider === 'doubao' ? '' :
        (savedSettings.asr.provider === 'sensevoice' && savedSettings.asr.model) || 'sensevoice',
      api_key: $('asr-key').value, clear_key: $('asr-clear').checked};
  }
  if (name === 'tts') {
    const cloudTTS = $('tts-provider').value !== 'system';
    return {provider: $('tts-provider').value, endpoint: '', model: draftTTSVoice(),
      api_key: cloudTTS ? $('tts-key').value : '', clear_key: $('tts-clear').checked};
  }
  return {provider:$(`${name}-provider`).value, endpoint:$(`${name}-endpoint`).value,
    model:$(`${name}-model`).value, api_key:$(`${name}-key`).value,
    clear_key:$(`${name}-clear`).checked};
}
async function verifySettings(service, output) {
  output.textContent = service === 'asr' ? '正在录音，请对音箱说一句话…' : service === 'tts' ? '正在让音箱播报…' : '正在验证…';
  try {
    const payload = {service, config:serviceFormValues(service)};
    if (service === 'tts' || service === 'asr') payload.language = $('dialogue-language').value;
    const result = await api('/api/settings/verify', 'POST', payload);
    if (service === 'asr') output.textContent = '识别结果 · ' + result.text;
    else if (service === 'tts') output.textContent = '播报完成。';
    else output.textContent = `验证成功 · ${result.duration_ms} ms`;
  } catch (error) {
    output.textContent = '验证失败 · ' + error.message;
  }
  await refresh();
}
$('dialogue-probe').addEventListener('click', () => {
  dialogueProbeRunning=true;
  $('dialogue-probe').disabled=true;
  const output = $('dialogue-probe-result');
  output.hidden=false;
  output.replaceChildren(el('p','正在录音，请对音箱说一句话…','muted'));
  handle(async()=>{
    try {
      const result=await api('/api/settings/verify','POST',{
        service:'dialogue',language:$('dialogue-language').value,asr:serviceFormValues('asr'),tts:serviceFormValues('tts')
      });
      const name=dialogueCatalog.languages.find(item=>item.id===result.language)?.name || result.language;
      const messages=[
        ['音箱识别成',result.transcript || (result.stage==='asr'?'识别未完成':'—')],
        ['喜悦回答',result.reply || '—'],
        ['音箱播报',result.stage==='completed'?'已完成 · '+result.voice:result.stage==='playback'?'未完成 · '+result.voice:'—']
      ];
      const trace=el('dl',undefined,'dialogue-probe-steps');
      for(const [label,text] of messages) trace.append(el('dt',label),el('dd',text));
      output.replaceChildren(el('p','本轮配置 · '+name,'muted'),trace);
      if(result.error) {
        const stage={asr:'识别',model:'回答',playback:'播报'}[result.stage];
        output.append(el('p',stage+'失败 · '+result.error,'form-error'));
      }
    } catch(error) {
      output.replaceChildren(el('p',error.message,'form-error'));
    } finally {
      dialogueProbeRunning=false;
      updateDialogueOptions();
    }
  });
});
for (const service of ['asr', 'tts']) {
  const control = $(`${service}-verify`);
  control.addEventListener('click', () => handle(() => verifySettings(service, $(`${service}-verify-result`)), control));
}
function updateSettingsSaveBars() {
  for (const scope of ['device','voice','model']) {
    const form = $(`settings-${scope}-form`);
    const dirty = settingsDirty.has(scope);
    form.querySelector('[type=submit]').disabled = settingsSaving || !dirty;
    form.querySelector('.settings-save-state').textContent = dirty ? '此页有未保存的修改' : '';
  }
}
for (const scope of ['device','voice','model']) {
  const form = $(`settings-${scope}-form`);
  function markDirty(event) {
    if ((event.target === timezoneInput && event.type==='input') || event.target.id==='dialogue-guide-language') return;
    settingsDirty.add(scope);
    settingsEditCount[scope]=(settingsEditCount[scope]||0)+1;
    updateSettingsSaveBars();
  }
  form.addEventListener('input',markDirty);
  form.addEventListener('change',markDirty);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (settingsSaving || !settingsDirty.has(scope)) return;
    const error=form.querySelector('.form-error');
    error.textContent='';
    const submittedEdits=settingsEditCount[scope];
    settingsSaving=true;
    updateSettingsSaveBars();
    try {
      const payload={scope,revision:settingsRevision};
      if (scope==='device') Object.assign(payload,{wake_word:$('setting-wake').value,timezone:chosenTimezone});
      if (scope==='voice') Object.assign(payload,{asr:serviceFormValues('asr'),tts:serviceFormValues('tts'),reply_language:$('dialogue-language').value});
      if (scope==='model') Object.assign(payload,{mode:$('setting-mode').value,llm:serviceFormValues('llm'),external:serviceFormValues('external')});
      const config=await api('/api/settings','PUT',payload);
      if (settingsEditCount[scope]===submittedEdits) {
        settingsDirty.delete(scope);
        fillSettings(config,scope);
      } else {
        savedSettings=config;
        settingsRevision=config.revision;
      }
      await refresh();
      toast('此页配置已保存');
    } catch(e) {error.textContent=e.message;}
    finally {settingsSaving=false;updateSettingsSaveBars();}
  });
}
let externalTaskRevision;
let selectedExternalTask;
let externalRequestID;
let externalRequestMessage;
let externalTaskTimer;
let externalTaskQuery = 0;
async function loadExternalTasks() {
  const revision = state.settings?.revision;
  if (!revision) return;
  const result = await api('/api/external/tasks');
  if (revision !== state.settings?.revision) return;
  externalTaskRevision = revision;
  $('external-tasks').hidden = !result.available;
  if (!result.available) {
    selectedExternalTask = null;
    clearTimeout(externalTaskTimer);
    return;
  }
  const entries = result.tasks.map(task => {
    const row = el('article', undefined, 'task-card');
    row.append(el('strong', when(task.created_at)),button('查看任务', () => showExternalTask(task.id), 'text-button'));
    const details = el('div'); details.dataset.externalTask = task.id; row.append(details);
    return row;
  });
  $('external-task-list').replaceChildren(...entries);
  if (result.tasks.some(task => task.id === selectedExternalTask)) await showExternalTask(selectedExternalTask);
}
async function showExternalTask(id, method = 'GET') {
  selectedExternalTask = id;
  clearTimeout(externalTaskTimer);
  const query = ++externalTaskQuery;
  const row = $('external-task-list').querySelector(`[data-external-task="${id}"]`);
  if (!row) return;
  try {
    const result = await api(`/api/external/tasks/${id}`, method);
    if (query !== externalTaskQuery || !row.isConnected) return;
    const label = {running:'执行中', cancelling:'正在取消', cancelled:'已取消', completed:'已完成', failed:'失败'};
    row.replaceChildren(el('p',label[result.status] || result.status));
    if (result.reply || result.error) row.append(el('pre',result.reply || result.error,'connector-result'));
    if (result.status === 'running') row.append(button('请求取消', () => showExternalTask(id,'DELETE'), 'text-button'));
    if (['running','cancelling'].includes(result.status) && !$('tasks').hidden) {
      externalTaskTimer = setTimeout(() => {
        if (!$('tasks').hidden) showExternalTask(id);
      }, 5000);
    }
  } catch (error) {
    if (query === externalTaskQuery && row.isConnected) row.replaceChildren(el('p',error.message,'form-error'));
  }
}
$('external-task-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  const message = $('external-task-message').value.trim();
  $('external-task-error').textContent = '';
  if (message !== externalRequestMessage || !externalRequestID) {
    externalRequestMessage = message;
    externalRequestID = crypto.randomUUID().replaceAll('-', '');
  }
  try {
    const result = await api('/api/external/tasks','POST',{message,request_id:externalRequestID});
    selectedExternalTask = result.id;
    externalRequestID = null;
    $('external-task-message').value = '';
    await loadExternalTasks();
  } catch (error) {
    $('external-task-error').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
let deviceLoginAttempt;
function stopDeviceLogin(message = '') {
  clearTimeout(deviceLoginAttempt?.timer);
  deviceLoginAttempt = null;
  $('device-login-actions').hidden = false;
  $('device-login-cancel').hidden = true;
  $('device-login-time').textContent = '';
  $('device-login-hint').textContent = message;
}
async function pollDeviceLogin(attempt) {
  if (deviceLoginAttempt !== attempt) return;
  const seconds = Math.ceil((attempt.expiry - Date.now()) / 1000);
  if (seconds <= 0) {
    stopDeviceLogin('确认已超时，请重新发起。');
    return;
  }
  $('device-login-time').textContent = `剩余 ${seconds} 秒`;
  try {
    const result = await api('/api/session/device/claim', 'POST', {});
    if (deviceLoginAttempt !== attempt) return;
    if (result.authenticated) {
      stopDeviceLogin();
      await refresh(true);
    } else {
      attempt.timer = setTimeout(() => pollDeviceLogin(attempt), 1000);
    }
  } catch (error) {
    if (deviceLoginAttempt === attempt) stopDeviceLogin(error.message);
  }
}
for (const method of ['voice', 'button']) {
  $(`device-${method}`).addEventListener('click', async () => {
    if (deviceLoginAttempt) return;
    const attempt = {};
    deviceLoginAttempt = attempt;
    $('device-login-actions').hidden = true;
    $('device-login-hint').textContent = '正在发送确认请求…';
    try {
      const result = await api('/api/session/device', 'POST', {method});
      if (deviceLoginAttempt !== attempt) return;
      attempt.expiry = Date.now() + result.seconds * 1000;
      $('device-login-hint').textContent = result.hint;
      $('device-login-cancel').hidden = false;
      await pollDeviceLogin(attempt);
    } catch (error) {
      if (deviceLoginAttempt === attempt) stopDeviceLogin(error.message);
    }
  });
}
$('device-login-cancel').addEventListener('click', async () => {
  const attempt = deviceLoginAttempt;
  if (!attempt) return;
  clearTimeout(attempt.timer);
  deviceLoginAttempt = null;
  try {
    await api('/api/session/device', 'DELETE', {});
    stopDeviceLogin();
  } catch (error) {
    stopDeviceLogin(error.message);
  }
});

$('pair-dialog').addEventListener('cancel', event => event.preventDefault());
$('pair-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  const label = submit.textContent;
  submit.textContent = '正在登录…';
  $('pair-error').textContent = '';
  try {
    const payload = {username: $('owner-name').value, password: $('owner-password').value};
    const setup = $('pair-form').dataset.mode === 'setup';
    if (setup && payload.password !== $('setup-repeat-password').value) {
      $('pair-error').textContent = '两次输入的密码不一致。';
      return;
    }
    await api(setup ? '/api/session/setup' : '/api/session/login', 'POST', payload);
    $('owner-password').value = '';
    $('setup-repeat-password').value = '';
    $('setup-strength').hidden = true;
    stopDeviceLogin();
    await refresh(true);
  } catch (error) {
    $('pair-error').textContent = error.message;
  } finally {
    submit.disabled = false;
    if ($('pair-dialog').open) submit.textContent = label;
  }
});

function updatePasswordStrength(input, meter) {
  const password = input.value;
  meter.hidden = password === '';
  if (meter.hidden) return;
  const length = [...password].length;
  const variety = new Set(password).size;
  const groups = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d\s]/].filter(test => test.test(password)).length;
  const common = /^(?:password|qwerty|admin|abc123|123456)(?:\d|!)*$/i.test(password);
  let level = 'weak';
  if (!common && length >= 8 && variety >= 5) {
    level = length >= 12 && variety >= 8 && (groups >= 3 || length >= 16) ? 'strong' : 'medium';
  }
  meter.dataset.level = level;
  meter.querySelector('.strength-label').textContent = {
    weak: '弱 · 建议换一个更难猜的密码', medium: '中', strong: '强'
  }[level];
}
$('owner-password').addEventListener('input', event => {
  if ($('pair-form').dataset.mode === 'setup') updatePasswordStrength(event.target, $('setup-strength'));
});
$('new-owner-password').addEventListener('input', event => updatePasswordStrength(event.target, $('password-strength')));
$('owner-change').addEventListener('click', () => {
  $('owner-change-form').reset();
  updatePasswordStrength($('new-owner-password'), $('password-strength'));
  $('owner-change-error').textContent = '';
  $('owner-change-dialog').showModal();
});
$('owner-change-form').addEventListener('submit', async event => {
  event.preventDefault();
  const password = $('new-owner-password').value;
  if (password !== $('repeat-owner-password').value) {
    $('owner-change-error').textContent = '两次输入的新密码不一致。';
    return;
  }
  const submit = event.submitter;
  submit.disabled = true;
  $('owner-change-error').textContent = '';
  try {
    await api('/api/session/password', 'POST', {password});
    $('owner-change-form').reset();
    $('owner-change-dialog').close();
    toast('管理员密码已修改');
  } catch (error) {
    $('owner-change-error').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$('owner-logout').addEventListener('click', () => handle(async () => {
  await api('/api/session/logout', 'POST', {});
  location.reload();
}, $('owner-logout')));
const liveViews=new Set(['device-status','timers','alarms','automation','capability']);
function refreshLiveView() {
  if (document.hidden) return;
  const listening=consoleView==='abilities' && ($('room-audio-dialog').open || roomAudio?.status.running);
  if (!$('connection-error').hidden || (serverStatus && (liveViews.has(consoleView) || listening))) refresh();
}
page(location.hash.slice(1));refresh();
setInterval(refreshLiveView,5000);
setInterval(refreshRoomAudioMeter,1000);
document.addEventListener('visibilitychange',refreshLiveView);
setInterval(updateCountdowns,1000);

const activityTypes = {asr: '语音识别', llm: '大模型', tts: '语音合成', external: '外部 Agent', ability: '付费能力', search: '网页搜索'};
const activityPageSize = 50;
let usageOffset = 0;
let dialogueOffset = 0;
let usageRequest = 0;
let dialogueRequest = 0;
let usageData;
let usageRates = [];
const count = value => value.toLocaleString('zh-CN');
const amount = (number, currency) => new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency, maximumFractionDigits: 6
}).format(number);

function pageControls(prefix, offset, total) {
  $(prefix + '-prev').disabled = offset === 0;
  $(prefix + '-next').disabled = offset + activityPageSize >= total;
  $(prefix + '-page').textContent = total ? `${offset + 1}–${Math.min(offset + activityPageSize, total)} / ${total}` : '0 条';
}
function svgElement(name, attrs) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
}
function activityChart(container, values, legend, render, formatMax) {
  if (!values.length) {
    container.replaceChildren(empty('暂无所选范围的数据。'));
    return;
  }
  const max = Math.max(...values.map(item => item.total), 0);
  const scale = max || 1;
  const svg = svgElement('svg', {viewBox: '0 0 496 160', role: 'img', 'aria-label': legend});
  for (const y of [20, 127]) {
    svg.append(svgElement('line', {x1: 0, y1: y, x2: 496, y2: y, class: 'activity-chart-axis'}));
  }
  const topLabel=svgElement('text',{x: 3,y: 14});
  topLabel.textContent=formatMax(max);
  svg.append(topLabel);
  const width = 488 / values.length;
  const y = value => 127 - (value / scale) * 105;
  render(svg, width, y);
  for (const [item, x, align] of [[values[0],4,'start'],[values.at(-1),492,'end']]) {
    const date=svgElement('text',{x,y:150,'text-anchor':align});
    date.textContent=item.day.slice(5);
    svg.append(date);
    if (values.length===1) break;
  }
  container.replaceChildren(svg);
}
function drawActivityCharts() {
  if (!usageData) return;
  const {daily, start_day: start, end_day: end} = usageData;
  const allDays = new Map();
  for (let day = new Date(start + 'T00:00Z'); day.toISOString().slice(0,10) <= end; day.setUTCDate(day.getUTCDate() + 1)) {
    const key=day.toISOString().slice(0,10);
    allDays.set(key,{day:key, calls:{}, cost:null});
  }
  const currency=$('usage-currency').value;
  for (const row of daily) {
    const slot=allDays.get(row.day);
    if (!slot) continue;
    slot.calls[row.service]=(slot.calls[row.service]||0)+row.calls;
    if (row.known_cost && row.currency===currency) slot.cost=(slot.cost||0)+row.estimated;
  }
  const points=[...allDays.values()];
  const counts=points.map(slot=>({...slot,total:Object.values(slot.calls).reduce((a,b)=>a+b,0)}));
  activityChart($('usage-call-chart'),daily.length ? counts : [],'每天各类请求次数',(svg,width,y)=>{
    for (const [index, point] of counts.entries()) {
      let total=0;
      for (const [service, calls] of Object.entries(point.calls)) {
        const height=y(total)-y(total+calls);
        const bar=svgElement('rect',{x:4+index*width+width*.13,y:y(total+calls),width:width*.74,height,class:'usage-type-'+service});
        const label=svgElement('title',{});
        label.textContent=`${point.day} ${activityTypes[service]||service} ${calls} 次`;
        bar.append(label); svg.append(bar);
        total+=calls;
      }
    }
  }, num=>count(num)+' 次');
  const costs=points.map(slot=>({...slot,total:slot.cost||0}));
  activityChart($('usage-cost-chart'),currency ? costs : [],'每天可估价的费用',(svg,width,y)=>{
    const line=[];
    let pen='M';
    for (const [index,point] of costs.entries()) {
      if (point.cost===null) { pen='M'; continue; }
      const x=4+(index+.5)*width, cy=y(point.cost);
      line.push(pen,x,cy); pen='L';
      const dot=svgElement('circle',{cx:x,cy,r:2.6,class:'activity-cost-point'});
      const label=svgElement('title',{});
      label.textContent=`${point.day} ${amount(point.cost,currency)}`;
      dot.append(label); svg.append(dot);
    }
    svg.prepend(svgElement('path',{d:line.join(' '),class:'activity-cost-line'}));
  }, num=>amount(num,currency));
  $('usage-chart-legend').replaceChildren(...Object.entries(activityTypes)
    .filter(([type])=>daily.some(row=>row.service===type))
    .map(([type,text])=>{
      const span=el('span',undefined,'muted');
      const mark=el('i',undefined,'usage-type-'+type);
      mark.setAttribute('aria-hidden','true');
      span.append(mark,document.createTextNode(text));
      return span;
    }));
}
$('usage-currency').addEventListener('change', drawActivityCharts);

function displayUsage(data) {
  usageData=data;
  usageRates=data.rates;
  const providers=$('usage-provider'), selected=providers.value;
  providers.replaceChildren(new Option('所有服务商',''),...Object.keys(data.providers).sort().map(name=>new Option(name,name)));
  providers.value=Object.hasOwn(data.providers,selected)?selected:'';
  const totals = {calls:0, metered:0, known:0, audio:0, characters:0, input:0, output:0};
  const costs=new Map();
  for (const row of data.daily) {
    totals.calls+=row.calls; totals.metered+=row.metered; totals.known+=row.known_cost;
    totals.audio+=row.audio_ms; totals.characters+=row.characters;
    totals.input+=row.input_tokens; totals.output+=row.output_tokens;
    if (row.known_cost) costs.set(row.currency,(costs.get(row.currency)||0)+row.estimated);
  }
  $('usage-requests').textContent=count(totals.calls);
  $('usage-measured').textContent=`${count(totals.metered)} 条有计量数据`;
  $('usage-estimated').textContent=[...costs].map(([currency,cost])=>amount(cost,currency)).join(' / ')||'—';
  $('usage-coverage').textContent=`${count(totals.known)} 条可估价 · ${count(totals.calls-totals.known)} 条无法估价`;
  $('usage-voice-units').textContent=totals.metered
    ? `${(totals.audio/60000).toLocaleString('zh-CN',{maximumFractionDigits:2})} 分钟 / ${count(totals.characters)} 字符` : '—';
  $('usage-tokens').textContent=`输入 / 输出 Token · ${count(totals.input)} / ${count(totals.output)}`;
  const currency=$('usage-currency'), currencyChoice=currency.value;
  currency.replaceChildren(...[...costs.keys()].sort().map(code=>new Option(code,code)));
  if (costs.has(currencyChoice)) currency.value=currencyChoice;
  $('usage-currency-label').hidden=costs.size<2;
  drawActivityCharts();

  const table=el('table'), heading=el('tr');
  for (const title of ['时间','类型 / 服务','结果','耗时','用量','估算费用','操作']) {
    const cell=el('th',title);
    cell.scope='col';
    heading.append(cell);
  }
  const head=el('thead'); head.append(heading); table.append(head);
  const body=el('tbody');
  for (const row of data.recent) {
    const measured=[];
    if (row.input_tokens!==undefined || row.output_tokens!==undefined) measured.push(`${row.input_tokens??'—'} / ${row.output_tokens??'—'} Token`);
    if (row.audio_ms!==undefined) measured.push(`${(row.audio_ms/1000).toFixed(2)} 秒（设备计量）`);
    if (row.billable_request!==undefined) measured.push(row.billable_request?'1 次计费请求':'0 次计费请求');
    if (row.characters!==undefined) measured.push(`${row.characters} ${row.provider === 'deepseek' ? '计费字符（估算）' : '字符（设备计量）'}`);
    const tr=el('tr');
    const service=`${activityTypes[row.service]||row.service} · ${[row.provider,row.model].filter(Boolean).join(' / ')}`;
    const status=(row.success?'成功':`失败 · ${row.error_code||'服务错误'}`)+(row.test?' · 验证':'');
    const usage=measured.join(' · ')||'未提供';
    const cost=row.estimated===undefined?'无法估价':amount(row.estimated,row.currency);
    for (const value of [when(row.at),service]) tr.append(el('td',value));
    const result=el('td');
    result.append(el('span',status,row.success?'badge':'badge error'));
    tr.append(result,el('td',`${row.duration_ms} ms`),el('td',usage),el('td',cost));
    const actions=el('td');
    actions.append(button('详情',()=>{
      const fields=[['时间',when(row.at)],['服务',service],['结果',status],['耗时',`${row.duration_ms} ms`],['用量',usage],['估算费用',cost]];
      if(row.price_source) fields.push(['价格来源',row.price_at ? `${row.price_source} · ${row.price_at.slice(0,10)}` : row.price_source]);
      $('usage-detail-fields').replaceChildren(...fields.flatMap(([name,value])=>[el('dt',name),el('dd',value)]));
      $('usage-detail').showModal();
    },'table-link'));
    tr.append(actions);
    body.append(tr);
  }
  table.append(body);
  $('usage-history').replaceChildren(data.recent.length?table:empty('暂无符合条件的最近调用。'));
  pageControls('usage',usageOffset,data.recent_count);
}
async function loadUsage() {
  const version=++usageRequest;
  const query=new URLSearchParams({days:$('usage-days').value,type:$('usage-type').value,provider:$('usage-provider').value,offset:usageOffset});
  try {
    const data=await api('/api/usage?'+query);
    if (version!==usageRequest) return;
    if (usageOffset && data.recent_count<=usageOffset) {
      usageOffset=Math.max(0,Math.floor((data.recent_count-1)/activityPageSize)*activityPageSize);
      return loadUsage();
    }
    $('usage-error').textContent='';
    displayUsage(data);
  } catch (err) {
    if (version===usageRequest) $('usage-error').textContent=err.message;
  }
}
for (const id of ['usage-days','usage-type','usage-provider']) $(id).addEventListener('change',()=>{usageOffset=0;loadUsage();});
$('usage-prev').addEventListener('click',()=>{usageOffset=Math.max(0,usageOffset-activityPageSize);loadUsage();});
$('usage-next').addEventListener('click',()=>{usageOffset+=activityPageSize;loadUsage();});

const rateForm=$('usage-rate-form');
function renderRateFields() {
  const id=rateForm.elements.service.value;
  const listed={asr:[['per_audio_hour','每小时音频']],tts:[['per_10k_chars','每万字']]};
  const fields=listed[id]||[['per_million_in','每百万输入 Token'],['per_million_hit','每百万缓存命中 Token（可选）'],['per_million_out','每百万输出 Token']];
  const current=usageRates.find(rate=>rate.service===id&&rate.provider===rateForm.elements.provider.value.trim()&&rate.model===rateForm.elements.model.value.trim());
  if (current) rateForm.elements.currency.value=current.currency;
  $('usage-rate-fields').replaceChildren(...fields.map(([name,title])=>{
    const input=el('input');input.name=name;input.type='number';input.min='0';input.step='any';
    input.value=current?.[name]??'';
    return inputLabel(title,input);
  }));
}
for (const name of ['service','provider','model']) rateForm.elements[name].addEventListener('change',renderRateFields);
renderRateFields();
rateForm.addEventListener('submit',event=>{
  event.preventDefault();
  handle(async()=>{
    const payload=Object.fromEntries(new FormData(rateForm));
    for (const key of Object.keys(payload)) if(key.startsWith('per_')) payload[key]=payload[key]===''?null:Number(payload[key]);
    await api('/api/usage/rates','PUT',payload);
    toast('估算单价已保存');
    await loadUsage();
  },event.submitter);
});

let dialogueRange;
async function loadDialogues() {
  const version=++dialogueRequest;
  if (!dialogueRange) {
    const today = localTimeValue(new Date()).slice(0,10);
    const first = new Date(today+'T00:00:00Z');
    first.setUTCDate(first.getUTCDate()-6);
    dialogueRange = {from:first.toISOString().slice(0,10),to:today};
    $('dialogue-from').value = dialogueRange.from;
    $('dialogue-to').value = dialogueRange.to;
  }
  const query=new URLSearchParams({...dialogueRange,offset:dialogueOffset});
  const data=await api('/api/dialogues?'+query);
  if (version!==dialogueRequest) return;
  if (dialogueOffset&&data.count<=dialogueOffset) {
    dialogueOffset=Math.max(0,Math.floor((data.count-1)/activityPageSize)*activityPageSize);
    return loadDialogues();
  }
  $('dialogue-enabled').checked=data.enabled;
  const short = text => text ? (Array.from(text).length>58?Array.from(text).slice(0,58).join('')+'…':text) : '—';
  const rows = data.items.map(item=>{
    const stage = item.timing.stage==='completed' ? '已完成' : voiceStageLabels[item.timing.stage] || '未知';
    const show=button('查看',()=>{
      const duration=el('p',`识别 ${item.timing.asr_ms||0} ms · 模型 ${item.timing.model_ms||0} ms · 播报 ${item.timing.playback_ms||0} ms`,'muted');
      const remove=button('删除记录',async()=>{
        if (!window.confirm('删除这一条对话记录？')) return;
        await api('/api/dialogues?id='+encodeURIComponent(item.id),'DELETE');
        $('dialogue-detail').close();
        await loadDialogues();
      },'secondary');
      const code=item.timing.language;
      const language=code==='zh'?'普通话':code?new Intl.DisplayNames('zh-CN',{type:'language'}).of(code):'';
      const playback=item.timing.stage==='completed'?'已完成':item.timing.stage==='playback'?'未完成':'—';
      const meta=[language,item.timing.voice].filter(Boolean).join(' · ');
      $('dialogue-detail-body').replaceChildren(el('p',when(item.at)+' · '+stage,'muted'),
        el('h3','音箱识别成'),el('p',item.transcript||'未取得识别文本。'),el('h3','喜悦回答'),el('p',item.reply||'—'),
        el('h3','音箱播报'),el('p',meta?playback+' · '+meta:playback),duration,remove);
      $('dialogue-detail').showModal();
    },'secondary');
    return [when(item.at),short(item.transcript),short(item.reply),el('span',stage,item.timing.stage==='completed'?'badge':'badge paused'),[show]];
  });
  tableContent('dialogue-list',['时间','用户说','喜悦回复','结果','详情'],rows,
    data.enabled?'所选日期范围内没有对话记录。':'对话记录已关闭，可在系统配置开启。','dialogue-table');
  pageControls('dialogue',dialogueOffset,data.count);
}
$('dialogue-range').addEventListener('submit',event=>{
  event.preventDefault();
  const error = event.currentTarget.querySelector('.form-error');
  const from = $('dialogue-from').value, to = $('dialogue-to').value;
  error.textContent = from > to ? '开始日期须早于或等于结束日期。' : '';
  if (error.textContent) return;
  dialogueRange = {from,to};
  dialogueOffset = 0;
  handle(loadDialogues,event.submitter);
});
$('dialogue-prev').addEventListener('click',()=>{dialogueOffset=Math.max(0,dialogueOffset-activityPageSize);handle(loadDialogues);});
$('dialogue-next').addEventListener('click',()=>{dialogueOffset+=activityPageSize;handle(loadDialogues);});
$('dialogue-enabled').addEventListener('change',event=>handle(async()=>{
  try {await api('/api/dialogues','PUT',{enabled:event.target.checked});}
  catch (err){event.target.checked=!event.target.checked;throw err;}
  await loadDialogues();
},event.target));
$('dialogue-clear').addEventListener('click',()=>handle(async()=>{
  if(!window.confirm('清空音箱上的全部对话记录？'))return;
  await api('/api/dialogues','DELETE');
  dialogueOffset=0;
  await loadDialogues();
},$('dialogue-clear')));
function loadViewData() {
  if (consoleView==='usage') loadUsage();
  if (!networkConfig && (consoleView==='abilities' || location.hash==='#settings/search')) handle(loadNetworkConfig);
  if (consoleView==='dialogues' || location.hash==='#settings/privacy') handle(loadDialogues);
  if (location.hash==='#settings/access') handle(loadCapabilityAccess);
}

function hideCapabilityToken() {
  $('capability-token-panel').hidden=true;
  $('capability-token').value='';
}
$('capability-token-dismiss').onclick=hideCapabilityToken;
$('capability-token-copy').onclick=event=>handle(async()=>{
  await navigator.clipboard.writeText($('capability-token').value);
  toast('已复制令牌');
},event.currentTarget);

const grantForm=$('capability-grant-form');
function updateCapabilityGrantScope() {
  const allowWorkflow=Boolean(grantForm.querySelector('[name="operations"][value="automation.run"]:checked'));
  $('capability-workflow-section').hidden=!allowWorkflow;
}
grantForm.addEventListener('change',updateCapabilityGrantScope);
function capabilityCheckbox(name,value,label) {
  const input=el('input');
  input.type='checkbox';input.name=name;input.value=value;
  const row=el('label',undefined,'check-label');
  row.append(input,document.createTextNode(label));
  return row;
}
async function loadCapabilityAccess() {
  const data=await api('/api/capability-grants');
  if (location.hash!=='#settings/access') return;
  $('capability-access-note').textContent=data.available?'':'通过音箱的 HTTPS 控制台登录后，即可管理外部授权。';
  grantForm.hidden=!data.available;
  const names=new Map(data.operations.map(op=>[op.id,op.description]));
  const rows=data.grants.map(grant=>[
    grant.name,grant.operations.map(id=>names.get(id)||id).join('、'),when(grant.expires_at),
    [button('撤销',async()=>{
      if(!window.confirm('撤销此客户端的外部授权？'))return;
      await api('/api/capability-grants/'+encodeURIComponent(grant.id),'DELETE');
      await loadCapabilityAccess();
    },'secondary')]
  ]);
  tableContent('capability-grants',['客户端','权限','有效期','操作'],rows,'暂无外部授权。');
  $('capability-permissions').replaceChildren(...data.operations.map(op=>
    capabilityCheckbox('operations',op.id,(op.writes?'执行 · ':'读取 · ')+op.description)));
  $('capability-workflows').replaceChildren(...data.workflows.map(workflow=>
    capabilityCheckbox('workflow_ids',workflow.id,workflow.name)));
  if(!data.workflows.length) $('capability-workflows').append(el('p','目前没有可授权的流程。','muted'));
  updateCapabilityGrantScope();
}
grantForm.addEventListener('submit',event=>{
  event.preventDefault();
  handle(async()=>{
    const data=new FormData(grantForm);
    const result=await api('/api/capability-grants','POST',{
      name:data.get('name'),operations:data.getAll('operations'),
      workflow_ids:$('capability-workflow-section').hidden?[]:data.getAll('workflow_ids')
    });
    if(location.hash!=='#settings/access')return;
    $('capability-token').value=result.token;
    $('capability-token-panel').hidden=false;
    grantForm.reset();
    await loadCapabilityAccess();
  },event.submitter);
});

const networkRoot = '/api/network-tools';
let networkConfig;
let networkRead = 0;
let editingNetworkTool = '';
const searchForm = $('search-form');
const haConnection = $('ha-connection-form');
const haForm = $('ha-tool-form');
const httpForm = $('http-tool-form');

function updateSearchKey() {
  $('search-key-label').hidden = searchForm.elements.reuse.checked;
}

async function loadNetworkConfig() {
  const request = ++networkRead;
  const config = await api(networkRoot);
  if (request !== networkRead) return;
  const initial = !networkConfig;
  networkConfig = config;
  if (initial) {
    searchForm.elements.enabled.checked = config.search.enabled;
    searchForm.elements.reuse.checked = config.search.reuse;
    updateSearchKey();
  }
  $('search-key-status').textContent = config.search_key ? '已保存，留空保留。' : '';
  renderAbilities();
  renderHATools();
}

function searchPayload() {
  return {enabled: searchForm.elements.enabled.checked, reuse: searchForm.elements.reuse.checked,
    api_key: searchForm.elements.reuse.checked ? '' : searchForm.elements.api_key.value.trim()};
}

searchForm.elements.reuse.addEventListener('change', updateSearchKey);
searchForm.addEventListener('submit', event => {
  event.preventDefault();
  networkAction($('search-result'), searchForm.querySelector('[type=submit]'), async () => {
    await api(networkRoot + '/search', 'PUT', searchPayload());
    searchForm.elements.api_key.value = '';
    await loadNetworkConfig();
    return '搜索配置已保存。';
  });
});
$('search-test').onclick = event => networkAction($('search-result'), event.currentTarget, async () => {
  const data = await api(networkRoot + '/search/test', 'POST', {...searchPayload(), query: 'DeepSeek 官方网站'});
  const first = JSON.parse(data.result)[0];
  return first ? '搜索成功 · ' + first.title : '已连接搜索服务，本次没有结果。';
});

async function networkAction(result, trigger, action) {
  trigger.disabled = true;
  result.hidden = false;
  result.textContent = '处理中…';
  try { result.textContent = await action(); }
  catch (error) { result.textContent = error.message; }
  finally { trigger.disabled = false; }
}

function toolChannels(tool) {
  return [tool.voice && '语音', tool.automation && '自动化'].filter(Boolean).join('、') || '手动';
}
async function removeNetworkTool(tool) {
  if (!confirm('移除工具「'+tool.name+'」？')) return;
  await api(networkRoot + '/' + tool.id, 'DELETE');
  await loadNetworkConfig();
}
function renderHATools() {
  const tools = (networkConfig?.tools || []).filter(tool=>tool.kind==='ha');
  if (!tools.length) {
    $('ha-tool-list').replaceChildren();
    return;
  }
  renderCapabilityTable('ha-tool-list', tools.map(tool=>capabilityRow(tool.name, tool.entity,
    el('span',toolChannels(tool),'badge info'), [
      button('编辑',async () => {
        editingNetworkTool=tool.id;
        await loadHAEntities(tool);
      },'secondary'),
      button('移除',()=>removeNetworkTool(tool),'secondary')
    ])), '');
}
const practicePath='/api/abilities/language-practice';
const practiceForm=$('practice-form');
async function openPractice() {
  showPractice(await api(practicePath));
  $('practice-result').textContent='';
  $('practice-dialog').showModal();
}
function showPractice(config) {
  const {enabled,language} = practiceForm.elements;
  language.replaceChildren(...config.available.map(item=>new Option(item.name,item.id)));
  if (config.available.some(item=>item.id===config.language)) language.value=config.language;
  if (!config.available.length) language.append(new Option('暂无可用语言',''));
  language.disabled = !config.available.length;
  enabled.checked = config.enabled;
  enabled.disabled = !config.available.length && !config.enabled;
  const submit = practiceForm.querySelector('[type=submit]');
  const updateButton=()=>{submit.disabled=!config.available.length && (enabled.checked || !config.enabled);};
  enabled.onchange=updateButton;
  updateButton();
  const limits = (config.languages || []).filter(item=>!config.available.some(choice=>choice.id===item.id));
  $('practice-language-limits').replaceChildren(...limits.map(item=>{
    const reasons = [];
    if (!config.asr_ready) reasons.push('语音识别未配置');
    else if (!config.asr_languages?.includes(item.id)) reasons.push('当前语音识别不支持');
    if (!config.tts_ready) reasons.push('语音合成未配置');
    else if (!config.tts_languages?.includes(item.id)) reasons.push('当前语音合成服务或音色不支持');
    if (config.external_only) reasons.push('仅外部 Agent 模式');
    return el('li',item.name+'不可选 · '+reasons.join('、'));
  }));
  const setupLink=$('practice-voice-link');
  setupLink.hidden = Boolean(config.available.length);
  setupLink.href = config.external_only ? '#settings/model' : '#settings/voice';
  setupLink.textContent = config.external_only ? '配置模型与助手' : '配置语音服务';
  $('practice-note').textContent = config.external_only ? '请选择直连大模型或混合模式。' :
    !config.asr_ready ? '请先配置语音识别。' :
    !config.tts_ready ? '请先配置语音合成。' :
    !config.available.length ? '当前识别服务和合成音色没有共同支持的陪练语言。' :
    '此列表只显示当前识别和播报都支持的陪练语言。';
}
$('practice-voice-link').onclick=()=>$('practice-dialog').close();
practiceForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const {enabled,language}=practiceForm.elements;
  const submit=practiceForm.querySelector('[type=submit]');
  submit.disabled=true;
  try {
    const previousRevision=settingsRevision;
    const result=await api(practicePath,'PUT',{enabled:enabled.checked,language:language.value});
    if (result.revision===previousRevision+1) settingsRevision=result.revision;
    $('practice-dialog').close();
    await refresh();
    toast('陪练设置已保存');
  } catch(error) {$('practice-result').textContent=error.message;}
  finally {if (enabled.onchange) enabled.onchange();}
});
async function openHA(tool) {
  if (!networkConfig) await loadNetworkConfig();
  editingNetworkTool = tool?.id || '';
  haConnection.reset();
  haForm.reset();
  haForm.hidden = true;
  haConnection.elements.endpoint.value = networkConfig.home_assistant || '';
  $('ha-key-status').textContent = networkConfig.ha_key ? '已保存，留空保留。' : '';
  $('ha-connection-status').textContent = $('ha-tool-status').textContent = '';
  renderHATools();
  $('ha-dialog').showModal();
  if (networkConfig.home_assistant) {
    await networkAction($('ha-connection-status'), $('ha-reload'), () => loadHAEntities(tool));
  }
}

function updateHAOperation() {
  const [domain] = haForm.elements.entity.value.split('.');
  const movable = domain === 'light' || domain === 'switch';
  for (const option of haForm.elements.operation.options) option.disabled = option.value !== 'state' && !movable;
  if (haForm.elements.operation.selectedOptions[0]?.disabled) haForm.elements.operation.value = 'state';
  const read = haForm.elements.operation.value === 'state';
  haForm.elements.voice.disabled = !read;
  if (!read) haForm.elements.voice.checked = false;
}

async function loadHAEntities(tool) {
  const items = await api(networkRoot + '/home-assistant/entities');
  const entities = haForm.elements.entity;
  const ordered = [...items].sort((a,b) => a.entity_id.localeCompare(b.entity_id));
  entities.replaceChildren(new Option('请选择实体', ''), ...ordered.map(item => {
    const id = item.entity_id;
    const name = item.attributes.friendly_name;
    return new Option(name ? name+' · '+id : id, id);
  }));
  if (tool) {
    entities.value = tool.entity;
    haForm.elements.operation.value = tool.operation;
    haForm.elements.name.value = tool.name;
    haForm.elements.voice.checked = tool.voice;
    haForm.elements.automation.checked = tool.automation;
  }
  updateHAOperation();
  haForm.hidden = false;
  return ordered.length ? '已读取 '+ordered.length+' 个实体。' : '连接成功，未找到实体。';
}
$('ha-reload').onclick = event => networkAction($('ha-connection-status'), event.currentTarget,
  () => loadHAEntities((networkConfig?.tools || []).find(tool => tool.id === editingNetworkTool)));
haConnection.addEventListener('submit', event => {
  event.preventDefault();
  networkAction($('ha-connection-status'), haConnection.querySelector('[type=submit]'), async () => {
    await api(networkRoot + '/home-assistant', 'PUT', Object.fromEntries(new FormData(haConnection)));
    haConnection.elements.api_key.value = '';
    await loadNetworkConfig();
    $('ha-key-status').textContent = '已保存，留空保留。';
    return loadHAEntities((networkConfig.tools || []).find(tool => tool.id === editingNetworkTool));
  });
});
haForm.elements.entity.onchange = () => {
  const selected = haForm.elements.entity.selectedOptions[0];
  if (selected?.value && !haForm.elements.name.value) haForm.elements.name.value = selected.textContent.split(' · ')[0].slice(0,40);
  updateHAOperation();
};
haForm.elements.operation.onchange = updateHAOperation;
haForm.addEventListener('submit', event => {
  event.preventDefault();
  networkAction($('ha-tool-status'), haForm.querySelector('[type=submit]'), async () => {
    const {entity, operation, name, voice, automation} = haForm.elements;
    const purposes = {state:'读取状态', turn_on:'开启设备', turn_off:'关闭设备'};
    await saveNetworkTool({kind:'ha', entity:entity.value, operation:operation.value, name:name.value,
      description:purposes[operation.value]+' '+name.value, voice:voice.checked, automation:automation.checked});
    editingNetworkTool='';
    haForm.reset();
    updateHAOperation();
    toast('实体工具已保存');
    return '';
  });
});

async function saveNetworkTool(payload) {
  const id = editingNetworkTool;
  await api(id ? networkRoot + '/' + id : networkRoot, id ? 'PUT' : 'POST', payload);
  await loadNetworkConfig();
}

function appendHTTPParameter(param) {
  const row = el('div', undefined, 'network-parameter');
  const name = el('input');
  name.dataset.paramName = '';
  name.pattern = '[a-zA-Z_][a-zA-Z0-9_]{0,31}';
  name.required = true;
  name.value = param?.name || '';
  const type = el('select');
  type.dataset.paramType = '';
  type.append(new Option('文本', 'string'), new Option('数字', 'number'), new Option('布尔值', 'boolean'));
  type.value = param?.type || 'string';
  const example = el('input');
  example.dataset.paramExample = '';
  example.maxLength = 1000;
  row.append(inputLabel('参数名', name), inputLabel('类型', type), inputLabel('试运行值', example),
    button('移除', () => { row.remove(); $('http-add-param').disabled = false; }, 'secondary'));
  $('http-params').append(row);
  $('http-add-param').disabled = $('http-params').children.length >= 8;
}
$('http-add-param').onclick = () => appendHTTPParameter();
function updateHTTPMethod() {
  const read = httpForm.elements.method.value === 'GET';
  httpForm.elements.voice.disabled = !read;
  if (!read) httpForm.elements.voice.checked = false;
}
httpForm.elements.method.onchange = updateHTTPMethod;
async function openHTTP(tool) {
  if (!networkConfig) await loadNetworkConfig();
  editingNetworkTool = tool?.id || '';
  httpForm.reset();
  $('http-result').hidden = true;
  $('http-response').open = Boolean(tool?.extract);
  $('http-params').replaceChildren();
  $('http-add-param').disabled = false;
  const keySaved = networkConfig.tool_keys[editingNetworkTool];
  $('http-key-status').textContent = keySaved ? '已保存，留空保留。' : '';
  $('http-clear-label').hidden = !keySaved;
  for (const key of ['name','description','method','endpoint','extract']) {
    if (tool?.[key]) httpForm.elements[key].value = tool[key];
  }
  httpForm.elements.voice.checked = Boolean(tool?.voice);
  httpForm.elements.automation.checked = Boolean(tool?.automation);
  updateHTTPMethod();
  (tool?.parameters || []).forEach(appendHTTPParameter);
  $('http-dialog').showModal();
}
$('http-open').onclick = event => handle(() => openHTTP(),event.currentTarget);
function httpPayload() {
  const form = httpForm.elements;
  const payload = {kind: 'http', voice:form.voice.checked, automation:form.automation.checked, clear_key:form.clear_key.checked};
  for (const key of ['name','description','endpoint','method','extract','api_key']) payload[key] = form[key].value.trim();
  payload.parameters = [...$('http-params').children].map(row => ({
    name: row.querySelector('[data-param-name]').value,
    type: row.querySelector('[data-param-type]').value
  }));
  return payload;
}
$('http-test').onclick = event => {
  if (!httpForm.reportValidity()) return;
  const payload = httpPayload();
  if (payload.method === 'POST' && !confirm('这会向目标服务发送真实 POST 请求。确定试运行？')) return;
  payload.arguments = Object.fromEntries([...$('http-params').children].map((row,i) =>
    [payload.parameters[i].name, row.querySelector('[data-param-example]').value]));
  payload.id = editingNetworkTool;
  networkAction($('http-result'), event.currentTarget, async () => {
    const {result} = await api(networkRoot + '/test', 'POST', payload);
    return result || '调用成功，返回为空。';
  });
};
httpForm.addEventListener('submit', event => {
  event.preventDefault();
  networkAction($('http-result'), httpForm.querySelector('[type=submit]'), async () => {
    await saveNetworkTool(httpPayload());
    $('http-dialog').close();
    toast('HTTP 工具已保存');
    return '';
  });
});

function displayOverviewUsage(usage) {
  if (!usage) {
    $('home-usage-coverage').textContent='暂时无法读取用量';
    return;
  }
  const {today_calls:calls,month_unpriced:missing,month_costs:costs}=usage;
  $('home-usage-calls').textContent = count(calls);
  $('home-usage-cost').textContent = Object.entries(costs).map(([currency, cost]) => amount(cost,currency)).join(' / ') || (missing ? '—' : '暂无费用');
  $('home-usage-coverage').textContent = (missing ? count(missing)+' 次无法估价 · ' : '') + '仅供参考，以服务商账单为准';
}
