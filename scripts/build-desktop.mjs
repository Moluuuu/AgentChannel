import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopFiles, hookFile } from '../src/adapters/codex-desktop/files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const withHooks = !process.argv.includes('--without-hooks');
const outputPath = process.argv.slice(2).find(arg => !['--with-hooks','--without-hooks'].includes(arg));
const version = JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const out = resolve(outputPath ?? join(root,'dist','build-'+version,withHooks ? 'desktop-marketplace' : 'desktop-basic-marketplace'));
if (existsSync(out) && readdirSync(out).length) throw new Error('Choose an empty marketplace output directory: ' + out);
const plugin = join(out,'plugins','agent-channel-desktop');
function copy(name) {
  mkdirSync(dirname(join(plugin,name)),{recursive:true});
  copyFileSync(join(root,name),join(plugin,name));
}
for (const name of [...desktopFiles, 'bin/check.mjs', 'LICENSE', 'src/web/public/index.html',
  'src/web/public/app.css', 'src/web/public/app.js']) copy(name);
writeFileSync(join(plugin,'desktop-entry.mjs'), "import './src/adapters/codex-desktop/entry.mjs';\n");
const json=(path,value)=>{
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,JSON.stringify(value,null,2)+'\n');
};
json(join(plugin,'package.json'),{name:'agent-channel-desktop',type:'module',version});
let hooks;
if(withHooks){
  copy(hookFile);
  writeFileSync(join(plugin,'desktop-hook.mjs'), "import './src/adapters/codex-desktop/hook.mjs';\n");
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
copyFileSync(join(root,'src/adapters/codex-desktop/skills/agent-channel-desktop/SKILL.md'),join(skill,'SKILL.md'));
json(join(out,'.agents','plugins','marketplace.json'),{
  name:'agent-channel-local',
  interface:{displayName:'Agent Channel Local'},
  plugins:[{name:'agent-channel-desktop',source:{source:'local',path:'./plugins/agent-channel-desktop'},
    policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Productivity'}],
});
console.log(JSON.stringify({marketplace:out,plugin,version}));
