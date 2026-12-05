import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
const out=resolve(process.argv[2]??join(root,'dist','desktop-marketplace'));
const plugin=join(out,'plugins','agent-channel-desktop');
mkdirSync(plugin,{recursive:true});
const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const copy=(name,target=plugin)=>copyFileSync(join(root,name),join(target,name));
for(const name of ['channel.mjs','desktop-entry.mjs','desktop-relay.mjs','desktop-thread-state.ps1',
  'project-registry.mjs','managed-codex.mjs','config.json','web.mjs','LICENSE'])copy(name);
cpSync(join(root,'public'),join(plugin,'public'),{recursive:true});
const json=(path,value)=>{
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,JSON.stringify(value,null,2)+'\n');
};
json(join(plugin,'.codex-plugin','plugin.json'),{
  name:'agent-channel-desktop',version, description:'Local Agent Channel collaboration for existing Codex App conversations.',
  skills:'./skills/',
});
const skill=join(plugin,'skills','agent-channel-desktop');
mkdirSync(skill,{recursive:true});
copyFileSync(join(root,'desktop-plugin-skill.md'),join(skill,'SKILL.md'));
json(join(out,'.agents','plugins','marketplace.json'),{
  name:'agent-channel-local',
  interface:{displayName:'Agent Channel Local'},
  plugins:[{name:'agent-channel-desktop',source:{source:'local',path:'./plugins/agent-channel-desktop'},
    policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Productivity'}],
});
console.log(JSON.stringify({marketplace:out,plugin,version}));
