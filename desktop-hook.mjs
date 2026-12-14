// Never persist raw hook input, prompts or tool arguments.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Channel } from './channel.mjs';
import { observeRun } from './desktop-runtime.mjs';
import { DesktopState, defaultDesktopHub, resolveDesktopProject, threadUuid } from './desktop-relay.mjs';

function observe(input) {
  const { session_id: session, hook_event_name: event } = input;
  if (input.agent_id || input.agent_type || !threadUuid.test(session) ||
      !['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','PreModelRequest','PostModelRequest','Interrupt','SessionEnd','Stop'].includes(event)) return;
  const thread = session.toLowerCase();
  const scope = process.argv.slice(2);
  if (scope.length && !scope.slice(1).includes(thread)) return;
  const hub = scope[0] ?? defaultDesktopHub();
  if (!existsSync(join(hub,'.agent-channel','desktop-relay.sqlite'))) return;
  const state = new DesktopState(hub);
  try {
    const candidates = state.db.prepare('SELECT project,member,owner FROM binding WHERE thread=?').all(thread);
    // The host supplies no project ID. Never guess between multiple project bindings.
    if (candidates.length !== 1) return;
    const [binding] = candidates;
    const { project, member, owner } = binding;
    if (state.mode(project) !== 'active') return;
    const root=resolveDesktopProject(hub,project).root;
    const c = new Channel(root, { readOnly:true });
    try {
      if (c.schemaVersion < 4 || !c.db.prepare(`SELECT 1 FROM members WHERE id=? AND provider='codex'
        AND session_id=? AND owner=? AND released=0`).get(member, thread, owner)) return;
      return observeRun(state,c,binding,thread,input,(intent,token)=>{
        if (state.mode(project)!=='active' || state.bound(project,thread)?.owner!==owner)
          throw new Error('Desktop binding changed');
        const writer=new Channel(root,{maintenance:true});
        try { writer.tasks.yield(owner,intent,token); }
        finally { writer.close(); }
      });
    } finally { c.close(); }
  } finally { state.close(); }
}

try {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    if (data !== null) data = data.length + chunk.length > 1048576 ? null : data + chunk;
  }
  console.log(JSON.stringify((data && observe(JSON.parse(data))) || {}));
} catch {
  console.error('Agent Channel hook could not record lifecycle metadata.');
  process.exitCode = 1;
}
