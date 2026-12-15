import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { defaultHub } from '../src/core/registry.mjs';
import { readRelease, readUi, uiDirectory, uiHash, uiPointer } from '../src/web/assets.mjs';

function publish(dir,name,content) {
  const pending = join(dir,randomUUID()+'.tmp');
  try {
    writeFileSync(pending,content,{flag:'wx',flush:true});
    renameSync(pending,join(dir,name));
  } finally {
    rmSync(pending,{force:true});
  }
}

function main([action,...args]) {
  if (!['update','rollback','status'].includes(action) ||
      (args.length && (args.length !== 2 || args[0] !== '--hub' || !isAbsolute(args[1]))))
    throw new Error('Usage: node scripts/update-web.mjs update|rollback|status [--hub <absolute directory>]');
  const dir = uiDirectory(args[1] ?? defaultHub());
  const pointer = uiPointer(dir);
  if (action === 'status') {
    readRelease(dir,pointer.current);
    return pointer;
  }
  let current = pointer.previous;
  if (action === 'update') {
    const files = readUi();
    const check = spawnSync(process.execPath,['--input-type=module','--check'],{
      input:files['app.js'],encoding:'utf8',windowsHide:true,timeout:10000,
    });
    if (check.status !== 0) throw check.error ?? new Error(check.stderr);
    const content = JSON.stringify(files);
    current = uiHash(content);
    mkdirSync(dir,{recursive:true});
    publish(dir,current+'.json',content);
  } else if (!current) throw new Error('No previous dashboard revision');
  readRelease(dir,current);
  if (current === pointer.current) return pointer;
  const next = {current,previous:pointer.current};
  publish(dir,'current.json',JSON.stringify(next));
  return next;
}

try { console.log(JSON.stringify(main(process.argv.slice(2)))); }
catch (error) { console.error(error.message); process.exitCode = 1; }
