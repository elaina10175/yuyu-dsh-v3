import {writeSync} from 'node:fs';
import {bootNativeHost} from '../../scripts/lib/native-host.mjs';
import {hostImport} from '../../scripts/lib/paths.mjs';
const root=process.argv[2];
const ctx=await bootNativeHost(root);
const {createUserMessage}=await hostImport('@deepseek-ai/dsh-llm');
const created=await ctx.yuyu.createTrial();
const agent=ctx.agents.get(created.sessionId);
agent.inject(createUserMessage({content:[{type:'text',text:'冷态待交接消息'}],source:{kind:'user',rpcId:'cold-pending'}}));
await ctx.sessions.flush(agent.session);
writeSync(1,JSON.stringify({sessionId:created.sessionId})+'\n');
// 本夹具故意模拟进程直接退出；不执行会清 inbox 的正常 teardown。
process.exit(0);
