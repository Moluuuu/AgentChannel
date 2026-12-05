const state = {
  projects: [],
  snapshot: null,
  projectId: null,
  mode: 'overview',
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
const statusNames = { pending: '待领取', inflight: '已领取 · 待确认', acked: '已确认', dead: '投递失败' };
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

function addNavButton({ mode, title, subtitle, avatar, trailing, memberId = null, provider = null }) {
  const button = el('button', `nav-item${avatar ? ' nav-item-has-avatar' : ''}`);
  button.type = 'button';
  button.dataset.mode = mode;
  if (memberId) button.dataset.memberId = memberId;
  button.setAttribute('aria-current', mode === state.mode && (mode !== 'agent' || memberId === state.agent) ? 'page' : 'false');
  if (avatar) {
    const avatarClass = provider === 'codex' ? 'codex-avatar' : provider === 'pi' ? 'pi-avatar' : '';
    button.append(el('span', `nav-avatar${avatarClass ? ` ${avatarClass}` : ''}`, avatar));
  }
  const copy = el('span', 'nav-copy');
  copy.append(el('strong', '', title), el('small', '', subtitle));
  button.append(copy);
  if (trailing) button.append(trailing);
  return button;
}

function renderSidebar() {
  nodes.conversationList.replaceChildren();
  nodes.memberList.replaceChildren();
  nodes.conversationList.append(addNavButton({ mode: 'overview', title: '项目概览' }));
  nodes.conversationList.append(addNavButton({ mode: 'tasks', title: '任务记录' }));
  nodes.conversationList.append(addNavButton({ mode: 'room', title: '项目群聊' }));

  const allMembers = state.snapshot?.members ?? [];
  const archivedCount = allMembers.filter(item => item.archivedAt != null).length;
  if (!archivedCount) state.showArchived = false;
  nodes.archiveFilter.hidden = archivedCount === 0;
  nodes.archiveFilter.textContent = `已归档 (${archivedCount})`;
  nodes.archiveFilter.setAttribute('aria-pressed', String(state.showArchived));
  nodes.memberList.setAttribute('aria-label', state.showArchived ? '已归档成员' : '项目成员');
  const members = allMembers.filter(item => (item.archivedAt != null) === state.showArchived)
    .sort((a, b) => Number(b.role === 'leader') - Number(a.role === 'leader'));
  for (const item of members) {
    const trailing = el('span', 'nav-trailing');
    const presence = el('span', `nav-presence${item.online || (item.managed && state.snapshot.controllerOnline && !item.hostError) ? ' online' : ''}`);
    presence.title = presenceLabel(item);
    presence.setAttribute('aria-label', presenceLabel(item));
    trailing.append(presence);
    const pending = countFor(item.id, 'pending') + countFor(item.id, 'inflight') + countFor(item.id, 'dead');
    if (pending && item.archivedAt == null) trailing.append(el('span', 'nav-count', pending));
    nodes.memberList.append(addNavButton({ mode: 'agent', memberId: item.id, provider: item.provider,
      title: item.sessionName, subtitle: `${roleNames[item.role] ?? item.role} · ${providerNames[item.provider] ?? item.provider}`,
      avatar: (providerNames[item.provider] ?? item.provider).toUpperCase().slice(0, 2), trailing }));
  }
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

function createMessageCard(message) {
  const senderName = memberLabel(message.senderMemberId, message.sender);
  const recipientName = memberLabel(message.recipientMemberId, message.recipient);
  const card = el('article', `message-row${message.senderMemberId === state.agent ? ' outgoing' : ''}`);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-pressed', state.selectedId === message.id ? 'true' : 'false');
  card.setAttribute('aria-label', `${senderName} 发给 ${recipientName}：${message.subject}`);
  card.addEventListener('click', () => chooseMessage(message.id));
  card.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); chooseMessage(message.id); }
  });
  const bubble = el('div', 'message-bubble');
  const top = el('div', 'message-topline');
  const route = el('div', 'message-route');
  route.append(el('strong', '', senderName), el('span', 'arrow', '→'), el('span', '', recipientName),
    el('span', '', `· ${kindNames[message.kind] ?? message.kind}`));
  const time = el('time', '', fmtTime(message.createdAt, true));
  time.dateTime = new Date(Number(message.createdAt)).toISOString();
  top.append(route, time);
  bubble.append(top, el('div', 'message-subject', message.subject), el('p', 'message-body', message.body));
  const bottom = el('div', 'message-bottomline');
  const status = el('span', `status-label ${statusClass(message.status)}`, statusNames[message.status] ?? message.status);
  bottom.append(status);
  if (message.outcome) bottom.append(el('span', 'message-outcome', `${outcomeNames[message.outcome] ?? message.outcome}`));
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

function createBroadcastCard(post) {
  const card = el('article', 'message-row broadcast-row');
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-pressed', state.selectedId === post.id ? 'true' : 'false');
  const senderName = memberLabel(post.senderMemberId, post.sender);
  card.setAttribute('aria-label', `项目公告，${senderName} 发布：${post.subject}`);
  card.addEventListener('click', () => chooseMessage(post.id));
  card.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); chooseMessage(post.id); }
  });
  const bubble = el('div', 'message-bubble');
  const top = el('div', 'message-topline');
  const route = el('div', 'message-route');
  route.append(el('strong', '', senderName), el('span', '', '· 项目公告'));
  const time = el('time', '', fmtTime(post.createdAt, true));
  time.dateTime = new Date(Number(post.createdAt)).toISOString();
  top.append(route, time);
  bubble.append(top, el('div', 'message-subject', post.subject), el('p', 'message-body', post.body));
  const bottom = el('div', 'message-bottomline');
  const read = post.deliveries.filter(item => item.readAt).length;
  const acked = post.deliveries.filter(item => item.status === 'acked').length;
  bottom.append(el('strong', '', `${read}/${post.deliveries.length} 已读`),
    el('span', '', `${acked}/${post.deliveries.length} 已确认`));
  bubble.append(bottom);
  card.append(bubble);
  return card;
}

function presenceLabel(item) {
  if (item.archivedAt != null) return '已归档';
  if (item.hostError) return '托管异常';
  if (item.managed) {
    if (!state.snapshot.controllerOnline) return '托管服务未运行';
    if (item.run) return item.run.turnId ? '执行中' : '正在确认启动';
    return '可自动领取';
  }
  return item.online ? '已连接' : item.provider === 'codex' ? '手动领取' : '未连接';
}

function openTask(taskId) {
  state.mode = 'tasks';
  state.taskId = taskId;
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

function allTasksButton(count) {
  const button = el('button', 'all-tasks-button', `查看全部任务${count ? ` · 另有 ${count} 条` : ''}`);
  button.type = 'button';
  button.addEventListener('click', () => openTask(null));
  return button;
}

function renderOverview(data) {
  const requests = data.messages.filter(message => message.kind === 'request' && message.taskId);
  const replies = new Map(data.messages.filter(message => message.kind === 'reply').map(message => [message.replyTo, message]));
  const corrections = new Map((data.interrupts ?? []).map(entry => [entry.correctionId, entry]));
  const replaced = new Set((data.interrupts ?? []).map(entry => entry.targetId));
  const attention = [];
  const recent = [];
  for (const request of requests) {
    const worker = member(request.recipientMemberId);
    const correction = corrections.get(request.id);
    const reply = replies.get(request.id);
    const waitingForHost = request.status === 'pending' && worker?.managed && !data.controllerOnline;
    let label;
    let needsAttention = false;
    if (request.status === 'dead') { label = '投递失败'; needsAttention = true; }
    else if (correction?.lastError && !correction.stoppedAt) { label = '中断待确认'; needsAttention = true; }
    else if (request.status === 'inflight') {
      needsAttention = Boolean(worker?.hostError || (worker?.managed && !data.controllerOnline));
      label = needsAttention ? '宿主需核实' : worker?.run?.turnId ? '执行中' : '已领取';
    } else if (waitingForHost || (request.status === 'pending' && worker?.hostError)) {
      label = presenceLabel(worker);
      needsAttention = true;
    } else if (request.status === 'pending') {
      const receiverOffline = worker && !worker.online && !worker.managed;
      label = correction ? correction.stoppedAt ? '纠偏优先' : '等待原任务停止'
        : receiverOffline ? '收件 Session 离线' : '待领取';
      needsAttention = Boolean(receiverOffline);
    } else if (reply && reply.outcome !== 'completed' && !replaced.has(request.id)) {
      label = outcomeNames[reply.outcome] ?? reply.outcome;
      needsAttention = true;
    } else label = reply?.outcome ? outcomeNames[reply.outcome] ?? reply.outcome : statusNames[request.status] ?? request.status;
    const entry = { request, label, needsAttention };
    recent.push(entry);
    if (needsAttention) attention.push(entry);
  }
  recent.sort((a, b) => Number(b.request.createdAt) - Number(a.request.createdAt));
  const running = recent.filter(item => item.request.status === 'inflight').length;
  const members = data.members.filter(item => item.archivedAt == null);
  const online = members.filter(item => item.online || (item.managed && data.controllerOnline && !item.hostError)).length;
  const summary = el('dl', 'overview-summary');
  for (const [value, label, tone] of [
    [`${online}/${members.length}`, '成员在线', 'online'],
    [running, '任务运行中', 'running'],
    [attention.length, '需要关注', attention.length ? 'attention' : 'clear'],
  ]) {
    const metric = el('div', `overview-metric ${tone}`);
    metric.append(el('dt', '', label), el('dd', '', value));
    summary.append(metric);
  }
  summary.setAttribute('aria-label', '项目状态摘要');
  nodes.timeline.append(summary);
  const focus = el('section', 'overview-section');
  focus.append(el('h2', '', '需要关注'), el('span', 'section-count', attention.length));
  if (attention.length) for (const item of attention.slice(0, 6)) focus.append(taskRow(item.request, item.label));
  else focus.append(el('p', 'quiet-state', '目前没有需要关注的任务。'));
  if (attention.length > 6) focus.append(allTasksButton(attention.length - 6));
  nodes.timeline.append(focus);

  const recentSection = el('section', 'overview-section');
  recentSection.append(el('h2', '', '近期任务'), el('span', 'section-count', recent.length));
  const attentionIds = new Set(attention.map(item => item.request.id));
  const recentItems = recent.filter(item => !attentionIds.has(item.request.id)).slice(0, 7);
  if (recentItems.length) for (const item of recentItems) recentSection.append(taskRow(item.request, item.label));
  else if (!recent.length) recentSection.append(el('p', 'quiet-state', '暂无任务记录。'));
  else recentSection.append(el('p', 'quiet-state', '其他任务均已显示在上方。'));
  if (recent.length > attention.length + 7) recentSection.append(allTasksButton(recent.length - attention.length - 7));
  nodes.timeline.append(recentSection);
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
      nodes.timeline.append(createBroadcastCard(post));
    }
  } else if (state.mode === 'tasks') {
    const grouped = new Map();
    for (const message of data.messages) {
      if (!message.taskId || message.broadcastId) continue;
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
        nodes.timeline.append(createMessageCard(message));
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
      nodes.timeline.append(createMessageCard(message));
    }
  }
  requestAnimationFrame(() => {
    nodes.timelineWrap.scrollTop = keepAtEnd ? nodes.timelineWrap.scrollHeight : priorTop;
  });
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
  const wasExpanded = nodes.inspector.querySelector('details')?.open;
  nodes.inspector.replaceChildren();
  if (post) {
    nodes.inspectorTitle.textContent = '项目公告';
    const content = section('公告内容');
    content.append(el('h3', 'detail-subject', post.subject), el('p', 'detail-body', post.body));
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
    intro.append(el('h3', 'detail-subject', message.subject), route, el('p', 'detail-body', message.body));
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
      ['模型', item.model ?? '未上报'], ['状态', presenceLabel(item)],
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

function render() {
  const currentProject = state.projects.find(project => project.id === state.projectId);
  const members = state.snapshot?.members ?? [];
  if (!members.some(item => item.id === state.agent)) state.agent = members.find(item => item.role === 'leader')?.id
    ?? members.find(item => item.archivedAt == null)?.id ?? null;
  renderSidebar();
  const item = member(state.agent);
  nodes.context.hidden = !(state.mode === 'tasks' && state.taskId) && !(state.mode === 'agent' && item);
  nodes.context.textContent = state.mode === 'tasks' ? '全部任务' : '会话资料';
  nodes.filters.hidden = state.mode === 'overview';
  nodes.search.closest('label').hidden = state.mode === 'overview';
  nodes.search.value = state.query;
  for (const option of nodes.filters.querySelectorAll('button'))
    option.setAttribute('aria-pressed', option.dataset.filter === state.filter ? 'true' : 'false');
  if (state.mode === 'overview') {
    nodes.title.textContent = currentProject?.name ?? '项目概览';
    nodes.subtitle.textContent = '项目协作状态';
  } else if (state.mode === 'room') {
    nodes.title.textContent = '项目群聊';
    nodes.subtitle.textContent = `${state.snapshot?.broadcasts.length ?? 0} 条公告`;
  } else if (state.mode === 'tasks') {
    const first = state.snapshot?.messages.findLast(message => message.taskId === state.taskId && message.kind === 'request');
    nodes.title.textContent = first?.subject ?? '任务记录';
    nodes.subtitle.textContent = state.taskId ? '任务链' : `${new Set((state.snapshot?.messages ?? []).map(message => message.taskId).filter(Boolean)).size} 条近期任务`;
  } else {
    nodes.title.textContent = item?.sessionName ?? '项目成员';
    nodes.subtitle.textContent = item ? `${roleNames[item.role] ?? item.role} · ${providerNames[item.provider] ?? item.provider} · ${presenceLabel(item)}` : '尚无成员';
  }
  renderTimeline();
  renderInspector();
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

const desktopSelect = $('#desktop-mode');
const desktopControl = $('#desktop-mode-control');
const desktopResult = $('#desktop-mode-result');
desktopSelect.addEventListener('change', async () => {
  const id = state.projectId;
  desktopSelect.disabled = true;
  desktopResult.hidden = false;
  try {
    await jsonRequest(`/api/projects/${id}/desktop?mode=${desktopSelect.value}`, {method:'POST'});
    desktopResult.textContent = desktopSelect.value === 'active'
      ? '已允许按需打开原对话；可能切换 Codex App 的当前会话。' : '已停止主动唤醒，不会清队列。';
  } catch (error) {
    desktopResult.textContent = `设置失败：${error.message}`;
  } finally {
    desktopSelect.disabled = false;
    void refresh({quiet:true});
  }
});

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
    desktopControl.hidden = !directory.desktopControl || !state.projectId;
    if (!state.projectId) {
      state.snapshot = null;
      render();
      setConnection('connected', '无已注册项目');
      nodes.lastSync.textContent = '';
      return;
    }
    requestedProjectId = state.projectId;
    const snapshot = await jsonRequest(`/api/projects/${encodeURIComponent(requestedProjectId)}/snapshot`);
    if (directory.desktopControl) {
      const control = await jsonRequest(`/api/projects/${requestedProjectId}/desktop`);
      if (state.projectId === requestedProjectId && !desktopSelect.disabled) desktopSelect.value = control.mode;
    }
    if (state.projectId !== requestedProjectId) return;
    const changed = JSON.stringify(state.snapshot) !== JSON.stringify(snapshot);
    state.snapshot = snapshot;
    state.updatedAt = Date.now();
    setConnection('connected', '已同步');
    nodes.lastSync.textContent = `同步 ${fmtTime(state.updatedAt)}`;
    if (changed || !quiet || state.initial) render();
    if (toEnd) requestAnimationFrame(() => { nodes.timelineWrap.scrollTop = nodes.timelineWrap.scrollHeight; });
    state.initial = false;
  } catch (error) {
    if (requestedProjectId && state.projectId !== requestedProjectId) return;
    setConnection('error', '连接中断');
    nodes.lastSync.textContent = state.updatedAt ? `上次成功同步 ${fmtTime(state.updatedAt, true)}` : '尚无成功同步';
    if (state.initial || !quiet) {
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

nodes.projectSelect.addEventListener('change', () => {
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
  state.mode = button.dataset.mode;
  state.taskId = null;
  state.filter = 'all';
  state.query = '';
  if (button.dataset.memberId) state.agent = button.dataset.memberId;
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
window.setInterval(() => void refresh({ quiet: true }), 3000);
