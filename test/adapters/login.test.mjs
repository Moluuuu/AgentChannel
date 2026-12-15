import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

test('Windows login shortcut respects ownership, port and removal in a disposable folder',
  {skip:process.platform!=='win32',timeout:30000},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'ac shortcut '));
  t.after(()=>rmSync(folder,{recursive:true,force:true,maxRetries:3}));
  const code=readFileSync(new URL('../../src/adapters/codex-desktop/login.mjs',import.meta.url),'utf8');
  // Exercise the COM implementation with only the Windows Startup folder lookup replaced.
  const isolated=code.replace("[Environment]::GetFolderPath('Startup')",'$env:AC_FIXTURE_DIR')
    .replace("'../../core/channel.mjs'",JSON.stringify(new URL('../../src/core/channel.mjs',import.meta.url).href));
  assert.ok(isolated.includes('$folder=$env:AC_FIXTURE_DIR') && !isolated.includes('GetFolderPath'));
  const file=join(folder,'login.mjs');
  writeFileSync(file,isolated);
  process.env.AC_FIXTURE_DIR=folder;
  t.after(()=>{delete process.env.AC_FIXTURE_DIR;});
  const {login}=await import(pathToFileURL(file));
  const {name}=login('enable',folder,4198);
  assert.ok(readdirSync(folder).includes(name+'.lnk'));
  assert.equal(login('status',folder,4198).enabled,true);
  assert.equal(login('status',folder,4199).conflict,true);
  assert.throws(()=>login('disable',folder,4199),{code:'LOGIN_FAILED'});
  login('disable',folder,4198);
  assert.deepEqual(readdirSync(folder),['login.mjs']);
});
