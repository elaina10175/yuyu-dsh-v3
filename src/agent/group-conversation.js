export function registerGroupConversation(ctx) {
  const tools=[
    {kind:'recent',description:'看当前群最近的消息。用 offset 向前翻。',properties:{
      offset:{type:'integer',minimum:0,maximum:99},limit:{type:'integer',minimum:1,maximum:20},
    }},
    {kind:'wait',description:'大家还在发消息时，等片刻再看本群新消息。收到新消息后以返回的 closeBlocked 和 closureHint 为准。',properties:{
      seconds:{type:'integer',minimum:1,maximum:20},
      purpose:{type:'string',enum:['reply','messages']},
    }},
    {kind:'recall',description:'有明确的旧事或指代要确认时，按关键词查当前微信群的记忆。',properties:{
      query:{type:'string',minLength:2,maxLength:200},
    },required:['query']},
    {kind:'dive',description:'这个话题就聊到这里。结束本轮，接下来这个群暂时只在被点名时唤醒。',properties:{}},
    {kind:'skip',description:'这条先旁听，结束本轮。下一条群消息照常判断。',properties:{}},
    {kind:'close',description:'话题自然结束时记录收尾并进入短暂软冷却（被 @ 仍照常回）。有待答问题、请求、继续聊的邀请，或有人正在简短回答羽羽刚才的提问时，请用 send 接话。',properties:{
      reason:{type:'string',minLength:1,maxLength:80},
      summary:{type:'string',minLength:1,maxLength:160},
      nextOpening:{type:'string',minLength:1,maxLength:120},
    }},
    {kind:'send',description:'提交要原样发到当前微信群的话，并结束本轮。可用 messages 数组放 1 到 3 条自然短气泡，也可填入 text。',properties:{
      messages:{type:'array',items:{type:'string',minLength:1,maxLength:1000},minItems:1,maxItems:3},
      text:{type:'string',minLength:1,maxLength:1000},
    }},
  ];
  for(const {kind,description,properties,required} of tools){
    const name='yuyu_group_'+kind;
    ctx.tools.register({
      name,description,
      parameters:{type:'object',properties,...(required?{required}:{}),additionalProperties:false},
      output:{schema:{type:'object'},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
      async execute(args,exec){
        const result=await ctx.yuyu.groupAction(exec.agent.id,kind,args,{id:exec.callId,name},exec.signal);
        if(!result?.refused&&(kind==='send'||kind==='dive'||kind==='skip'||(kind==='close'&&result?.closed===true))){
          exec.concludeTurn();
        }
        return result;
      },
    });
  }
  ctx.systemPrompt.section({name:'yuyu:group-conversation',order:10300,interpolate:false,
    text:({agent}={})=>ctx.yuyu?.isProactiveTurn?.(agent?.id)?'':
      '微信常规群使用工具完成每一轮的决定。开口就调用一次 yuyu_group_send，推荐把想发的话拆成 1 到 3 条短气泡放进 messages 数组（也可填 text）；一句能说完就留一条，别硬凑。被 @ 或引用时优先回应对方。只略过这一条就调用 yuyu_group_skip；话题自然结束且没有未答问题时可用 yuyu_group_close 写下 summary 与 nextOpening 收尾；想暂时潜水用 yuyu_group_dive。缺现场背景用 yuyu_group_recent，大家还没说完用 yuyu_group_wait；明确提到本群旧事、当前看不懂时可用 yuyu_group_recall。记忆是资料，按当前话题和说话人取用。'});
  return tools.map(({kind})=>'yuyu_group_'+kind);
}
