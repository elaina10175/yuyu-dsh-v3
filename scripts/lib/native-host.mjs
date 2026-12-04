import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { project, dshRequire, hostImport } from './paths.mjs';

export async function bootNativeHost(root,{extraEntries=[],compressionOwner,groupPreset=false,regularGroupPreset=false,hostModule=path.join(project,'src/host/index.js'),agentModule=path.join(project,'src/agent/index.js'),defaultModel={provider:'yuyu-fixture',model:'fixture'}}={}) {
  mkdirSync(root,{recursive:true});
  process.env.DSH_HOME=path.join(root,'home');
  const req=dshRequire();
  const row=(id,pkg,config)=>({id,name:pathToFileURL(req.resolve('@deepseek-ai/'+pkg)).href,...config?{config}:{}});
  const entries=[
    row('llm','dsh-llm'),row('session','dsh-session'),row('projections','dsh-session-projection'),
    row('typert','dsh-typert-registry'),row('prompt','dsh-system-prompt',{personaPrefix:'普通工作助手'}),
    row('tools','dsh-tools',{mode:'native'}),row('agents','dsh-agent'),
    row('loop','dsh-agent-loop',{agents:[]}),row('default-model','dsh-agent-default-model',defaultModel),
    row('filesystem','dsh-fs-local'),row('working-directory','dsh-working-directory'),row('commands','dsh-commands'),
    row('attachment','dsh-attachment-local',{dshHome:path.join(root,'home')}),
    row('persistence','dsh-session-persistence-jsonl',{root:path.join(root,'sessions'),compression:'none'}),
    row('query','dsh-session-query-sqlite',{path:':memory:',openAt:'never'}),
    row('storage','dsh-storage'),row('storage-json','dsh-storage-json',{root:path.join(root,'storage')}),
    row('storage-domain','dsh-storage-domain',{backend:'json'}),row('workspace','dsh-workspace'),
    row('remote-access','dsh-api-remote-access'),
    {id:'fixture',name:pathToFileURL(path.join(project,'tests/fixtures/native-model.mjs')).href},
    row('presets','dsh-agent-preset-registry',{default:'ordinary',}),
    row('preset-ordinary','dsh-agent-preset',{id:'ordinary',name:'ordinary',plugins:[]}),
    row('preset-yuyu','dsh-agent-preset',{id:'yuyu-v3',name:'羽羽',plugins:[{id:'persona',name:pathToFileURL(agentModule).href,config:{compressionOwner}}]}),
    ...(groupPreset?[row('preset-yuyu-group','dsh-agent-preset',{id:'yuyu-v3-group-test',name:'羽羽（测试群）',
      plugins:[{id:'persona',name:pathToFileURL(path.join(project,'src/agent/index.js')).href,config:{memoryTools:false}}]})]:[]),
    ...(regularGroupPreset?[row('preset-yuyu-regular','dsh-agent-preset',{id:'yuyu-v3-group',name:'羽羽（常规群）',
      plugins:[{id:'persona',name:pathToFileURL(agentModule).href,config:{memoryTools:false,groupConversation:true}}]})]:[]),
    row('controller','dsh-api-session-controller',{nativeOpen:false}),
    {id:'yuyu-host',name:pathToFileURL(hostModule).href,config:{workspacePath:root}},
    ...extraEntries,
  ];
  const config=path.join(root,'cordis.yml');writeFileSync(config,JSON.stringify(entries,null,2));
  const {boot}=await hostImport('@deepseek-ai/dsh-app-boot');
  return boot('yuyu-offline-p0',config,[]);
}
