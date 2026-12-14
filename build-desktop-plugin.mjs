import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
const withHooks=!process.argv.includes('--without-hooks');
const outputPath=process.argv.slice(2).find(arg=>!['--with-hooks','--without-hooks'].includes(arg));
const out=resolve(outputPath??join(root,'dist',withHooks?'desktop-marketplace':'desktop-basic-marketplace'));
const plugin=join(out,'plugins','agent-channel-desktop');
mkdirSync(plugin,{recursive:true});
const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const copy=(name,target=plugin)=>copyFileSync(join(root,name),join(target,name));
for(const name of ['channel.mjs','tasks.mjs','maintenance.mjs','login.mjs','desktop-entry.mjs','desktop-relay.mjs','desktop-thread-state.ps1',
  'project-registry.mjs','desktop-hub.mjs','desktop-runtime.mjs','managed-codex.mjs','config.json','web.mjs','web-assets.mjs','LICENSE'])copy(name);
cpSync(join(root,'public'),join(plugin,'public'),{recursive:true});
const json=(path,value)=>{
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,JSON.stringify(value,null,2)+'\n');
};
json(join(plugin,'package.json'),{name:'agent-channel-desktop',type:'module',version});
let hooks;
if(withHooks){
  copy('desktop-hook.mjs');
  // Let Node resolve the path without relying on the host shell's variable syntax.
  const command = `node -e "import(require('node:url').pathToFileURL(require('node:path').join(process.env.PLUGIN_ROOT,'desktop-hook.mjs')).href)"`;
  hooks = {hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse',
    'PreModelRequest','PostModelRequest','Interrupt','SessionEnd','Stop'].map(event=>
    [event,[{hooks:[{type:'command',command,timeout:3}]}]]))};
}
json(join(plugin,'.codex-plugin','plugin.json'),{
  name:'agent-channel-desktop',version, description:'Local Agent Channel collaboration for existing Codex App conversations.',
  skills:'./skills/',hooks,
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
