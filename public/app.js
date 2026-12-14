const state = {
  projects: [],
  snapshot: null,
  projectId: null,
  mode: 'overview', layout: 'board', historyOpen: false,
  expanded: new Set(), breakdown: null,
  taskId: null,
  showIdentity: false,
  showArchived: false,
  workerManagement: false,
  agent: null,
  filter: 'all',
  query: '',
  selectedId: null,
  updatedAt: null,
  busy: false,
  pendingRefresh: false,
  initial: true,
};

const $ = selector => document.querySelector(selector);
const nodes = {
  connection: $('#connection-state'),
  projectSelect: $('#project-select'),
  conversationList: $('#conversation-list'),
  memberList: $('#member-list'),
  archiveFilter: $('#archive-filter'),
  memberScroll: $('#member-scroll'),
  title: $('#conversation-title'),
  subtitle: $('#conversation-subtitle'),
  timeline: $('#timeline'),
  timelineWrap: $('#timeline-wrap'),
  inspector: $('#inspector-content'),
  panel: $('#inspector-panel'),
  close: $('#close-details'),
  context: $('#context-button'),
  filters: $('#filter-control'),
  lastSync: $('#last-sync'),
  readOnly: $('#readonly-label'),
  search: $('#search-input'),
  refresh: $('#refresh-button'),
  inspectorTitle: $('#inspector-title'),
  workerControls: $('#worker-controls'),
  workerConfirm: $('#worker-remove-confirm'),
  workerResult: $('#worker-result'),
};

const providerNames = { codex: 'Codex', pi: 'Pi' };
const roleNames = { leader: 'Leader', worker: 'Worker' };
const kindNames = { request: '协作请求', reply: '关联回复', notice: '通知' };
const outcomeNames = { completed: '已完成', blocked: '有阻塞', failed: '失败' };
const statusNames = { pending:'待领取', inflight:'已领取 · 待确认', acked:'已确认', dead:'投递失败', held:'暂缓', superseded:'已停止投递' };
const eventNames = {
  connected: 'session 已连接', disconnected: 'session 已断开', queued: '消息已入队', claimed: '消息已领取',
  acked: '消息已确认', retry: '消息进入重试', dead: '投递进入失败队列', broadcasted: '项目公告已发布',
  model_changed: '模型已更新', session_registered: 'session 已登记', role_changed: '角色已调整',
  session_archived: 'Worker 已归档', session_restored: 'Worker 已恢复', session_unregistered: '成员已删除',
  worker_endpoint_released: '旧 Worker 端点已释放', worker_disconnect_requested: 'Leader 已请求断开 Worker',
  worker_disconnected_gracefully: 'Worker 已正常断开',
  read: 'session 已读',
};

function el(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function fmtTime(value, withDate = false) {
  if (!value) return '未记录';
  const date = new Date(Number(value));
  if (Number.isNaN(date.getTime())) return '时间未知';
  return new Intl.DateTimeFormat('zh-CN', withDate
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
    : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

function fmtRelative(value) {
  if (!value) return '无心跳记录';
  const seconds = Math.max(0, Math.floor((Date.now() - Number(value)) / 1000));
  if (seconds < 10) return '刚刚心跳';
  if (seconds < 60) return `${seconds} 秒前心跳`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前心跳`;
  return fmtTime(value, true);
}

function setConnection(mode, text) {
  nodes.connection.dataset.state = mode;
  nodes.connection.lastElementChild.textContent = text;
}

function setProjects(projects) {
  const changed = JSON.stringify(state.projects) !== JSON.stringify(projects);
  state.projects = projects;
  const current = projects.find(project => project.id === state.projectId);
  if (!current) {
    state.projectId = projects[0]?.id ?? null;
    resetOverview();
    state.snapshot = null;
    state.showArchived = false;
  }
  if (!changed) return !current;
  nodes.projectSelect.replaceChildren();
  for (const project of projects) {
    const option = el('option', '', project.name);
    option.value = project.id;
    nodes.projectSelect.append(option);
  }
  nodes.projectSelect.value = state.projectId ?? '';
  return !current;
}

function member(memberId) {
  return state.snapshot?.members.find(item => item.id === memberId) ?? null;
}

function memberLabel(memberId, provider = null) {
  const item = member(memberId);
  return item?.sessionName ?? providerNames[provider] ?? provider ?? memberId ?? '未知 session';
}

function countFor(memberId, status) {
  return state.snapshot?.queue.find(item => item.recipient_member_id === memberId && item.status === status)?.count ?? 0;
}

const icons = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  tasks: 'M3 4h18v16H3zM9 4v16M15 4v16M5.5 8h1M11.5 12h1M17.5 8h1',
  room: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
  leader: 'M3 6l5 4 4-6 4 6 5-4-2 10H5zM6 20h12',
  next: 'M9 6l6 6-6 6',
  check: 'M5 12l5 5L20 7',
  alert: 'M12 8v5m0 3v.1M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Z',
  review: 'M8 5H5v16h14V5h-3M9 3h6v4H9zM8 13l3 3 5-5',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v6l3 2',
};

function svgElement(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function icon(name) {
  const svg = svgElement('svg', { viewBox:'0 0 24 24', 'aria-hidden':true });
  svg.append(svgElement('path', { d:icons[name] }));
  return svg;
}

function action(style, text, click) {
  const button = el('button', style, text);
  button.type = 'button';
  button.addEventListener('click', click);
  return button;
}

const views = { overview:'项目概览', tasks:'任务看板', room:'项目群聊' };

function navButton(mode, title, item) {
  const button = el('button', 'nav-item');
  button.type = 'button';
  button.dataset.mode = mode;
  const selected = mode === state.mode && (!item || item.id === state.agent);
  button.setAttribute('aria-current', selected ? 'page' : 'false');
  if (item) {
    button.dataset.memberId = item.id;
    const dot = el('span', 'nav-presence' + (item.online ? ' online' : ''));
    dot.setAttribute('aria-label', presenceLabel(item));
    button.title = title + ' · ' + presenceLabel(item);
    button.append(dot);
  } else button.append(icon(mode));
  button.append(el('span', 'nav-copy', title));
  if (item?.role === 'leader') button.append(icon('leader'));
  return button;
}

function renderSidebar() {
  nodes.conversationList.replaceChildren(...Object.entries(views).map(([mode,title]) => navButton(mode,title)));
  const members = state.snapshot?.members ?? [];
  const archived = members.filter(item => item.archivedAt != null).length;
  if (!archived) state.showArchived = false;
  nodes.archiveFilter.hidden = !archived;
  nodes.archiveFilter.textContent = state.showArchived ? '返回成员' : '已归档 ' + archived;
  nodes.archiveFilter.setAttribute('aria-pressed', String(state.showArchived));
  const label = state.showArchived ? '已归档成员' : '项目成员';
  $('.member-section-label').textContent = label;
  nodes.memberList.setAttribute('aria-label', label);
  const visible = members.filter(item => (item.archivedAt != null) === state.showArchived)
    .sort((a,b) => Number(b.role === 'leader') - Number(a.role === 'leader') || Number(b.online) - Number(a.online));
  nodes.memberList.replaceChildren(...visible.map(item => navButton('agent',item.sessionName,item)));
  requestAnimationFrame(updateMemberScroll);
}

function updateMemberScroll() {
  const hasMore = nodes.memberList.scrollWidth > nodes.memberList.clientWidth + 1;
  const atEnd = nodes.memberList.scrollLeft + nodes.memberList.clientWidth >= nodes.memberList.scrollWidth - 2;
  const visible = window.matchMedia('(max-width: 700px)').matches && hasMore;
  nodes.memberScroll.hidden = !visible;
  nodes.memberScroll.dataset.direction = atEnd ? 'start' : 'end';
  nodes.memberScroll.setAttribute('aria-label', atEnd ? '返回成员列表起点' : '查看更多成员');
  nodes.memberScroll.title = atEnd ? '返回成员列表起点' : '查看更多成员';
}

function statusClass(status) {
  return `status-${statusNames[status] ? status : 'pending'}`;
}

function matchesFilter(message, deliveries = null) {
  const needsAttention = deliveries
    ? deliveries.some(item => item.status !== 'acked')
    : ['pending', 'inflight', 'dead'].includes(message.status);
  if (state.filter === 'attention' && !needsAttention) return false;
  const query = state.query.trim().toLocaleLowerCase();
  if (!query) return true;
  const searchable = [message.subject, message.body, message.sender, message.recipient,
    message.senderSessionId, message.recipientSessionId, message.taskId]
    .filter(Boolean).join('\n').toLocaleLowerCase();
  return searchable.includes(query);
}

function addDayMarker(container, value, previous) {
  const date = new Date(Number(value));
  const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  if (key === previous) return key;
  const marker = el('div', 'timeline-day', new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(date));
  container.append(marker);
  return key;
}

function chooseMessage(id) {
  state.selectedId = state.selectedId === id ? null : id;
  state.showIdentity = false;
  render();
  if (state.selectedId) nodes.close.focus();
}

// Messages are untrusted text. Only construct the presentation elements below.
function inlineText(node, text, emphasis = true) {
  const tokens = emphasis ? /\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*/g : /\x60([^\x60\n]+)\x60/g;
  let from = 0;
  for (const match of text.matchAll(tokens)) {
    node.append(text.slice(from,match.index));
    if (match[1]) node.append(el('code','',match[1]));
    else node.append(inlineText(el('strong'),match[2],false));
    from = match.index + match[0].length;
  }
  node.append(text.slice(from));
  return node;
}

function formatReport(text) {
  const body = el('div','message-body');
  const lines = text.split(/\r?\n/);
  let list;
  for (let i=0; i<lines.length; i++) {
    const line = lines[i].trim();
    const bullet = line.match(/^([-+*]|\d+[.)])\s+(.+)/);
    if (bullet) {
      const tag = /^\d/.test(bullet[1]) ? 'ol' : 'ul';
      if (list?.localName !== tag) {
        list = el(tag);
        if (tag === 'ol') list.start = parseInt(bullet[1],10);
        body.append(list);
      }
      list.append(inlineText(el('li'),bullet[2]));
      continue;
    }
    list = null;
    if (!line) continue;
    const heading = line.match(/^(#{1,6})\s+(.+)/);
    if (heading) body.append(inlineText(el(heading[1].length <= 2 ? 'h3' : 'h4'),heading[2]));
    else if (/^\x60{3}/.test(line)) {
      const start = i+1;
      while (++i < lines.length && !/^\s*\x60{3}\s*$/.test(lines[i])) {}
      body.append(el('pre','',lines.slice(start,i).join('\n')));
    } else if (/^(-{3,}|\*{3,})$/.test(line)) body.append(el('hr'));
    else if (line.startsWith('> ')) body.append(inlineText(el('blockquote'),line.slice(2)));
    else if (line.includes('|') && /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/.test(lines[i+1]?.trim() ?? '')) {
      const table = el('table');
      const addRow = (row,tag) => {
        const tr = el('tr');
        for (const value of row.replace(/^\||\|$/g,'').split('|'))
          tr.append(inlineText(el(tag),value.trim()));
        table.append(tr);
      };
      addRow(line,'th');
      i++;
      while (lines[i+1]?.includes('|')) addRow(lines[++i].trim(),'td');
      const scroller = el('div','table-wrap');
      scroller.append(table);
      body.append(scroller);
    } else body.append(inlineText(el('p'),line));
  }
  return body;
}

function reader(message, detail = false) {
  const text = message.body ?? '';
  const box = el('div','reader');
  const long = !detail && (text.length > 360 || text.split('\n',8).length >= 8);
  const key = (detail ? 'detail:' : 'thread:') + message.id;
  const expandedKey = 'full:' + key;
  const rawKey = 'raw:' + key;
  const tools = el('div','reading-tools');
  const content = el('div','reading-content');
  const button = (name,flag) => action(name,null,()=>{
    if (state.expanded.has(flag)) state.expanded.delete(flag);
    else state.expanded.add(flag);
    if (flag === rawKey && state.expanded.has(rawKey)) state.expanded.add(expandedKey);
    if (flag === expandedKey && !state.expanded.has(expandedKey)) state.expanded.delete(rawKey);
    draw();
    if (long && state.expanded.has(expandedKey))
      box.closest('.message-row').scrollIntoView({block:'start'});
  });
  const expand = button('expand-message',expandedKey);
  const raw = button('toggle-raw',rawKey);
  const copy = action('copy-message','复制原文',async()=>{
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = '已复制';
    } catch { copy.textContent = '复制失败'; }
    setTimeout(()=>{copy.textContent='复制原文';},2000);
  });
  function draw() {
    const collapsed = long && !state.expanded.has(expandedKey);
    const plain = state.expanded.has(rawKey);
    expand.textContent = collapsed ? '展开全文' : '收起全文';
    expand.setAttribute('aria-expanded',String(!collapsed));
    raw.textContent = plain ? '返回排版' : '原文';
    raw.setAttribute('aria-pressed',String(plain));
    box.classList.toggle('collapsed',collapsed);
    if (collapsed) {
      const opening = text.trim().split(/\n\s*\n|\n(?=#+\s)/,1)[0].slice(0,240);
      content.replaceChildren(inlineText(el('p','preview'),opening.replace(/^#+\s+/,'')+'…'));
    } else content.replaceChildren(plain ? el('pre','raw-message',text) : formatReport(text));
  }
  if (long) tools.append(expand,el('span','length',text.length.toLocaleString('zh-CN')+' 字符'));
  if (long || detail) tools.append(raw,copy);
  draw();
  box.append(content);
  if (tools.childElementCount) box.prepend(tools);
  return box;
}

function messageCard(message, announcement = false) {
  const sender = memberLabel(message.senderMemberId,message.sender);
  const recipient = memberLabel(message.recipientMemberId,message.recipient);
  const card = el('article','message-row');
  if (announcement) card.classList.add('broadcast-row');
  else if (message.senderMemberId === state.agent && state.mode === 'agent') card.classList.add('outgoing');
  card.dataset.message = message.id;
  card.setAttribute('aria-label',sender+' · '+message.subject);
  card.addEventListener('click',event=>{
    if (event.target.closest('button,.reader') || !window.getSelection().isCollapsed) return;
    chooseMessage(message.id);
  });
  const bubble = el('div','message-bubble');
  const top = el('div','message-topline');
  const route = el('div','message-route');
  route.append(el('strong','',sender));
  if (!announcement) route.append(el('span','arrow','→'),el('span','',recipient));
  route.append(el('span','message-kind',announcement ? '项目公告' : kindNames[message.kind] ?? message.kind));
  const time = el('time','',fmtTime(message.createdAt,true));
  time.dateTime = new Date(Number(message.createdAt)).toISOString();
  top.append(route,time);
  bubble.append(top,inlineText(el('h2','message-subject'),message.subject),reader(message));
  const bottom = el('div','message-bottomline');
  if (announcement) {
    const deliveries = message.deliveries;
    const read = deliveries.filter(item=>item.readAt).length;
    const acked = deliveries.filter(item=>item.status === 'acked').length;
    bottom.append(el('strong','',read+'/'+deliveries.length+' 已读'),el('span','',acked+'/'+deliveries.length+' 已确认'));
  } else {
    bottom.append(el('span','status-label '+statusClass(message.status),statusNames[message.status] ?? message.status));
    if (message.outcome) bottom.append(el('span','message-outcome',outcomeNames[message.outcome] ?? message.outcome));
  }
  const more = action('receipt-button',announcement ? '逐人回执' : '投递详情',()=>chooseMessage(message.id));
  more.append(icon('next'));
  bottom.append(more);
  bubble.append(bottom);
  card.append(bubble);
  return card;
}

function receiptLabel(delivery) {
  const label = memberLabel(delivery.recipientMemberId, delivery.recipient);
  const read = delivery.readAt ? `已读 ${fmtTime(delivery.readAt)}` : '未读';
  const status = delivery.status === 'acked' ? '已确认' : statusNames[delivery.status] ?? delivery.status;
  const text = `${read} · ${status}`;
  return { label, state: delivery.status, text };
}

function presenceLabel(item) {
  if (item.archivedAt != null) return '已归档';
  if (item.hostError) return '托管异常';
  if (item.piBusy!=null) return item.piBusy?'执行中':'空闲';
  if (item.managed) {
    if (!state.snapshot.controllerOnline) return '托管服务未运行';
    if (item.run) return item.run.turnId ? '执行中' : '正在确认启动';
    return '可自动领取';
  }
  if (item.desktop) {
    if (!item.desktop.active) return '已绑定 · 自动投递已暂停';
    if (item.desktop.review) return '唤醒待核实';
    if (item.desktop.execution?.phase === 'missing') return '等待补交回执';
    if (item.desktop.activity?.status === 'busy') return item.desktop.message ? '执行中 · 有排队消息' : '执行中';
    if (item.desktop.message) return wakeLabel(item.desktop);
    const observed = {idle:'空闲',interrupted:'已中断',loaded:'会话已加载',ended:'会话已退出'}[item.desktop.activity?.status];
    if (observed) return observed;
    return item.online ? '已绑定 · 近期有活动' : '已绑定 · 宿主状态未知';
  }
  return item.online ? '已连接' : item.provider === 'codex' ? '未确认自动投递' : '未连接';
}

function wakeLabel(wake) {
  if (wake.unknown) return '宿主状态未知 · 等待重新检测';
  if (wake.opened === 'uncertain') return '打开会话结果不明';
  if (wake.opened === 'dispatched') return '已请求打开 · 待领取';
  return ({ uncertain: '通知提交结果不明', accepted: '通知已入队 · 待领取',
    initiated: '正在核实投递', retry_requested: '等待重新通知',
    not_started: wake.review ? '启动失败 · 重试已达上限' : '启动失败 · 等待重试' })[wake.queued] ?? '等待自动投递';
}

function wakeReview(item, projectId) {
  const wake = item.desktop;
  const row = el('div', 'wake-review');
  const note = el('p', '', `${item.sessionName} · ${wake.message.slice(0,8)} · ${wakeLabel(wake)}`);
  if (wake.unknown) {
    row.append(note);
    return row;
  }
  const retry = el('button', 'refresh-button', '重新通知');
  retry.type = 'button';
  retry.addEventListener('click', async () => {
    if (projectId !== state.projectId || !window.confirm(
      `请先核实 ${item.sessionName} 尚未处理消息 ${wake.message}。重新通知可能在 Codex 中重复显示提醒，是否继续？`)) return;
    retry.disabled = true;
    try {
      await jsonRequest(`/api/projects/${projectId}/desktop/retry/${wake.message}?attempt=${wake.attempt}&updated=${wake.updated}`,
        { method: 'POST' });
      await refresh({ quiet:true });
    } catch (error) {
      note.textContent = error.message;
      retry.disabled = false;
    }
  });
  row.append(note,retry);
  return row;
}

function openTask(taskId) {
  state.mode = 'tasks';
  state.taskId = taskId;
  state.historyOpen=false;
  void refresh({quiet:true});
  state.filter = 'all';
  state.query = '';
  state.selectedId = null;
  state.showIdentity = false;
  nodes.timelineWrap.scrollTop = 0;
  render();
  nodes.title.focus();
}

function taskRow(message, detail) {
  const row = el('button', 'task-row');
  row.type = 'button';
  if (/失败|阻塞|离线|核实|关注/.test(detail)) row.dataset.state = 'attention';
  else if (/执行中|已领取/.test(detail)) row.dataset.state = 'running';
  const copy = el('span', 'task-copy');
  const receiver = message.kind === 'reply' ? message.senderMemberId : message.recipientMemberId;
  const sender = message.kind === 'reply' ? message.recipientMemberId : message.senderMemberId;
  copy.append(el('strong', '', message.subject),
    el('small', '', `${memberLabel(sender)} → ${memberLabel(receiver)} · ${fmtTime(message.createdAt, true)}`));
  row.append(copy, el('span', 'task-state', detail), el('span', 'task-arrow', '→'));
  row.addEventListener('click', () => openTask(message.taskId));
  return row;
}

const stageNames = {
  waiting:'等待依赖', queued:'排队中', running:'执行中', stopping:'等待停止', uncertain:'待核实',
  paused:'已暂停', blocked:'有阻塞', failed:'失败', review:'待验收', accepted:'已验收', cancelled:'已取消',
};
const needsReview = task => !finished(task) && (task.overdue || task.blocker || ['uncertain','review','failed','blocked','stopping'].includes(task.state));
const finished = task => ['accepted','cancelled'].includes(task.state);

function taskLabel(task) {
  const stage=stageNames[task.state] ?? task.state;
  if (task.overdue) return stage+' · 逾期';
  if (task.state==='running') return task.blocker ? '有阻塞' : stage+' '+task.progress+'%';
  return stage;
}

function workRow(task) {
  const row=taskRow({taskId:task.id,subject:task.title,senderMemberId:task.leader,
    recipientMemberId:task.worker,createdAt:task.updated},taskLabel(task));
  row.dataset.state=needsReview(task)?'attention':task.state;
  const copy=row.querySelector('.task-copy');
  const subtitle=[memberLabel(task.worker),task.priority===2?'纠偏':task.priority?'优先':null,
    task.control?.reason ?? task.blocker ?? task.direction ?? (task.state==='waiting'?'等待前置任务验收':fmtTime(task.updated,true))];
  copy.querySelector('small').textContent=subtitle.filter(Boolean).join(' · ');
  if (task.state==='running') {
    const meter=el('progress');
    meter.max=100;
    meter.value=task.progress;
    meter.setAttribute('aria-label','完成进度');
    copy.append(meter);
  }
  return row;
}

function heading(title, meta) {
  const head = el('div','section-head');
  head.append(el('h2','',title));
  if (meta) head.append(el('span','section-meta',meta));
  return head;
}

function disclosure(key, summary, content) {
  const block = el('details','disclosure');
  block.open = state.expanded.has(key);
  const label = el('summary');
  label.append(icon('next'),summary);
  block.append(label,content);
  block.addEventListener('toggle', () => {
    if (!block.isConnected) return;
    if (block.open) state.expanded.add(key);
    else state.expanded.delete(key);
  });
  return block;
}

function memberWork(person, data, jobs) {
  const pending = countFor(person.id,'pending');
  const claimed = countFor(person.id,'inflight');
  const job = jobs.find(t => t.delivery === 'inflight') ?? jobs.find(t => needsReview(t)) ?? jobs[0];
  const messages = data.messages.filter(m => !m.broadcastId && m.recipientMemberId === person.id);
  const current = messages.find(m => m.status === 'inflight') ?? messages.find(m => m.status === 'pending');
  const latest = data.messages.find(m => !m.broadcastId && m.kind === 'reply' && m.senderMemberId === person.id);
  const busy = Boolean(person.piBusy || person.desktop?.activity?.status === 'busy' || person.run?.turnId);
  const status = presenceLabel(person);
  const warning = person.hostError || person.desktop?.review || person.desktop?.unknown ||
    ['missing','interrupted','detached','unknown','expired'].includes(person.desktop?.execution?.phase);
  const dormant = !person.online && !busy && !person.managed && !person.desktop && !pending && !claimed && !job && !warning;
  const row = el('div','person-line');
  const identity = action('person-name',null,()=>navigate('agent',person.id));
  const avatar = el('span','avatar ' + person.provider);
  if (person.role === 'leader') avatar.append(icon('leader'));
  else avatar.textContent = [...person.sessionName.trim()][0]?.toUpperCase() ?? '·';
  const who = el('span','task-copy');
  const model = [person.role === 'leader' ? 'Leader' : null, providerNames[person.provider] ?? person.provider,person.model].filter(Boolean).join(' · ');
  who.append(el('strong','',person.sessionName), el('small','',model));
  identity.title = person.sessionName + ' · ' + model;
  identity.append(avatar,who);
  const presence = el('span','person-status',status);
  presence.title = status;
  presence.dataset.tone = warning ? 'risk' : busy ? 'working' : person.online || status === '空闲' ? 'good' : 'quiet';
  const subject = job?.title ?? current?.subject ?? latest?.subject;
  const note = job ? [taskLabel(job),job.blocker || job.direction].filter(Boolean).join(' · ')
    : current ? statusNames[current.status] : latest ? '上次回复 · ' + (outcomeNames[latest.outcome] ?? '未标注结果') + ' · ' + fmtTime(latest.createdAt,true) : '';
  const taskId = job?.id ?? current?.taskId ?? (!current && latest?.taskId);
  const work = action('person-work task-copy',null,()=>taskId ? openTask(taskId) : navigate('agent',person.id));
  work.append(el('span','',subject ?? '暂无任务记录'));
  if (note) work.append(el('small','',note));
  work.title = [subject,note].filter(Boolean).join(' · ');
  const queue = action('person-queue',pending || '—',()=>navigate('agent',person.id));
  queue.setAttribute('aria-label',person.sessionName + ' 待领取 ' + pending + ' 条，查看会话');
  if (pending) queue.classList.add('pending');
  row.append(identity,presence,work,queue);
  return {row,dormant,busy,active:Boolean(job || current)};
}

function teamView(data,members) {
  const team = el('section','team panel');
  const jobs = Map.groupBy(data.tasks.filter(t=>!finished(t)), t=>t.worker);
  const people = members.map(person=>({
    ...memberWork(person,data,jobs.get(person.id) ?? []), leader:person.role === 'leader',
  })).sort((a,b)=> b.leader-a.leader || Number(b.busy)-Number(a.busy) || b.active-a.active);
  const head = heading('团队状态',members.length + ' 名成员');
  const columns = el('div','team-columns');
  for (const name of ['成员 / 模型','会话状态','当前任务 / 最近回复','待领取']) columns.append(el('span','',name));
  team.append(head,columns);
  const offline = el('div');
  for (const person of people) (person.dormant && !person.leader ? offline : team).append(person.row);
  if (offline.childElementCount) {
    team.append(disclosure('offline','离线且无待办的成员 · ' + offline.childElementCount,offline));
  }
  return team;
}

function renderBoard(data) {
  const tools=el('div','board-tools');
  const switcher=el('div','segmented-control');
  for (const [view,label] of [['board','看板'],['tree','任务树']]) {
    const button=el('button','',label);
    button.setAttribute('aria-pressed',String(state.layout===view));
    button.addEventListener('click',()=>{state.layout=view;renderTimeline();});
    switcher.append(button);
  }
  const query=state.query.trim().toLocaleLowerCase();
  const tasks=data.tasks.filter(task=>(state.filter==='all'||needsReview(task)) &&
    [task.title,task.id,memberLabel(task.worker),task.direction,task.blocker,task.control?.reason]
      .join(' ').toLocaleLowerCase().includes(query));
  tools.append(switcher,el('span','',tasks.length+' 项任务'));
  nodes.timeline.append(tools);
  if (!tasks.length) {
    nodes.timeline.append(emptyState('没有匹配的任务','请调整关键词或筛选条件。'));
    return;
  }
  if (state.layout==='tree') {
    const included=new Set(tasks.map(t=>t.id));
    const groups=Map.groupBy(tasks,t=>included.has(t.parent)?t.parent:null);
    const branch=parent=>{
      const list=el('ul','task-tree');
      for (const task of groups.get(parent) ?? []) {
        const item=el('li');
        item.append(workRow(task));
        if (groups.has(task.id)) item.append(branch(task.id));
        list.append(item);
      }
      return list;
    };
    nodes.timeline.append(branch(null));
    return;
  }
  const board=el('div','work-board');
  const lanes=[['待处理',['queued','waiting','paused']],['进行中',['running','stopping']],
    ['待决策',['review','blocked','failed','uncertain']],['已结束',['accepted','cancelled']]];
  for (const [label,states] of lanes) {
    const group=tasks.filter(t=>states.includes(t.state));
    const lane=el('section','overview-section lane');
    lane.append(el('h2','',label),el('span','section-count',group.length));
    for (const task of group) lane.append(workRow(task));
    if (!group.length) lane.append(el('p','quiet-state','暂无任务'));
    board.append(lane);
  }
  nodes.timeline.append(board);
}

function taskDetails(data,task) {
  const box=el('section','task-info');
  box.append(el('strong','',taskLabel(task)+' · '+memberLabel(task.worker)));
  if (task.deadline) box.append(el('span','','截止 '+fmtTime(task.deadline,true)));
  for (const [title,text] of [['方向',task.direction],['阻塞',task.blocker],['控制请求',task.control?.reason]]) {
    if (text) box.append(el('p','',title+' · '+text));
  }
  for (const other of data.tasks) {
    const relation=task.parent===other.id?'父任务':other.parent===task.id?'子任务':task.dependencies.includes(other.id)?'依赖':null;
    if (!relation) continue;
    const button=el('button','relation',relation+' · '+other.title+' · '+taskLabel(other));
    button.addEventListener('click',()=>openTask(other.id));
    box.append(button);
  }
  if (data.task?.id===task.id) {
    const log=el('details');
    log.open=state.historyOpen;
    log.addEventListener('toggle',()=>{if(log.isConnected)state.historyOpen=log.open;});
    log.append(el('summary','','变更记录 · '+data.task.history.length));
    const verbs={created:'创建',claimed:'领取',control_requested:'请求停止',unconfirmed:'停止未确认',progress:'进度',
      accept:'验收',reject:'驳回',reply:'回复',correct:'纠偏',pause:'暂停',cancel:'取消',retry:'重试',
      resume:'恢复',reassign:'改派',ready:'依赖就绪',timeout:'超时',dead:'投递失败'};
    for (const change of data.task.history) {
      const info=change.detail;
      log.append(el('p','',[fmtTime(change.at,true),change.actor?memberLabel(change.actor):'通道',
        verbs[change.action]??change.action,info.reason??info.direction??outcomeNames[info.outcome]].filter(Boolean).join(' · ')));
    }
    box.append(log);
  }
  nodes.timeline.append(box);
}

function stageGroup(task) {
  if (task.state === 'accepted') return 'good';
  if (task.state === 'review') return 'review';
  if (needsReview(task)) return 'risk';
  return task.state === 'running' ? 'working' : 'quiet';
}

function ring(groups, total, value, caption) {
  const plot = el('div','ring');
  const svg = svgElement('svg', { viewBox:'0 0 120 120','aria-hidden':true });
  const arcs = groups.filter(group => group.items.length);
  let offset = 0;
  const point = angle => [60 + 52*Math.cos(angle),60 + 52*Math.sin(angle)].join(' ');
  for (const group of arcs) {
    if (arcs.length === 1) {
      svg.append(svgElement('circle',{cx:60,cy:60,r:52,class:group.tone}));
      break;
    }
    const span = 2*Math.PI*group.items.length/total;
    const end = offset + span - Math.min(0.05,span/4);
    const d = 'M' + point(offset) + ' A52 52 0 ' + Number(end-offset>Math.PI) + ' 1 ' + point(end);
    svg.append(svgElement('path',{d,class:group.tone}));
    offset += span;
  }
  const label = el('div');
  label.append(el('strong','',value),el('span','',caption));
  plot.append(svg,label);
  return plot;
}

function recentReplies(data) {
  return data.messages.filter(m=>m.kind === 'reply' && m.outcome).slice(0,30);
}

function progressView(data) {
  const box = el('section','progress-panel panel');
  const tracked = data.tasks.length > 0;
  const items = tracked ? data.tasks.filter(t=>t.state !== 'cancelled')
    : recentReplies(data);
  const head = heading(tracked ? '项目进度' : '近期协作');
  const link = action('text-link',tracked ? '任务看板' : '查看记录',()=>openTask(null));
  link.append(icon('next'));
  head.append(link);
  box.append(head);
  if (!items.length) {
    box.append(el('p','empty-summary',tracked ? '所有任务均已取消' : '暂无任务或工作回复'));
    return box;
  }
  const groups = tracked
    ? [['good','已验收'],['working','进行中'],['review','待验收'],['risk','需处理'],['quiet','待启动 / 暂停']]
    : [['good','已完成'],['review','有阻塞'],['risk','失败']];
  const classify = tracked ? stageGroup : m=>({completed:'good',blocked:'review',failed:'risk'})[m.outcome];
  const series = groups.map(([tone,label])=>({tone,label,items:items.filter(item=>classify(item) === tone)}));
  const accepted = series[0].items.length;
  const chart = el('div','chart');
  const legend = el('div','legend');
  for (const group of series) {
    const selected = state.breakdown === group.tone;
    const button = action('legend-row',null,()=>{
      state.breakdown = selected ? null : group.tone;
      renderTimeline();
      nodes.timeline.querySelector('.legend-row[data-tone="'+group.tone+'"]').focus({preventScroll:true});
    });
    button.dataset.tone = group.tone;
    button.setAttribute('aria-expanded',String(selected));
    button.disabled = !group.items.length;
    button.append(el('span','swatch '+group.tone),el('span','',group.label),el('strong','',group.items.length),icon('next'));
    legend.append(button);
  }
  chart.append(ring(series,items.length,tracked ? Math.floor(100*accepted/items.length)+'%' : accepted,
    tracked ? '验收率' : '已完成回复'),legend);
  box.append(chart,el('p','chart-note',tracked
    ? '已验收 ' + accepted + ' / ' + items.length + ' 项任务，含子任务，不含已取消'
    : '尚无任务记录，仅显示最近 ' + items.length + ' 条回复的结果'));
  const selected = series.find(group=>group.tone === state.breakdown);
  if (selected?.items.length) {
    const detail = el('div','breakdown');
    for (const item of selected.items) detail.append(tracked ? workRow(item)
      : issue(item.subject,memberLabel(item.senderMemberId)+' · '+fmtTime(item.createdAt,true),()=>chooseMessage(item.id),'room'));
    box.append(detail);
  }
  return box;
}

function issue(title, detail, click, type = 'alert') {
  const row = action('issue '+type,null,click);
  const copy = el('span','task-copy');
  copy.append(el('strong','',title),el('small','',detail));
  row.title = title + ' · ' + detail;
  row.append(icon(type),copy,icon('next'));
  return row;
}

function attentionView(data, members) {
  const box = el('section','focus-panel panel');
  const issues = [];
  const tracked = new Set(data.tasks.map(t=>t.id));
  const tasks = data.tasks.filter(needsReview).sort((a,b)=>Number(b.overdue)-Number(a.overdue)
    || (a.state === 'review')-(b.state === 'review') || b.updated-a.updated);
  for (const task of tasks) {
    const label = [taskLabel(task),memberLabel(task.worker),task.blocker || task.control?.reason].filter(Boolean).join(' · ');
    issues.push(issue(task.title,label,()=>openTask(task.id),task.state === 'review' && !task.overdue ? 'review' : 'alert'));
  }
  if (!members.some(m=>m.role === 'leader')) issues.push(el('p','warning','项目尚未接入 Leader'));
  for (const person of members) {
    const wake = person.desktop;
    if ((wake?.review || wake?.unknown) && wake.message) {
      issues.push(wakeReview(person,data.project.id));
      continue;
    }
    const pending = countFor(person.id,'pending');
    const claimed = countFor(person.id,'inflight');
    const offline = !person.online && !person.managed && !wake;
    const phase = wake?.execution?.phase;
    let reason = {missing:'等待补交回执',interrupted:'执行已中断',detached:'轮次已变化',unknown:'活动需核实',expired:'租约已过期'}[phase];
    if (person.hostError || (person.managed && !data.controllerOnline && (pending || claimed))) reason = presenceLabel(person);
    else if (pending && (offline || wake?.active === false)) reason = (offline ? '会话离线' : '自动投递已暂停') + ' · ' + pending + ' 条待领取';
    else if (claimed && offline) reason = '会话离线 · ' + claimed + ' 条未确认';
    if (reason) issues.push(issue(person.sessionName,reason,()=>navigate('agent',person.id)));
  }
  for (const correction of data.interrupts ?? []) {
    if (correction.lastError && !correction.stoppedAt) {
      const request = data.messages.find(m=>m.id === correction.correctionId);
      if (request && !tracked.has(request.taskId))
        issues.push(issue(request.subject,'中断待确认',()=>openTask(request.taskId)));
    }
  }
  const head = heading('需要关注');
  if (issues.length) head.append(el('span','issue-count',issues.length));
  box.append(head,...issues.slice(0,3));
  if (issues.length > 3) {
    const rest = el('div');
    rest.append(...issues.slice(3));
    box.append(disclosure('issues','其余 ' + (issues.length-3) + ' 项',rest));
  }
  // Older requests have no accepted/closed state. Keep reports separate from live incidents.
  const superseded = new Set((data.interrupts ?? []).map(entry=>entry.targetId));
  const reports = recentReplies(data).filter(m=>!tracked.has(m.taskId) && !superseded.has(m.replyTo)
    && ['blocked','failed'].includes(m.outcome));
  if (reports.length) {
    const senders = Map.groupBy(reports,m=>m.senderMemberId);
    const list = el('div','report-list');
    for (const [id, replies] of senders) {
      list.append(el('h3','',memberLabel(id) + ' · ' + replies.length));
      for (const reply of replies) {
        list.append(issue(reply.subject,outcomeNames[reply.outcome] + ' · ' + fmtTime(reply.createdAt,true),
          ()=>chooseMessage(reply.id),'room'));
      }
    }
    const label = el('span','task-copy');
    label.append(el('strong','','近期阻塞或失败 · ' + reports.length + ' 条回复'),
      el('small','',senders.size + ' 名成员 · 处理结果待核实'));
    const group = disclosure('reports',label,list);
    box.append(group);
    if (issues.length === 0) {
      const latest = reports[0];
      const preview = issue(latest.subject,'最近一条 · ' + memberLabel(latest.senderMemberId) + ' · ' +
        fmtTime(latest.createdAt,true),()=>chooseMessage(latest.id),'room');
      preview.classList.add('report-preview');
      box.append(preview);
    }
  }
  if (!issues.length && !reports.length) {
    const clear = el('div','clear');
    clear.append(icon('check'),el('strong','','暂无待处理事项'));
    box.append(clear);
  }
  const failures = data.queue.filter(q=>q.status === 'dead' && q.count);
  if (failures.length) {
    const list = el('div');
    for (const record of failures) {
      const id = record.recipient_member_id;
      const messages = data.messages.filter(m=>m.recipientMemberId === id && m.status === 'dead');
      list.append(issue(memberLabel(id),record.count + ' 条投递失败 · 查看会话',()=>navigate('agent',id),'history'));
      for (const msg of messages)
        list.append(issue(msg.subject,fmtTime(msg.createdAt,true),()=>chooseMessage(msg.id),'room'));
    }
    const count = failures.reduce((sum,q)=>sum+q.count,0);
    box.append(disclosure('failures','历史投递失败 · ' + count + ' 条',list));
  }
  return box;
}

function renderOverview(data) {
  const members = data.members.filter(item=>item.archivedAt == null);
  if (!members.length && !data.messages.length && !data.tasks.length) {
    nodes.timeline.append(emptyState('等待成员接入','在目标会话中选择本项目的通信目录，先接入一名 Leader，再接入 Worker。'));
    return;
  }
  const summary = el('div','summary');
  summary.append(progressView(data),attentionView(data,members));
  nodes.timeline.append(summary);
  if (members.length) nodes.timeline.append(teamView(data,members));
}

function renderInterruption(entry) {
  const node = el('section', 'interruption');
  node.append(el('h2', '', 'Leader 纠偏'));
  const steps = [
    ['已请求中断', entry.requestedAt],
    ['宿主接受请求', entry.acceptedAt, entry.lastError ? '请求失败或未确认' : '暂无回执'],
    [entry.hostStatus === 'completed' ? '原 turn 自然结束' : entry.hostStatus === 'failed' ? '原 turn 失败退出' : '原 turn 已停止', entry.stoppedAt, '等待宿主确认原 turn 停止'],
    ['纠偏已开始', entry.correctionStartedAt, '纠偏尚未开始'],
  ];
  const list = el('ol', 'interruption-steps');
  for (const [label, at, pending] of steps) list.append(el('li', '', at ? `${label} · ${fmtTime(at, true)}` : pending));
  node.append(list);
  return node;
}

function emptyState(title, description) {
  const box = el('div', 'empty-state');
  box.append(el('div', 'empty-rule'), el('h2', '', title), el('p', '', description));
  return box;
}

function renderTimeline({ toEnd = false } = {}) {
  const isChat = state.mode === 'agent' || state.mode === 'room';
  const keepAtEnd = isChat && (toEnd || nodes.timelineWrap.scrollHeight - nodes.timelineWrap.scrollTop - nodes.timelineWrap.clientHeight < 80);
  const priorTop = nodes.timelineWrap.scrollTop;
  const viewport = nodes.timelineWrap.getBoundingClientRect();
  const anchor = isChat && !keepAtEnd && [...nodes.timeline.querySelectorAll('[data-message]')]
    .find(row=>row.getBoundingClientRect().bottom > viewport.top);
  const offset = anchor ? anchor.getBoundingClientRect().top - viewport.top : 0;
  nodes.timeline.replaceChildren();
  const data = state.snapshot;
  if (!data) {
    nodes.timeline.append(state.projects.length ? emptyState('正在连接本地队列', '稍候会显示已持久化的消息和 session 状态。')
      : emptyState('尚未选择项目', '用 Agent Channel CLI 的 project-add 注册项目，刷新后即可选择。'));
    return;
  }
  if (!data.project.databaseAvailable) {
    const missingProject = data.project.available === false;
    nodes.timeline.append(emptyState(
      missingProject ? '项目目录暂不可用' : '尚未初始化通信数据库',
      missingProject ? '注册信息仍保留。恢复项目目录后可继续查看，不影响其他项目。' : '在此项目中通过 Agent Channel CLI 连接一次 session 后，观察台会读取该项目队列。',
    ));
    return;
  }
  if (state.mode === 'overview') {
    renderOverview(data);
    return;
  } else if (state.mode === 'room') {
    const posts = [...data.broadcasts].reverse().filter(post => matchesFilter(post, post.deliveries));
    if (!posts.length) {
      nodes.timeline.append(emptyState(state.query ? '没有匹配的公告' : '项目频道暂无公告', state.query ? '调整搜索关键词或筛选条件。' : '通过任一已连接 session 的项目公告入口发布后，会在这里显示逐成员回执。'));
      return;
    }
    let day = null;
    for (const post of posts) {
      day = addDayMarker(nodes.timeline, post.createdAt, day);
      nodes.timeline.append(messageCard(post,true));
    }
  } else if (state.mode === 'tasks') {
    const current=data.tasks.find(t=>t.id===state.taskId);
    if (current) taskDetails(data,current);
    else if (!state.taskId && data.tasks.length) renderBoard(data);
    const tracked=new Set(data.tasks.map(t=>t.id));
    const grouped = new Map();
    for (const message of data.messages) {
      if (!message.taskId || message.broadcastId || (!state.taskId && tracked.has(message.taskId))) continue;
      const group = grouped.get(message.taskId) ?? [];
      group.push(message);
      grouped.set(message.taskId, group);
    }
    if (state.taskId) {
      const messages = grouped.get(state.taskId) ?? [];
      for (const message of [...messages].reverse()) {
        if (!matchesFilter(message)) continue;
        const interruption = data.interrupts?.find(entry => entry.correctionId === message.id);
        if (interruption) nodes.timeline.append(renderInterruption(interruption));
        nodes.timeline.append(messageCard(message));
      }
    } else for (const messages of grouped.values()) {
      if (!messages.some(message => matchesFilter(message))) continue;
      const representative = messages.findLast(message => message.kind === 'request') ?? messages.at(-1);
      const latest = messages[0];
      nodes.timeline.append(taskRow(representative, outcomeNames[latest.outcome] ?? statusNames[latest.status]));
    }
    if (!nodes.timeline.childElementCount) nodes.timeline.append(emptyState('没有匹配的任务记录', '调整搜索条件，或从项目概览打开另一条任务。'));
  } else {
    const messages = [...data.messages].reverse().filter(message => !message.broadcastId &&
      (message.senderMemberId === state.agent || message.recipientMemberId === state.agent) && matchesFilter(message));
    if (!messages.length) {
      nodes.timeline.append(emptyState(state.query ? '没有匹配的消息' : '当前 session 暂无通道消息', state.query ? '调整搜索关键词或筛选条件。' : '这里只显示经 Agent Channel 收发的内容；宿主里与你的原生对话不会自动同步。'));
      return;
    }
    let day = null;
    for (const message of messages) {
      day = addDayMarker(nodes.timeline, message.createdAt, day);
      nodes.timeline.append(messageCard(message));
    }
  }
  const same = anchor && [...nodes.timeline.querySelectorAll('[data-message]')]
    .find(row=>row.dataset.message === anchor.dataset.message);
  if (same) nodes.timelineWrap.scrollTop += same.getBoundingClientRect().top - viewport.top - offset;
  else nodes.timelineWrap.scrollTop = keepAtEnd ? nodes.timelineWrap.scrollHeight : priorTop;
}

function section(title) {
  const node = el('section', 'inspector-section');
  node.append(el('h2', '', title));
  return node;
}

function detailGrid(entries) {
  const grid = el('dl', 'detail-grid');
  for (const [label, value, code] of entries) {
    grid.append(el('dt', '', label));
    const dd = el('dd');
    dd.append(code ? el('code', '', value ?? '未记录') : el('span', '', value ?? '未记录'));
    grid.append(dd);
  }
  return grid;
}

function eventDescription(event) {
  const actor = memberLabel(event.actor_member_id, event.actor);
  const detail = event.detail ?? {};
  if (event.type === 'queued') return `${actor} → ${memberLabel(detail.recipientMemberId, detail.recipient)} · ${kindNames[detail.kind] ?? detail.kind}`;
  if (event.type === 'claimed') return `${actor} · 尝试 ${detail.attempt ?? '?'}`;
  if (event.type === 'retry' || event.type === 'dead') return `${actor} · ${detail.reason ?? '检查投递详情'}`;
  if (event.type === 'broadcasted') return `${actor} · ${detail.recipients?.length ?? 0} 个接收 session`;
  if (event.type === 'model_changed') return `${actor} · ${detail.model ?? '模型未知'}`;
  if (event.type === 'worker_disconnect_requested' || event.type === 'worker_endpoint_released')
    return `${actor} → ${memberLabel(detail.memberId)} · ${detail.reason}`;
  if (event.type === 'worker_disconnected_gracefully') return `${memberLabel(detail.requestedBy)} → ${actor} · ${detail.reason}`;
  return actor;
}

function renderEvents(memberId = null) {
  const list = el('ul', 'event-list');
  const events = (state.snapshot?.events ?? []).filter(event => !memberId || event.actor_member_id === memberId ||
    (event.type.startsWith('worker_') && event.detail?.memberId === memberId)).slice(0, 7);
  if (!events.length) return el('p', 'empty-copy', '暂无事件记录');
  for (const event of events) {
    const item = el('li', 'event-item');
    item.append(el('span', 'event-marker'));
    const copy = el('span');
    copy.append(el('span', '', eventNames[event.type] ?? event.type), el('time', '', fmtTime(event.at, true)));
    copy.append(el('span', '', ` ${eventDescription(event)}`));
    item.append(copy);
    list.append(item);
  }
  return list;
}

function renderReceiptSummary(deliveries) {
  const list = el('div', 'receipt-summary');
  for (const delivery of deliveries) {
    const item = el('div', 'receipt-summary-row');
    const receipt = receiptLabel(delivery);
    const name = el('span', 'receipt-name');
    name.append(el('strong', '', receipt.label), el('small', '', providerNames[member(delivery.recipientMemberId)?.provider] ?? '成员'));
    item.append(name);
    item.append(el('small', '', receipt.text));
    list.append(item);
  }
  if (!deliveries.length) list.append(el('p', '', '没有待确认接收方'));
  return list;
}

function renderInspector() {
  const data = state.snapshot;
  const item = state.mode === 'agent' ? member(state.agent) : null;
  const selectedMessage = data?.messages.find(message => message.id === state.selectedId);
  const post = state.mode === 'room' ? data?.broadcasts.find(entry => entry.id === state.selectedId) : null;
  const visible = Boolean(post || selectedMessage || (state.showIdentity && item));
  renderWorkerControls(visible && !post && !selectedMessage ? item : null);
  if (!visible) {
    if (nodes.panel.open) nodes.panel.close();
    return;
  }
  nodes.panel.classList.toggle('reading-panel',Boolean(post || selectedMessage));
  const wasExpanded = nodes.inspector.querySelector('details')?.open;
  nodes.inspector.replaceChildren();
  if (post) {
    nodes.inspectorTitle.textContent = '项目公告';
    const content = section('公告内容');
    content.append(el('h3', 'detail-subject', post.subject), reader(post,true));
    const read = post.deliveries.filter(entry => entry.readAt).length;
    const acked = post.deliveries.filter(entry => entry.status === 'acked').length;
    content.append(detailGrid([['已读', `${read} / ${post.deliveries.length}`], ['已确认', `${acked} / ${post.deliveries.length}`]]));
    const receipts = section('逐人回执');
    receipts.append(renderReceiptSummary(post.deliveries));
    nodes.inspector.append(content, receipts);
  } else if (selectedMessage) {
    const message = selectedMessage;
    nodes.inspectorTitle.textContent = kindNames[message.kind] ?? '消息详情';
    const intro = section('消息内容');
    const senderName = memberLabel(message.senderMemberId, message.sender);
    const recipientName = memberLabel(message.recipientMemberId, message.recipient);
    const route = el('p', 'detail-route', `${senderName} → ${recipientName} · ${fmtTime(message.createdAt, true)}`);
    intro.append(el('h3', 'detail-subject', message.subject), route, reader(message,true));
    const delivery = section('投递状态');
    delivery.append(detailGrid([
      ['状态', statusNames[message.status] ?? message.status],
      ['已读', message.readAt ? fmtTime(message.readAt, true) : '未读'],
      ...(message.outcome ? [['结果', outcomeNames[message.outcome] ?? message.outcome]] : []),
      ['投递尝试', message.attempts],
    ]));
    if (message.taskId && state.taskId !== message.taskId) {
      const link = el('button', 'refresh-button', '打开任务链');
      link.type = 'button';
      link.addEventListener('click', () => openTask(message.taskId));
      delivery.append(link);
    }
    if (message.lastError) delivery.append(el('p', 'error-copy', message.lastError));
    const diagnostics = el('details', 'inspector-section diagnostics');
    diagnostics.open = Boolean(wasExpanded);
    diagnostics.append(el('summary', '', '技术信息'));
    diagnostics.append(detailGrid([
      ['消息 ID', message.id, true], ['任务 ID', message.taskId ?? '无', true],
      ['父消息', message.parentMessageId ?? '无', true],
      ['模型', `${message.senderModel ?? '未上报'} → ${message.recipientModel ?? '未上报'}`],
    ]));
    nodes.inspector.append(intro, delivery, diagnostics);
  } else {
    nodes.inspectorTitle.textContent = 'Session 资料';
    const info = section('会话资料');
    info.append(detailGrid([
      ['角色', roleNames[item.role]], ['来源', providerNames[item.provider] ?? item.provider],
      ['模型', item.desktop?.activity?.model ?? item.model ?? '未上报'], ['状态', presenceLabel(item)],
      ...(item.desktop?.activity ? [['最近宿主事件', `${item.desktop.activity.event} · ${fmtTime(item.desktop.activity.observed,true)}`]] : []),
      ...(item.desktop?.execution?.renewed ? [['最近自动续租',fmtTime(item.desktop.execution.renewed,true)]] : []),
      ...(item.desktop?.execution?.reminded ? [['已提醒补交',fmtTime(item.desktop.execution.reminded,true)]] : []),
      ...(item.archivedAt != null ? [['归档时间', fmtTime(item.archivedAt, true)]] : []),
    ]));
    if (item.hostError) info.append(el('p', 'error-copy', item.hostError));
    const queue = section('消息队列');
    const counts = ['pending', 'inflight', 'dead'].map(status => [statusNames[status], countFor(item.id, status)]);
    queue.append(detailGrid(counts));
    const diagnostics = el('details', 'inspector-section diagnostics');
    diagnostics.open = Boolean(wasExpanded);
    diagnostics.append(el('summary', '', '技术信息'));
    diagnostics.append(detailGrid([
      ['Session ID', item.sessionId, true], ['Member ID', item.id, true], ['心跳', fmtRelative(item.heartbeatAt)],
      ...(item.run?.turnId ? [['宿主 turn', item.run.turnId, true]] : []),
    ]), renderEvents(item.id));
    nodes.inspector.append(info, queue, diagnostics);
  }
  if (!nodes.panel.open) nodes.panel.showModal();
}

function render({keepThread = false} = {}) {
  const active = document.activeElement;
  const scope = active.closest('.timeline, .sidebar');
  const controls = 'button,summary,[tabindex="0"]';
  const index = scope ? [...scope.querySelectorAll(controls)].indexOf(active) : -1;
  const top = nodes.timelineWrap.scrollTop;
  const scroll = [...nodes.timeline.querySelectorAll('.disclosure > div,.breakdown')].map(node=>node.scrollTop);
  $('.conversation-panel').dataset.view = state.mode;
  $('#location-label').textContent = state.mode === 'overview' ? views.overview :
    (state.projects.find(p=>p.id === state.projectId)?.name ?? '') + ' / ' + (views[state.mode] ?? '成员会话');
  const currentProject = state.projects.find(project => project.id === state.projectId);
  const members = state.snapshot?.members ?? [];
  if (!members.some(item => item.id === state.agent)) state.agent = members.find(item => item.role === 'leader')?.id
    ?? members.find(item => item.archivedAt == null)?.id ?? null;
  renderSidebar();
  const item = member(state.agent);
  nodes.context.hidden = !(state.mode === 'tasks' && state.taskId) && !(state.mode === 'agent' && item);
  nodes.context.textContent = state.mode === 'tasks' ? '全部任务' : '会话资料';
  nodes.filters.hidden = state.mode === 'overview';
  const board=state.mode==='tasks' && !state.taskId;
  nodes.filters.querySelector('[data-filter=attention]').textContent=board?'需关注':'待确认';
  nodes.search.placeholder=board?'搜索任务或成员':'搜索消息';
  nodes.search.closest('label').hidden = state.mode === 'overview';
  nodes.search.value = state.query;
  for (const option of nodes.filters.querySelectorAll('button'))
    option.setAttribute('aria-pressed', option.dataset.filter === state.filter ? 'true' : 'false');
  if (state.mode === 'overview') {
    nodes.title.textContent = currentProject?.name ?? '项目概览';
    nodes.subtitle.textContent = '';
  } else if (state.mode === 'room') {
    nodes.title.textContent = '项目群聊';
    nodes.subtitle.textContent = `${state.snapshot?.broadcasts.length ?? 0} 条公告`;
  } else if (state.mode === 'tasks') {
    const first = state.snapshot?.messages.findLast(message => message.taskId === state.taskId && message.kind === 'request');
    const task=state.snapshot?.tasks?.find(t=>t.id===state.taskId);
    nodes.title.textContent = task?.title ?? first?.subject ?? '任务看板';
    nodes.subtitle.textContent = state.taskId ? '派发与回执' : '按阶段或父子关系查看';
  } else {
    nodes.title.textContent = item?.sessionName ?? '项目成员';
    nodes.subtitle.textContent = item ? `${roleNames[item.role] ?? item.role} · ${providerNames[item.provider] ?? item.provider} · ${presenceLabel(item)}` : '尚无成员';
  }
  if (!keepThread) renderTimeline();
  if (!keepThread || state.showIdentity) renderInspector();
  if (state.mode === 'overview') {
    nodes.timelineWrap.scrollTop = top;
    nodes.timeline.querySelectorAll('.disclosure > div,.breakdown').forEach((node,i)=>{node.scrollTop = scroll[i] ?? 0;});
  }
  if (index >= 0 && !active.isConnected) {
    const replacement = scope.querySelectorAll(controls)[index];
    if (replacement?.textContent === active.textContent) replacement.focus({preventScroll:true});
  }
}

async function jsonRequest(path, options = {}) {
  const response = await fetch(path, { cache: 'no-store', headers: { Accept: 'application/json' }, ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message ?? body.error ?? `HTTP ${response.status}`);
  return body;
}

let workerTarget = null;
let workerBusy = false;
function renderWorkerControls(item) {
  const target = state.workerManagement && item?.role === 'worker' ? `${state.projectId}/${item.id}` : null;
  nodes.workerControls.hidden = !target;
  if (workerTarget !== target) {
    workerTarget = target;
    nodes.workerConfirm.hidden = true;
    nodes.workerResult.hidden = true;
  }
  if (!target) return;
  nodes.workerControls.querySelector('[data-worker-action="archive"]').hidden = item.archivedAt != null;
  nodes.workerControls.querySelector('[data-worker-action="restore"]').hidden = item.archivedAt == null;
  for (const button of nodes.workerControls.querySelectorAll('button')) button.disabled = workerBusy;
}

nodes.workerControls.addEventListener('click', async event => {
  const action = event.target.closest('button')?.dataset.workerAction;
  if (!action || !workerTarget || workerBusy) return;
  const button = name => nodes.workerControls.querySelector(`[data-worker-action="${name}"]`);
  if (action === 'confirm' || action === 'cancel') {
    nodes.workerConfirm.hidden = action === 'cancel';
    nodes.workerResult.hidden = true;
    button(action === 'confirm' ? 'cancel' : 'confirm').focus();
    return;
  }
  const target = workerTarget;
  const projectId = state.projectId;
  const item = member(state.agent);
  workerBusy = true;
  renderWorkerControls(item);
  nodes.workerResult.hidden = false;
  nodes.workerResult.classList.remove('error-copy');
  nodes.workerResult.textContent = '正在更新…';
  try {
    await jsonRequest(`/api/projects/${projectId}/workers/${item.id}/${action}`, { method: 'POST' });
    if (state.projectId !== projectId) return;
    if (action === 'remove' && state.agent === item.id) {
      state.mode = 'overview';
      state.showIdentity = false;
      state.agent = null;
    } else if (workerTarget === target) {
      state.showArchived = action === 'archive';
      nodes.workerConfirm.hidden = true;
      nodes.workerResult.textContent = action === 'archive' ? 'Worker 已归档。' : 'Worker 已恢复，可以重新接入。';
    }
    await refresh({ quiet: true });
  } catch (error) {
    if (workerTarget === target) {
      nodes.workerResult.classList.add('error-copy');
      nodes.workerResult.textContent = error.message;
    }
  } finally {
    workerBusy = false;
    renderInspector();
    if (workerTarget === target && nodes.panel.open) {
      const next = [...nodes.workerControls.querySelectorAll('button')]
        .find(control => !control.disabled && !control.closest('[hidden]'));
      next?.focus();
    }
  }
});

let changingMode = false;
const desktopSelect = $('#desktop-mode');
const desktopControl = $('#desktop-mode-control');
const desktopResult = $('#desktop-mode-result');
desktopSelect.addEventListener('change', async () => {
  const id = state.projectId;
  changingMode = true;
  desktopSelect.disabled = true;
  desktopResult.hidden = false;
  try {
    await jsonRequest(`/api/projects/${id}/desktop?mode=${desktopSelect.value}`, {method:'POST'});
    if (id !== state.projectId) return;
    desktopResult.textContent = desktopSelect.value === 'active'
      ? '已允许按需打开原对话；可能切换 Codex App 的当前会话。' : '已停止主动唤醒，不会清队列。';
  } catch (error) {
    if (id === state.projectId) desktopResult.textContent = '设置失败：' + error.message;
  } finally {
    changingMode = false;
    void refresh({quiet:true});
  }
});

let changes;
function subscribe(projectId) {
  const url=projectId && new URL(`/api/projects/${projectId}/changes`,location.origin).href;
  if (changes?.url===url || !window.EventSource) return;
  changes?.close();
  changes=null;
  if (!projectId) return;
  changes=new EventSource(url);
  changes.onmessage=()=>{ if (state.projectId===projectId) void refresh({quiet:true}); };
}

async function refresh({ quiet = false, toEnd = false } = {}) {
  if (state.busy) { state.pendingRefresh = true; return; }
  state.busy = true;
  let requestedProjectId = null;
  if (state.initial) {
    nodes.timeline.replaceChildren(el('div', 'loading-row'), el('div', 'loading-row'), el('div', 'loading-row'));
  }
  try {
    const directory = await jsonRequest('/api/projects');
    state.workerManagement = Boolean(directory.desktopControl);
    nodes.readOnly.hidden = state.workerManagement;
    if (setProjects(directory.projects)) render();
    subscribe(directory.desktopControl && state.projects.find(p=>p.id===state.projectId && p.available)?.id);
    desktopControl.hidden = !directory.desktopControl || !state.projectId;
    if (!state.projectId) {
      state.snapshot = null;
      render();
      setConnection('connected', '无已注册项目');
      nodes.lastSync.textContent = '';
      return;
    }
    requestedProjectId = state.projectId;
    const query=new URLSearchParams();
    if (state.mode==='tasks' && state.taskId) query.set('task',state.taskId);
    if (state.mode==='agent' && state.agent) query.set('member',state.agent);
    const snapshot = await jsonRequest(`/api/projects/${encodeURIComponent(requestedProjectId)}/snapshot?${query}`);
    if (directory.desktopControl) {
      const control = await jsonRequest(`/api/projects/${requestedProjectId}/desktop`);
      if (state.projectId === requestedProjectId && !changingMode) {
        desktopSelect.value = control.mode;
        desktopSelect.disabled = false;
      }
    }
    if (state.projectId !== requestedProjectId) return;
    const previous = state.snapshot;
    const changed = JSON.stringify(previous) !== JSON.stringify(snapshot);
    const thread = state.mode === 'room' ? 'broadcasts' : state.mode === 'agent' ? 'messages' : null;
    // Heartbeats should not interrupt text selection or reset a report being read.
    const keepThread = quiet && thread && previous && previous.project.id === snapshot.project.id
      && previous.project.databaseAvailable === snapshot.project.databaseAvailable
      && JSON.stringify(previous[thread]) === JSON.stringify(snapshot[thread])
      && JSON.stringify(previous.members.map(m=>[m.id,m.sessionName])) === JSON.stringify(snapshot.members.map(m=>[m.id,m.sessionName]));
    state.snapshot = snapshot;
    state.updatedAt = Date.now();
    setConnection('connected', '已同步');
    nodes.lastSync.textContent = fmtTime(state.updatedAt);
    if (changed || !quiet || state.initial) render({keepThread});
    if (toEnd && ['agent','room'].includes(state.mode)) requestAnimationFrame(() => { nodes.timelineWrap.scrollTop = nodes.timelineWrap.scrollHeight; });
    state.initial = false;
  } catch (error) {
    if (requestedProjectId && state.projectId !== requestedProjectId) return;
    setConnection('error', '连接中断');
    nodes.lastSync.textContent = state.updatedAt ? `上次成功同步 ${fmtTime(state.updatedAt, true)}` : '尚无成功同步';
    if (state.initial || !quiet || !state.snapshot) {
      nodes.timeline.replaceChildren(emptyState('无法读取本地队列', error.message));
      if (nodes.panel.open) nodes.panel.close();
    }
  } finally {
    state.busy = false;
    if (state.pendingRefresh) {
      state.pendingRefresh = false;
      void refresh({ quiet: true });
    }
  }
}

function resetOverview() {
  state.expanded.clear();
  state.breakdown = null;
  nodes.timelineWrap.scrollTop = 0;
  desktopResult.hidden = true;
  desktopSelect.disabled = true;
  desktopSelect.selectedIndex = -1;
}

nodes.projectSelect.addEventListener('change', () => {
  resetOverview();
  state.projectId = nodes.projectSelect.value;
  state.snapshot = null;
  state.mode = 'overview';
  state.taskId = null;
  state.query = '';
  state.filter = 'all';
  state.showIdentity = false;
  state.showArchived = false;
  state.selectedId = null;
  render();
  void refresh({ toEnd: true });
});
function selectNavigation(event) {
  const button = event.target.closest('.nav-item');
  if (!button) return;
  navigate(button.dataset.mode,button.dataset.memberId);
}
function navigate(mode,person) {
  state.mode = mode;
  state.taskId = null;
  state.filter = 'all';
  state.query = '';
  if (person) state.agent = person;
  void refresh({quiet:true});
  state.showIdentity = false;
  state.selectedId = null;
  render();
  nodes.title.focus();
  requestAnimationFrame(() => { nodes.timelineWrap.scrollTop = state.mode === 'overview' || state.mode === 'tasks' ? 0 : nodes.timelineWrap.scrollHeight; });
}
nodes.conversationList.addEventListener('click', selectNavigation);
nodes.memberList.addEventListener('click', selectNavigation);
nodes.archiveFilter.addEventListener('click', () => {
  state.showArchived = !state.showArchived;
  renderSidebar();
});
nodes.memberList.addEventListener('scroll', () => requestAnimationFrame(updateMemberScroll), { passive: true });
nodes.memberScroll.addEventListener('click', () => {
  const atEnd = nodes.memberList.scrollLeft + nodes.memberList.clientWidth >= nodes.memberList.scrollWidth - 2;
  nodes.memberList.scrollTo({ left: atEnd ? 0 : nodes.memberList.scrollWidth, behavior: 'smooth' });
});
window.addEventListener('resize', updateMemberScroll);
nodes.filters.addEventListener('click', event => {
  const button = event.target.closest('button[data-filter]');
  if (!button) return;
  state.filter = button.dataset.filter;
  state.selectedId = null;
  render();
});
nodes.search.addEventListener('input', () => { state.query = nodes.search.value; state.selectedId = null; renderTimeline(); renderInspector(); });
nodes.refresh.addEventListener('click', () => void refresh({ quiet: false }));
nodes.context.addEventListener('click', () => {
  if (state.mode === 'tasks') openTask(null);
  else {
    state.showIdentity = !state.showIdentity;
    state.selectedId = null;
    render();
    if (state.showIdentity) nodes.close.focus();
  }
});
nodes.close.addEventListener('click', () => {
  nodes.panel.close();
});
nodes.panel.addEventListener('close', () => {
  if (!state.selectedId && !state.showIdentity) return;
  state.showIdentity = false;
  state.selectedId = null;
  render();
  nodes.title.focus();
});

void refresh({ toEnd: true });
window.setInterval(() => {
  if (changes?.readyState!==1 || Date.now()-state.updatedAt>=12000) void refresh({ quiet: true });
}, 3000);
