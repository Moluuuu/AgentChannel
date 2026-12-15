import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { Channel, ChannelError, PROJECT_ROOT } from './channel.mjs';

const registryFile = root => join(root, '.agent-channel', 'dashboard-projects.json');
const idFor = root => createHash('sha256').update(root).digest('hex').slice(0, 16);
const labelFor = root => basename(root.replace(/[\\/]+$/, '')) || root;

export function defaultHub() {
  const path = process.env.AGENT_CHANNEL_DESKTOP_DATA ??
    join(process.env.LOCALAPPDATA || join(homedir(),'.local','share'), 'AgentChannel');
  if (!isAbsolute(path)) throw new ChannelError('INVALID_HUB','Hub 路径必须是绝对路径');
  return resolve(path);
}

// The existing JSON file remains readable by older observers. Serialize read/modify/rename across processes.
function editRegistry(hubRoot, edit) {
  mkdirSync(hubRoot,{recursive:true});
  const hub = realpathSync(hubRoot);
  const path = registryFile(hub);
  mkdirSync(join(hub,'.agent-channel'),{recursive:true});
  const lock = new DatabaseSync(join(hub,'.agent-channel','registry-lock.sqlite'),{timeout:5000});
  try {
    lock.exec('BEGIN IMMEDIATE');
    const entries = listProjects(hub).map(({id,name,root})=>({id,name,root}));
    const result = edit(entries,hub);
    if (entries.length>20) throw new ChannelError('PROJECT_LIMIT','最多注册 20 个项目');
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({schemaVersion:1,projects:entries},null,2)+'\n',{flag:'wx',flush:true});
      renameSync(temporary,path);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return result;
  } finally { lock.close(); }
}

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
  const root = realpathSync(projectRoot);
  const channel = new Channel(root, { readOnly: existsSync(join(root, '.agent-channel', 'channel.sqlite')) });
  channel.close();
  const id = idFor(root);
  return editRegistry(hubRoot,(entries,hub)=>{
    const index = entries.findIndex(entry=>entry.id===id);
    const entry = {id,name:name?.trim() || entries[index]?.name || labelFor(root),root};
    if (entry.name.length>80) throw new ChannelError('INVALID_INPUT','项目名称最多 80 个字符');
    if (index<0) entries.push(entry);
    else entries[index]=entry;
    return {...entry,isHub:root===hub};
  });
}

export function removeProject(hubRoot, id) {
  return editRegistry(hubRoot,entries=>{
    const index = entries.findIndex(entry=>entry.id===id);
    if (index<0) throw new ChannelError('PROJECT_NOT_FOUND','未找到该项目');
    const [target] = entries.splice(index,1);
    return {removed:target.id,name:target.name};
  });
}
