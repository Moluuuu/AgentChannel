import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const uiFiles = ['index.html', 'app.css', 'app.js'];
export const uiDirectory = hub => join(hub, '.agent-channel', 'web-ui', 'v1');
export const uiHash = bytes => createHash('sha256').update(bytes).digest('hex');
const bundled = fileURLToPath(new URL('./public/', import.meta.url));
const validId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);

export function readUi(root = bundled) {
  const files = Object.fromEntries(uiFiles.map(name => [name, readFileSync(join(root,name),'utf8')]));
  if (!files['index.html'].includes('href="/app.css"') || !files['index.html'].includes('src="/app.js"') ||
      !files['app.css'].trim() || !files['app.js'].trim()) throw new Error('Invalid dashboard assets');
  return files;
}

export function uiPointer(dir) {
  let raw;
  try { raw = readFileSync(join(dir,'current.json'),'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return {current:'bundled',previous:null};
    throw error;
  }
  const pointer = JSON.parse(raw);
  for (const id of [pointer.current,pointer.previous])
    if (id !== 'bundled' && !validId(id)) throw new Error('Invalid dashboard revision');
  return pointer;
}

export function readRelease(dir,id) {
  if (id === 'bundled') return readUi();
  if (!dir || !validId(id)) throw new Error('Unknown dashboard revision');
  const bytes = readFileSync(join(dir,id+'.json'));
  if (uiHash(bytes) !== id) throw new Error('Dashboard integrity check failed');
  const files = JSON.parse(bytes);
  if (uiFiles.some(name => typeof files[name] !== 'string' || !files[name].trim()))
    throw new Error('Incomplete dashboard revision');
  return files;
}

// The plugin always has a first-run fallback. Only the Desktop Hub opts into local UI releases.
export function dashboardAssets(hub) {
  const dir = hub && uiDirectory(hub);
  return (name,pinned) => {
    let revision = pinned ?? 'bundled';
    let files;
    try {
      if (dir && pinned === null) revision = uiPointer(dir).current;
      files = readRelease(dir,revision);
    } catch (error) {
      if (pinned !== null || !dir) throw error;
      revision = 'bundled';
      files = readUi();
    }
    // A reload racing an update must fetch both assets from the HTML's original revision.
    const content = name === 'index.html' ? files[name]
      .replace('href="/app.css"', 'href="/app.css?ui='+revision+'"')
      .replace('src="/app.js"', 'src="/app.js?ui='+revision+'"') : files[name];
    return { revision, content };
  };
}
