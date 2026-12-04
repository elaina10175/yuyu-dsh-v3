import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCapabilityConfig,capabilitiesFromConfig,DEFAULT_BILI_BRIDGE,DEFAULT_PROACTIVE,DEFAULT_WEB_SEARCH,validateBridgeConfig} from '../src/host/bridge-runtime.js';

const base={version:1,mode:'test-private',memoryEnabled:true,mediaEnabled:true,accountId:'wxid_fixture',generation:'g1',
 pythonPath:'C:/python/python.exe',dbRoot:'C:/db',accountDirectory:'wxid_fixture_dir',keysFile:'C:/keys.json',
 peers:[{chatType:'private',chatId:'wxid_fixture',displayName:'测试主人',alias:'fixture',focusPolicy:'foreground-allowed'}],
 vision:{enabled:true,model:'qwen3.8-flash',backend:'dashscope',baseUrl:'https://example.invalid/v1',maxPerTurn:3,cacheMinutes:10,screenshotChars:600}};

test('旧桥接配置获得联网搜索和 B 站默认值，面板补丁保留已有设置',()=>{
 const defaults=capabilitiesFromConfig(validateBridgeConfig(base));
 assert.deepEqual(defaults.webSearch,DEFAULT_WEB_SEARCH);
 assert.deepEqual(defaults.biliBridge,DEFAULT_BILI_BRIDGE);
 assert.deepEqual(defaults.proactive,DEFAULT_PROACTIVE);
 const first=applyCapabilityConfig(base,{webSearch:{allowGroup:false,timeoutMs:7500},biliBridge:{allowPrivateRead:false,refreshIntervalSec:180}});
 const second=applyCapabilityConfig(first,{webSearch:{enabled:false},biliBridge:{maxResultChars:600}});
 assert.deepEqual(capabilitiesFromConfig(second).webSearch,{...DEFAULT_WEB_SEARCH,enabled:false,allowGroup:false,timeoutMs:7500});
 assert.deepEqual(capabilitiesFromConfig(second).biliBridge,{...DEFAULT_BILI_BRIDGE,allowPrivateRead:false,refreshIntervalSec:180,maxResultChars:600});
 for(const [section,invalid] of [['webSearch',{extra:true}],['webSearch',null],['biliBridge',[]],['biliBridge',{refreshIntervalSec:3}]]){
  assert.throws(()=>applyCapabilityConfig(base,{[section]:invalid}),new RegExp(section));
  assert.throws(()=>validateBridgeConfig({...base,[section]:invalid}),new RegExp(section));
 }
});

test('3.3.9 and 3.4.0 bridge configs inherit Stage 2 settings and validate live partial updates',()=>{
 const legacyBili={enabled:true,allowPrivateRead:false,allowGroupRead:true,refreshIntervalSec:240,maxResultChars:900};
 const legacy={...base,biliBridge:legacyBili};
 assert.deepEqual(capabilitiesFromConfig(validateBridgeConfig(legacy)).biliBridge,{...DEFAULT_BILI_BRIDGE,...legacyBili});
 assert.deepEqual(capabilitiesFromConfig(base).proactive,DEFAULT_PROACTIVE);
 const patched=applyCapabilityConfig(legacy,{biliBridge:{dynamicsAllowedGroups:['fixture-group',' fixture-group ','other-fixture-group'],
  shareAllowedGroups:['fixture-group'],dynamicsPollIntervalSec:60,shareDedupeDays:30,shareMinScore:0,includeLink:false},
 proactive:{paused:true,quietStart:'12:00',quietEnd:'13:00',dailyOwnerCap:0,minIdleMinutes:1440,maxUnansweredStreak:5,groupDailyShareCap:3}});
 assert.deepEqual(patched.biliBridge.dynamicsAllowedGroups,['fixture-group','other-fixture-group']);
 assert.equal(patched.biliBridge.refreshIntervalSec,240);
 assert.equal(patched.biliBridge.allowPrivateRead,false);
 assert.equal(applyCapabilityConfig(patched,{proactive:{paused:false}}).proactive.minIdleMinutes,1440);
 const invalid=[['proactive',null],['proactive',{unknown:true}],['proactive',{enabled:'true'}],['proactive',{quietStart:'24:00'}],
  ['proactive',{quietEnd:'8:30'}],['proactive',{dailyOwnerCap:7}],['proactive',{minIdleMinutes:29}],['proactive',{maxUnansweredStreak:0}],
  ['proactive',{groupDailyShareCap:4}],['biliBridge',{dynamicsPollIntervalSec:3601}],['biliBridge',{shareDedupeDays:0}],
  ['biliBridge',{shareMinScore:21}],['biliBridge',{dynamicsAllowedGroups:[' ']}],['biliBridge',{shareAllowedGroups:[2]}],
  ['biliBridge',{shareAllowedGroups:Array.from({length:51},(_,i)=>`fixture-${i}`)}]];
 for(const [section,value] of invalid){
  assert.throws(()=>validateBridgeConfig({...legacy,[section]:value}),new RegExp(section));
  assert.throws(()=>applyCapabilityConfig(legacy,{[section]:value}),new RegExp(section));
 }
});

test('面板只能改识图开关，其余键一律拒绝',()=>{
 const next=applyCapabilityConfig(base,{vision:{enabled:false,maxPerTurn:5},mediaEnabled:false});
 assert.equal(next.vision.enabled,false);
 assert.equal(next.vision.maxPerTurn,5);
 assert.equal(next.vision.model,'qwen3.8-flash');
 assert.equal(next.mediaEnabled,false);
 assert.throws(()=>applyCapabilityConfig(base,{chatId:'wxid_other'}),/不接受修改/);
 assert.throws(()=>applyCapabilityConfig(base,{vision:{apiKey:'sk-live'}}),/视觉配置不接受/);
});

test('非法值在写盘前就被拒绝',()=>{
 assert.throws(()=>applyCapabilityConfig(base,{vision:{maxPerTurn:-1}}),/maxPerTurn/);
 assert.throws(()=>applyCapabilityConfig(base,{vision:{enabled:'yes'}}),/enabled/);
 assert.throws(()=>applyCapabilityConfig(base,{mediaEnabled:'false'}),/mediaEnabled/);
 assert.throws(()=>applyCapabilityConfig(base,null),/配置内容无效/);
});

test('自动经历开关与空闲分钟可配置，非法值拒绝',()=>{
 const next=applyCapabilityConfig(base,{memoryAutoEpisode:false,memoryEpisodeIdleMinutes:15});
 assert.equal(next.memoryAutoEpisode,false);
 assert.equal(next.memoryEpisodeIdleMinutes,15);
 assert.throws(()=>applyCapabilityConfig(base,{memoryAutoEpisode:'no'}),/自动经历开关/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryEpisodeIdleMinutes:0}),/1—60/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryEpisodeIdleMinutes:61}),/1—60/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryEpisodeIdleMinutes:1.5}),/1—60/);
});

test('成长记事开关可配置，非法值拒绝',()=>{
 const next=applyCapabilityConfig(base,{memoryGrowthEnabled:false});
 assert.equal(next.memoryGrowthEnabled,false);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGrowthEnabled:'yes'}),/成长记事开关/);
});

test('群记忆开关与预算可配置，越界拒绝',()=>{
 const next=applyCapabilityConfig(base,{memoryGroupEnabled:true,memoryGroupContextTurns:12,memoryGroupContextChars:900,memoryGroupRecallCharacters:300,memoryGroupAutoEpisode:true});
 assert.equal(next.memoryGroupEnabled,true);
 assert.equal(next.memoryGroupContextTurns,12);
 assert.equal(next.memoryGroupContextChars,900);
 assert.equal(next.memoryGroupRecallCharacters,300);
 assert.equal(next.memoryGroupAutoEpisode,true);
 assert.equal(applyCapabilityConfig(base,{memoryGroupEnabled:false}).memoryGroupEnabled,false);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGroupEnabled:'yes'}),/群记忆开关/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGroupContextTurns:31}),/0—30/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGroupContextChars:100}),/200—2000/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGroupRecallCharacters:1300}),/0—1200/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGroupAutoEpisode:1}),/群自动经历开关/);
});

test('群上下文统一预算与跨会话：已知键合并，未知键和越界拒绝',()=>{
 const next=applyCapabilityConfig(base,{groupContextBudgetChars:1200,memoryGroupMentionedContextTurns:2,memoryGroupActiveContextTurns:0,
   memoryGroupMentionedRecallCharacters:0,memoryGroupRecallCharacters:240,memoryGroupDedupeContext:false,
   crossTalk:{mode:'private-sees-groups',messages:2,chars:40}});
 assert.equal(next.groupContextBudgetChars,1200);
 assert.equal(next.memoryGroupMentionedContextTurns,2);
 assert.equal(next.memoryGroupActiveContextTurns,0);
 assert.equal(next.memoryGroupMentionedRecallCharacters,0);
 assert.equal(next.memoryGroupRecallCharacters,240);
 assert.equal(next.memoryGroupDedupeContext,false);
 assert.equal(next.crossTalk.mode,'private-sees-groups');
 assert.equal(next.crossTalk.messages,2);
 assert.equal(next.crossTalk.chars,40);
 // 只提交改动项时沿用已保存的值。
 const again=applyCapabilityConfig(next,{crossTalk:{messages:3}});
 assert.equal(again.crossTalk.mode,'private-sees-groups');
 assert.equal(again.crossTalk.messages,3);
 assert.throws(()=>applyCapabilityConfig(base,{groupContextBudgetChars:100}),/200—2000/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGroupMentionedContextTurns:31}),/0—30/);
 assert.throws(()=>applyCapabilityConfig(base,{memoryGroupDedupeContext:'yes'}),/去重开关/);
 assert.throws(()=>applyCapabilityConfig(base,{crossTalk:{mode:'everyone'}}),/off \/ private-sees-groups \/ all/);
 assert.throws(()=>applyCapabilityConfig(base,{crossTalk:{messages:9}}),/1—8/);
 assert.throws(()=>applyCapabilityConfig(base,{crossTalk:{chars:10}}),/30—200/);
 assert.throws(()=>applyCapabilityConfig(base,{crossTalk:{perChat:{'123@chatroom':{mode:'bad'}}}}),/单聊模式无效/);
});

test('群聊闸门：lifeState 与 wakeJudge 可通过面板保存，越界拒绝',()=>{
  const next=applyCapabilityConfig(base,{groupChat:{enabled:true,lifeState:true,wakeJudge:{mode:'rules+model',maxPerHourPerChat:3}}});
  assert.equal(next.groupChat.lifeState,true);
  assert.equal(next.groupChat.wakeJudge.mode,'rules+model');
  assert.equal(next.groupChat.wakeJudge.maxPerHourPerChat,3);
  assert.equal(next.groupChat.wakeJudge.minChars,4,'没提交的子项沿用默认值');
  // 关回默认：只传 mode，其余子项保持上一步存下的值不受影响。
  const back=applyCapabilityConfig(next,{groupChat:{lifeState:false,wakeJudge:{mode:'rules'}}});
  assert.equal(back.groupChat.lifeState,false);
  assert.equal(back.groupChat.wakeJudge.mode,'rules');
  assert.throws(()=>applyCapabilityConfig(base,{groupChat:{lifeState:'yes'}}),/lifeState 必须是布尔值/);
  assert.throws(()=>applyCapabilityConfig(base,{groupChat:{wakeJudge:{mode:'model'}}}),/rules 或 rules\+model/);
  assert.throws(()=>applyCapabilityConfig(base,{groupChat:{wakeJudge:{unknown:1}}}),/不接受 unknown/);
  assert.throws(()=>applyCapabilityConfig(base,{groupChat:{nope:1}}),/群聊配置不接受 nope/);
});

test('会话轮转与工具裁剪：已知键合并默认值，未知键和越界拒绝',()=>{
 const next=applyCapabilityConfig(base,{sessionRotation:{enabled:true,maxTurns:10},toolPrune:{enabled:true}});
 assert.equal(next.sessionRotation.enabled,true);
 assert.equal(next.sessionRotation.maxTurns,10);
 assert.equal(next.sessionRotation.maxChars,60000);
 assert.equal(next.sessionRotation.summaryEvery,30);
 assert.equal(next.toolPrune.enabled,true);
 // 面板只提交改动项时，其余项沿用已保存的值。
 const again=applyCapabilityConfig(next,{sessionRotation:{summaryEvery:5}});
 assert.equal(again.sessionRotation.maxTurns,10);
 assert.equal(again.sessionRotation.summaryEvery,5);
 assert.throws(()=>applyCapabilityConfig(base,{sessionRotation:{maxTurns:0}}),/1–200/);
 assert.throws(()=>applyCapabilityConfig(base,{sessionRotation:{maxChars:999}}),/1000–400000/);
 assert.throws(()=>applyCapabilityConfig(base,{sessionRotation:{nope:1}}),/不接受 nope/);
 assert.throws(()=>applyCapabilityConfig(base,{toolPrune:{enabled:'yes'}}),/布尔值/);
 assert.throws(()=>applyCapabilityConfig(base,{toolPrune:{nope:1}}),/不接受 nope/);
});

test('Phase2/3 新能力：privateChat / closure / groupPolicy / localFilter / maxContextTokens 可合并与校验',()=>{
 const next=applyCapabilityConfig(base,{
  privateChat:{toolReplies:false},
  closure:{enabled:true,requireNoOpenQuestion:false,cooldownMs:300000},
  groupPolicy:{enabled:true,smallGroupMaxMembers:12,activeMessagesPer10Min:20,overrides:{'123@chatroom':'large'}},
  localFilter:{enabled:true,dryRun:true,minTextChars:3,maxSoftPerMinute:6},
  sessionRotation:{enabled:true,maxContextTokens:120000},
 });
 assert.equal(next.privateChat.toolReplies,false);
 assert.equal(next.closure.requireNoOpenQuestion,false);
 assert.equal(next.closure.cooldownMs,300000);
 assert.equal(next.groupPolicy.smallGroupMaxMembers,12);
 assert.equal(next.groupPolicy.overrides['123@chatroom'],'large');
 assert.equal(next.localFilter.dryRun,true);
 assert.equal(next.sessionRotation.maxContextTokens,120000);
 assert.throws(()=>applyCapabilityConfig(base,{privateChat:{toolReplies:'yes'}}),/布尔值/);
 assert.throws(()=>applyCapabilityConfig(base,{privateChat:{nope:1}}),/不接受 nope/);
 assert.throws(()=>applyCapabilityConfig(base,{groupPolicy:{smallGroupMaxMembers:1}}),/超出/);
 assert.throws(()=>applyCapabilityConfig(base,{localFilter:{maxSoftPerMinute:999}}),/超出/);
 assert.throws(()=>applyCapabilityConfig(base,{closure:{cooldownMs:500}}),/超出/);
 assert.throws(()=>applyCapabilityConfig(base,{sessionRotation:{maxContextTokens:100}}),/20000–2000000/);
});

test('Option C：memorySharing 合并、去重与越界校验',()=>{
 const next=applyCapabilityConfig(base,{
  memorySharing:{
   ownerUnified:true,
   ownerRecentBridge:true,
   ownerRecentHours:6,
   ownerRecentItems:5,
   trustedChats:[' 123@chatroom ','wxid_friend','123@chatroom'],
  },
 });
 assert.equal(next.memorySharing.ownerUnified,true);
 assert.equal(next.memorySharing.ownerRecentBridge,true);
 assert.equal(next.memorySharing.ownerRecentHours,6);
 assert.equal(next.memorySharing.ownerRecentItems,5);
 assert.deepEqual(next.memorySharing.trustedChats,['123@chatroom','wxid_friend']);
 const partial=applyCapabilityConfig(next,{memorySharing:{ownerRecentHours:2}});
 assert.equal(partial.memorySharing.ownerUnified,true);
 assert.deepEqual(partial.memorySharing.trustedChats,['123@chatroom','wxid_friend']);
 assert.equal(partial.memorySharing.ownerRecentHours,2);
 assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{nope:1}}),/不接受 nope/);
 assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{ownerUnified:'yes'}}),/布尔值/);
  assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{ownerRecentHours:0}}),/1—24/);
 assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{ownerRecentItems:9}}),/1—8/);
 assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{trustedChats:Array.from({length:51},(_,i)=>'c'+i)}}),/50/);

 const bridgeNext=applyCapabilityConfig(next,{
  memorySharing:{
   trustedRecentBridgeChats:[' 123@chatroom ','123@chatroom','999@chatroom'],
   trustedRecentBridgeMode:'overlap-only',
  },
 });
 assert.deepEqual(bridgeNext.memorySharing.trustedRecentBridgeChats,['123@chatroom','999@chatroom']);
 assert.equal(bridgeNext.memorySharing.trustedRecentBridgeMode,'overlap-only');
 assert.deepEqual(bridgeNext.memorySharing.trustedChats,['123@chatroom','wxid_friend']);
 const bridgeKeep=applyCapabilityConfig(bridgeNext,{memorySharing:{ownerRecentHours:3}});
 assert.deepEqual(bridgeKeep.memorySharing.trustedRecentBridgeChats,['123@chatroom','999@chatroom']);
 assert.equal(bridgeKeep.memorySharing.trustedRecentBridgeMode,'overlap-only');
 assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{trustedRecentBridgeMode:'invalid'}}),/overlap-or-recent 或 overlap-only/);
 assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{trustedRecentBridgeChats:[123]}}),/只接受非空字符串/);
 assert.throws(()=>applyCapabilityConfig(base,{memorySharing:{trustedRecentBridgeChats:Array.from({length:51},(_,i)=>'g'+i)}}),/50/);
});

test('3.3.2 groupObserver 后台记忆提炼字段规范化与越界拦截',()=>{
 const next=applyCapabilityConfig(base,{
  groupObserver:{
   memoryExtractEnabled:true,
   memoryExtractMinMessages:24,
   memoryExtractIdleSec:420,
   memoryExtractMinIntervalSec:900,
   memoryExtractMaxDailyCalls:45,
  },
 });
 assert.equal(next.groupObserver.memoryExtractEnabled,true);
 assert.equal(next.groupObserver.memoryExtractMinMessages,24);
 assert.equal(next.groupObserver.memoryExtractIdleSec,420);
 assert.equal(next.groupObserver.memoryExtractMinIntervalSec,900);
 assert.equal(next.groupObserver.memoryExtractMaxDailyCalls,45);
 assert.throws(()=>applyCapabilityConfig(base,{groupObserver:{memoryExtractEnabled:'yes'}}),/布尔值/);
 assert.throws(()=>applyCapabilityConfig(base,{groupObserver:{memoryExtractMinMessages:3}}),/超出 8—80/);
 assert.throws(()=>applyCapabilityConfig(base,{groupObserver:{memoryExtractIdleSec:30}}),/超出 60—3600/);
 assert.throws(()=>applyCapabilityConfig(base,{groupObserver:{memoryExtractMinIntervalSec:60}}),/超出 120—7200/);
 assert.throws(()=>applyCapabilityConfig(base,{groupObserver:{memoryExtractMaxDailyCalls:250}}),/超出 1—200/);
});
