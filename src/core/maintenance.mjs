import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Channel, ChannelError } from './channel.mjs';
import { migrateTasks } from './tasks.mjs';

export const version=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version;
export const release={version,schema:6,adapter:1,node:process.versions.node};
const check=(ok,code,message)=>{if (!ok) throw new ChannelError(code,message);};
const schema=db=>db.prepare('PRAGMA user_version').get().user_version;
const checkedRoot=root=>{
  check(isAbsolute(root??''),'INVALID_INPUT','An absolute project root is required.');
  return realpathSync(root);
};

export function diagnose(root) {
  root=checkedRoot(root);
  if (!existsSync(join(root,'.agent-channel','channel.sqlite'))) return {...release,root,state:'uninitialized'};
  const c=new Channel(root,{readOnly:true});
  try {
    const {members,queue,leader}=c.status();
    return {...release,root,state:c.schemaVersion===6?'compatible':'upgrade_required',database:c.schemaVersion,
      legacyBindings:c.schemaVersion>=4 ? c.db.prepare('SELECT member_id FROM codex_managed').all().map(row=>row.member_id) : [],
      integrity:c.db.prepare('PRAGMA quick_check').get().quick_check,
      leader:leader?.id??null,members:members.length,online:members.filter(m=>m.online).length,
      expired:c.db.prepare("SELECT count(*) AS n FROM messages WHERE status='inflight' AND lease_until<=?").get(Date.now()).n,
      queue,tasks:c.tasks.overview().map(({id,state,revision})=>({id,state,revision}))};
  } finally {c.close();}
}

const taskTables=['task_history','task_dependencies','tasks'];
function signature(db) {
  const digest=createHash('sha256');
  for (const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
    if (taskTables.includes(name)) continue;
    check(/^[a-z_]+$/i.test(name),'UNKNOWN_TABLE','Unexpected project table.');
    digest.update(name);
    for (const row of db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').iterate()) digest.update(JSON.stringify(row));
  }
  return digest.digest('hex');
}
function verify(db,root) {
  check(db.prepare("SELECT value FROM meta WHERE key='root'").get()?.value===root,'PROJECT_MISMATCH','Wrong project root.');
  check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok' && !db.prepare('PRAGMA foreign_key_check').get(),
    'DATABASE_INTEGRITY','SQLite checks failed.');
}

// A rollback removes only the new empty tables. Never overwrite a queue with a file copy.
export function migrate(action,root,snapshot) {
  root=checkedRoot(root);
  const upgrade=action==='upgrade';
  check(upgrade||action==='rollback','INVALID_INPUT','Use upgrade or rollback.');
  const c=new Channel(root,{maintenance:true});
  try {
    check(c.schemaVersion===(upgrade?5:6),'SCHEMA_VERSION','Supported transition is v5 to v6 or v6 to v5.');
    verify(c.db,root);
    const idle=()=>check(!c.status().members.some(m=>m.online) &&
      !c.db.prepare("SELECT 1 FROM messages WHERE status='inflight' LIMIT 1").get(),
      'PROJECT_BUSY','Disconnect consumers and settle in-flight work before migrating.');
    idle();
    if (upgrade) {
      snapshot=join(root,'.agent-channel','backup-v5-'+randomUUID()+'.sqlite');
      c.db.prepare('VACUUM INTO ?').run(snapshot);
    }
    check(isAbsolute(snapshot??''),'INVALID_INPUT','An absolute v5 backup path is required.');
    const original=new DatabaseSync(snapshot,{readOnly:true});
    try {
      verify(original,root);
      check(schema(original)===5,'SCHEMA_VERSION','A v5 backup is required.');
      const proof=signature(original);
      return c.tx(()=>{
        idle();
        check(schema(c.db)===c.schemaVersion && signature(c.db)===proof,
          'PROJECT_CHANGED','Project changed. No queue data has been replaced.');
        if (upgrade) migrateTasks(c.db);
        else {
          for (const name of taskTables) {
            check(!c.db.prepare('SELECT 1 FROM '+name+' LIMIT 1').get(),'PROJECT_CHANGED','Keep v6 task history.');
            c.db.exec('DROP TABLE '+name);
          }
          c.db.exec('PRAGMA user_version=5');
        }
        verify(c.db,root);
        check(signature(c.db)===proof,'MIGRATION_FAILED','Queue data changed.');
        return {version,root,snapshot,from:c.schemaVersion,to:schema(c.db),verified:true};
      });
    } finally {original.close();}
  } finally {c.close();}
}
