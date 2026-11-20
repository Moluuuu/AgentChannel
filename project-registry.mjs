import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { Channel, ChannelError, PROJECT_ROOT } from './channel.mjs';

const registryFile = root => join(root, '.agent-channel', 'dashboard-projects.json');
const idFor = root => createHash('sha256').update(root).digest('hex').slice(0, 16);
const labelFor = root => basename(root.replace(/[\\/]+$/, '')) || root;

export function listProjects(hubRoot = PROJECT_ROOT) {
  const hub = realpathSync(hubRoot);
  const projects = new Map();
  const path = registryFile(hub);
  if (!existsSync(path)) return [...projects.values()];

  let registry;
  try { registry = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new ChannelError('PROJECT_REGISTRY_INVALID', `项目注册表无法读取：${error.message}`); }
  if (registry?.schemaVersion !== 1 || !Array.isArray(registry.projects) || registry.projects.length > 20)
    throw new ChannelError('PROJECT_REGISTRY_INVALID', '项目注册表格式无效或项目数超过 20');

  for (const entry of registry.projects) {
    if (typeof entry?.name !== 'string' || !entry.name.trim() || entry.name.length > 80 ||
      typeof entry.root !== 'string' || !entry.root.trim())
      throw new ChannelError('PROJECT_REGISTRY_INVALID', '项目注册表包含无效条目');
    let root;
    let available = true;
    try {
      root = realpathSync(entry.root);
      if (!statSync(root).isDirectory()) throw new Error('Project path is not a directory');
    } catch {
      root = resolve(entry.root);
      available = false;
    }
    const id = available
      ? idFor(root)
      : (/^[a-f0-9]{16}$/.test(entry.id ?? '') ? entry.id : idFor(root));
    projects.set(id, { id, name: entry.name, root, isHub: available && root === hub, available });
  }
  return [...projects.values()];
}

export function projectById(id, hubRoot = PROJECT_ROOT) {
  return listProjects(hubRoot).find(project => project.id === id) ?? null;
}

export function registerProject(hubRoot, projectRoot, name = null) {
  const hub = realpathSync(hubRoot);
  const root = realpathSync(projectRoot);
  const channel = new Channel(root, { readOnly: existsSync(join(root, '.agent-channel', 'channel.sqlite')) });
  channel.close();
  const projects = listProjects(hub);
  const id = idFor(root);
  const next = projects.map(project => ({ id: project.id, name: project.name, root: project.root }));
  const entry = { id, name: name?.trim() || labelFor(root), root };
  if (entry.name.length > 80) throw new ChannelError('INVALID_INPUT', '项目名称最多 80 个字符');
  const index = next.findIndex(project => project.id === id);
  if (index >= 0) next[index] = entry;
  else next.push(entry);
  if (next.length > 20) throw new ChannelError('PROJECT_LIMIT', '最多注册 20 个项目');

  const directory = join(hub, '.agent-channel');
  mkdirSync(directory, { recursive: true });
  const path = registryFile(hub);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, projects: next }, null, 2)}\n`, { flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
  return { id, name: entry.name, root, isHub: root === hub };
}

export function removeProject(hubRoot, id) {
  const hub = realpathSync(hubRoot);
  const projects = listProjects(hub);
  const target = projects.find(project => project.id === id);
  if (!target) throw new ChannelError('PROJECT_NOT_FOUND', '未找到该项目');
  const path = registryFile(hub);
  const retained = projects.filter(project => project.id !== id)
    .map(project => ({ id: project.id, name: project.name, root: project.root }));
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, projects: retained }, null, 2)}\n`, { flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
  return { removed: target.id, name: target.name };
}
