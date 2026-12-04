// 羽羽面板（UI-B）：纯白浅色风、统一 1.75px 线性图标与清晰分组工作台。
// 约束（HANDOFF §11）：只用已有接口；不伪造统计；unknown 不算失败；不提供一键重发；
// 旧 status 响应不能覆盖刚完成的操作结果。样式使用实际存在的主题 token 与作用域轻量变量。
window.__ModuleLoader__.load({id:'@yvyv/dsh-plugin-yuyu',factory:require=>{
  const React=require('react'),h=React.createElement;

  const YUYU_AVATAR='data:image/webp;base64,UklGRnYOAABXRUJQVlA4IGoOAABwNACdASqAAIAAPlUijUSjoiEYCoWgOAVEsoBprEwJfUEQz7eLne9OqlSPuzvT8kPuv3H45nWfmJ/Lfv3+/85O9/5d6gXtb/Yb4aAL649+nqWeIf+f7gH5g+t//G8Kf8H/vPYC/n/93/7/qc56PqP2Df1561H7wez3+4TeJi/ue4A/K7wl7rdByT8fvNO5eQjR6//yml2O5RNXByUWpepzEsYwW6G7+gSGNIYf0GWjIjhxpLECLcfYfWCwcVnxzCOzGs4GMATlGQdkY+1sQ/5oXvlLsDZJCED01jcRkpIN3s4DgPw4hZhsLxRGKf/1d3iZmRf5ut2bFJFfbxR5+qdORXT1XhL8n7udulQ+lG2UXn7FTL04XptkxbdUDoLzSf+kTpe6I08w2OhJ/74kuzgvf9FJLOmvy80UeoqmgAI05GbP4AaJHOeySA/nbInVpbkWjAmWwKMfiO2GlR9HrYHu2a+tIXq+RArWqMYE1ZloolP+QKqFK6HvMGDwG9p2ejX1icQxzifit+nTFzh8xP9WhS5vaO2oRvGnm1BJjmrrwzcOOK9PR56wJDK/AAD+/t15prVr9V/zLewRVjbwx/8xND5msJCkHMadfDP8H30QMoTsnVUxChJbiX84nLhVK1VGew0aSroJfJ/M7GvU9jake2umIK+4ZHbd+g9umXQNkAJ+4Z9LYQyThwrhXuTrMZ98ughZ3iZWTugIXRGUia7NGAZMNQzMCM14Te/1uu6NOwqXyJ2ywxfc+31/wArS2on/xr9IUrLUXPXapgAwZUZvmwIDM3lLglar/YtPXVSDfvhTZdo1qcFk96C7VlOlhDGk0A1334bJF9k1/c0EGF0mJUeiXlpGidGnNGTbJzk/cPQ5Pdcs1nroqImNg+Go9TlDqIsElfgnXt+IGLz/r1bugkW41+EYZ7G0sCbp2N12uMSNkIY2W1iq+oUWtRtbOjBXnqq4hF3A81X0OUuDEv+6s8JcLgeDC93k4r/GrMcGXPyUFFiOX4vcAJnkpetpdgErauTZvC/tfz3Qm7hNTnRIwNkmqGBg39IE76MHXrLmcuM6carnRmm/hh47A2KM8SQa9ktb6i8ro1AzHRbzHJft0B8vUS9J/F2IzW6GotChxTTGJAwgBaTbkx5s6dxFd3/CJJ3YXShvb4zsI9TbfZXfv8igW0MQLtDNU/2qD8ZH5BPYQuQFQQgcMdqT2V0+HgwlNwXmiRpdbiw/SbtWRFX0IBcJrReXCHVTnkJjOYmF7ypo2FWRQ1mEyp43CIxQUTbQVZucJ8O79MzJO9b69G7NiEIwOsuu1JNH7lN4k72gFE+6aKbqWqUW151N5hdEhnqORtlJ1Dsroyg3vX1HkwRgm2iOT9Wu0bQV2Mo8DbWmNk5VHJ9wNToxmefS/4qDgiyi7bloA9pVqxLbpc++wOXXYcdMCfaQmjC7qGT7Gg+4EURmV+tmZACg/2wt1Vp2WUw17kbeNB73SAbYepeEI0VNUCn3/FCVk5k+o4CBuE4b3FNypXqUQb/sBPFrzfa6fLGRUwZRHiR3cityOMT8a7VqIr/8RmoPDPPV9Cf8QY5HpO6UgHkm+uFaeC1n2pZ6HBklnJBHaKI1C1EVx2CuYlGswRmMvwVAI0mC4Wm5NsAECwd/8R6wuTsMFTaGALfERAJzsuivf9fidq5UDwy+kFd+qZBQW5DCGbBCFF09kEHQRVte/8LbcJKtLm+vfUcbl6/UndTyZph7+Ndpr/JQC9RnuE+sGYVbDYGOihCc5tfJri0nP6LVxexPTKMsDvXgxFeru5/jDb1nfaokKs+IXWPVr74hzofuEgn6voimufZF0HcqM+RAa5+1mKLSP78/2/GnHn2Dny7B8pxsGjXoMFS8p90sa01Fv9nvIgHbrSWPw9embTRnwuwq6SKF+HuVJU0x1DuvwTrviAmtloySIzS+IO/+XEICYvYxmU6yX3EMFYmu/JseAHuLyDpqFirC/tzg7hExtBmLho1qLMW/UzlL74qRMGTgG8/zRaCdC7DbvSkMddnnKIwkQwyYLXKifVbA1Ybm9nM99YmpMNDAMC3oCXgcSOuPtvMGM0fF1NWwLj928ZpoHSSPeNyzwuk8s8Kb/5my+M+/kgt8wWqdahkNib+DSDKp20vDFk1TJw5d7VZwJSJHCUwpVzeazb7YPXNe0gXk7Ja2Mx1E29HvLg7eLR1mgb4HluZyPdrv3yc7J6SprFhJttDPYDmm2byCk9R75xi1QuHRm4CiFXuIqvGuwpXXoBgqJvjCAyEv9dFsRuhILcD8Id69W/4h957aWq1gAxdDcC+60zKtZanE+kh1ky8RJgVtMQF4rGHYYVr4BRZd1c7uxZxM205kRL40ANQynYnDlSDc/g4aLvFpllVYuimYLYu3RxqKn/6o31Nyr/CuMqtgw4ouGKryQZYvLaqdUCY2Na6T+C28NGLxmQE42NcB7WF3+b8PQLgOyVrNllOpjjHLT1r/+wv6Fr70vaZyzeaSg5q7GU8i6VysY51Q9RVPz0GToHJslcmuml6g0ZEmxUnO9+dTgVnZpGu0NFGD6XqfoZ414hsQI7iWcpqeVwslrYlJHIf6KFoCm0emkWG9BB/cGOlrLvz3sVZyBBm5p+vB3nl6E7rcFxHpkRqNaGH2GjbHqg7GaA8FG3OaSqH7XlXcoyefbPcVzj8DFrqwe2+rEHtoi9xYIwsMpNF2Xzd27ddOMEdNSFNRdPUsr7LRnMHMDcVrwP5F942BKb7SeBApIHkamgDKdHAX9pps8auvrol3n+txcOsdKjLXMRUyRStu8/zKkd/233s+42RsWjMItdXZs3FocOpfVRLZ/eoOysnUE1PpjImPyVxLnhEqdeY7VhjnedydDDgJgLPnVjX1uI+kWnT8NkZVvC9DJjJaIOLfNz5jE28QK7YmMokQnB3j4+eOs4kyhEgvHIqurJ3xZiqhY2xN/acXwh7kuLTl6f1iI8i7+0nIabaKwOlc6wGwrFkQTA4GYJ/dfvpDB8FhCW8/2SMj1ju/7tsVGvWAkth6sdgdpLUYTaALvlzQVyy/gL9lvKnlus/0ULDz4IaFQ0VifBsrAhiWkhjgRRO7qTMr2K7YgzBMr86rdvCLD4el0IgH1RpjQV4wxLqzw6Or9o3+Sp+pSUoZ3YbgA0L7bIB8yplr+4H5X0mWv0EoIUz6fJpeSt6fsKDh8MGliL4KKKmJOO+Oz9t2kLB5YJIuSK2D/5X/hncn/6xAgGRgo7Dmb+7INHZLhCdi/C7VMB7J0+6qSQo0VzYJOYXM/jgfAwD1qV3qIFj1AqaVsxzJcf0fLqZb5mVVoLkJZTJLaEFVLuOJEGYealW7L8aB/KuCbMXUIJfXlwj+LKXFe8lJcEqXiX8WO1QZBcqpQ2rNPmYeR+CzjlupremEp91ZCRlP4JN7RFaDvRCM7JcNJOAqRnInt2DS7jyJsV+059BnVsC5ePtCjPurMK3MA3/GBop4Jb7hRlcr7fLIhI0PI8lbFsQ624nXjzZ+PDnFd6zjMK2RYsf0YOjWLVSOgHUA3YJrXutoBKB10JpMGh+aF007WxCcul41WMrIgYMYTSCpxgJvZmTFd3PwMnxgHtFjqVlvk7X7Fy5bt4tgdT4ilaaMcNQlcvQpJKj32IuOl+5Nyi6vBmsvSfY7F7Uvr8gg41MG0PfRRTZT8QgF4GhLKbPJm7lc5gIE65ae+fLr0h0u+0ntOOKqPjZke7Jb8/r7Nj35tKwDvvHMwv6raMkb7gbL1N9pI1og29pHUvZUmhs2WrTIvAAFE/IsZZJQ0Vc0K5VLMHl+wfphx3/jinwC00LViwzIoFzLGxE4SQGwQadipU8FP6Uq/GFIVFOCYvPIQI/fXRsfy0tSU8jK8tru9CUvUD3Lq2mdCaVkIj51TDIZcIwtwVzbaWpOVdp4fVHznuhfhYJU9xDlbOvuza8taE7coe/76EtwG5vgIguNHHy8OokOjipGUiSIu2ReLvFPPImURqTyc/1LYy4xqEiSrmTph7aum9qk71moWHXgXnyq6rfa8hXUyyrYZ6KVSM9QSeHbyTv8nHa9jsg2lL/zSKOw/ssI1tgKXD50AnTgWqEYm0c1wJ5NEZx/HAORd9KSr7azHVmBnOZDoA/w25qMU4EirV8dzBZu4ekLDN2e5hLthAbdwef7czxn9Y5unNMguwETXfOA42rfIgkLzkU+jdMBfOhbj9lIGRCt4HwapjNTE+lDq0zpwjb6ceEJ/5YJPctzTKyDFigXwakf1wVBLsRoFnZmG8ovSBfsbwMwIF5hER0aXVjNSLuaQgAfomxx+FH+Lhvm0YwQ4RSMmQRugsF/VgI3MsUMk1KDHgbQlHyXFqYMEYGsErnK8yJ+9O0Qyg70TmC4sBryrqD0QAWdujH+8eUIbNKL5jbvvGjuITN0Ib3hPxh8XMUQpI6F5GeoHJWgiEwCpkxrFuWprjel0rZ3+WrEXvI7b/olRQmvphTCW6kmi1kb4kFDHwedCQgY4kxY+fr3kAXwrrCVQfUzX/j+NsUo5whNg/f/sHRdvUHU6irmsXx/teAOHNmpgtWMA8XD+NF3VVS7TVzcxffAi86NNcdegycQcfJdJ//fTvAEfSXF7/K6ok9q7bwwvn9AsExPfEplyx7G6j/E/wwuUiGV+AaMvnmPsyVh7gv1mbaX+45oVAGvQizmT0USFGXd6/rlghmPoqSKK7RDRZH3ZixryurkYb9nLqkRxwf5f8OPvl85r8IeUD/wZB1/m0b06hlJkW47HbmNNl+xKSlA5l3O8S5JeEaeKz+eUceEWcx3aHC2ZE4j+euG8AbDwJkhdGqnW4+xO5uWy0XjQqOaJMTra327PN25t0ZkuBexxMp6UtA6EVNHUS2PPQyT4G99PGlSpocmEv5J+N0v11hVBhF3F8BBu80sQAA=';

  // ---------------------------------------------------------------- 文案与映射
  const runtimeStates={ready:'运行中',starting:'正在启动','loading-ui':'正在准备微信',stopped:'已暂停',stopping:'正在停止','worker-stopped':'微信连接已停止',disabled:'未配置私聊','source-unavailable':'消息读取暂不可用','queue-capacity':'入站队列已满','storage-capacity':'缓存空间已满'};
  const outStatus={pending:'待发',leased:'正在核对目标',executing:'正在发送',confirmed:'已确认',unknown:'发送结果待核对',failed:'失败',expired:'已过期',cancelled:'已取消'};
  const inboundState={received:'已收到',processing:'正在生成',ignored:'已跳过',failed:'处理失败',expired:'入站已过期','outbox-created':'已生成回复'};
  const problems={'blocked:uia-unavailable':'微信聊天界面不可用','blocked:profile-unavailable':'无法核对微信名片','blocked:dialog-open':'微信里有其他弹窗','blocked:account-mismatch':'微信登录账号不一致','blocked:target-mismatch':'当前聊天与授权目标不一致','blocked:foreground-unavailable':'微信暂时无法显示在前台','blocked:draft-busy':'输入框里已有草稿','blocked:fullscreen':'前台正在全屏，等待可发送时机','blocked:source-unavailable':'消息数据库暂不可用','blocked:ui-guard':'操作前核对未通过','blocked:group-anchor-unavailable':'群聊锚点消息已滚出视口','blocked:group-window-unverified':'群聊窗口核对未通过','blocked:group-chat-unavailable':'打不开目标群聊','blocked:popup-open':'微信里有弹窗需要先关掉','blocked:source-changed':'原消息已撤回或被改，已取消回复','blocked:ValueError:source-observation-identity-conflict':'消息观察记录冲突，已暂停推进','blocked:ValueError:':'内部数据校验异常','blocked:RuntimeError:':'桥接同步暂时受阻','source-unavailable':'消息读取暂不可用','queue-capacity':'入站队列已满','storage-capacity':'本地传输缓存已达上限','worker-stopped':'微信连接已停止','worker-start-failed':'微信连接未能启动','worker-start-timeout':'微信连接启动超时','dispatcher-error':'会话处理暂时中断'};
  const problemText=code=>{
    if(code==='blocked:memory-source-changed')return '历史来源已撤回或被改，已阻止本次发送';
    if(!code)return null;
    if(problems[code])return problems[code];
    const keys=Object.keys(problems);
    for(let i=0;i<keys.length;i++){const key=keys[i];if(key.endsWith(':')&&code.startsWith(key))return problems[key];}
    return '当前步骤暂时无法完成';
  };
  const visionError=code=>{
    if(!code)return null;
    if(code==='unauthorized')return 'Key 无效或没有看图权限';
    if(code==='network')return '视觉服务网络不可达';
    if(code==='too-large')return '图片超过 8MB，未发给视觉模型';
    if(String(code).startsWith('wxgf'))return '图片是微信自有格式，转码失败';
    if(code==='timeout')return '视觉服务超时';
    if(String(code).startsWith('http-'))return '视觉服务返回 '+String(code).slice(5);
    return code;
  };

  // 群聊闸门给的是原因码，面板要能回答「她刚才为什么没接这一句」。
  const wakeReasonText={mentioned:'有人 @ 了她',quiet:'群静默期',engaged:'接着刚才的话',followup:'正文提到了她','talking-to-others':'在跟别人聊（点了别人的名）','not-addressed':'不是在跟她说话','free-chat':'按概率主动接话',disabled:'群聊接话未开启',master:'主人发言',named:'名字被提到',silence:'被要求安静','question-mark':'单发问号','cold-limit':'主动接话十分钟额度用完',pat:'被拍了拍',directed:'被点名说两句',
    'closure-cooldown':'刚才自然收尾，暂不主动接话','large-group-quiet':'大群安静策略（只回 @）',
    'local-filter:junk':'本地漏斗：水贴/纯表情','local-filter:too-short':'本地漏斗：太短不接','local-filter:recent-soft-window':'本地漏斗：刚问过','local-filter:soft-rate-limit':'本地漏斗：软唤醒频控',
    // dev.79：两段式闸门的模型段
    'model-wake':'模型判断是在跟她说话','model-wake-pending':'正在问模型','model-wake-refused':'模型判断不是在跟她说话','model-wake-unclear':'模型没给明确结论，按不接','model-wake-failed':'问模型失败，按不接','model-wake-timeout':'问模型超时，按不接','model-wake-no-key':'没有模型 key，只走规则','model-wake-throttled':'问模型太频繁，这次不问','model-wake-http-401':'模型 key 无效','too-short':'太短，不值得问模型','too-long':'太长，不值得问模型'};
  const quotaReasonText={'quota-minute':'超出每分钟上限','quota-ten-minutes':'超出十分钟上限','quota-hour':'超出每小时上限','quota-global':'超出全局每分钟上限'};
  const wakeText=code=>code?(quotaReasonText[code]??wakeReasonText[code]??code):'—';

  // lastProblem 是「最近一次异常」，不是「现在还卡着」。
  // 微信库读取每 20—40 秒会有一次瞬时失败（WAL 尾部不完整），下一轮就自愈；
  // 只有「读微信库」这一种会自己好的异常需要判断现在是否还在受影响。
  const problemLive=data=>{
    const problem=data?.lastProblem;
    if(!problem)return false;
    if(problem.code==='source-unavailable'){
      return(data?.health?.consecutiveReadFailures??0)>0||(data?.state??'')==='source-unavailable';
    }
    return true;
  };

  // ---------------------------------------------------------------- 纯工具
  const fmtTime=value=>value==null?'—':new Date(value).toLocaleString();
  const fmtAgo=sec=>{
    if(sec==null)return '—';
    if(sec<60)return Math.max(0,Math.round(sec))+' 秒前';
    if(sec<3600)return Math.round(sec/60)+' 分钟前';
    return Math.round(sec/3600)+' 小时前';
  };
  const call=async(action,extra,signal)=>{
    const response=await fetch('/api/yuyu/manage',{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1'},body:JSON.stringify({action,...extra??{}}),signal});
    const value=await response.json();
    if(!response.ok){
      const msg=(value.error??'请求失败')+(value.hint?'（'+value.hint+'）':'');
      throw new Error(msg);
    }
    return value;
  };

  // ---------------------------------------------------------------- 统一线性图标系统（1.75px stroke）
  const ICON_PATHS={
    feather:[
      ['path',{d:'M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z'}],
      ['line',{x1:16,y1:8,x2:2,y2:22}],
      ['line',{x1:17.5,y1:15,x2:9,y2:15}]
    ],
    overview:[
      ['rect',{x:3,y:3,width:7,height:7,rx:1.5}],
      ['rect',{x:14,y:3,width:7,height:7,rx:1.5}],
      ['rect',{x:14,y:14,width:7,height:7,rx:1.5}],
      ['rect',{x:3,y:14,width:7,height:7,rx:1.5}]
    ],
    sessions:[
      ['path',{d:'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'}]
    ],
    memory:[
      ['path',{d:'M12 3l1.9 5.2L19 10l-5.1 1.8L12 17l-1.9-5.2L5 10l5.1-1.8L12 3z'}],
      ['path',{d:'M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z'}]
    ],
    growth:[
      ['path',{d:'M7 20h10'}],
      ['path',{d:'M12 20v-9'}],
      ['path',{d:'M12 13c-4 0-6-3-6-6 3.5 0 6 2 6 6z'}],
      ['path',{d:'M12 11c0-3.5 2.5-6 6-6 0 3.5-2 6-6 6z'}]
    ],
    diary:[
      ['path',{d:'M2 4.5A2.5 2.5 0 0 1 4.5 2H11a1 1 0 0 1 1 1v17a1 1 0 0 1-1 1H4.5A2.5 2.5 0 0 0 2 21V4.5z'}],
      ['path',{d:'M22 4.5A2.5 2.5 0 0 0 19.5 2H13a1 1 0 0 0-1 1v17a1 1 0 0 0 1 1h6.5a2.5 2.5 0 0 1 2.5 2.5V4.5z'}]
    ],
    settings:[
      ['line',{x1:4,y1:21,x2:4,y2:14}],['line',{x1:4,y1:10,x2:4,y2:3}],
      ['line',{x1:12,y1:21,x2:12,y2:12}],['line',{x1:12,y1:8,x2:12,y2:3}],
      ['line',{x1:20,y1:21,x2:20,y2:16}],['line',{x1:20,y1:12,x2:20,y2:3}],
      ['line',{x1:1,y1:14,x2:7,y2:14}],['line',{x1:9,y1:8,x2:15,y2:8}],['line',{x1:17,y1:16,x2:23,y2:16}]
    ],
    wechat:[
      ['path',{d:'M8.5 14.5A5.5 5.5 0 1 1 14 9'}],
      ['path',{d:'M3 16l1.1-2.5'}],
      ['path',{d:'M15.5 10a4.5 4.5 0 1 1-4.5 4.5 4.5 4.5 0 0 1 4.5-4.5z'}],
      ['path',{d:'M20 19l-.9-1.9'}]
    ],
    core:[
      ['rect',{x:5,y:5,width:14,height:14,rx:2.5}],
      ['rect',{x:9,y:9,width:6,height:6,rx:1}],
      ['line',{x1:9,y1:2,x2:9,y2:5}],['line',{x1:15,y1:2,x2:15,y2:5}],
      ['line',{x1:9,y1:19,x2:9,y2:22}],['line',{x1:15,y1:19,x2:15,y2:22}],
      ['line',{x1:2,y1:9,x2:5,y2:9}],['line',{x1:2,y1:15,x2:5,y2:15}],
      ['line',{x1:19,y1:9,x2:22,y2:9}],['line',{x1:19,y1:15,x2:22,y2:15}]
    ],
    user:[
      ['path',{d:'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2'}],
      ['circle',{cx:12,cy:7,r:4}]
    ],
    users:[
      ['path',{d:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'}],
      ['circle',{cx:9,cy:7,r:3.5}],
      ['path',{d:'M22 21v-2a4 4 0 0 0-3-3.87'}],
      ['path',{d:'M16 3.13a3.5 3.5 0 0 1 0 6.75'}]
    ],
    shield:[
      ['path',{d:'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'}],
      ['path',{d:'M9 12l2 2 4-4'}]
    ],
    eye:[
      ['path',{d:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z'}],
      ['circle',{cx:12,cy:12,r:3}]
    ],
    search:[
      ['circle',{cx:11,cy:11,r:7}],
      ['line',{x1:21,y1:21,x2:16.65,y2:16.65}]
    ],
    pin:[
      ['path',{d:'M12 17v5'}],
      ['path',{d:'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'}]
    ],
    refresh:[
      ['polyline',{points:'23 4 23 10 17 10'}],
      ['path',{d:'M20.49 15a9 9 0 1 1-2.12-9.36L23 10'}]
    ],
    copy:[
      ['rect',{x:9,y:9,width:12,height:12,rx:2}],
      ['path',{d:'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'}]
    ],
    check:[
      ['polyline',{points:'20 6 9 17 4 12'}]
    ],
    alert:[
      ['path',{d:'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'}],
      ['line',{x1:12,y1:9,x2:12,y2:13}],['line',{x1:12,y1:17,x2:12.01,y2:17}]
    ],
    info:[
      ['circle',{cx:12,cy:12,r:9}],
      ['line',{x1:12,y1:16,x2:12,y2:12}],['line',{x1:12,y1:8,x2:12.01,y2:8}]
    ],
    clock:[
      ['circle',{cx:12,cy:12,r:9}],
      ['polyline',{points:'12 7 12 12 15.5 14'}]
    ],
    activity:[
      ['polyline',{points:'22 12 18 12 15 20 9 4 6 12 2 12'}]
    ],
    external:[
      ['path',{d:'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'}],
      ['polyline',{points:'15 3 21 3 21 9'}],
      ['line',{x1:10,y1:14,x2:21,y2:3}]
    ],
    reset:[
      ['polyline',{points:'1 4 1 10 7 10'}],
      ['path',{d:'M3.51 15a9 9 0 1 0 2.13-9.36L1 10'}]
    ],
    trash:[
      ['polyline',{points:'3 6 5 6 21 6'}],
      ['path',{d:'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'}]
    ],
    edit:[
      ['path',{d:'M12 20h9'}],
      ['path',{d:'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'}]
    ],
    archive:[
      ['rect',{x:2,y:4,width:20,height:5,rx:1}],
      ['path',{d:'M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9'}],
      ['path',{d:'M10 13h4'}]
    ],
    download:[
      ['path',{d:'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'}],
      ['polyline',{points:'7 10 12 15 17 10'}],
      ['line',{x1:12,y1:15,x2:12,y2:3}]
    ],
    pause:[
      ['rect',{x:6,y:4,width:4,height:16,rx:1}],
      ['rect',{x:14,y:4,width:4,height:16,rx:1}]
    ],
    play:[
      ['polygon',{points:'6 4 20 12 6 20 6 4'}]
    ],
    chevron:[
      ['polyline',{points:'6 9 12 15 18 9'}]
    ],
    filter:[
      ['polygon',{points:'22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3'}]
    ]
  };

  const Icon=({name,size=16,className})=>{
    const shapes=ICON_PATHS[name];
    if(!shapes)return null;
    return h('svg',{
      width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
      strokeWidth:'1.75',strokeLinecap:'round',strokeLinejoin:'round',
      className:className?'yuyu-icon '+className:'yuyu-icon','aria-hidden':'true'
    },...shapes.map(([tag,attrs],i)=>h(tag,{key:i,...attrs})));
  };

  // ---------------------------------------------------------------- 纯白主题样式（使用 DSH 真实 token + 作用域雾紫点缀）
  const CSS=[
    '.yuyu-side-icon{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:inherit}',
    '.yuyu-panel{--yuyu-surface:var(--dsw-alias-settings-card-fill,#ffffff);--yuyu-subtle:var(--dsw-alias-bg-base,#f8fafc);--yuyu-tile:var(--dsw-alias-card-tile-fill,#f7f4fa);--yuyu-paper:var(--dsw-alias-bg-document-preview,#fefdff);--yuyu-stroke:var(--dsw-alias-settings-card-stroke,rgba(15,23,42,.08));--yuyu-stroke-2:var(--dsw-alias-border-l2,rgba(15,23,42,.15));--yuyu-blue:#74538d;--yuyu-sky:#b88bb8;--yuyu-gold:#c9a24b;max-width:1020px;margin:0 auto;padding:var(--dsh-frame-top-clearance,48px) 24px 48px;color:var(--dsw-alias-label-primary,#0f172a);box-sizing:border-box;height:100%;overflow:auto;font-variant-numeric:tabular-nums}',
    '.yuyu-icon{flex-shrink:0;display:block}',
    // 顶部角色卡
    '.yuyu-hero{position:relative;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:16px 20px;margin:0 0 14px;border-radius:14px;background:var(--yuyu-surface);border:1px solid var(--yuyu-stroke);box-shadow:0 1px 2px rgba(15,23,42,.03);background-image:radial-gradient(280px 120px at 96% 0%,color-mix(in srgb,var(--yuyu-sky) 10%,transparent),transparent)}',
    '.yuyu-hero-left{display:flex;align-items:center;gap:14px;min-width:0}',
    '.yuyu-avatar-wrap{position:relative;width:48px;height:48px;border-radius:13px;flex-shrink:0;padding:2px;background:linear-gradient(145deg,color-mix(in srgb,var(--yuyu-blue) 45%,transparent),color-mix(in srgb,var(--yuyu-sky) 35%,transparent));box-shadow:0 2px 8px color-mix(in srgb,var(--yuyu-blue) 14%,transparent)}',
    '.yuyu-avatar{width:100%;height:100%;object-fit:cover;border-radius:11px;display:block;background:var(--yuyu-tile)}',
    '.yuyu-avatar-dot{position:absolute;right:-2px;bottom:-2px;width:12px;height:12px;border-radius:999px;border:2px solid var(--yuyu-surface);background:var(--dsw-alias-state-idle-primary,#94a3b8)}',
    '.yuyu-avatar-dot[data-tone=ok]{background:var(--dsw-alias-state-success-primary,#16a34a)}',
    '.yuyu-avatar-dot[data-tone=warn]{background:var(--dsw-alias-state-warn-primary,#d97706)}',
    '.yuyu-avatar-dot[data-tone=err]{background:var(--dsw-alias-state-error-primary,#dc2626)}',
    '.yuyu-head-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.yuyu-head-title h1{font-size:19px;font-weight:600;margin:0;letter-spacing:-0.01em}',
    '.yuyu-sub{color:var(--dsw-alias-label-secondary,#64748b);font-size:12.5px;margin:4px 0 0;display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
    '.yuyu-ver{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:500;color:var(--yuyu-blue);background:color-mix(in srgb,var(--yuyu-blue) 8%,transparent)}',
    '.yuyu-hero-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    // 标签徽章
    '.yuyu-tag{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,#475569);background:var(--yuyu-tile);border:1px solid var(--yuyu-stroke)}',
    '.yuyu-dot{width:6px;height:6px;border-radius:999px;background:currentColor;flex-shrink:0}',
    '.yuyu-tag[data-tone=ok]{color:var(--dsw-alias-state-success-primary,#15803d);background:var(--dsw-alias-state-success-tertiary,rgba(22,163,74,.1));border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 22%,transparent)}',
    '.yuyu-tag[data-tone=warn]{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,#b45309));background:var(--dsw-alias-state-warn-tertiary,rgba(217,119,6,.1));border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 24%,transparent)}',
    '.yuyu-tag[data-tone=err]{color:var(--dsw-alias-state-error-primary,#b91c1c);background:var(--dsw-alias-state-error-secondary,rgba(220,38,38,.09));border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 24%,transparent)}',
    '.yuyu-tag[data-tone=info]{color:var(--yuyu-blue);background:color-mix(in srgb,var(--yuyu-blue) 9%,transparent);border-color:color-mix(in srgb,var(--yuyu-blue) 22%,transparent)}',
    '.yuyu-tag[data-tone=gold]{color:#8a681e;background:color-mix(in srgb,var(--yuyu-gold) 14%,transparent);border-color:color-mix(in srgb,var(--yuyu-gold) 30%,transparent)}',
    // 分段导航栏
    '.yuyu-tabs{display:flex;align-items:center;gap:4px;padding:4px;border-radius:12px;background:var(--yuyu-subtle);border:1px solid var(--yuyu-stroke);margin:0 0 16px;flex-wrap:wrap}',
    '.yuyu-tab{appearance:none;background:transparent;border:0;border-radius:9px;padding:7px 13px;font-size:13px;font-weight:500;color:var(--dsw-alias-label-secondary,#64748b);cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background .15s ease,color .15s ease,box-shadow .15s ease}',
    '.yuyu-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.04))}',
    '.yuyu-tab[aria-selected=true]{background:var(--yuyu-surface);color:var(--yuyu-blue);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.06),0 0 0 1px var(--yuyu-stroke)}',
    '.yuyu-tab:focus-visible{outline:2px solid var(--yuyu-blue);outline-offset:1px}',
    // 卡片与布局
    '.yuyu-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:0 0 12px}',
    '.yuyu-kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 12px}',
    '.yuyu-kpi{border:1px solid var(--yuyu-stroke);border-radius:12px;padding:12px 14px;background:var(--yuyu-surface);box-shadow:0 1px 2px rgba(15,23,42,.02);display:flex;flex-direction:column;gap:4px}',
    '.yuyu-kpi-label{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,#64748b)}',
    '.yuyu-kpi-val{font-size:18px;font-weight:600;color:var(--dsw-alias-label-primary);letter-spacing:-0.01em}',
    '.yuyu-kpi-sub{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#64748b)}',
    '.yuyu-card{border:1px solid var(--yuyu-stroke);border-radius:13px;padding:16px 18px;margin:0 0 12px;background:var(--yuyu-surface);box-shadow:0 1px 2px rgba(15,23,42,.02)}',
    '.yuyu-grid-2>.yuyu-card{margin:0}',
    '.yuyu-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 12px}',
    '.yuyu-card-title{display:flex;align-items:center;gap:9px;min-width:0}',
    '.yuyu-icon-tile{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;color:var(--yuyu-blue);background:color-mix(in srgb,var(--yuyu-blue) 9%,transparent);flex-shrink:0}',
    '.yuyu-card h2{font-size:14px;font-weight:600;margin:0;letter-spacing:-0.01em}',
    '.yuyu-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
    '.yuyu-kv{display:grid;grid-template-columns:minmax(96px,auto) 1fr;gap:7px 14px;font-size:13px;margin:0;align-items:baseline}',
    '.yuyu-kv dt{color:var(--dsw-alias-label-secondary,#64748b);font-size:12.5px}',
    '.yuyu-kv dd{margin:0;overflow-wrap:anywhere}',
    // 按钮
    '.yuyu-btn{appearance:none;border:1px solid var(--yuyu-stroke-2);background:var(--yuyu-surface);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 12px;font-size:12.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px;line-height:1.35;transition:background .14s ease,border-color .14s ease,color .14s ease}',
    '.yuyu-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.04));border-color:color-mix(in srgb,var(--yuyu-blue) 35%,var(--yuyu-stroke-2))}',
    '.yuyu-btn[data-primary=true]{background:var(--yuyu-blue);border-color:var(--yuyu-blue);color:var(--dsw-alias-label-on-color,#ffffff)}',
    '.yuyu-btn[data-primary=true]:hover:not(:disabled){background:#5f4176;border-color:#5f4176}',
    '.yuyu-btn[data-tone=danger]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,rgba(220,38,38,.08));border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 40%,transparent);color:var(--dsw-alias-state-error-primary,#dc2626)}',
    '.yuyu-btn[data-size=sm]{padding:4px 10px;font-size:12px;border-radius:7px}',
    '.yuyu-btn:disabled{opacity:.5;cursor:not-allowed}',
    '.yuyu-btn:focus-visible{outline:2px solid var(--yuyu-blue);outline-offset:2px}',
    // 文本与提示条
    '.yuyu-muted{color:var(--dsw-alias-label-secondary,#64748b);font-size:12px;line-height:1.5}',
    '.yuyu-banner{display:flex;align-items:flex-start;gap:9px;border-radius:10px;padding:10px 13px;font-size:13px;margin:0 0 12px;line-height:1.5}',
    '.yuyu-alert{border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 28%,transparent);background:var(--dsw-alias-state-error-secondary,rgba(220,38,38,.07));color:var(--dsw-alias-state-error-primary,#b91c1c)}',
    '.yuyu-warn{border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 30%,transparent);background:var(--dsw-alias-state-warn-tertiary,rgba(217,119,6,.08));color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,#b45309))}',
    // 列表、表格、输入控件
    '.yuyu-list{list-style:none;padding:0;margin:0}',
    '.yuyu-list li{padding:9px 0;border-bottom:1px solid var(--yuyu-stroke);font-size:13px}',
    '.yuyu-list li:last-child{border-bottom:0;padding-bottom:2px}',
    '.yuyu-table-wrap{overflow-x:auto}',
    '.yuyu-table{width:100%;border-collapse:collapse;font-size:13px}',
    '.yuyu-table th{text-align:left;color:var(--dsw-alias-label-secondary,#64748b);font-weight:500;font-size:12px;padding:8px 10px;border-bottom:1px solid var(--yuyu-stroke)}',
    '.yuyu-table td{padding:9px 10px;border-bottom:1px solid var(--yuyu-stroke);vertical-align:middle}',
    '.yuyu-table tbody tr:last-child td{border-bottom:0}',
    '.yuyu-input{border:1px solid var(--yuyu-stroke-2);background:var(--yuyu-surface);color:var(--dsw-alias-label-primary);border-radius:8px;padding:5px 10px;font-size:13px;line-height:1.35;transition:border-color .14s ease,box-shadow .14s ease}',
    '.yuyu-input:focus{outline:none;border-color:var(--yuyu-blue);box-shadow:0 0 0 2px color-mix(in srgb,var(--yuyu-blue) 15%,transparent)}',
    '.yuyu-input:focus-visible{outline:none;border-color:var(--yuyu-blue);box-shadow:0 0 0 2px color-mix(in srgb,var(--yuyu-blue) 18%,transparent)}',
    '.yuyu-search{position:relative;display:inline-flex;align-items:center;flex:1 1 220px}',
    '.yuyu-search-ico{position:absolute;left:10px;color:var(--dsw-alias-label-tertiary,#64748b);pointer-events:none}',
    '.yuyu-search .yuyu-input{width:100%;padding-left:32px;box-sizing:border-box}',
    '.yuyu-chips{display:flex;gap:6px;flex-wrap:wrap}',
    '.yuyu-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:12px;border:1px solid var(--yuyu-stroke);background:var(--yuyu-subtle);color:var(--dsw-alias-label-primary)}',
    '.yuyu-chip[data-off=true]{opacity:.68;color:var(--dsw-alias-label-secondary)}',
    '.yuyu-pill{appearance:none;border:1px solid var(--yuyu-stroke);background:var(--yuyu-subtle);color:var(--dsw-alias-label-secondary);border-radius:999px;padding:4px 11px;font-size:12px;font-weight:500;cursor:pointer;transition:all .14s ease}',
    '.yuyu-pill[aria-pressed=true]{background:color-mix(in srgb,var(--yuyu-blue) 11%,var(--yuyu-surface));border-color:color-mix(in srgb,var(--yuyu-blue) 35%,transparent);color:var(--yuyu-blue);font-weight:600}',
    // 会话行
    '.yuyu-session-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid var(--yuyu-stroke);flex-wrap:wrap}',
    '.yuyu-session-item:last-child{border-bottom:0;padding-bottom:2px}',
    '.yuyu-session-main{display:flex;align-items:center;gap:10px;min-width:220px;flex:1 1 280px}',
    '.yuyu-session-meta{display:flex;flex-direction:column;gap:3px;min-width:0}',
    '.yuyu-session-name{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13.5px;font-weight:600}',
    '.yuyu-session-sub{font-size:12px;color:var(--dsw-alias-label-secondary,#64748b)}',
    '.yuyu-session-ops{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
    // 表单设置行与开关
    '.yuyu-setting-list{display:flex;flex-direction:column;gap:8px}',
    '.yuyu-switch-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:8px 11px;border-radius:10px;background:var(--yuyu-subtle);border:1px solid var(--yuyu-stroke);cursor:pointer;transition:border-color .14s ease}',
    '.yuyu-switch-row:hover{border-color:color-mix(in srgb,var(--yuyu-blue) 28%,var(--yuyu-stroke))}',
    '.yuyu-switch-copy{display:flex;flex-direction:column;gap:2px;font-size:13px;line-height:1.4}',
    '.yuyu-switch{position:relative;display:inline-flex;align-items:center;width:36px;height:20px;flex-shrink:0}',
    '.yuyu-switch input{position:absolute;opacity:0;width:1px;height:1px;margin:0}',
    '.yuyu-switch-track{width:36px;height:20px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-tertiary,#94a3b8) 45%,transparent);transition:background .15s ease;position:relative}',
    '.yuyu-switch input:checked+.yuyu-switch-track{background:var(--yuyu-blue)}',
    '.yuyu-switch input:focus-visible+.yuyu-switch-track{outline:2px solid var(--yuyu-blue);outline-offset:2px}',
    '.yuyu-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:999px;background:var(--dsw-alias-switch-thumb,#ffffff);box-shadow:0 1px 2px rgba(15,23,42,.22);transition:transform .15s ease}',
    '.yuyu-switch input:checked+.yuyu-switch-track .yuyu-switch-thumb{transform:translateX(16px)}',
    '.yuyu-num-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-top:8px}',
    '.yuyu-num-field{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:9px;background:var(--yuyu-subtle);border:1px solid var(--yuyu-stroke);font-size:12.5px}',
    '.yuyu-num-ctrl{display:inline-flex;align-items:center;gap:5px;flex-shrink:0}',
    '.yuyu-num-ctrl .yuyu-input{padding:3px 7px;text-align:right}',
    '.yuyu-unit{font-size:12px;color:var(--dsw-alias-label-secondary)}',
    '.yuyu-form-footer{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px;padding-top:10px;border-top:1px solid var(--yuyu-stroke)}',
    '.yuyu-hr{border:none;border-top:1px solid var(--yuyu-stroke);margin:12px 0}',
    // 日记双本分段控制与纸感阅读区
    '.yuyu-seg{display:inline-flex;align-items:center;gap:3px;padding:3px;border-radius:10px;background:var(--yuyu-subtle);border:1px solid var(--yuyu-stroke)}',
    '.yuyu-seg-btn{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:7px;padding:5px 12px;font-size:12.5px;font-weight:500;cursor:pointer;transition:all .14s ease}',
    '.yuyu-seg-btn[aria-pressed=true]{background:var(--yuyu-surface);color:var(--yuyu-blue);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.08),0 0 0 1px var(--yuyu-stroke)}',
    '.yuyu-paper{margin:14px 0 12px;padding:20px 22px;border-radius:12px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);max-width:68ch}',
    '.yuyu-paper h3{font-size:17px;font-weight:600;margin:0 0 10px;padding-bottom:8px;border-bottom:1px solid var(--yuyu-stroke)}',
    '.yuyu-paper p{white-space:pre-wrap;line-height:1.85;margin:0;font-size:13.5px}',
    // 引用块、命令芯片、折叠面板与锚点栏
    '.yuyu-quote-box{margin-top:6px;padding:7px 10px;border-radius:8px;background:var(--yuyu-subtle);border-left:3px solid color-mix(in srgb,var(--yuyu-sky) 55%,transparent);font-size:12px;color:var(--dsw-alias-label-secondary)}',
    '.yuyu-code-chip{display:inline-flex;align-items:center;padding:3px 9px;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;background:var(--dsw-alias-markdown-inline-code,rgba(15,23,42,.06));color:var(--dsw-alias-label-primary)}',
    '.yuyu-disclosure{border:1px solid var(--yuyu-stroke);border-radius:12px;background:var(--yuyu-surface);margin:0 0 12px;overflow:hidden}',
    '.yuyu-disclosure summary{list-style:none;cursor:pointer;padding:12px 16px;font-size:13.5px;font-weight:600;display:flex;align-items:center;justify-content:space-between;gap:8px;user-select:none}',
    '.yuyu-disclosure summary::-webkit-details-marker{display:none}',
    '.yuyu-disclosure-chev{transition:transform .16s ease;color:var(--dsw-alias-label-secondary)}',
    '.yuyu-disclosure[open] .yuyu-disclosure-chev{transform:rotate(180deg)}',
    '.yuyu-disclosure-body{padding:0 16px 14px;border-top:1px solid var(--yuyu-stroke)}',
    '.yuyu-sub-details{margin-top:6px;border:1px solid var(--yuyu-stroke);border-radius:8px;padding:6px 10px;background:var(--yuyu-subtle)}',
    '.yuyu-sub-details summary{cursor:pointer;font-size:12px;font-weight:500;color:var(--yuyu-blue)}',
    '.yuyu-anchors{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 12px}',
    '.yuyu-link-btn{appearance:none;background:transparent;border:0;padding:0;margin:0;color:var(--yuyu-blue);font:inherit;font-weight:600;cursor:pointer;text-decoration:underline;text-underline-offset:2px;text-align:left}',
    '.yuyu-link-btn:hover{opacity:.82}',
    '.yuyu-link-btn:focus-visible{outline:2px solid var(--yuyu-blue);outline-offset:2px;border-radius:4px}',
    '.yuyu-ov-diag .yuyu-diagnostics-card{border:0;box-shadow:none;padding:10px 0 0;margin:0;background:transparent}',
    '.yuyu-ov-diag .yuyu-kpi-grid{margin:12px 0}',
    '.yuyu-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:10px;padding:8px 0 0;border-top:1px solid var(--yuyu-stroke);font-size:12px;color:var(--dsw-alias-label-secondary)}',
    '@media (max-width:840px){.yuyu-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.yuyu-grid-2{grid-template-columns:1fr}}',
    '@media (max-width:540px){.yuyu-panel{padding:var(--dsh-frame-top-clearance,36px) 14px 36px}.yuyu-kpi-grid{grid-template-columns:1fr}}'
  ].join('\n');

  // ---------------------------------------------------------------- 基础 UI 原语
  const Tag=props=>h('span',{className:'yuyu-tag','data-tone':props.tone??'idle',title:props.title},
    h('span',{className:'yuyu-dot','aria-hidden':'true'}),props.children);

  const Card=props=>h('section',{className:props.className?'yuyu-card '+props.className:'yuyu-card',id:props.id},
    props.title?h('div',{className:'yuyu-card-head'},
      h('div',{className:'yuyu-card-title'},
        props.icon?h('span',{className:'yuyu-icon-tile'},h(Icon,{name:props.icon,size:15})):null,
        h('h2',null,props.title)),
      props.right??null):null,
    props.children);

  const KV=props=>{
    const cells=[];
    props.items.forEach((item,i)=>{
      if(!item)return;
      cells.push(h('dt',{key:'k'+i},item[0]));
      cells.push(h('dd',{key:'d'+i},item[1]));
    });
    return h('dl',{className:'yuyu-kv'},...cells);
  };

  const SwitchRow=({checked,onChange,label,hint})=>h('label',{className:'yuyu-switch-row'},
    h('span',{className:'yuyu-switch-copy'},
      h('span',null,label),
      hint?h('span',{className:'yuyu-muted'},hint):null),
    h('span',{className:'yuyu-switch'},
      h('input',{type:'checkbox',checked:Boolean(checked),onChange:e=>onChange(e.target.checked)}),
      h('span',{className:'yuyu-switch-track','aria-hidden':'true'},h('span',{className:'yuyu-switch-thumb'}))));

  const NumField=({label,value,onChange,min,max,step,unit,width=68,required=false})=>h('label',{className:'yuyu-num-field'},
    h('span',null,label),
    h('span',{className:'yuyu-num-ctrl'},
      h('input',{className:'yuyu-input',type:'number',min,max,step,required,value:value??'',onChange:e=>onChange(e.target.value),style:{width}}),
      unit?h('span',{className:'yuyu-unit'},unit):null));

  // ---------------------------------------------------------------- 诊断与配置卡片
  const DiagnosticsCard=({data:d})=>{
    const t=d?.telemetry;
    const diag=d?.workerDiagnostics??[];
    const modeLabel=d?.dispatcher?.privateToolReplies?'工具化多气泡 + 自然收尾':'传统直出模式';
    const fmtLatency=m=>`P50 ${m.p50}ms · P90 ${m.p90}ms · 最大 ${m.max}ms（样本 ${m.count}）`;
    const items=[
      ['私聊对话模式',modeLabel],
      t?['近24小时唤醒',`${t.wakes.total} 次（私聊 ${t.wakes.private} / 群 ${t.wakes.group} / 软唤醒 ${t.wakes.soft}）`]:['近24小时唤醒','运行时未开启'],
      t?['近24小时回复',`已确认送达 ${t.outcomes.confirmed??0} 条 · 待发入队 ${t.outcomes.enqueued??0} 轮（${t.outcomes.bubbles??0} 气泡）· 自然收尾 ${t.outcomes.closed} · 旁听 ${t.outcomes.skipped} · 失败 ${t.outcomes.failed}`]:null,
      t?.turnLatencyMs?.count?['生成耗时',fmtLatency(t.turnLatencyMs)]:null,
      t?.latencyMs?.count?['投递耗时',fmtLatency(t.latencyMs)]:null,
      t?['本地水贴漏斗',`已评估 ${t.localFilter.evaluated} · 拦截 ${t.localFilter.dropped} · 仅统计命中 ${t.localFilter.wouldDrop}`]:null,
    ];
    const failures=(t?.recentFailures??[]).slice(0,5);
    return h(Card,{title:'运行诊断与遥测',icon:'activity',className:'yuyu-diagnostics-card'},
      h(KV,{items}),
      failures.length?h('div',{style:{marginTop:10}},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 4px'}},'最近失败（仅原因与提示，不含聊天正文）：'),
        h('ul',{className:'yuyu-list'},...failures.map((item,idx)=>h('li',{key:idx},
          fmtTime(item.at),' · ',item.chatType==='group'?'群聊':item.chatType==='private'?'私聊':'系统',' · ',
          problemText(item.code)??item.code,item.hint?'（'+item.hint+'）':'')))):null,
      diag.length?h('p',{className:'yuyu-muted',style:{marginTop:8,marginBottom:0}},'Worker 最近诊断（已脱敏）：',diag[diag.length-1].summary):null);
  };

  const NaturalChatCard=({data:d,busy:cardBusy,onSave})=>{
    const caps=d?.capabilities;
    const [draft,setDraft]=React.useState(null);
    if(!caps)return null;
    const defaults={
      privateTools:caps.privateChat?.toolReplies!==false,
      closureEnabled:caps.closure?.enabled!==false,
      closureNoOpenQ:caps.closure?.requireNoOpenQuestion!==false,
      policyEnabled:caps.groupPolicy?.enabled!==false,
      smallMax:caps.groupPolicy?.smallGroupMaxMembers??8,
      activeMax:caps.groupPolicy?.activeMessagesPer10Min??12,
      filterEnabled:caps.localFilter?.enabled!==false,
      filterDryRun:caps.localFilter?.dryRun===true,
    };
    const form=draft??defaults;
    return h(Card,{title:'自然对话与分层过滤',icon:'feather'},
      h('form',{onSubmit:e=>{
        e.preventDefault();
        onSave({
          privateChat:{toolReplies:form.privateTools},
          closure:{enabled:form.closureEnabled,requireNoOpenQuestion:form.closureNoOpenQ},
          groupPolicy:{enabled:form.policyEnabled,smallGroupMaxMembers:Number(form.smallMax),activeMessagesPer10Min:Number(form.activeMax)},
          localFilter:{enabled:form.filterEnabled,dryRun:form.filterDryRun},
        });
      }},
        h('div',{className:'yuyu-setting-list'},
          h(SwitchRow,{checked:form.privateTools,onChange:v=>setDraft({...form,privateTools:v}),label:'私聊工具化自然对话（原生分气泡发送 + 收尾工具）'}),
          h(SwitchRow,{checked:form.closureEnabled,onChange:v=>setDraft({...form,closureEnabled:v}),label:'允许自然收尾（不硬凑下一句）'}),
          h(SwitchRow,{checked:form.closureNoOpenQ,onChange:v=>setDraft({...form,closureNoOpenQ:v}),label:'对方还在提问时不许收尾'}),
          h(SwitchRow,{checked:form.policyEnabled,onChange:v=>setDraft({...form,policyEnabled:v}),label:'群分层（小群积极，大群少主动插话）'}),
          h(SwitchRow,{checked:form.filterEnabled,onChange:v=>setDraft({...form,filterEnabled:v}),label:'本地水贴漏斗（只拦软触发，@ 必回）'}),
          h(SwitchRow,{checked:form.filterDryRun,onChange:v=>setDraft({...form,filterDryRun:v}),label:'仅统计不拦截（dry-run）'})),
        h('div',{className:'yuyu-num-grid'},
          h(NumField,{label:'小群人数上限',min:2,max:500,value:form.smallMax,onChange:v=>setDraft({...form,smallMax:v}),unit:'人'}),
          h(NumField,{label:'10分钟活跃阈值',min:3,max:500,value:form.activeMax,onChange:v=>setDraft({...form,activeMax:v}),unit:'条'})),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!cardBusy},h(Icon,{name:'check',size:14}),cardBusy?'正在保存…':'保存对话策略'),
          h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。'))));
  };

  const publicReadSettings={
    webSearch:{title:'联网搜索',icon:'search',switches:[['enabled','总开关'],['allowPrivate','私聊可用'],['allowGroup','群聊可用']],
      numbers:[['maxCallsPerTurn','每轮最多搜索次数',1,2,'次'],['maxResultChars','摘要截断字数',400,4000,'字'],['timeoutMs','超时秒数',3,30,'秒',1000]]},
    biliBridge:{title:'B 站见闻（按需查阅）',icon:'eye',switches:[['enabled','总开关'],['allowPrivateRead','私聊可查阅'],['allowGroupRead','群聊可查阅']],
      numbers:[['refreshIntervalSec','刷新间隔秒数',60,7200,'秒']]},
  };
  const PublicReadCard=({capability,data,busy,onSaveCapability,onRefresh})=>{
    const [draft,setDraft]=React.useState(null);
    const config=data?.capabilities?.[capability];
    if(!config)return null;
    const {title,icon,switches,numbers}=publicReadSettings[capability];
    const form=draft??config;
    const stats=data?.webSearch?.stats;
    const bili=data?.bili;
    const saving=busy===capability;
    const refreshing=busy==='biliRefresh';
    const items=capability==='webSearch'
      ? [['调用',stats?.calls??0],['成功',stats?.ok??0],['拦截',stats?.blocked??0]]
      : [['公开见闻',`${bili?.shareable??0} 条`],['最近刷新',fmtTime(bili?.lastRefreshAt??bili?.generatedAt)]];
    return h(Card,{title,icon},h(KV,{items}),
      h('form',{onSubmit:async e=>{
        e.preventDefault();
        const values=Object.fromEntries(switches.map(([key])=>[key,form[key]]));
        for(const [key] of numbers)values[key]=Number(form[key]);
        if(await onSaveCapability(capability,values))setDraft(null);
      }},
        h('div',{className:'yuyu-setting-list'},...switches.map(([key,label])=>
          h(SwitchRow,{key,checked:form[key],onChange:value=>setDraft({...form,[key]:value}),label}))),
        h('div',{className:'yuyu-num-grid'},...numbers.map(([key,label,min,max,unit,scale=1])=>
          h(NumField,{key,label,min,max,unit,step:1/scale,value:form[key]===''?'':Number(form[key])/scale,
            onChange:value=>setDraft({...form,[key]:value===''?'':Math.round(Number(value)*scale)})}))),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:saving||refreshing},saving?'正在保存…':'保存'),
          onRefresh?h('button',{className:'yuyu-btn',type:'button',disabled:saving||refreshing,onClick:onRefresh},refreshing?'正在刷新…':'立即刷新'):null)));
  };

  const reverseBiliSwitches=[['interestSyncEnabled','自动同步公开兴趣'],
    ['interestIncludeOwnerPrivate','允许从主人非敏感私聊记忆提取公开兴趣'],['alignmentEnabled','启用跨平台身份对齐']];
  const reverseBiliNumbers=[['interestSyncIntervalSec','兴趣同步间隔',60,7200,'秒'],['interestMaxItems','同步兴趣上限',1,30,'条']];
  const alignmentFields=[['wechatId','微信 ID',128,true],['wechatName','微信昵称或备注',40],['biliMid','B 站 UID',15,true],
    ['biliName','B 站昵称',40],['label','统一称呼',24,true],['note','公开备注',60]];
  const biliSyncStates={'synced':'已同步','pending-sync':'待同步','pending-cleanup':'待清理','corrupted':'本地状态损坏','disabled-clean':'已清理'};
  const BiliSyncStatus=({value,count,recover,busy})=>h(React.Fragment??'div',null,
    h(KV,{items:[['开关',value?.enabled?'已启用':'已关闭'],['本地已保存',count],
      ['B 站文件',biliSyncStates[value?.syncState]??'待核验'],['有生效内容',value?.biliWritten?'有':'无'],
      ['上次核验',fmtTime(value?.lastVerifiedAt)],value?.lastError?['同步提示',value.lastError]:null]}),
    value?.corrupted?h('div',{className:'yuyu-alert',role:'alert'},'本地状态文件已损坏，同步已暂停。 ',
      h('button',{className:'yuyu-btn','data-tone':'danger',type:'button',disabled:!!busy,onClick:recover},'备份故障文件并重置')):null,
    h('details',null,h('summary',null,'查看 B 站会看到的内容'),
      value?.biliPreview?h('pre',{style:{whiteSpace:'pre-wrap'}},value.biliPreview):h('p',{className:'yuyu-muted'},'暂无可预览的公开内容')));
  const ReverseBiliCard=({data,busy,onSaveCapability,onBiliAction})=>{
    const [draft,setDraft]=React.useState({});
    const [topic,setTopic]=React.useState('');
    const [entry,setEntry]=React.useState({});
    const [includeBlocked,setIncludeBlocked]=React.useState(false);
    const [confirmation,setConfirmation]=React.useState(null);
    const config=data?.capabilities?.biliBridge;
    if(!config)return null;
    const interests=data.bili?.interests;
    const alignments=data.bili?.alignments;
    const form={...config,...draft};
    const known=new Map();
    for(const peer of data.peers??[]){
      if(peer.chatType==='private'&&peer.chatId)known.set(peer.chatId,peer.name??'');
      for(const [id,name] of Object.entries(peer.members??{})){
        if(id&&!known.has(id)&&typeof name==='string')known.set(id,name);
      }
    }
    const rows=(items,kind)=>items?.length?h('ul',null,...items.map(item=>{
      const label=typeof item==='string'?item:item.topic;
      return h('li',{key:item.id??label},label,item.source==='memory'?'（记忆）':item.source==='manual'?'（手动）':'', ' ',
        kind==='blocked'?button('恢复',()=>onBiliAction('unblockInterest',{topic:label})):
          h(React.Fragment??'span',null,
            kind==='manual'?button('移除',()=>onBiliAction('removeInterest',{id:item.id,block:false})):null,
            button('屏蔽',()=>onBiliAction('removeInterest',{id:item.id,block:true}))));
    })):h('p',{className:'yuyu-muted'},'暂无条目');
    const button=(label,onClick)=>h('button',{className:'yuyu-btn',type:'button',disabled:!!busy,onClick},label);
    const submit=label=>h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!busy},label);
    const editEntry=value=>{setConfirmation(null);setEntry(value);};
    const saveAlignment=async values=>{
      if(await onBiliAction('upsertAlignment',values))editEntry({});
    };
    const linkSummary=link=>`${link.wechatName||link.wechatId} → ${link.biliName||'B 站'} ${link.biliMid} · ${link.label}${link.isOwner?'（主人）':''}`;
    return h(Card,{title:'B 站反向脱敏兴趣与跨平台身份对齐',icon:'eye'},
      h('form',{onSubmit:async event=>{
        event.preventDefault();
        const values={...draft};
        for(const [key] of reverseBiliNumbers)if(Object.hasOwn(values,key))values[key]=Number(values[key]);
        if(await onSaveCapability('biliBridge',values))setDraft({});
      }},
        h('div',{className:'yuyu-setting-list'},...reverseBiliSwitches.map(([key,label])=>h(SwitchRow,{key,label,checked:form[key],
          onChange:value=>setDraft(prev=>({...prev,[key]:value}))}))),
        h('div',{className:'yuyu-num-grid'},...reverseBiliNumbers.map(([key,label,min,max,unit])=>h(NumField,{key,label,min,max,unit,
          value:form[key],required:true,onChange:value=>setDraft(prev=>({...prev,[key]:value}))}))),
        h('div',{className:'yuyu-form-footer'},submit('保存配置'))),
      h('h3',null,'反向公开兴趣'),
      h('p',{className:'yuyu-muted'},'仅提取抽象公开兴趣，自动过滤微信号、群名、聊天原文与敏感数字。'),
      h(BiliSyncStatus,{value:interests,count:`手动 ${interests?.manualCount??0} 条，屏蔽 ${interests?.blockedCount??0} 条`,busy,
        recover:()=>onBiliAction('recoverInterests')}),
      h('h4',null,'已同步'),rows(interests?.synced,'synced'),
      h('h4',null,'手动兴趣'),rows(interests?.manual,'manual'),
      h('h4',null,'已屏蔽'),rows(interests?.blocked,'blocked'),
      h('form',{onSubmit:async event=>{
        event.preventDefault();
        if(await onBiliAction('addInterest',{topic:topic.trim()}))setTopic('');
      }},
        h('label',{className:'yuyu-num-field'},'公开主题',h('input',{className:'yuyu-input',value:topic,maxLength:80,required:true,onChange:event=>setTopic(event.target.value)})),
        h('div',{className:'yuyu-form-footer'},submit('添加公开兴趣'),button('立即同步',()=>onBiliAction('syncInterests',{force:true})),
          button('清空兴趣',()=>onBiliAction('clearInterests',{includeBlocked})),
          h('label',null,h('input',{type:'checkbox',checked:includeBlocked,onChange:event=>setIncludeBlocked(event.target.checked)}),'同时清空屏蔽列表'))),
      h('p',{className:'yuyu-muted'},'清空后，符合条件且未屏蔽的记忆兴趣可在下次同步时重新出现。'),
      h('h3',null,'跨平台身份对齐'),
      h(BiliSyncStatus,{value:alignments,count:`${alignments?.count??0} 条对齐记录`,busy,
        recover:()=>onBiliAction('recoverAlignments')}),
      alignments?.links?.length?h('div',{className:'yuyu-table-wrap'},h('table',{className:'yuyu-table'},
        h('thead',null,h('tr',null,...['统一称呼','主人','微信 ID / 备注','B 站昵称 / UID','操作'].map(label=>h('th',{key:label},label)))),
        h('tbody',null,...alignments.links.map(link=>h('tr',{key:link.id},
          h('td',null,link.label),h('td',null,link.isOwner?'主人':'—'),h('td',null,link.wechatId,link.wechatName?` · ${link.wechatName}`:'',link.note?` · ${link.note}`:''),
          h('td',null,link.biliName?`${link.biliName} · `:'',link.biliMid),
          h('td',null,button('编辑',()=>editEntry(link)),button('移除',async()=>{
            if(await onBiliAction('removeAlignment',{id:link.id})&&entry.id===link.id)editEntry({});
          }))))))):h('p',{className:'yuyu-muted'},'暂无跨平台对齐记录'),
      h('form',{onSubmit:async event=>{
        event.preventDefault();
        const values=Object.fromEntries(alignmentFields.map(([key])=>[key,(entry[key]??'').trim()]));
        if(entry.id)values.id=entry.id;
        values.isOwner=entry.isOwner===true;
        const preview=await onBiliAction('previewAlignment',values);
        if(!preview?.ok)return;
        if(preview.ownerTransferFrom||preview.willReplace.some(link=>link.biliMid!==values.biliMid||link.wechatId!==values.wechatId)){
          setConfirmation({values,preview});
        }else await saveAlignment(values);
      }},
        h('label',{className:'yuyu-num-field'},'从已知私聊或群成员选择',h('select',{className:'yuyu-input',value:known.has(entry.wechatId)?entry.wechatId:'',
          onChange:event=>{
            const id=event.target.value;
            editEntry({...entry,wechatId:id,wechatName:known.get(id)??''});
          }},h('option',{value:''},'手填微信 ID'),...Array.from(known,([id,name])=>h('option',{key:id,value:id},name&&name!==id?`${name} · ${id}`:id)))),
        h('div',{className:'yuyu-num-grid'},...alignmentFields.map(([key,label,maxLength,required])=>h('label',{key,className:'yuyu-num-field'},label,
          h('input',{className:'yuyu-input',value:entry[key]??'',maxLength,required,inputMode:key==='biliMid'?'numeric':undefined,
            pattern:key==='biliMid'?'[0-9]{4,15}':undefined,onChange:event=>editEntry({...entry,[key]:event.target.value})})))),
        h(SwitchRow,{label:'设为主人',checked:entry.isOwner===true,onChange:value=>editEntry({...entry,isOwner:value})}),
        h('div',{className:'yuyu-form-footer'},submit('保存并同步'),entry.id?button('取消编辑',()=>editEntry({})):null,
          button('同步对齐文件',()=>onBiliAction('syncAlignments')))),
      confirmation?h('div',{className:'yuyu-warn',role:'region','aria-label':'确认身份对齐变更'},
        h('h4',null,'确认身份对齐变更'),
        h('ul',null,...confirmation.preview.willReplace.map(link=>h('li',{key:link.id},'原绑定　',linkSummary(link))),
          confirmation.preview.ownerTransferFrom?h('li',{key:'owner'},'原主人标记将移除　',linkSummary(confirmation.preview.ownerTransferFrom)):null,
          h('li',{key:'proposed'},'保存后　',linkSummary(confirmation.preview.proposed))),
        button('确认变更并同步',()=>saveAlignment(confirmation.values)),button('取消变更',()=>setConfirmation(null))):null);
  };

  const proactiveSwitches={
    proactive:[['paused','暂停全部主动触达'],['ownerOutreachEnabled','私聊主动找主人'],
      ['threadFollowupEnabled','主人私聊挂念回访','事情的约定时段过去后，可主动问一次结果，计入主人每日上限。'],
      ['morningGreetingEnabled','早安问候（不占主动上限）'],['eveningGreetingEnabled','晚安问候（不占主动上限）'],
      ['systemAlertsEnabled','接收 B 站/记忆系统告警']],
    biliBridge:[['dynamicsEnabled','B 站新动态同步'],['dynamicsAllowOwnerPrivate','同步动态给主人'],
      ['shareEnabled','B 站高分视频分享'],['shareAllowOwnerPrivate','分享视频给主人'],['includeLink','附带可点击 B 站链接']],
  };
  const proactiveNumbers={
    proactive:[['dailyOwnerCap','主人每日上限',0,6,'次'],['minIdleMinutes','空闲间隔分钟',30,1440,'分钟'],
      ['maxUnansweredStreak','未回退避次数',1,5,'次'],['groupDailyShareCap','群每日分享上限',0,3,'次'],
      ['greetingWindowMinutes','问候窗口分钟',15,120,'分钟']],
    biliBridge:[['dynamicsPollIntervalSec','动态轮询秒数',60,3600,'秒'],['shareMinScore','视频最低评分',0,20,'分'],
      ['shareDedupeDays','BV 去重天数',1,30,'天']],
  };
  const proactiveActions=[
    ['previewDynamics','pollDynamics','B 站新动态','已启用的主人私聊及白名单群'],
    ['previewShare','triggerShare','B 站视频分享','已启用的主人私聊及白名单群'],
    ['previewOutreach','triggerOutreach','主动找主人','主人私聊'],
    ['previewGreetings',['triggerMorningGreeting','triggerEveningGreeting'],'早安与晚安问候','主人私聊'],
  ];
  const proactiveReasons={
    'paused-or-disabled':'主动触达已暂停',busy:'已有主动触达操作正在运行','paused-or-quiet':'当前暂停或处于安静时段',
    'no-owner':'没有可回复的主人私聊','owner-idle':'尚未达到空闲间隔','owner-unanswered':'正在等待主人回复',
    'owner-daily-cap':'已达到主人每日上限',cooldown:'仍在等待下一次尝试','no-material':'暂无适合开启的话题',
    'no-shareable-video':'暂无可分享的新视频','proactive-skip':'本次跳过',
    'delivery-in-flight':'有一条投递正在等待送达确认','delivery-failed':'发送失败',
    'failure-daily-cap':'已达到今日发送失败上限','failure-cooldown':'发送失败后冷却中',
    'group-daily-cap':'已达到该群今日的分享上限','no-share-target':'暂无已启用的分享对象',
    'no-account':'缺少 B 站账号凭据','baseline-needed':'首次检查将登记已有动态','no-new-dynamics':'暂无可发送的新动态',
    'no-dynamic-target':'暂无已启用的动态接收对象','no-active-dynamic-target':'动态接收对象暂不接收消息',
    'waiting-reverification':'有待发动态正在等待公开复核',
    'dynamics-unavailable':'B 站动态暂不可用',disabled:'该功能已关闭','budget-or-policy':'当前发送范围或配额不允许',
    'already-handled':'该日的问候已处理','outside-greeting-window':'当前不在问候窗口','owner-active-in-window':'主人已在问候窗口发过消息',
  };
  const ProactiveCard=({data,busy,onSave,onTrigger})=>{
    const [draft,setDraft]=React.useState({});
    const [message,setMessage]=React.useState('');
    const [preview,setPreview]=React.useState(null);
    const [confirmSend,setConfirmSend]=React.useState(null);
    const caps=data?.capabilities;
    if(!caps?.proactive||!caps.biliBridge)return null;
    const status=data.proactive;
    const groups=(data.peers??[]).filter(peer=>peer.chatType==='group');
    const masterPeer=(data.peers??[]).find(peer=>peer.chatType==='private'&&peer.isMaster);
    const form={proactive:{...caps.proactive,...draft.proactive},biliBridge:{...caps.biliBridge,...draft.biliBridge}};
    const change=(section,key,value)=>setDraft(prev=>({...prev,[section]:{...prev[section],[key]:value}}));
    const allowlists=[['dynamicsAllowedGroups','同步动态的群'],['shareAllowedGroups','分享视频的群']];
    const operate=async op=>{
      setMessage('');
      setConfirmSend(null);
      const result=await onTrigger(op);
      if(!result)return;
      const count=result.pushed??result.accepted;
      const reason=result.reason??result.outcomes?.find(item=>item.reason)?.reason;
      const confirmed=result.confirmed??(result.deliveryStatus==='confirmed'?1:0);
      setMessage([confirmed?`已送达 ${confirmed} 条消息`:'',count&&result.deliveryStatus!=='confirmed'?`已排队 ${Number(count)} 条消息`:'',
        result.pending?'正在生成消息':'',reason?`已跳过 · ${proactiveReasons[reason]??reason}`:''].filter(Boolean).join(' · ')||'本次没有新消息');
    };
    const showPreview=async op=>{
      const result=await onTrigger(op);
      if(result)setPreview({op,result});
    };
    const formatTargets=peers=>(peers??[]).map(peer=>`${peer.name}（${peer.chatType==='group'?'群聊':'私聊'}）`).join('、')||'暂无';
    const greetingText=(delivery,sentToday)=>delivery==='confirmed'?'已送达':delivery==='in-flight'?'发送中':
      delivery==='failed'?'发送失败':sentToday?'已排队或已发送':'未发送';
    const greetingStatus=(period)=>form.proactive[`${period}GreetingEnabled`]===false?'已关闭':
      greetingText(status?.greetings?.[`${period}Status`],status?.greetings?.[`${period}SentToday`]);
    const requestSend=(op,label,scope)=>{
      const actionText=op==='triggerMorningGreeting'?'早安问候':op==='triggerEveningGreeting'?'晚安问候':label;
      const targetText=op.startsWith('trigger')&&['triggerMorningGreeting','triggerEveningGreeting','triggerOutreach'].includes(op)&&masterPeer
        ?`${masterPeer.name??masterPeer.displayName??'主人'}（私聊）`:scope;
      setConfirmSend({op,label:actionText,target:targetText});
    };
    return h(Card,{title:'B 站推送与主动找主人',icon:'clock'},
      h(KV,{items:[['运行状态',status?.enabled===false?'已关闭':status?.paused?'已暂停':status?.quiet?'安静时段':status?.active?'运行中':'未就绪'],
        ['今日找主人',`${status?.dailyOwnerCount??0} / ${form.proactive.dailyOwnerCap}`],['连续未回复',status?.unansweredStreak??0],
        ['主人私聊已送达',status?.confirmedCount??0],['今日主动失败',status?.dailyFailedCount??0],
        ['今日主人投递总失败',status?.ownerDeliveryFailedToday??status?.dailyFailedCount??0],
        ['今日早安',greetingStatus('morning')],['今日晚安',greetingStatus('evening')],
        status?.cooldownUntil>0?['冷却截至',fmtTime(status.cooldownUntil)]:null,
        ['最近动态检查',fmtTime(status?.dynamics?.lastPollAt)],['最近动态推送',fmtTime(status?.dynamics?.lastPushedAt)],
        ['最近视频分享',fmtTime(status?.share?.lastSharedAt)],status?.lastError?['运行提示',status.lastError]:null,
        status?.dynamics?.lastError?['动态提示',status.dynamics.lastError]:null]}),
      h('form',{onSubmit:async event=>{
        event.preventDefault();
        const values=Object.fromEntries(Object.entries(draft).map(([section,fields])=>[section,Object.fromEntries(
          Object.entries(fields).map(([key,value])=>[key,proactiveNumbers[section].some(([field])=>field===key)?Number(value):value]))]));
        if(await onSave(values))setDraft({});
      }},
        h('div',{className:'yuyu-setting-list'},...Object.entries(proactiveSwitches).flatMap(([section,fields])=>fields.map(([key,label,hint])=>
          h(SwitchRow,{key,label,hint,checked:form[section][key]===true,onChange:value=>change(section,key,value)})))),
        h('div',{className:'yuyu-num-grid'},
          ...[['quietStart','安静时段开始'],['quietEnd','安静时段结束'],['morningGreetingTime','早安时间'],['eveningGreetingTime','晚安时间']]
            .map(([key,label])=>h('label',{key,className:'yuyu-num-field'},label,
            h('input',{className:'yuyu-input',type:'time',required:true,value:form.proactive[key],onChange:event=>change('proactive',key,event.target.value)}))),
          ...Object.entries(proactiveNumbers).flatMap(([section,fields])=>fields.map(([key,label,min,max,unit])=>
            h(NumField,{key,label,min,max,unit,required:true,value:form[section][key],onChange:value=>change(section,key,value)})))),
        ...allowlists.map(([key,label])=>h('fieldset',{key,className:'yuyu-setting-list'},h('legend',null,label),
          groups.length?groups.map(peer=>{
            const allowed=form.biliBridge[key]??[];
            return h(SwitchRow,{key:peer.chatId,label:peer.name??peer.chatId,checked:allowed.includes(peer.chatId),
              hint:peer.replying===false?'需要开启回应后才能推送':null,
              onChange:checked=>change('biliBridge',key,checked?[...allowed,peer.chatId]:allowed.filter(id=>id!==peer.chatId))});
          }):h('p',{className:'yuyu-muted'},'暂无已登记的群聊'))),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!busy||!Object.keys(draft).length},'保存主动触达设置'))),
      ...proactiveActions.map(([readOp,sendOp,label,scope])=>h('fieldset',{key:readOp,className:'yuyu-setting-list'},h('legend',null,label),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn',type:'button',disabled:!!busy,onClick:()=>showPreview(readOp)},'预览候选（只读）'),
          ...[sendOp].flat().map(op=>h('button',{key:op,className:'yuyu-btn',type:'button',
            disabled:!!busy||!status?.active||status.enabled===false||status.paused,onClick:()=>requestSend(op,label,scope)},
          op==='triggerMorningGreeting'?'立即发送早安':op==='triggerEveningGreeting'?'立即发送晚安':`立即发送 · ${scope}`))),
        preview?.op===readOp?h('div',{role:'status'},
          h('p',null,preview.result.source,' · 目标 ',formatTargets(preview.result.targets)),
          preview.result.reason?h('p',null,proactiveReasons[preview.result.reason]??preview.result.reason):null,
          ...(preview.result.candidates??[]).map((item,i)=>readOp==='previewGreetings'?h('p',{key:i},
            `${item.label} ${item.time} · ${item.deliveryStatus==='confirmed'?'今日已送达':item.deliveryStatus==='in-flight'?'今日发送中':item.deliveryStatus==='failed'?'上次发送失败':item.sentToday?'今日已排队或已发送':proactiveReasons[item.reason]??'可以发送'}`):h('div',{key:i},
            h('p',null,item.source,' · ',formatTargets(item.targets)),
            item.text?h('p',{style:{whiteSpace:'pre-wrap'}},item.text):h('p',null,proactiveReasons[item.reason]??item.reason)))):null)),
      confirmSend?h('div',{className:'yuyu-warn',role:'region','aria-label':'确认主动外发'},
        h('p',null,`确认向「${confirmSend.target}」立即发送「${confirmSend.label}」？`),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'button',disabled:!!busy,onClick:()=>operate(confirmSend.op)},'确认发送'),
          h('button',{className:'yuyu-btn',type:'button',disabled:!!busy,onClick:()=>setConfirmSend(null)},'取消'))):null,
      message?h('p',{className:'yuyu-muted',role:'status'},message):null);
  };

  const BiliControlCard=({data,busy,onSaveCapability,onBiliAction})=>{
    const [draft,setDraft]=React.useState(null);
    const [message,setMessage]=React.useState('');
    const config=data?.capabilities?.biliBridge;
    if(!config)return null;
    const control=data.bili?.control;
    const available=control?.available===true;
    const quota=control?.quotaToday, limits=control?.limits;
    const peakOffload=control?.peakOffload===true;
    const scheduler=control?.loggedIn===false?'未登录':control?.scheduler?.running?'运行中':'已停止';
    const act=async(op,values)=>{
      setMessage('');
      const result=await onBiliAction(op,values);
      if(result?.skipped){
        const waits=result.reason==='cooldown'?`请等待 ${result.cooldownRemainingSec} 秒`:
          ['peak','peak-hours','peak-offload','peak-window'].includes(result.reason)?'当前是高峰时段':
          ['budget','daily-budget','quota'].includes(result.reason)?'已达到额度':
          result.reason==='budget-unavailable'?'token 预算暂不可用':
          result.reason==='busy'?'已有任务在运行':'当前条件不允许执行';
        setMessage(`本次跳过 · ${waits}`);
      }else if(result?.ok){
        if(op==='controlWake')setMessage('已投递巡逻指令（后台排队）');
        else if(op==='controlListen')setMessage(result.triggered?'已检查评论并唤醒处理':'已检查评论，暂无新消息');
        else setMessage('操作已完成');
      }
    };
    const button=(label,op,values)=>h('button',{key:label,className:'yuyu-btn',type:'button',
      disabled:!!busy||!available||control.enabled===false,onClick:()=>act(op,values)},label);
    return h(Card,{title:'B 站账号远控（SurfCore）',icon:'settings'},
      h(KV,{items:[['SurfCore 连接',available?'已连接':'未就绪'],
        available?['巡逻状态',scheduler]:null,
        available?['峰时顺延',`${peakOffload?'已开启':'已关闭'} · ${control.peakNow?'高峰时段':'空闲时段'}`]:null,
        available?['今日评论额度',`普通评论 ${quota?.comment??quota?.total??'—'} / ${limits?.daily??'—'} · 回复 ${quota?.reply??'—'} / ${limits?.replyDaily??'—'} · 提及 ${quota?.ta??'—'} / ${limits?.taDaily??'—'}`]:null,
        Number.isFinite(control?.memoryCard?.percent)?['SurfCore 记忆卡用量',`${control.memoryCard.percent}%`]:null]}),
      h('form',{onSubmit:async event=>{
        event.preventDefault();
        if(draft!==null&&await onSaveCapability('biliBridge',{ownerControlEnabled:draft}))setDraft(null);
      }},
      h(SwitchRow,{label:'允许主人在微信私聊遥控 B 站',checked:draft??config.ownerControlEnabled??true,onChange:setDraft}),
      h('div',{className:'yuyu-form-footer'},h('button',{className:'yuyu-btn','data-primary':true,type:'submit',
        disabled:!!busy||draft===null},'保存远控设置'))),
      h('div',{className:'yuyu-form-footer'},button('暂停 B 站','controlPause'),button('恢复 B 站','controlResume'),
        button('立刻巡逻 B 站','controlWake'),button('强制巡逻 B 站（越过峰时）','controlWake',{force:true}),
        button('立刻检查评论','controlListen'),button('强制检查评论（越过峰时）','controlListen',{force:true}),
        button('切换峰时顺延','controlPeakOffload',{enabled:!peakOffload})),
      message?h('p',{className:'yuyu-muted',role:'status'},message):null);
  };

  const BiliTab=({data,busy,onSaveCapability,onRefreshBili,onBiliAction,onSaveProactive,onTriggerProactive})=>h('div',null,
    h(PublicReadCard,{capability:'biliBridge',data,busy,onSaveCapability,onRefresh:onRefreshBili}),
    h(BiliControlCard,{data,busy,onSaveCapability,onBiliAction}),
    h(ReverseBiliCard,{data,busy,onSaveCapability,onBiliAction}),
    h(ProactiveCard,{data,busy,onSave:onSaveProactive,onTrigger:onTriggerProactive}));

  const routeKey=(provider,model)=>{
    const p=String(provider??'').trim(),m=String(model??'').trim();
    if(!m||m==='auto')return'auto';
    return p?JSON.stringify([p,m]):'raw:'+m;
  };
  const parseRouteKey=val=>{
    if(!val||val==='auto')return{provider:'',model:'auto'};
    if(val.startsWith('raw:'))return{provider:'',model:val.slice(4)||'auto'};
    try{
      const arr=JSON.parse(val);
      if(Array.isArray(arr)&&arr.length>=2)return{provider:String(arr[0]||''),model:String(arr[1]||'auto')};
    }catch{}
    return{provider:'',model:String(val)};
  };

  const GroupObserverCard=props=>{
    const data=props.data;
    const gate=data?.dispatcher?.groupChat??{};
    const wj=gate?.wakeJudge??{};
    const obs=data?.capabilities?.groupObserver??data?.dispatcher?.groupObserver?.config??{};
    const stats=data?.dispatcher?.groupObserver??null;
    const judgeStats=stats?.wakeJudge??null;
    const metrics=stats?.metrics??null;

    const buildDraft=()=>({
      wakeJudgeMode:wj.mode??'rules',
      judgeRoute:routeKey(wj.provider??'',wj.model??'auto'),
      burstSettleSec:String(wj.burstSettleSec??4),
      burstTriggerCount:String(wj.burstTriggerCount??5),
      minIntervalSec:String(wj.minIntervalSec??120),
      maxPerHourPerChat:String(wj.maxPerHourPerChat??6),
      minChars:String(wj.minChars??4),
      maxChars:String(wj.maxChars??80),
      summaryEnabled:Boolean(obs.summaryEnabled),
      summaryRoute:routeKey(obs.provider??'',obs.model??'auto'),
      retroactiveVision:obs.retroactiveVision!==false,
      summaryMinMessages:String(obs.summaryMinMessages??35),
      summaryIdleSec:String(obs.summaryIdleSec??300),
      summaryMinIntervalSec:String(obs.summaryMinIntervalSec??600),
      summaryMaxChars:String(obs.summaryMaxChars??160),
      snapshotUnreadTurns:String(obs.snapshotUnreadTurns??12),
      topicGapMinutes:String(obs.topicGapMinutes??30),
      memoryExtractEnabled:Boolean(obs.memoryExtractEnabled),
      memoryExtractMinMessages:String(obs.memoryExtractMinMessages??20),
      memoryExtractIdleSec:String(obs.memoryExtractIdleSec??300),
      memoryExtractMinIntervalSec:String(obs.memoryExtractMinIntervalSec??600),
      memoryExtractMaxDailyCalls:String(obs.memoryExtractMaxDailyCalls??30),
    });

    const[draft,setDraft]=React.useState(buildDraft);
    const[catalog,setCatalog]=React.useState(()=>({available:false,defaultRoute:null,providers:[]}));
    const[modelsLoading,setModelsLoading]=React.useState(false);
    const[modelError,setModelError]=React.useState('');

    const sig=JSON.stringify([
      wj.mode,wj.provider,wj.model,wj.burstSettleSec,wj.burstTriggerCount,wj.minIntervalSec,wj.maxPerHourPerChat,wj.minChars,wj.maxChars,
      obs.summaryEnabled,obs.provider,obs.model,obs.retroactiveVision,obs.summaryMinMessages,obs.summaryIdleSec,obs.summaryMinIntervalSec,obs.summaryMaxChars,obs.snapshotUnreadTurns,obs.topicGapMinutes,
      obs.memoryExtractEnabled,obs.memoryExtractMinMessages,obs.memoryExtractIdleSec,obs.memoryExtractMinIntervalSec,obs.memoryExtractMaxDailyCalls,
    ]);
    React.useEffect(()=>{setDraft(buildDraft);},[sig]);

    const loadModels=async signal=>{
      setModelsLoading(true);setModelError('');
      try{
        const res=await call('models',null,signal);
        if(signal?.aborted)return;
        if(res&&Array.isArray(res.providers))setCatalog(res);
      }catch(error){
        if(error?.name!=='AbortError'&&!signal?.aborted)setModelError(error?.message||'读取 DSH 模型列表失败');
      }finally{
        if(!signal?.aborted)setModelsLoading(false);
      }
    };

    React.useEffect(()=>{
      const ac=new AbortController();
      loadModels(ac.signal);
      return()=>ac.abort();
    },[]);

    const providers=Array.isArray(catalog?.providers)?catalog.providers:[];
    const listedKeys=new Set();
    for(const p of providers){
      for(const m of(p.models??[]))listedKeys.add(routeKey(p.id,m.id));
    }
    const defaultLabel=catalog?.defaultRoute?.provider&&catalog?.defaultRoute?.model
      ?`${catalog.defaultRoute.provider} / ${catalog.defaultRoute.model}`:'';

    const renderRouteSelect=(ariaLabel,selectedVal,defaultOptionLabel,onChangeVal)=>{
      const parsed=parseRouteKey(selectedVal);
      const needsFallback=selectedVal!=='auto'&&!listedKeys.has(selectedVal);
      const fallbackLabel=parsed.provider?`${parsed.provider} / ${parsed.model}`:parsed.model;
      return h('select',{className:'yuyu-input','aria-label':ariaLabel,value:selectedVal,style:{minWidth:230,maxWidth:'100%'},onChange:e=>onChangeVal(e.target.value)},
        h('option',{value:'auto'},defaultOptionLabel),
        needsFallback&&h('option',{value:selectedVal},'当前已保存：'+fallbackLabel),
        providers.filter(p=>Array.isArray(p.models)&&p.models.length>0).map(p=>
          h('optgroup',{key:p.id,label:p.name||p.id},
            p.models.map(m=>h('option',{key:p.id+'::'+m.id,value:routeKey(p.id,m.id)},m.name&&m.name!==m.id?`${m.name} (${m.id})`:m.id)))));
    };

    const sw=(label,hint,checked,onChange)=>h('label',{className:'yuyu-switch-row'},
      h('span',{className:'yuyu-switch-copy'},h('strong',null,label),h('span',{className:'yuyu-muted'},hint)),
      h('span',{className:'yuyu-switch'},h('input',{type:'checkbox',checked:!!checked,onChange:e=>onChange(e.target.checked)}),h('span',{className:'yuyu-switch-track'},h('span',{className:'yuyu-switch-thumb'}))));

    const numField=(label,value,unit,onChange)=>h('label',{className:'yuyu-num-field'},
      h('span',null,label),
      h('span',{className:'yuyu-num-ctrl'},
        h('input',{className:'yuyu-input',type:'number',style:{width:64},value:value??'',onChange:e=>onChange(e.target.value)}),
        unit&&h('span',{className:'yuyu-unit'},unit)));

    const cardBusy=!!props.busy;
    const totalModels=providers.reduce((sum,p)=>sum+(p.models?.length??0),0);

    return h(Card,{title:'群聊旁听小模型与话题梗概',icon:'core',right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:modelsLoading,onClick:()=>loadModels()},modelsLoading?'刷新中…':'刷新 DSH 模型')},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
        '直接调用你在 DeepSeek Harness 里已经配置好的模型：话题判定小模型决定连续旁听时哪一波适合插话；背景梗概模型则在后台低频梳理前情，让羽羽接话不突兀。'),
      h('form',{onSubmit:e=>{
        e.preventDefault();
        const jr=parseRouteKey(draft.judgeRoute);
        const sr=parseRouteKey(draft.summaryRoute);
        props.onSave?.({
          groupChat:{
            wakeJudge:{
              mode:draft.wakeJudgeMode,
              provider:jr.provider,
              model:jr.model,
              burstSettleSec:Number(draft.burstSettleSec),
              burstTriggerCount:Number(draft.burstTriggerCount),
              minIntervalSec:Number(draft.minIntervalSec),
              maxPerHourPerChat:Number(draft.maxPerHourPerChat),
              minChars:Number(draft.minChars),
              maxChars:Number(draft.maxChars),
            },
          },
          groupObserver:{
            summaryEnabled:!!draft.summaryEnabled,
            provider:sr.provider,
            model:sr.model,
            retroactiveVision:!!draft.retroactiveVision,
            summaryMinMessages:Number(draft.summaryMinMessages),
            summaryIdleSec:Number(draft.summaryIdleSec),
            summaryMinIntervalSec:Number(draft.summaryMinIntervalSec),
            summaryMaxChars:Number(draft.summaryMaxChars),
            snapshotUnreadTurns:Number(draft.snapshotUnreadTurns),
            topicGapMinutes:Number(draft.topicGapMinutes),
            memoryExtractEnabled:!!draft.memoryExtractEnabled,
            memoryExtractMinMessages:Number(draft.memoryExtractMinMessages),
            memoryExtractIdleSec:Number(draft.memoryExtractIdleSec),
            memoryExtractMinIntervalSec:Number(draft.memoryExtractMinIntervalSec),
            memoryExtractMaxDailyCalls:Number(draft.memoryExtractMaxDailyCalls),
          },
        });
      }},
        h('div',{className:'yuyu-setting-list'},
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'连续旁听插话判定'),
              h('span',{className:'yuyu-muted'},'「仅本地规则」零额外模型调用；「规则 + 小模型话题判定」会在一波消息停顿后请小模型挑最自然的一条唤醒。')),
            h('select',{className:'yuyu-input','aria-label':'判定模式',value:draft.wakeJudgeMode,onChange:e=>setDraft(prev=>({...prev,wakeJudgeMode:e.target.value}))},
              h('option',{value:'rules'},'仅本地规则'),
              h('option',{value:'rules+model'},'规则 + 小模型话题判定'))),
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'话题判定小模型（DSH 已配置模型）'),
              h('span',{className:'yuyu-muted'},totalModels>0?`已发现 ${providers.length} 个供应方、共 ${totalModels} 个模型，推荐选轻量/快速模型。`:'选「跟随 DSH 默认模型」或先点击右上角「刷新 DSH 模型」。')),
            renderRouteSelect(
              '判定小模型',
              draft.judgeRoute,
              defaultLabel?`跟随 DSH 默认模型（${defaultLabel}）`:'跟随 DSH 默认模型',
              val=>setDraft(prev=>({...prev,judgeRoute:val})))),
          sw('开启后台群聊话题梗概卡',
            '高活跃群里消息太快刷过现场窗口时，后台定时用小模型压缩一份近期梗概，唤醒时先读梗概再看现场。',
            draft.summaryEnabled,v=>setDraft(prev=>({...prev,summaryEnabled:v}))),
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'话题梗概模型（可选独立模型）'),
              h('span',{className:'yuyu-muted'},'不单独指定时默认跟随上面的判定模型 / DSH 默认模型。')),
            renderRouteSelect(
              '话题梗概模型',
              draft.summaryRoute,
              defaultLabel?`跟随判定模型 / DSH 默认（${defaultLabel}）`:'跟随判定模型 / DSH 默认',
              val=>setDraft(prev=>({...prev,summaryRoute:val})))),
          sw('唤醒时回溯最近群图识图',
            '平常旁听看到图片不打扰，只在真正唤醒接话时把最近 5 分钟内的群图片送去识图。',
            draft.retroactiveVision,v=>setDraft(prev=>({...prev,retroactiveVision:v}))),
          sw('开启后台群聊长期记忆提炼（连续旁听）',
            '仅对连续观察模式下开启群记忆的常规群生效，默认关闭。低频顺序扫描未消费群消息并按原话校验写入群友人物卡与群经历。',
            draft.memoryExtractEnabled,v=>setDraft(prev=>({...prev,memoryExtractEnabled:v})))),
        h('div',{className:'yuyu-num-grid'},
          numField('停顿聚合秒数',draft.burstSettleSec,'秒',v=>setDraft(prev=>({...prev,burstSettleSec:v}))),
          numField('攒够条数即判',draft.burstTriggerCount,'条',v=>setDraft(prev=>({...prev,burstTriggerCount:v}))),
          numField('同群最短间隔',draft.minIntervalSec,'秒',v=>setDraft(prev=>({...prev,minIntervalSec:v}))),
          numField('每群每小时上限',draft.maxPerHourPerChat,'次',v=>setDraft(prev=>({...prev,maxPerHourPerChat:v}))),
          numField('最少字数',draft.minChars,'字',v=>setDraft(prev=>({...prev,minChars:v}))),
          numField('最长字数',draft.maxChars,'字',v=>setDraft(prev=>({...prev,maxChars:v}))),
          numField('现场展开未读',draft.snapshotUnreadTurns,'条',v=>setDraft(prev=>({...prev,snapshotUnreadTurns:v}))),
          numField('话题断档分界',draft.topicGapMinutes,'分钟',v=>setDraft(prev=>({...prev,topicGapMinutes:v}))),
          numField('梗概至少累积',draft.summaryMinMessages,'条',v=>setDraft(prev=>({...prev,summaryMinMessages:v}))),
          numField('停聊兜底总结',draft.summaryIdleSec,'秒',v=>setDraft(prev=>({...prev,summaryIdleSec:v}))),
          numField('梗概最短间隔',draft.summaryMinIntervalSec,'秒',v=>setDraft(prev=>({...prev,summaryMinIntervalSec:v}))),
          numField('梗概字数上限',draft.summaryMaxChars,'字',v=>setDraft(prev=>({...prev,summaryMaxChars:v}))),
          numField('提炼积累条数',draft.memoryExtractMinMessages,'条',v=>setDraft(prev=>({...prev,memoryExtractMinMessages:v}))),
          numField('提炼空闲等待',draft.memoryExtractIdleSec,'秒',v=>setDraft(prev=>({...prev,memoryExtractIdleSec:v}))),
          numField('提炼最短间隔',draft.memoryExtractMinIntervalSec,'秒',v=>setDraft(prev=>({...prev,memoryExtractMinIntervalSec:v}))),
          numField('每日提炼总上限',draft.memoryExtractMaxDailyCalls,'次',v=>setDraft(prev=>({...prev,memoryExtractMaxDailyCalls:v})))),
        modelError&&h('p',{className:'yuyu-muted',style:{color:'var(--dsw-alias-state-error-primary,#b91c1c)',margin:'8px 0 0'}},modelError),
        (judgeStats||metrics)&&h('div',{className:'yuyu-chips',style:{marginTop:10}},
          metrics&&h('span',{className:'yuyu-chip'},`小模型判题 ${metrics.judgeChecks??0} 次 · 唤醒 ${metrics.judgeWakes??0} 次`),
          (metrics?.judgeFallbackWakes>0||metrics?.judgeCircuitSkips>0)&&h('span',{className:'yuyu-chip'},`故障兜底 ${metrics?.judgeFallbackWakes??0} 次 · 熔断跳过 ${metrics?.judgeCircuitSkips??0} 次`),
          judgeStats&&h('span',{className:'yuyu-chip'},`命中 ${judgeStats.accepted??0} / 拒接 ${judgeStats.refused??0} / 失败 ${judgeStats.failed??0}`),
          metrics&&h('span',{className:'yuyu-chip'},`已缓存梗概 ${metrics.summaryChats??0} 群（累计生成 ${metrics.summariesBuilt??0} 次）`),
          metrics&&h('span',{className:'yuyu-chip'},`后台记忆提炼 ${metrics.extractRuns??0} 次 · 人物 +${metrics.extractPeopleWritten??0} / 经历 +${metrics.extractEpisodesWritten??0} · 今日 ${metrics.dailyCallsToday??0}/${draft.memoryExtractMaxDailyCalls}`),
          judgeStats?.lastRoute&&h('span',{className:'yuyu-chip'},`最近判定路由：${judgeStats.lastRoute}`),
          judgeStats?.lastError&&h('span',{className:'yuyu-chip'},`最近判定异常：${judgeStats.lastError}`)),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!cardBusy},h(Icon,{name:'check',size:14}),cardBusy?'正在保存…':'保存小模型与梗概设置'),
          h('span',{className:'yuyu-muted'},'保存会写入设置并平滑刷新调度与旁听器。'))));
  };

  const MemorySharingCard=({data:d,busy:cardBusy,onSave,onInspectSession})=>{
    const sharing=d?.capabilities?.memorySharing??null;
    const [draft,setDraft]=React.useState(null);
    if(!sharing)return null;
    const peerNameById={};
    for(const p of d?.peers??[])if(p?.chatId)peerNameById[p.chatId]=p.name??p.displayName??p.chatId;
    const trustedList=Array.isArray(sharing.trustedChats)?sharing.trustedChats:[];
    const trustedSet=new Set(trustedList);
    const bridgeChatsList=(Array.isArray(sharing.trustedRecentBridgeChats)?sharing.trustedRecentBridgeChats:[]).filter(id=>trustedSet.has(id));
    const bridgeNames=bridgeChatsList.map(id=>peerNameById[id]??id);
    const trustedNames=trustedList.map(id=>peerNameById[id]??id);
    const form=draft??{
      ownerUnified:sharing.ownerUnified===true,
      ownerRecentBridge:sharing.ownerRecentBridge===true,
      ownerRecentHours:sharing.ownerRecentHours??4,
      ownerRecentItems:sharing.ownerRecentItems??4,
      trustedRecentBridgeMode:sharing.trustedRecentBridgeMode==='overlap-only'?'overlap-only':'overlap-or-recent',
    };
    const waitingOwnerUnified=!form.ownerUnified&&form.ownerRecentBridge;
    const fallbackScopes=()=>{
      const bridgeSet=new Set(bridgeChatsList);
      const bridgeModeLabel=form.trustedRecentBridgeMode==='overlap-only'?'保守模式（仅关键词重叠）':'自然模式（方案B）';
      const list=[{
        kind:'desktop',
        label:'桌宠（Coopanion）',
        longTerm:form.ownerUnified?'主人非敏感长期记忆 + 跨端互通':'仅桌宠本端记忆',
        recentBridge:form.ownerRecentBridge
          ?(form.ownerUnified?`可带入最近 ${form.ownerRecentHours} 小时（最多 ${form.ownerRecentItems} 条）`:'等待开启主人域全通')
          :'未开启',
        recentBridgeState:form.ownerRecentBridge?(form.ownerUnified?'active':'waiting'):'off',
        rule:form.ownerUnified?'主人域全通':'主人域全通（已关闭）',
      }];
      for(const p of d?.peers??[]){
        if(!p?.chatId)continue;
        if(p.isMaster){
          list.push({
            kind:'owner-private',chatId:p.chatId,chatType:'private',label:p.name??p.displayName??p.chatId,
            longTerm:form.ownerUnified?'主人非敏感长期记忆 + 跨端互通':(trustedSet.has(p.chatId)?'跨端非敏感长期记忆（互通）':'仅本会话'),
            recentBridge:form.ownerRecentBridge?(form.ownerUnified?`可带入最近 ${form.ownerRecentHours} 小时（最多 ${form.ownerRecentItems} 条）`:'等待开启主人域全通'):'未开启',
            recentBridgeState:form.ownerRecentBridge?(form.ownerUnified?'active':'waiting'):'off',
            rule:form.ownerUnified?'主人域全通':(trustedSet.has(p.chatId)?'指定受信全通':'仅本会话'),
          });
        }else if(trustedSet.has(p.chatId)){
          const chatType=p.chatType??'group';
          const bridgeOn=chatType==='group'&&bridgeSet.has(p.chatId);
          list.push({
            kind:'trusted-chat',chatId:p.chatId,chatType,label:p.name??p.displayName??p.chatId,
            longTerm:'跨端非敏感长期记忆（互通）',
            recentBridge:chatType==='group'
              ?(bridgeOn?`主人在场可轻带近期动态（${bridgeModeLabel}）`:'未开启（仅主人在场可开）')
              :'仅限主人非群会话',
            recentBridgeState:bridgeOn?'active':'off',
            rule:'指定受信全通',
          });
        }else{
          list.push({
            kind:p.chatType==='group'?'regular-group':'other-private',chatId:p.chatId,chatType:p.chatType??'private',label:p.name??p.displayName??p.chatId,
            longTerm:p.chatType==='group'?'仅本群（需开启群记忆）':'仅本私聊会话',recentBridge:'不带入',recentBridgeState:'off',rule:'默认会话隔离',
          });
        }
      }
      return{hiddenOrdinaryCount:0,items:list};
    };
    const effective=sharing.effectiveScopes??fallbackScopes();
    const scopeRows=Array.isArray(effective?.items)?effective.items:[];
    return h(Card,{title:'跨端统一记忆',icon:'shield'},
      h('form',{onSubmit:e=>{
        e.preventDefault();
        onSave({
          ownerUnified:form.ownerUnified,
          ownerRecentBridge:form.ownerRecentBridge,
          ownerRecentHours:Number(form.ownerRecentHours),
          ownerRecentItems:Number(form.ownerRecentItems),
          trustedRecentBridgeMode:form.trustedRecentBridgeMode==='overlap-only'?'overlap-only':'overlap-or-recent',
        });
      }},
        h('div',{className:'yuyu-setting-list'},
          h(SwitchRow,{checked:form.ownerUnified,onChange:v=>setDraft({...form,ownerUnified:v}),label:'主人域全通（桌宠 ↔ 微信主人私聊 ↔ 群经历自动互通）'}),
          h(SwitchRow,{checked:form.ownerRecentBridge,onChange:v=>setDraft({...form,ownerRecentBridge:v}),
            label:'跨端近期动态桥接（自然接上另一端刚聊过的话题）',
            hint:waitingOwnerUnified?'等待开启主人域全通：已保留以下时间与条数，但暂不实际注入':null}),
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'已信任群内主人在场近期桥接策略'),
              h('span',{className:'yuyu-muted'},'仅在「会话」页单独打开「主人近期桥接」的信任群里、且本轮由主人亲自发言时生效；群友发言回合始终 0 注入。')),
            h('select',{className:'yuyu-input','aria-label':'信任群主人近期桥接模式',value:form.trustedRecentBridgeMode,
              onChange:e=>setDraft({...form,trustedRecentBridgeMode:e.target.value})},
              h('option',{value:'overlap-or-recent'},'自然模式（方案B：有话题重合带 1—2 条；无重合时轻带 2 小时内 1 条短动态）'),
              h('option',{value:'overlap-only'},'保守模式（方案A：仅当主人话里出现重合关键词时带入）')))),
        h('div',{className:'yuyu-num-grid'},
          h(NumField,{label:'回顾最近',min:1,max:24,value:form.ownerRecentHours,onChange:v=>setDraft({...form,ownerRecentHours:v}),unit:'小时'}),
          h(NumField,{label:'最多带',min:1,max:8,value:form.ownerRecentItems,onChange:v=>setDraft({...form,ownerRecentItems:v}),unit:'条'})),
        waitingOwnerUnified
          ?h('div',{className:'yuyu-row',style:{marginTop:8}},
              h(Tag,{tone:'warn'},'等待开启主人域全通'),
              h('span',{className:'yuyu-muted'},'近期桥接的时间（',form.ownerRecentHours,' 小时）和条数（',form.ownerRecentItems,' 条）已保留，打开「主人域全通」后自动生效。'))
          :null,
        h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'仅对已绑定主人的桌宠与私聊生效；标为保密、密码口令与已撤回消息始终硬拦截。已信任会话（',trustedList.length,'）：',trustedNames.length?trustedNames.join('、'):'无','；其中开启主人在场近期桥接（',bridgeChatsList.length,' 群）：',bridgeNames.length?bridgeNames.join('、'):'无','。'),
        !form.ownerUnified&&trustedList.length>0
          ?h('p',{className:'yuyu-warn yuyu-banner',style:{marginTop:8,marginBottom:0}},h(Icon,{name:'info',size:15}),'提示：虽然当前关闭了「主人域全通」，上面列出的已信任会话仍可读取主人非敏感长期记忆；如需彻底隔离，请到「会话」页逐个关闭。')
          :null,
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!cardBusy},h(Icon,{name:'check',size:14}),cardBusy?'正在保存…':'保存统一记忆设置'),
          h('span',{className:'yuyu-muted'},'保存后立即更新授权（微信运行中会自动重启连接，暂停时仅保存配置）。'))),
      h('details',{className:'yuyu-disclosure',style:{marginTop:12,marginBottom:0}},
        h('summary',null,
          h('span',{className:'yuyu-row'},h(Icon,{name:'eye',size:15}),'查看生效范围（',scopeRows.length,' 项）'),
          h(Icon,{name:'chevron',size:15,className:'yuyu-disclosure-chev'})),
        h('div',{className:'yuyu-disclosure-body'},
          scopeRows.length===0
            ?h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},'暂无已登记会话。')
            :h('div',{className:'yuyu-table-wrap',style:{marginTop:8}},
                h('table',{className:'yuyu-table'},
                  h('thead',null,h('tr',null,h('th',null,'对象 / 会话'),h('th',null,'长期记忆'),h('th',null,'近期对话桥接'),h('th',null,'生效设置'))),
                  h('tbody',null,...scopeRows.map((item,idx)=>h('tr',{key:item.chatId??item.kind??idx},
                    h('td',null,item.chatId&&onInspectSession
                      ?h('button',{type:'button',className:'yuyu-link-btn',onClick:()=>onInspectSession(item.label??item.chatId),title:'跳转到「会话」页对应授权行'},item.label??item.chatId)
                      :h('strong',null,item.label??'桌宠')),
                    h('td',null,item.longTerm),
                    h('td',null,item.recentBridgeState==='waiting'
                      ?h(Tag,{tone:'warn'},item.recentBridge)
                      :item.recentBridgeState==='active'
                        ?h(Tag,{tone:'ok'},item.recentBridge)
                        :item.recentBridge),
                    h('td',null,item.rule)))))),
          effective?.hiddenOrdinaryCount>0
            ?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'另有 ',effective.hiddenOrdinaryCount,' 个普通会话未展开，均遵循默认会话隔离。')
            :null)));
  };

  // ---------------------------------------------------------------- 总览
  const Overview=props=>{
    const data=props.data;
    const state=data?.state??'';
    const running=['ready','starting','loading-ui'].includes(state);
    const paused=['stopped','disabled','worker-stopped'].includes(state);
    const health=data?.health,build=data?.build,backlog=health?.backlog;
    const tone=running?'ok':data?.lastProblem?'err':paused?'idle':'warn';
    const actionKind=running?'pause':paused?'resume':null;

    const warning=!problemLive(data)
      ?null
      :h('div',{className:'yuyu-warn yuyu-banner',role:'status'},
          h(Icon,{name:'alert',size:16}),
          h('span',null,'需要处理：',problemText(data.lastProblem.code),'（',fmtTime(data.lastProblem.at),'）'));

    const recoveredLine=(data?.lastProblem&&!problemLive(data))
      ?h('p',{className:'yuyu-muted',role:'status',style:{margin:'8px 0 0'}},
          '最近一次异常已自行恢复：',problemText(data.lastProblem.code),'（',fmtTime(data.lastProblem.at),'）')
      :null;

    const button=actionKind
      ?h('button',{className:'yuyu-btn','data-primary':true,disabled:!!props.busy,onClick:()=>props.onAction(actionKind)},
          h(Icon,{name:actionKind==='pause'?'pause':'play',size:14}),
          props.busy?(actionKind==='pause'?'正在暂停…':'正在恢复…'):(actionKind==='pause'?'暂停微信':'恢复微信'))
      :null;

    const readLine=h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},
      '运行时状态更新于 ',fmtTime(health?.at??data?.stateSince),
      '；最近一次成功读取微信消息 ',health?.lastReadOkAt?fmtTime(health.lastReadOkAt):'还没有成功过',
      health?.lastReadOkAgeSec!=null?'（'+fmtAgo(health.lastReadOkAgeSec)+'）':'');

    const failLine=health?.lastReadFailureCode
      ?h('p',{className:'yuyu-muted',style:{margin:'4px 0 0'}},
          '最近一次读取失败：',problemText(health.lastReadFailureCode),'（连续 ',health.consecutiveReadFailures??0,' 次）')
      :null;

    const errorLine=props.actionError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},h(Icon,{name:'alert',size:15}),props.actionError):null;

    const stateCard=h(Card,{title:'微信状态',icon:'wechat',right:button},
      h('div',{className:'yuyu-row'},
        h(Tag,{tone},runtimeStates[state]??(state.startsWith('blocked')?'当前操作被阻挡':(state?'状态异常':'正在读取'))),
        health?.worker?.alive?h(Tag,{tone:'info'},'PID ',health.worker.pid??'—'):null),
      readLine,failLine,recoveredLine,errorLine);

    const desktop=data?.core?.adapters?.coopanion;
    const desktopLabel={connected:'已连接',waiting:'等待连接',paused:'已暂停',disabled:'未配置',error:'启动失败'}[desktop?.state];
    const coreAction=['paused','connected','waiting'].includes(desktop?.state)
      ?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!props.busy,
          onClick:()=>props.onAction(desktop.state==='paused'?'resumeDesktop':'pauseDesktop')},
          h(Icon,{name:desktop.state==='paused'?'play':'pause',size:13}),
          desktop.state==='paused'?'恢复桌宠':'暂停桌宠')
      :null;
    const coreCard=data?.core?h(Card,{title:'羽羽 Core',icon:'core',right:coreAction},
      h(KV,{items:[
        ['Core',data.core.state==='ready'?'运行中':'正在停止'],
        ['人设版本',data.persona?.last?.revision??data.persona?.remote?.revision??'待加载'],
        ['共享策略',data.core.policyRevision],
        ['记忆索引',data.core.indexer?.running?'运行中，待处理 '+(data.core.indexer.pending??'—'):'未启用'],
        ['桌宠',desktopLabel??'未配置'],
        desktop?.lastSeenAt?['桌宠最近连接',fmtTime(desktop.lastSeenAt)]:null
      ]}),
      desktop?.error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},h(Icon,{name:'alert',size:15}),desktop.error):null):null;

    const peers=data?.peers??[];
    const registry=data?.dispatcher?.registry??null;
    const replyingCount=peers.filter(p=>p.replying!==false).length;
    const t=data?.telemetry;

    const kpiStrip=h('div',{className:'yuyu-kpi-grid'},
      h('div',{className:'yuyu-kpi'},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'users',size:13}),'启用会话'),
        h('span',{className:'yuyu-kpi-val'},peers.length?`${replyingCount} / ${peers.length}`:'未发现'),
        h('span',{className:'yuyu-kpi-sub'},peers.length?'会回应 / 已登记':'暂无聊天')),
      h('div',{className:'yuyu-kpi'},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'clock',size:13}),'等待与积压'),
        h('span',{className:'yuyu-kpi-val'},backlog?`${backlog.inboundOpen} · ${backlog.outboundOpen}`:'—'),
        h('span',{className:'yuyu-kpi-sub'},'入站待处理 · 出站待发送')),
      h('div',{className:'yuyu-kpi'},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'activity',size:13}),'24h 唤醒 / 送达'),
        h('span',{className:'yuyu-kpi-val'},t?`${t.wakes.total} / ${t.outcomes.confirmed??0}`:'—'),
        h('span',{className:'yuyu-kpi-sub'},t?'近24小时真实统计':'遥测未开启')),
      h('div',{className:'yuyu-kpi'},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'core',size:13}),'生成 / 投递 P50'),
        h('span',{className:'yuyu-kpi-val'},t?.turnLatencyMs?.count?`${t.turnLatencyMs.p50} / ${t?.latencyMs?.count?t.latencyMs.p50:'—'} ms`:'—'),
        h('span',{className:'yuyu-kpi-sub'},t?.turnLatencyMs?.count?`样本 ${t.turnLatencyMs.count} 轮`:'暂无延迟样本')));

    const peerChips=peers.length===0
      ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有发现任何聊天。')
      :h('div',{className:'yuyu-chips'},...peers.map((p,i)=>h('span',{key:p.chatId??i,className:'yuyu-chip','data-off':p.replying===false},
          h(Icon,{name:p.chatType==='group'?'users':'user',size:12}),
          h('strong',null,p.name),
          h('span',null,p.chatType==='group'?'群聊':'私聊',' · ',p.replying===false?'不回应':'会回应'))));
    const scopeCard=h(Card,{title:'启用的范围',icon:'users'},peerChips,
      h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},
        registry?.enabled
          ?`每个微信聊天都有独立的 DSH 会话。共 ${peers.length} 个聊天，其中 ${replyingCount} 个会回应；其余只记录不回应，可在会话页逐条打开。`
          :'只处理这里列出的会话；群聊需要真实 @ 才会回应。'));

    const backlogItems=[
      ['入站待处理',backlog?backlog.inboundOpen+' 条'+(backlog.oldestInboundAgeSec!=null?'（最老 '+fmtAgo(backlog.oldestInboundAgeSec)+'）':''):'—'],
      ['出站待发送',backlog?backlog.outboundOpen+' 条'+(backlog.oldestOutboundAgeSec!=null?'（最老 '+fmtAgo(backlog.oldestOutboundAgeSec)+'）':''):'—'],
      ['微信连接',health?.worker?.alive?'运行中（PID '+(health.worker.pid??'—')+'）':'未连接'],
      ['独占锁',health?.owner?.held?'已持有':'未持有']
    ];
    const backlogCard=h(Card,{title:'等待与积压',icon:'clock'},h(KV,{items:backlogItems}));

    const recent=(data?.deliveries??[]).slice(0,5);
    const unknownCount=(data?.deliveries??[]).filter(row=>Array.isArray(row.outbound)&&row.outbound.includes('unknown')).length;
    const activityCard=h(Card,{title:'最近活动',icon:'sessions',right:unknownCount>0?h(Tag,{tone:'warn'},'待核对 ',unknownCount,' 条'):null},
      unknownCount>0
        ?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginBottom:10}},
            h(Icon,{name:'alert',size:15}),
            h('span',null,'当前有 ',unknownCount,' 条「发送结果待核对」记录，请先对照微信聊天确认，不要重发。'))
        :null,
      recent.length===0
        ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有投递记录。')
        :h('ul',{className:'yuyu-list'},...recent.map(row=>{
            const result=row.outbound.length
              ?row.outbound.map(s=>outStatus[s]??s).join('、')
              :(inboundState[row.inbound]??row.inbound);
            return h('li',{key:row.id,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
              h('span',null,fmtTime(row.sentAt),' · ',row.chatType==='group'?'群聊':'私聊'),
              h(Tag,{tone:row.outbound.includes('confirmed')?'ok':row.outbound.includes('unknown')?'warn':row.outbound.includes('failed')?'err':'idle'},result));
          })));

    const buildLine=h('div',{className:'yuyu-footer'},
      h('span',null,'代码版本：已加载 ',build?.loaded?.version??'—',' · 磁盘 ',build?.disk?.version??'—',build&&!build.packageMatches?'（需要重启 DSH 才会生效）':''),
      h('span',null,'worker ',build?.transportMatches?'与 transport 一致':'等待握手'));

    return h('div',null,
      warning,
      h('div',{className:'yuyu-grid-2'},stateCard,activityCard),
      coreCard?h('div',{className:'yuyu-grid-2'},backlogCard,coreCard):backlogCard,
      scopeCard,
      h('details',{className:'yuyu-disclosure yuyu-ov-diag'},
        h('summary',null,
          h('span',{className:'yuyu-row'},h(Icon,{name:'activity',size:15}),'诊断、延迟与构建详情',t?.turnLatencyMs?.count?h('span',{className:'yuyu-muted'},'（生成 P50 ',t.turnLatencyMs.p50,'ms · 投递 P50 ',t?.latencyMs?.count?t.latencyMs.p50:'—','ms）'):null),
          h(Icon,{name:'chevron',size:15,className:'yuyu-disclosure-chev'})),
        h('div',{className:'yuyu-disclosure-body'},
          kpiStrip,
          h(DiagnosticsCard,{data}),
          buildLine)));
  };

  // ---------------------------------------------------------------- 会话
  const Sessions=props=>{
    const data=props.data;
    const peers=data?.peers??[],conversations=data?.conversations??[];
    const gate=data?.dispatcher?.groupChat??null;
    const registry=data?.dispatcher?.registry??null;
    const busy=props.busy??'';
    const [searchRaw,setSearch]=React.useState('');
    const [filterRaw,setFilter]=React.useState('all');
    React.useEffect(()=>{
      const pending=props.initialSearchRef?.current;
      if(pending){
        props.initialSearchRef.current='';
        setSearch(pending);
        setFilter('all');
      }
    },[props.initialSearchRef]);
    const search=typeof searchRaw==='string'?searchRaw:'';
    const filter=typeof filterRaw==='string'&&filterRaw?filterRaw:'all';

    const sessionOf={};
    for(const c of conversations)if(c.chat_id)sessionOf[c.chat_id]=c.session_id;

    const focusText=policy=>policy==='background-only'?'后台（不抢前台）':policy==='foreground-allowed'?'允许切前台':'—';
    const replyRule=p=>{
      if(p.replying===false)return '不回应（只记录）';
      if(p.chatType!=='group')return '所有消息';
      if(p.groupMode!=='regular')return '指定发送人 + 验收标记';
      if(!gate?.enabled)return '真实 @ 她';
      return gate.freeChatChance>0?'真实 @ 她，并可能按概率接话':'真实 @ 她（概率插话已设为 0）';
    };
    const toggle=(p,next)=>h('button',{className:'yuyu-btn','data-size':'sm','data-primary':next&&p.replying===false,disabled:busy==='replying',
      onClick:()=>props.onReplying?.(p,next),title:next?'开始回应这个聊天':'只记录，不回应'},
      h(Icon,{name:next?'play':'pause',size:12}),
      next?(p.chatType==='group'?'打开接话':'打开回应'):'关闭回应');

    const sharing=data?.capabilities?.memorySharing??null;
    const trustedList=sharing?.trustedChats??[];
    const trustedChats=new Set(trustedList);
    const bridgeChats=new Set((sharing?.trustedRecentBridgeChats??[]).filter(id=>trustedChats.has(id)));
    const peerNameById={};
    for(const peer of peers)if(peer?.chatId)peerNameById[peer.chatId]=peer.name??peer.displayName??peer.chatId;
    const trustedNames=trustedList.map(id=>peerNameById[id]??id);

    const memoryShareCell=p=>{
      if(p.isMaster){
        if(sharing?.ownerUnified){
          return h(Tag,{tone:'ok'},'主人域全通');
        }
        if(trustedList.length>0){
          return h(Tag,{tone:'warn',
            title:trustedNames.length?'已信任可读取主人非敏感记忆的会话：'+trustedNames.join('、'):undefined},
            `主人域关闭（另有 ${trustedList.length} 个信任会话可读）`);
        }
        return h(Tag,{tone:'idle'},'仅本会话');
      }
      if(!p.chatId)return '—';
      const isOpen=trustedChats.has(p.chatId);
      const mainBtn=h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy==='memorySharing'||!sharing,
        onClick:()=>props.onToggleTrustedChat?.(p,!isOpen),
        title:'设为信任全通后，可引用其他非敏感跨端记忆（仍硬拦保密、密码与撤回内容）'},
        h(Icon,{name:'shield',size:12}),isOpen?'关闭全通':'信任全通');
      if(p.chatType!=='group'||!isOpen)return mainBtn;
      const bridgeOn=bridgeChats.has(p.chatId);
      const bridgeBtn=h('button',{className:'yuyu-btn','data-size':'sm','data-primary':bridgeOn,disabled:busy==='memorySharing'||!sharing,
        onClick:()=>props.onToggleTrustedRecentBridge?.(p,!bridgeOn),
        title:'仅当主人在该信任群亲自说话时，才轻带主人私聊/桌宠近期非敏感动态（群友说话 0 注入）'},
        bridgeOn?'关闭近期桥接':'主人近期桥接');
      return [mainBtn,bridgeBtn];
    };

    const q=search.trim().toLowerCase();
    const filtered=peers.filter(p=>{
      if(filter==='replying'&&p.replying===false)return false;
      if(filter==='group'&&p.chatType!=='group')return false;
      if(filter==='private'&&p.chatType!=='private')return false;
      if(filter==='trusted'&&!p.isMaster&&!trustedChats.has(p.chatId))return false;
      if(!q)return true;
      const label=String(p.name??p.displayName??p.chatId??'').toLowerCase();
      return label.includes(q)||String(p.chatId??'').toLowerCase().includes(q);
    });

    const toolbar=h('div',{className:'yuyu-row',style:{marginBottom:12,justifyContent:'space-between'}},
      h('div',{className:'yuyu-search'},
        h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
        h('input',{className:'yuyu-input',value:search,placeholder:'筛选群名、昵称或 wxid…','aria-label':'筛选会话',onChange:e=>setSearch(e.target.value)})),
      h('div',{className:'yuyu-row'},
        ...[['all','全部'],['replying','回应中'],['group','群聊'],['private','私聊'],['trusted','记忆共享']].map(([id,label])=>
          h('button',{key:id,type:'button',className:'yuyu-pill','aria-pressed':filter===id,onClick:()=>setFilter(id)},label))));

    const rowsList=peers.length===0
      ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有发现任何聊天。微信里出现过会话后，这里会自动列出来。')
      :(filtered.length===0
        ?h('p',{className:'yuyu-muted',style:{margin:0}},'没有符合筛选条件的聊天。')
        :h('div',null,...filtered.map((p,i)=>{
            const sessionId=sessionOf[p.chatId]??p.sessionId??null;
            return h('div',{key:p.chatId??i,className:'yuyu-session-item'},
              h('div',{className:'yuyu-session-main'},
                h('span',{className:'yuyu-icon-tile'},h(Icon,{name:p.chatType==='group'?'users':'user',size:15})),
                h('div',{className:'yuyu-session-meta'},
                  h('div',{className:'yuyu-session-name'},
                    h('span',null,p.name??p.displayName??p.chatId),
                    h(Tag,{tone:p.replying===false?'idle':'info'},p.chatType==='group'?'群聊':'私聊'),
                    p.isMaster?h(Tag,{tone:'gold'},'主人'):null),
                  h('div',{className:'yuyu-session-sub'},'回应条件：',replyRule(p),' · 焦点：',focusText(p.focusPolicy)))),
              h('div',{className:'yuyu-session-ops'},
                memoryShareCell(p),
                toggle(p,p.replying===false),
                sessionId
                  ?h('button',{className:'yuyu-btn','data-size':'sm',onClick:()=>props.uiWorkspace.openSession(sessionId)},h(Icon,{name:'external',size:12}),'打开会话')
                  :h('span',{className:'yuyu-muted'},'会话待建立'),
                h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:busy==='resetChat'||!sessionId,
                  onClick:()=>props.onResetChat?.(p),title:'只重置这个聊天：解绑并归档旧会话，重建一个干净的新会话；其他聊天不动'},
                  h(Icon,{name:'reset',size:12}),busy==='resetChat'?'重置中…':'重置')));
          })));

    const discoveryLine=registry?.enabled
      ?`自动发现已开启：共登记 ${registry.total??peers.length} 个聊天，其中 ${registry.replying??0} 个会回应。新聊天默认只记录、不回应。`
      :'当前只监听配置里明确列出的聊天；没有自动发现。';

    const gateState=data?.dispatcher?.groupChatState??{};
    const gateRows=Object.entries(gateState).map(([chatId,item])=>h('tr',{key:chatId},
      h('td',null,(item.name??'已授权的群')+(item.tier==='large'?'（大群）':item.tier==='small'?'（小群）':'')),
      h('td',null,wakeText(item.lastReason)),
      h('td',null,(item.repliesLastHour??0)+' 条'),
      h('td',null,item.engaged?h(Tag,{tone:'ok'},'正在接着聊'):'—'),
      h('td',null,item.buffered!=null?item.buffered+' 条':'—')));
    const gateCard=gate
      ?h(Card,{title:'群里接话的最近判断',icon:'activity'},
          gateRows.length===0
            ?h('p',{className:'yuyu-muted',style:{margin:0}},gate.enabled?'还没有群消息进入观察。':'群聊接话没有开启，群里只有真实 @ 才会回应。')
            :h('div',{className:'yuyu-table-wrap'},
                h('table',{className:'yuyu-table'},
                  h('thead',null,h('tr',null,h('th',null,'群'),h('th',null,'最近判断'),h('th',null,'近一小时已发送'),h('th',null,'互动窗口'),h('th',null,'观察中'))),
                  h('tbody',null,...gateRows))),
          h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},'这里只显示判断原因，不显示群消息正文。配额按 transport 确认送达的账本记录统计，重启后会从最近一小时恢复。'))
      :null;

    const conversationList=conversations.length===0
      ?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'还没有创建过会话。')
      :h('ul',{className:'yuyu-list'},...conversations.map(c=>h('li',{key:c.session_id,style:{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}},
          h('button',{className:'yuyu-btn','data-size':'sm',onClick:()=>props.uiWorkspace.openSession(c.session_id)},h(Icon,{name:'external',size:12}),'打开对应 DSH 会话'),
          h('span',{className:'yuyu-code-chip'},c.session_id.slice(0,18)+'…'))));

    return h('div',null,
      h(Card,{title:'全部聊天',icon:'sessions',right:h(Tag,{tone:registry?.enabled?'info':'idle'},registry?.enabled?'自动发现已开启':'白名单模式')},
        toolbar,rowsList,
        h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},discoveryLine)),
      gateCard,
      h('details',{className:'yuyu-disclosure'},
        h('summary',null,
          h('span',{className:'yuyu-row'},h(Icon,{name:'archive',size:15}),'重建会话与已有的 DSH 会话（',conversations.length,'）'),
          h(Icon,{name:'chevron',size:15,className:'yuyu-disclosure-chev'})),
        h('div',{className:'yuyu-disclosure-body'},
          h('p',{className:'yuyu-muted',style:{margin:'12px 0 8px'}},'解绑现在的会话，把旧会话归档，再按聊天名重新建一遍。旧会话里的对话不会丢，只是从侧栏收起来；重建后每个聊天一个干净的新会话。'),
          h('button',{className:'yuyu-btn','data-tone':'danger',disabled:busy==='resetSessions',onClick:()=>props.onReset?.()},
            h(Icon,{name:'reset',size:14}),busy==='resetSessions'?'正在重建…':'清空并重建全部会话'),
          h('hr',{className:'yuyu-hr'}),
          h('p',{className:'yuyu-muted',style:{margin:'0 0 6px',fontWeight:600}},'已有的 DSH 会话'),
          conversationList)),
      h('p',{className:'yuyu-muted'},'会话是聊天记录，目标是是否回应，两者分开管理。'));
  };

  // ---------------------------------------------------------------- 记忆
  const MemoryCardControls=()=>{
    const [platformRaw,setPlatform]=React.useState('wechat');
    const [queryRaw,setQuery]=React.useState('');
    const [itemsRaw,setItems]=React.useState(null);
    const [busy,setBusy]=React.useState(false);
    const [error,setError]=React.useState('');
    const platform=platformRaw==='pet'?'pet':'wechat';
    const query=typeof queryRaw==='string'?queryRaw:'';
    const items=Array.isArray(itemsRaw)?itemsRaw:null;

    const act=async item=>{
      setBusy(true);setError('');
      try{
        if(item)await call('memory',{values:{op:'narrative-pin',id:item.id,pinned:!item.pinned}});
        setItems((await call('memory',{values:{op:'narrative-review',platform,card:'full',query:query.trim()}})).items);
      }catch(problem){setError(problem.message);}
      finally{setBusy(false);}
    };
    return h(Card,{title:'记忆卡置顶',icon:'pin'},
      h('form',{className:'yuyu-row',onSubmit:event=>{event.preventDefault();void act();}},
        h('select',{className:'yuyu-input','aria-label':'记忆来源',disabled:Boolean(busy),value:platform,onChange:event=>{
          setPlatform(event.target.value);setItems(null);setError('');
        }},h('option',{value:'wechat'},'微信'),h('option',{value:'pet'},'桌宠')),
        h('div',{className:'yuyu-search'},
          h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
          h('input',{className:'yuyu-input',value:query,maxLength:200,placeholder:'查找一件想置顶的事','aria-label':'查找记忆卡',
            onChange:event=>setQuery(event.target.value)})),
        h('button',{className:'yuyu-btn',type:'submit',disabled:Boolean(busy)},h(Icon,{name:'search',size:13}),'查档')),
      error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},h(Icon,{name:'alert',size:15}),error):null,
      items?.length?h('ul',{className:'yuyu-list',style:{marginTop:8}},...items.map(item=>h('li',{key:item.id,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}},
        h('span',{style:{flex:'1 1 260px'}},item.text),
        h('button',{className:'yuyu-btn','data-size':'sm','data-primary':!item.pinned,type:'button',disabled:Boolean(busy),onClick:()=>void act(item)},
          h(Icon,{name:'pin',size:12}),item.pinned?'取消置顶':'置顶'))))
        :items?h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},'没有找到相关记忆'):null);
  };

  const PersonCards=()=>{
    const [peopleRaw,setPeople]=React.useState([]);
    const [scopesRaw,setScopes]=React.useState([]);
    const [filterRaw,setFilter]=React.useState('');
    const [selectedUidRaw,setSelectedUid]=React.useState('');
    const [detailRaw,setDetail]=React.useState(null);
    const [busyRaw,setBusy]=React.useState(false);
    const [errorRaw,setError]=React.useState('');
    const [draftTextRaw,setDraftText]=React.useState('');
    const [draftKindRaw,setDraftKind]=React.useState('fact');
    const [draftScopeRaw,setDraftScope]=React.useState('');
    const [draftOwnerUnifiedRaw,setDraftOwnerUnified]=React.useState(false);
    const [draftDaysRaw,setDraftDays]=React.useState('');
    const [editingIdRaw,setEditingId]=React.useState('');
    const [editTextRaw,setEditText]=React.useState('');
    const [importScopeMapRaw,setImportScopeMap]=React.useState({});
    const [personRefresh,setPersonRefresh]=React.useState(0);
    const people=Array.isArray(peopleRaw)?peopleRaw:[];
    const scopes=Array.isArray(scopesRaw)?scopesRaw:[];
    const filter=typeof filterRaw==='string'?filterRaw:'';
    const detail=detailRaw&&typeof detailRaw==='object'&&!Array.isArray(detailRaw)?detailRaw:null;
    const busy=busyRaw===true;
    const error=typeof errorRaw==='string'?errorRaw:'';
    const draftText=typeof draftTextRaw==='string'?draftTextRaw:'';
    const draftKind=typeof draftKindRaw==='string'&&draftKindRaw?draftKindRaw:'fact';
    const draftScope=typeof draftScopeRaw==='string'?draftScopeRaw:'';
    const draftOwnerUnified=draftOwnerUnifiedRaw===true;
    const draftDays=typeof draftDaysRaw==='string'||typeof draftDaysRaw==='number'?String(draftDaysRaw):'';
    const editingId=typeof editingIdRaw==='string'?editingIdRaw:'';
    const editText=typeof editTextRaw==='string'?editTextRaw:'';
    const importScopeMap=importScopeMapRaw&&typeof importScopeMapRaw==='object'&&!Array.isArray(importScopeMapRaw)?importScopeMapRaw:{};

    const q=filter.trim().toLowerCase();
    const visiblePeople=people.filter(p=>{
      if(!q)return true;
      return String(p.displayName??'').toLowerCase().includes(q)||String(p.uid??'').toLowerCase().includes(q);
    });
    const selectedUid=visiblePeople.some(p=>p.uid===selectedUidRaw)?selectedUidRaw:(visiblePeople[0]?.uid??'');
    const detailReady=Boolean(selectedUid&&detail?.uid===selectedUid);
    const scopeOptions=detailReady&&Array.isArray(detail.scopes)?detail.scopes:scopes;
    const selectedScopeObj=scopeOptions.find(s=>s.scope===draftScope)
      ??scopeOptions.find(s=>s.chatType==='private'&&s.chatId===selectedUid)??scopeOptions[0]??null;
    const canShareIn=scope=>Boolean(detailReady&&detail.isOwner&&scope?.chatType==='private'&&scope.isMaster!==false);
    const canShareOwner=canShareIn(selectedScopeObj);
    const importScopeFor=note=>scopeOptions.find(s=>s.scope===importScopeMap[note.id]?.scope)??selectedScopeObj;
    const canSubmit=detailReady&&!busy;

    const selectPerson=uid=>{
      setEditingId('');setEditText('');
      setDraftScope('');setDraftOwnerUnified(false);setImportScopeMap({});
      setDetail(null);setError('');
      setSelectedUid(uid);
    };
    const loadPeople=async signal=>{
      try{
        const res=await call('memory',{values:{op:'people'}},signal);
        if(signal?.aborted)return;
        const list=Array.isArray(res?.items)?res.items:[];
        const nextScopes=Array.isArray(res?.scopes)?res.scopes:[];
        setPeople(list);
        setScopes(nextScopes);
      }catch(err){if(!signal?.aborted)setError(err.message);}
    };
    React.useEffect(()=>{
      const ac=new AbortController();
      void loadPeople(ac.signal);
      return()=>ac.abort();
    },[]);
    React.useEffect(()=>{
      if(selectedUidRaw!==selectedUid)selectPerson(selectedUid);
    },[selectedUidRaw,selectedUid]);
    React.useEffect(()=>{
      if(!selectedUid)return;
      const ac=new AbortController();
      call('memory',{values:{op:'person',uid:selectedUid}},ac.signal).then(res=>{
        if(!ac.signal.aborted)setDetail(res);
      }).catch(err=>{if(!ac.signal.aborted)setError(err.message);});
      return()=>ac.abort();
    },[selectedUid,personRefresh]);
    const refreshPerson=()=>{
      setPersonRefresh(prev=>prev+1);
      return loadPeople();
    };

    const runGrowth=async(op,values)=>{
      if(!canSubmit)return false;
      setBusy(true);setError('');
      try{
        await call('growth',{values:{op,...values}});
        await refreshPerson();
        return true;
      }catch(err){setError(err.message);return false;}
      finally{setBusy(false);}
    };
    const addEntry=async event=>{
      event.preventDefault();
      if(!canSubmit||detail?.uid!==selectedUid||!selectedScopeObj?.scope||draftText.trim().length<4)return;
      const ok=await runGrowth('add',{
        scope:selectedScopeObj.scope,
        subject:selectedUid,
        kind:draftKind,
        topic:'profile.note',
        text:draftText.trim(),
        visibility:(canShareOwner&&draftOwnerUnified)?'owner-unified':undefined,
        ...(draftKind==='thread'&&Number(draftDays)>0?{expiresInDays:Number(draftDays)}:{}),
      });
      if(ok)setDraftText('');
    };
    const saveEdit=async item=>{
      const ok=await runGrowth('update',{id:item.id,text:editText.trim()});
      if(ok){setEditingId('');setEditText('');}
    };
    const importLegacy=async note=>{
      if(!canSubmit||detail?.uid!==selectedUid)return;
      const chosenObj=importScopeFor(note);
      if(!chosenObj)return;
      const choice=importScopeMap[note.id];
      const ownerShare=canShareIn(chosenObj)&&choice?.scope===chosenObj.scope&&choice.ownerUnified===true;
      setBusy(true);setError('');
      try{
        await call('memory',{values:{
          op:'importLegacyNote',id:note.id,scope:chosenObj.scope,
          ...(ownerShare?{visibility:'owner-unified'}:{}),
        }});
        await refreshPerson();
      }catch(err){setError(err.message);}
      finally{setBusy(false);}
    };

    const stageLabels={stable:'已生效',candidate:'未证实',thread:'挂念',resolved:'已结项',muted:'已静默','needs-review':'待核对',archived:'已归档'};
    const kindLabels={fact:'事实',impression:'印象',habit:'习惯',emotion:'情绪',thread:'挂念',boundary:'边界'};

    return h(Card,{title:'人物档案与【关于TA】视图',icon:'users',
      right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>{setError('');void refreshPerson();}},h(Icon,{name:'refresh',size:12}),'刷新')},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'展示每位对象的成长记事、关联事实、历史备注确认导入与实际对话时【关于TA】的注入效果。'),
      error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),error):null,
      h('div',{className:'yuyu-row',style:{marginBottom:10}},
        h('div',{className:'yuyu-search'},
          h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
          h('input',{className:'yuyu-input',value:filter,placeholder:'筛选人物名字或 wxid…','aria-label':'筛选人物',onChange:e=>setFilter(e.target.value)})),
        visiblePeople.length>0?h('select',{className:'yuyu-input','aria-label':'选择人物',value:selectedUid,onChange:e=>selectPerson(e.target.value)},
          ...visiblePeople.map(p=>h('option',{key:p.uid,value:p.uid},`${p.displayName??p.uid}（${p.growthCount??0} 条档案${p.notes?` · ${p.notes} 条历史`:''}）`))):null),
      people.length===0
        ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有建立任何人物档案。聊天出现后会自动建档。')
        :visiblePeople.length===0
          ?h('p',{className:'yuyu-muted',role:'status',style:{margin:0}},'没有匹配的人物。')
        :(!detailReady
          ?h('p',{className:'yuyu-muted',style:{margin:0}},'正在读取人物详情…')
          :h('div',null,
              detail.previews?.length>0
                ?h('div',{className:'yuyu-quote-box',style:{marginBottom:10}},
                    h('strong',null,'聊天注入预览（【关于TA】）：'),
                    ...detail.previews.map(pv=>h('div',{key:pv.scope,style:{marginTop:4}},
                      h('span',{className:'yuyu-muted'},pv.label,'：'),h('span',null,pv.text))))
                :h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'当前范围下暂没有会注入【关于TA】的条目。'),
              scopeOptions.length>0
                ?h('form',{onSubmit:addEntry,style:{marginBottom:12,padding:10,border:'1px solid var(--yuyu-stroke)',borderRadius:10}},
                    h('div',{className:'yuyu-row',style:{marginBottom:8}},
                      h('select',{className:'yuyu-input','aria-label':'新增人物条目类别',value:draftKind,onChange:e=>setDraftKind(e.target.value)},
                        h('option',{value:'fact'},'偏好/事实'),
                        h('option',{value:'impression'},'性格印象'),
                        h('option',{value:'habit'},'习惯'),
                        h('option',{value:'thread'},'近期挂念 (thread)'),
                        h('option',{value:'boundary'},'相处边界')),
                      h('select',{className:'yuyu-input','aria-label':'新增人物条目范围',value:selectedScopeObj?.scope??'',onChange:e=>{setDraftScope(e.target.value);setDraftOwnerUnified(false);}},
                        ...scopeOptions.map(s=>h('option',{key:s.scope,value:s.scope},(s.chatType==='group'?'仅此群：':'仅此私聊：')+s.name))),
                      draftKind==='thread'
                        ?h('input',{className:'yuyu-input',type:'number',min:1,max:30,placeholder:'7',style:{width:76},value:draftDays,'aria-label':'挂念天数',onChange:e=>setDraftDays(e.target.value)})
                        :null),
                    canShareOwner
                      ?h('label',{className:'yuyu-row',style:{marginBottom:8,fontSize:12.5}},
                          h('input',{type:'checkbox',checked:draftOwnerUnified,onChange:e=>setDraftOwnerUnified(e.target.checked)}),
                          '同时给主人私聊和桌宠可见（owner-unified）')
                      :null,
                    h('div',{className:'yuyu-row'},
                      h('input',{className:'yuyu-input',value:draftText,maxLength:240,placeholder:'写一句对 TA 的设定、偏好或近期挂念（至少 4 字）','aria-label':'新增人物卡内容',style:{flex:'1 1 240px'},onChange:e=>setDraftText(e.target.value)}),
                      h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:busy||draftText.trim().length<4},h(Icon,{name:'check',size:13}),'写入人物卡')))
                :null,
              detail.entries?.length>0
                ?h('ul',{className:'yuyu-list'},...detail.entries.map(item=>h('li',{key:item.id},
                    h('div',{className:'yuyu-row',style:{marginBottom:4}},
                      h(Tag,{tone:item.stage==='stable'?'ok':item.stage==='candidate'?'info':'idle'},stageLabels[item.stage]??item.stage),
                      h(Tag,{tone:'idle'},kindLabels[item.kind]??item.kind),
                      h('span',{className:'yuyu-muted',style:{fontSize:12}},item.scopeLabel),
                      h('span',{style:{fontWeight:500}},item.text)),
                    editingId===item.id
                      ?h('div',{className:'yuyu-row',style:{marginTop:6}},
                          h('input',{className:'yuyu-input',value:editText,maxLength:240,'aria-label':'编辑人物条目',style:{flex:'1 1 220px'},onChange:e=>setEditText(e.target.value)}),
                          h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||editText.trim().length<4,onClick:()=>void saveEdit(item)},'保存'),
                          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>{setEditingId('');setEditText('');}},'取消'))
                      :h('div',{className:'yuyu-row',style:{marginTop:6}},
                          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>{setEditingId(item.id);setEditText(item.text);}},'修改'),
                          item.kind==='thread'&&item.stage!=='resolved'
                            ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('resolve',{id:item.id})},'结项')
                            :null,
                          item.stage==='muted'
                            ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('unmute',{id:item.id})},'恢复提及')
                            :(item.stage==='stable'||item.stage==='candidate'
                                ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('mute',{id:item.id})},'静默')
                                :null),
                          item.stage!=='archived'
                            ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('wrong-person',{id:item.id})},'记错人了')
                            :null,
                          h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:busy,onClick:()=>void runGrowth('archive',{id:item.id})},'归档')))))
                :h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'当前还没有写入该对象的成长条目。'),
              detail.legacyNotes?.length>0
                ?h('div',{style:{marginTop:10,paddingTop:8,borderTop:'1px solid var(--yuyu-stroke)'}},
                    h('div',{style:{fontWeight:600,fontSize:13,marginBottom:6}},'历史备注 · 待确认范围（只读保留旧表）'),
                    h('ul',{className:'yuyu-list'},...detail.legacyNotes.map(note=>{
                      const chosen=importScopeFor(note);
                      const choice=importScopeMap[note.id];
                      const setImportChoice=(scope,ownerUnified)=>setImportScopeMap(prev=>({...prev,[note.id]:{scope,ownerUnified}}));
                      return h('li',{key:note.id,className:'yuyu-row',style:{justifyContent:'space-between'}},
                        h('span',null,note.text),
                        note.imported
                          ?h(Tag,{tone:'ok'},'已导入')
                          :h('span',{className:'yuyu-row'},
                              scopeOptions.length>0?h('select',{className:'yuyu-input','aria-label':'导入目标范围',
                                value:chosen?.scope??'',disabled:busy,
                                onChange:e=>setImportChoice(e.target.value,false)},
                                ...scopeOptions.map(s=>h('option',{key:s.scope,value:s.scope},s.name))):null,
                              canShareIn(chosen)?h('label',{className:'yuyu-row'},
                                h('input',{type:'checkbox','aria-label':'导入时同时给主人私聊和桌宠可见',
                                  checked:choice?.scope===chosen.scope&&choice?.ownerUnified===true,disabled:busy,
                                  onChange:e=>setImportChoice(chosen.scope,e.target.checked)}),
                                '同时给主人私聊和桌宠可见（owner-unified）'):null,
                              h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||!chosen,
                                onClick:()=>void importLegacy(note)},'确认导入')));
                    })))
                :null)));
  };

  const Memory=props=>{
    const data=props.data,items=props.items;
    const [scopeModeRaw,setScopeMode]=React.useState('private');
    const scopeMode=['private','group','desktop','all'].includes(scopeModeRaw)?scopeModeRaw:'private';
    const groupMemory=data?.dispatcher?.groupMemory??null;
    const scopeText=data?.memoryEnabled
      ?(groupMemory?.enabled
        ?'搜索框默认只搜当前账号已授权私聊（群聊记忆各自隔离在各自的群里）；切换范围后会明确标出每条记忆的来源。'
        :'搜索框默认只搜当前账号已授权私聊；切换范围后会明确标出每条记忆的来源。')
      :'长期记忆还没有开启。';

    let results=null;
    if(items!==null){
      results=items.length===0
        ?h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},'没有找到匹配的记忆。')
        :h('ul',{className:'yuyu-list',style:{marginTop:8}},...items.map(item=>h('li',{key:item.id},
            h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:4}},
              h('div',{style:{fontWeight:500,flex:'1 1 240px'}},item.text),
              h(Tag,{tone:'info'},item.sourceLabel??(item.chatType==='group'?'群聊':item.chatType==='desktop'?'桌宠':'私聊'))),
            h('div',{className:'yuyu-quote-box'},'原话：',item.quote,' · ',fmtTime(item.saidAt)))));
    }

    const counts=(data?.memories??[]).length>0
      ?h('p',{className:'yuyu-muted',style:{marginTop:8,marginBottom:0}},
          data.memories.map(m=>(m.status==='active'?'有效 ':m.status==='revoked'?'已撤销 ':'候选 ')+m.count+' 条').join(' · '))
      :null;

    const form=h('form',{className:'yuyu-row',onSubmit:e=>props.onSearch?.(e,scopeMode)},
      h('select',{className:'yuyu-input','aria-label':'搜索范围',value:scopeMode,disabled:!!props.busy||!data?.memoryEnabled,
        onChange:e=>{setScopeMode(e.target.value);props.onClearItems?.();}},
        h('option',{value:'private'},'仅已授权私聊（默认）'),
        groupMemory?.enabled?h('option',{value:'group'},'已开启记忆的群聊'):null,
        h('option',{value:'desktop'},'桌宠记忆'),
        h('option',{value:'all'},'全部已授权来源')),
      h('div',{className:'yuyu-search'},
        h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
        h('input',{className:'yuyu-input',value:props.query,onChange:e=>props.setQuery(e.target.value),
          placeholder:scopeMode==='private'?'搜索当前私聊可见的事实':'按选定范围搜索长期记忆','aria-label':'搜索记忆',maxLength:200})),
      h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy||!props.query.trim()||!data?.memoryEnabled},
        h(Icon,{name:'search',size:13}),'搜索'));

    const legacy=data?.memoryEnabled?(data?.memory?.diagnostics?.legacyMigration??null):null;
    const migration=legacy&&legacy.total>0
      ?h(Card,{title:'旧资料审核',icon:'archive'},
          h('p',{className:'yuyu-muted',style:{margin:'0 0 6px'}},
            '当前 SurfCore 记忆库（共 ',legacy.batches,' 批归档',legacy.latestBatchId?'，最近批次 '+String(legacy.latestBatchId).slice(0,18):'','）记录 ',legacy.total,' 条旧资料：',
            (legacy.categories?.invalidated??0),' 条作废、',(legacy.categories?.pending??0),' 条待核对',
            (legacy.categories?.unmapped??0)>0?'、'+legacy.categories.unmapped+' 条未映射':'','。'),
          h('p',{className:'yuyu-muted',style:{margin:0}},
            '全部保持未激活——聊天里的临时话语不能直接当成长期事实。需要哪条请单独说明。'))
      :null;

    const guideCard=h(Card,{title:'怎么更正或忘记',icon:'edit'},
      h('p',{style:{margin:'0 0 8px',fontSize:13}},'在私聊里直接说：'),
      h('div',{className:'yuyu-chips',style:{marginBottom:8}},
        h('span',{className:'yuyu-code-chip'},'记住：内容'),
        h('span',{className:'yuyu-code-chip'},'更正：旧内容 => 新内容'),
        h('span',{className:'yuyu-code-chip'},'忘记：原内容')),
      h('p',{className:'yuyu-muted',style:{margin:0}},'更正或忘记之后会重开聊天上下文，旧聊天归档仍然保留。'));

    return h('div',null,
      h('div',{className:'yuyu-grid-2'},
        h(Card,{title:'当前可见范围',icon:'shield'},
          h('p',{style:{margin:'0 0 6px',fontSize:13}},scopeText),
          h('p',{className:'yuyu-muted',style:{margin:0}},groupMemory?.enabled
            ?`群聊记忆已开启：每回合带最近 ${groupMemory.contextTurns} 条群聊（${groupMemory.contextChars} 字以内），群回忆预算 ${groupMemory.recallCharacters} 字；只在本群读写。`
            :'群聊内容默认不会出现在私聊搜索里，如需排查可在搜索范围中显式切换。')),
        h(Card,{title:'人物档案',icon:'users'},
          h('p',{style:{margin:'0 0 6px',fontSize:13}},data?.memory?.people
            ?`已识别 ${data.memory.people.count} 个人物、${data.memory.people.entries ?? 0} 条活跃档案${data.memory.people.notes ? `、${data.memory.people.notes} 条历史备注` : ''}。同一个人的档案可在上方「人物档案与【关于TA】视图」按会话查看、增删与结项/静默；敏感内容仅在来源会话生效。`
            :'还没有人物档案。'),
          h('p',{className:'yuyu-muted',style:{margin:0}},'历史无范围备注默认不自动混入任何群/私聊，需点击「确认导入」并指定会话后才会进入【关于TA】。'))),
      h(Card,{title:'搜索',icon:'search'},form,results,counts),
      data?.memoryEnabled?h(PersonCards):null,
      data?.memoryEnabled?h(MemoryCardControls):null,
      migration?h('div',{className:'yuyu-grid-2'},migration,guideCard):guideCard);
  };

  // ---------------------------------------------------------------- 成长记事
  const SelfGrowth=()=>{
    const [itemsRaw,setItems]=React.useState([]),[error,setError]=React.useState(''),[busy,setBusy]=React.useState(false);
    const items=Array.isArray(itemsRaw)?itemsRaw:[];
    const load=async()=>{
      try{setItems((await call('growth',{values:{op:'self-list'}})).items);setError('');}
      catch(value){setError(value.message);}
    };
    React.useEffect(()=>{load();},[]);
    const act=async(op,id)=>{
      setBusy(true);
      try{await call('growth',{values:{op:'self-'+op,id}});await load();}
      catch(value){setError(value.message);}
      finally{setBusy(false);}
    };
    const kinds={interest:'兴趣与审美',opinion:'看法',style:'说话风格',temperament:'性情'};
    const stages={candidate:'正在萌芽',stable:'已经形成',dormant:'近来淡下来了',superseded:'曾经的倾向',archived:'已停用','needs-review':'来源待核对'};
    const stageTone={stable:'ok',candidate:'info',dormant:'idle',superseded:'idle',archived:'idle','needs-review':'warn'};
    return h(Card,{title:'羽羽自己的成长',icon:'feather',
      right:h('button',{className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:load},h(Icon,{name:'refresh',size:13}),'刷新')},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'从她实际参与的聊天中，逐渐形成兴趣、观点、性情和说话习惯。后台偶尔回顾，稳定后的倾向会用于各个场景。'),
      error?h('div',{className:'yuyu-warn yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),error):null,
      items.length?h('ul',{className:'yuyu-list'},...items.map(item=>h('li',{key:item.id},
        h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:4}},
          h('div',{className:'yuyu-row'},
            h(Tag,{tone:stageTone[item.stage]??'idle'},stages[item.stage]??item.stage),
            h(Tag,{tone:'idle'},kinds[item.kind]??item.kind)),
          item.stage==='superseded'
            ?h('button',{className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>act('rollback',item.id)},h(Icon,{name:'reset',size:12}),'回退到这个变化')
            :h('button',{className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>act(item.stage==='archived'?'restore':'archive',item.id)},
                h(Icon,{name:item.stage==='archived'?'refresh':'archive',size:12}),item.stage==='archived'?'重新观察':'停用')),
        h('p',{style:{margin:'4px 0',fontWeight:500}},item.text),
        h('p',{className:'yuyu-muted',style:{margin:'0 0 4px'}},item.reason),
        h('details',{className:'yuyu-sub-details'},
          h('summary',null,'形成经历 · ',(item.evidence??[]).length,' 轮'),
          ...(item.evidence??[]).map(source=>h('div',{key:source.id,style:{marginTop:6,paddingTop:6,borderTop:'1px solid var(--yuyu-stroke)'}},
            h('div',{className:'yuyu-muted'},fmtTime(source.at)),
            h('div',{style:{fontSize:12.5,margin:'2px 0'}},h('strong',null,'对方说：'),source.input),
            h('div',{style:{fontSize:12.5,color:'var(--yuyu-blue)'}},h('strong',null,'羽羽说：'),source.reply))))))):
        h('p',{className:'yuyu-muted',style:{margin:0}},'还在积累经历。兴趣与口吻会逐渐萌芽，性情需要更长时间。'));
  };

  const Growth=props=>{
    const data=props.data;
    const [itemsRaw,setItems]=React.useState(null);
    const [error,setError]=React.useState('');
    const [busyRaw,setBusy]=React.useState('');
    const [chatRaw,setChat]=React.useState('');
    const [editing,setEditing]=React.useState('');
    const [draftRaw,setDraft]=React.useState('');
    const [pageMetaRaw,setPageMeta]=React.useState(null);
    const [refreshErrorRaw,setRefreshError]=React.useState('');
    const items=Array.isArray(itemsRaw)?itemsRaw:null;
    const busy=typeof busyRaw==='string'?busyRaw:'';
    const chat=typeof chatRaw==='string'?chatRaw:'';
    const draft=typeof draftRaw==='string'?draftRaw:'';
    const pageMeta=pageMetaRaw&&typeof pageMetaRaw==='object'&&!Array.isArray(pageMetaRaw)
      ?pageMetaRaw
      :{total:items?.length??0,hasMore:false};
    const refreshError=typeof refreshErrorRaw==='string'?refreshErrorRaw:'';

    const chats=[];
    for(const peer of data?.peers??[]){
      if(peer.chatType==='group'&&!data?.dispatcher?.groupMemory?.enabled)continue;
      if(peer.chatId)chats.push({chatId:peer.chatId,name:peer.name??peer.chatId,chatType:peer.chatType});
    }

    const fetchPage=async(targetChat=chat,{offset=0,append=false,preserveOnError=false}={})=>{
      setRefreshError('');
      if(!append&&!preserveOnError)setError('');
      const selected=targetChat?chats.find(c=>c.chatId===targetChat):null;
      const values={op:'list',limit:100,offset};
      if(selected){values.chatType=selected.chatType;values.chatId=selected.chatId;}
      try{
        const res=await call('growth',{values});
        const nextItems=Array.isArray(res?.items)?res.items:[];
        const nextTotal=Number.isFinite(res?.total)?res.total:nextItems.length;
        const nextHasMore=typeof res?.hasMore==='boolean'?res.hasMore:(offset+nextItems.length<nextTotal);
        setItems(prev=>append&&Array.isArray(prev)?[...prev,...nextItems]:nextItems);
        setPageMeta({total:nextTotal,hasMore:nextHasMore});
      }catch(value){
        if(preserveOnError){
          setRefreshError(value.message);
        }else{
          setError(value.message);
          if(!append)setItems([]);
        }
      }
    };
    React.useEffect(()=>{void fetchPage(chat,{offset:0,append:false});},[chat]);

    const act=async(op,values)=>{
      setBusy(op);setError('');setRefreshError('');
      try{await call('growth',{values:{op,...values}});}
      catch(value){setError(value.message);setBusy('');return false;}
      setBusy('');
      await fetchPage(chat,{offset:0,append:false,preserveOnError:true});
      return true;
    };
    const saveEdit=async item=>{
      setBusy('update');setError('');setRefreshError('');
      let updated=null;
      try{
        const res=await call('growth',{values:{op:'update',id:item.id,text:draft.trim()}});
        updated=res?.item??null;
      }catch(value){
        setError(value.message);
        setBusy('');
        return false;
      }
      setEditing('');
      setDraft('');
      setBusy('');
      if(updated)setItems(prev=>Array.isArray(prev)?prev.map(row=>row.id===item.id?updated:row):prev);
      await fetchPage(chat,{offset:0,append:false,preserveOnError:true});
      return true;
    };

    const stats=data?.memory?.growth??null;
    const stageText={stable:'稳定习惯',candidate:'初步印象',emotion:'此刻情绪',thread:'近期挂念',resolved:'已结项',muted:'已静默','needs-review':'待核对',archived:'已归档'};
    const stageTone={stable:'ok',candidate:'info',emotion:'gold',thread:'info',resolved:'idle',muted:'idle','needs-review':'warn',archived:'idle'};
    const kindText={fact:'事实',impression:'印象',habit:'习惯',emotion:'情绪',thread:'挂念',boundary:'边界'};
    const shown=items??[];
    const rows=shown.length===0
      ?h('p',{className:'yuyu-muted',role:'status',style:{margin:0}},items===null?'正在读取…':'还没有形成成长记事。')
      :h('ul',{className:'yuyu-list'},...shown.map(item=>h('li',{key:item.id},
          h('div',{className:'yuyu-row',style:{marginBottom:4}},
            h(Tag,{tone:stageTone[item.stage]??'idle'},stageText[item.stage]??item.stage),
            h(Tag,{tone:'idle'},kindText[item.kind]??item.kind),
            h('span',{style:{fontWeight:500}},item.text)),
          h('div',{className:'yuyu-quote-box'},
            h('div',null,'适用对象：',item.subject==='__self__'?'羽羽自己':item.subject,' · 原话：',item.quote),
            h('div',{style:{marginTop:2}},'判断依据：',item.basis,' · ',item.sourceKind,' · ',fmtTime(item.updatedAt),' · 出现 ',item.occurrences,' 次 · 来源消息：',item.eventId??'（无）')),
          item.reviewReason?h('div',{className:'yuyu-warn yuyu-banner',style:{marginTop:6,marginBottom:0}},h(Icon,{name:'alert',size:14}),item.reviewReason):null,
          editing===item.id
            ?h('div',{className:'yuyu-row',style:{marginTop:8}},
                h('input',{className:'yuyu-input',value:draft,onChange:e=>setDraft(e.target.value),
                  maxLength:240,'aria-label':'修改成长记事',style:{flex:'1 1 240px'}}),
                h('button',{className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:!!busy||draft.trim().length<4,
                  onClick:()=>void saveEdit(item)},h(Icon,{name:'check',size:12}),busy==='update'?'正在保存…':(error?'重试保存':'保存')),
                h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy==='update',onClick:()=>{setEditing('');setDraft('');setError('');}},'取消'))
            :h('div',{className:'yuyu-row',style:{marginTop:8}},
                h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>{setEditing(item.id);setDraft(item.text);setError('');}},h(Icon,{name:'edit',size:12}),'修改'),
                item.stage==='archived'
                  ?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>act('restore',{id:item.id})},h(Icon,{name:'refresh',size:12}),'恢复')
                  :h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>act('archive',{id:item.id})},h(Icon,{name:'archive',size:12}),'归档'),
                item.revision>1?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,
                  onClick:()=>act('rollback',{id:item.id,revision:item.revision-1})},h(Icon,{name:'reset',size:12}),'回退上一版'):null,
                h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:!!busy,
                  onClick:()=>{if(globalThis.confirm?.('永久删除这条成长记事？'))act('remove',{id:item.id});}},h(Icon,{name:'trash',size:12}),'删除')))));

    const footer=shown.length>0&&(pageMeta.hasMore||pageMeta.total>shown.length)
      ?h('div',{className:'yuyu-row',style:{marginTop:10,justifyContent:'space-between'}},
          h('span',{className:'yuyu-muted'},'已显示 ',shown.length,' / ',pageMeta.total,' 条'),
          pageMeta.hasMore
            ?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>void fetchPage(chat,{offset:shown.length,append:true,preserveOnError:true})},
                h(Icon,{name:'refresh',size:12}),'加载更多')
            :null)
      :null;

    const countText=stats
      ?(stats.stages??[]).map(row=>(stageText[row.stage]??row.stage)+' '+row.count+' 条').join(' · ')
      :'成长记事还没有开启。';

    return h('div',null,
      h(SelfGrowth),
      h(Card,{title:'她形成了什么',icon:'growth',
        right:chats.length>0?h('select',{className:'yuyu-input',value:chat,onChange:e=>{setEditing('');setDraft('');setItems(null);setPageMeta(null);setChat(e.target.value);},'aria-label':'筛选聊天'},
          h('option',{value:''},'全部已授权聊天'),
          ...chats.map(peer=>h('option',{key:peer.chatType+':'+peer.chatId,value:peer.chatId},peer.name+'（'+peer.chatType+'）'))):null},
        h('p',{style:{margin:'0 0 6px',fontSize:13}},'成长记事只记录有来源的变化：明确偏好和边界会立即生效；普通印象先是候选，反复出现才会变成稳定习惯。'),
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},countText),
        error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),error):null,
        refreshError?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{justifyContent:'space-between'}},
          h('span',{className:'yuyu-row'},h(Icon,{name:'alert',size:15}),'已保存修改，但刷新列表失败：',refreshError),
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>void fetchPage(chat,{offset:0,append:false,preserveOnError:true})},'刷新列表')):null,
        rows,
        footer),
      h(Card,{title:'怎么起作用',icon:'info'},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 4px'}},'每条都带原话、时间、适用对象和形成依据。更正或忘记它依据的那条记忆后，这里会自动标成「待核对」并停止召回，等你确认后再恢复。'),
        h('p',{className:'yuyu-muted',style:{margin:0}},'她不会用成长记事改写姓名、主人身份或权限规则；私聊记事也不会出现在群里。')));
  };

  // ---------------------------------------------------------------- 日记
  const Diary=()=>{
    const [dateRaw,setDate]=React.useState('');
    const [bookRaw,setBook]=React.useState('public');
    const [view,setView]=React.useState(null);
    const [time,setTime]=React.useState(null);
    const [busy,setBusy]=React.useState('');
    const [error,setError]=React.useState('');
    const [copied,setCopied]=React.useState(false);
    const [modeDraft,setModeDraft]=React.useState(null);
    const [loadError,setLoadError]=React.useState('');
    const date=typeof dateRaw==='string'?dateRaw:'';
    const book=bookRaw==='private'?'private':'public';
    const request=(op,values={},signal)=>call('diary',{values:{op,...values}},signal);
    React.useEffect(()=>{
      const controller=new AbortController();
      const refresh=()=>request('view',{date:date||undefined},controller.signal).then(value=>{
        if(!controller.signal.aborted){setView(value);setLoadError('');}
      }).catch(value=>{if(!controller.signal.aborted){setView(null);setLoadError(value.message);}});
      refresh();
      const timer=setInterval(refresh,10000);
      return()=>{controller.abort();clearInterval(timer);};
    },[date]);
    const current=view?.books?.find(item=>item.book===book);
    const otherBook=view?.books?.find(item=>item.book!==book);
    const effectiveTime=time??view?.time??'00:05';
    const effectiveMode=modeDraft??view?.mode??'after-midnight';
    const canWriteBoth=Boolean(current&&otherBook&&current.status!=='ready'&&otherBook.status!=='ready'&&current.status!=='writing'&&otherBook.status!=='writing');
    const eveningAfterMidnightWarn=effectiveMode==='after-midnight'&&effectiveTime>='18:00';
    const act=async(op,overrideValues={})=>{
      setBusy(op);setError('');setCopied(false);
      try{
        if(op==='time'){
          const next=await request('time',{time:effectiveTime,mode:effectiveMode});
          setTime(null);setModeDraft(null);
          if(next?.date===view?.date||!date)setView(next);
          else setView(await request('view',{date:date||undefined}));
          return;
        }
        if(op==='copy'){
          const latest=await request('view',{date:view.date});
          setView(latest);
          const item=latest.books.find(entry=>entry.book==='public');
          if(item?.status!=='ready')throw new Error('这篇公开日记当前不可复制');
          await navigator.clipboard.writeText([view.date,item.title,item.body].join('\n\n'));
          setCopied(true);
          return;
        }
        const targetDate=overrideValues.date??view.date;
        const targetBook=overrideValues.book??book;
        const force=op==='rewrite'||overrideValues.force===true;
        if(overrideValues.date&&overrideValues.date!==date)setDate(overrideValues.date);
        if((targetBook==='public'||targetBook==='private')&&targetBook!==book)setBook(targetBook);
        const updated=await request('write',{date:targetDate,book:targetBook,force});
        setView(updated?.date===targetDate?updated:await request('view',{date:targetDate||undefined}));
      }catch(value){setError(value.message);}
      finally{setBusy('');}
    };
    const state={pending:'待写',writing:'正在写',retry:'暂未写成，稍后自动重试',empty:'这一天没有日记',hidden:'来源有变化，可以补写'};
    const shownError=error||loadError;
    return h('div',null,
      h(Card,{title:'羽羽的日记',icon:'diary',
        right:h('div',{className:'yuyu-row'},
          h('input',{type:'date',className:'yuyu-input','aria-label':'日记日期',value:date||view?.date||'',max:view?.latest,disabled:!!busy,
            onChange:e=>{setCopied(false);setError('');setView(null);setDate(e.target.value);}}),
          h('div',{className:'yuyu-seg',role:'group','aria-label':'日记版本'},
            ...['public','private'].map(value=>h('button',{key:value,className:'yuyu-seg-btn',type:'button','aria-pressed':book===value,disabled:!!busy,
              onClick:()=>{setBook(value);setError('');setCopied(false);}},value==='public'?'公开本':'私密本'))))},
        current?.status==='ready'
          ?h('article',{className:'yuyu-paper'},
              h('h3',null,current.title),
              h('p',null,current.body))
          :current?.status==='retry'
            ?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{margin:'10px 0'}},
                h(Icon,{name:'alert',size:15}),
                h('div',null,
                  h('div',null,current.autoRetryPaused?'自动重试已暂停，可直接手动补写或检查模型配置':state.retry,current.errorCode?'（'+current.errorCode+'）':''),
                  current.errorDetail?h('div',{className:'yuyu-muted',style:{marginTop:3,color:'inherit',opacity:.9}},current.errorDetail):null))
            :current?.status==='empty'&&current?.recheckAt
              ?h('p',{className:'yuyu-muted',role:'status',style:{margin:'10px 0'}},
                  '当前暂无足够素材，已记为暂时空缺；到计划时间（',fmtTime(current.recheckAt),'）后会自动再检查一次。')
              :h('p',{className:'yuyu-muted',role:'status',style:{margin:'10px 0'}},state[current?.status]??'正在读取日记…'),
        shownError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),shownError):null,
        h('div',{className:'yuyu-row'},
          current?.status==='ready'&&book==='public'?h('button',{className:'yuyu-btn','data-primary':true,disabled:!!busy,onClick:()=>act('copy')},h(Icon,{name:copied?'check':'copy',size:14}),copied?'已复制':'复制公开本'):null,
          current?.status==='ready'?h('button',{className:'yuyu-btn',disabled:!!busy,onClick:()=>act('rewrite')},h(Icon,{name:'refresh',size:14}),busy==='rewrite'?'正在重写…':'重新生成'):null,
          current&&current.status!=='ready'&&current.status!=='writing'?h('button',{className:'yuyu-btn','data-primary':true,disabled:!!busy,onClick:()=>act('write')},h(Icon,{name:'edit',size:14}),busy==='write'?'正在写…':'补写这一本'):null,
          canWriteBoth?h('button',{className:'yuyu-btn',disabled:!!busy,onClick:()=>act('writeBoth',{book:'both'})},h(Icon,{name:'edit',size:14}),busy==='writeBoth'?'正在补写两本…':'一键补写两本'):null),
        h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},book==='public'
          ?'公开本使用桌宠与公开群聊原始记忆，不再自动脱敏（仅过滤密码口令与明确不记入日记的话）；点「复制公开本」分享前请先预览确认。'
          :'私密本使用全部允许来源的原始记忆（含敏感记忆与主人私聊，仅过滤密码口令与明确不记入日记的话），仅供本机翻阅。'),
        view?.retryableDates?.length?h('div',{style:{marginTop:14}},
          h('p',{className:'yuyu-muted',style:{margin:'0 0 6px'}},'最近待补写 / 重试记录：'),
          h('ul',{className:'yuyu-list'},...view.retryableDates.map((entry,idx)=>h('li',{key:idx,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
            h('div',{style:{minWidth:0,flex:'1 1 260px'}},
              h('div',null,entry.date,' · ',entry.book==='public'?'公开本':'私密本',' · ',
                entry.autoRetryPaused?'已暂停自动重试':(state[entry.status]??entry.status),
                entry.errorCode?'（'+entry.errorCode+'）':''),
              entry.errorDetail?h('div',{className:'yuyu-muted',title:entry.errorDetail,style:{marginTop:2,overflowWrap:'anywhere'}},entry.errorDetail):null),
            h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>void act('write',{date:entry.date,book:entry.book})},
              h(Icon,{name:'edit',size:12}),'补写'))))):null),
      h(Card,{title:'每日写作时间',icon:'clock'},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'按北京时间触发。会自动检查并补写最近 7 天遗漏的日期（当晚模式还会包含今天）。'),
        h('form',{className:'yuyu-row',onSubmit:e=>{e.preventDefault();void act('time');}},
          h('select',{className:'yuyu-input','aria-label':'写作时机',value:effectiveMode,disabled:!view||!!busy,onChange:e=>setModeDraft(e.target.value)},
            h('option',{value:'after-midnight'},'凌晨写昨天（刚结束的一天）'),
            h('option',{value:'same-day'},'当晚写当天（睡前总结今天）')),
          h('input',{type:'time',className:'yuyu-input','aria-label':'每日写作时间',value:effectiveTime,
            disabled:!view||!!busy,onChange:e=>setTime(e.target.value)}),
          h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:!view||!!busy||(effectiveTime===(view?.time??'00:05')&&effectiveMode===(view?.mode??'after-midnight'))},h(Icon,{name:'check',size:14}),'保存设置')),
        eveningAfterMidnightWarn?h('div',{className:'yuyu-warn yuyu-banner',style:{marginTop:10,marginBottom:0}},
          h(Icon,{name:'alert',size:15}),'当前为「凌晨写昨天」模式：把时间设在 ',effectiveTime,' 会等到次日晚上才补写前一天。若想每天睡前总结当天，请改选「当晚写当天」；若想过零点立即写，请设为 00:05。'):null));
  };

  // ---------------------------------------------------------------- 设置与诊断
  const Settings=props=>{
    const data=props.data,vision=data?.vision,health=data?.health,build=data?.build;
    const state=React.useState(null);
    const draft=state[0],setDraft=state[1];
    React.useEffect(()=>{
      if(!vision)return;
      setDraft(current=>current??{
        enabled:vision.enabled!==false,
        model:vision.model??'',
        maxPerTurn:vision.maxPerTurn??3,
        cacheMinutes:vision.cacheMinutes??10,
        screenshotChars:vision.screenshotChars??600
      });
    },[vision?.model,vision?.enabled]);

    // 群聊闸门（注意：hooks 顺序严格保留为 draft, gateDraft, groupDraft, crossDraft, rotationDraft）
    const gate=data?.dispatcher?.groupChat??null;
    const sparseGroupCapture=data?.dispatcher?.sparseGroupCapture===true;
    const gateState=React.useState(null);
    const gateDraft=gateState[0],setGateDraft=gateState[1];
    React.useEffect(()=>{
      if(!gate)return;
      setGateDraft(current=>current??{
        enabled:gate.enabled===true,
        freeChatChance:Math.round((gate.freeChatChance??0)*100),
        engagedMinutes:gate.engagedMinutes??3,
        cooldownSec:gate.cooldownSec??0,
        maxRepliesPerMinute:gate.maxRepliesPerMinute??3,
        maxRepliesPerTenMinutes:gate.maxRepliesPerTenMinutes??8,
        maxRepliesPerHour:gate.maxRepliesPerHour??40,
        quiet:gate.quiet===true,
        silentMinutes:gate.silentMinutes??10,
        masterAlwaysReply:gate.masterAlwaysReply!==false,
        requireAt:gate.requireAt!==false,
        questionMarkGuard:gate.questionMarkGuard!==false,
        coldReplyPer10Min:gate.coldReplyPer10Min??1,
        engagedQuota:gate.engagedQuota!==false,
        globalRepliesPerMinute:gate.globalRepliesPerMinute??30,
        maxBubbles:gate.maxBubbles??1,
        lifeState:gate.lifeState===true,
        continuous:gate.continuous===true,
        wakeJudgeMode:(gate.wakeJudge?.mode??'rules')==='rules+model'?'rules+model':'rules',
        wakeJudgeMinChars:gate.wakeJudge?.minChars??4,
        wakeJudgeMaxChars:gate.wakeJudge?.maxChars??80,
        wakeJudgeMinIntervalSec:gate.wakeJudge?.minIntervalSec??120,
        wakeJudgeMaxPerHour:gate.wakeJudge?.maxPerHourPerChat??6
      });
    },[gate?.enabled,gate?.freeChatChance,gate?.maxRepliesPerHour,gate?.lifeState,gate?.wakeJudge?.mode]);

    const visionStats=vision?.stats
      ?h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '本进程调用 ',vision.stats.calls??0,' 次，成功 ',vision.stats.ok??0,' 次',
          vision.stats.failed>0?'，失败 '+vision.stats.failed+' 次（'+(visionError(vision.stats.lastError)??'')+'）':'',
          vision.stats.lastMs!=null?'，最近一次 '+(Math.round(vision.stats.lastMs/100)/10)+' 秒':'')
      :null;

    const visionForm=vision&&draft
      ?h('form',{onSubmit:e=>{
          e.preventDefault();
          props.onSaveVision({
            enabled:draft.enabled,
            model:draft.model.trim(),
            maxPerTurn:Number(draft.maxPerTurn),
            cacheMinutes:Number(draft.cacheMinutes),
            screenshotChars:Number(draft.screenshotChars)
          });
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:draft.enabled,onChange:v=>setDraft({...draft,enabled:v}),label:'启用识图'})),
          h('div',{className:'yuyu-row',style:{marginTop:8}},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 260px'}},
              h('span',null,'模型'),
              h('input',{className:'yuyu-input',value:draft.model,onChange:e=>setDraft({...draft,model:e.target.value}),maxLength:80,style:{width:190}}))),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'每回合最多',min:1,max:10,value:draft.maxPerTurn,onChange:v=>setDraft({...draft,maxPerTurn:v}),unit:'张'}),
            h(NumField,{label:'缓存',min:0,max:1440,value:draft.cacheMinutes,onChange:v=>setDraft({...draft,cacheMinutes:v}),unit:'分钟'}),
            h(NumField,{label:'转写上限',min:200,max:2000,step:50,value:draft.screenshotChars,onChange:v=>setDraft({...draft,screenshotChars:v}),unit:'字',width:78})),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存识图设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const abilityItems=[
      ['人设资产',data?.version?'v3（'+data.version+'）':'—'],
      ['已加载构建',build?.loaded?.version??'—'],
      ['磁盘构建',build?.disk?.version??'—'],
      ['文字收发','已启用'],
      ['群聊回应',!(data?.peers??[]).some(p=>p.chatType==='group'&&p.replying!==false)?'未启用'
        :(gate?.enabled?'已启用（真实 @ + 概率接话）':'已启用（只认真实 @）')],
      ['图片识别',!build?.media?'尚未接入':(!build.media.enabled?'未启用':(build.media.keyReady?'已启用':'缺少图片密钥'))],
      ['语音合成','尚未接入']
    ];

    const gateForm=(gate&&gateDraft)
      ?h('form',{onSubmit:e=>{
          e.preventDefault();
          props.onSaveGroupChat({
            enabled:gateDraft.enabled,
            freeChatChance:Number(gateDraft.freeChatChance)/100,
            engagedMinutes:Number(gateDraft.engagedMinutes),
            cooldownSec:Number(gateDraft.cooldownSec),
            maxRepliesPerMinute:Number(gateDraft.maxRepliesPerMinute),
            maxRepliesPerTenMinutes:Number(gateDraft.maxRepliesPerTenMinutes),
            maxRepliesPerHour:Number(gateDraft.maxRepliesPerHour),
            quiet:gateDraft.quiet,
            silentMinutes:Number(gateDraft.silentMinutes),
            masterAlwaysReply:gateDraft.masterAlwaysReply,
            requireAt:gateDraft.requireAt,
            questionMarkGuard:gateDraft.questionMarkGuard,
            coldReplyPer10Min:Number(gateDraft.coldReplyPer10Min),
            engagedQuota:gateDraft.engagedQuota,
            globalRepliesPerMinute:Number(gateDraft.globalRepliesPerMinute),
            maxBubbles:Number(gateDraft.maxBubbles),
            lifeState:gateDraft.lifeState,
            continuous:gateDraft.continuous,
            ...(!sparseGroupCapture?{wakeJudge:{
              mode:gateDraft.wakeJudgeMode,
              minChars:Number(gateDraft.wakeJudgeMinChars),
              maxChars:Number(gateDraft.wakeJudgeMaxChars),
              minIntervalSec:Number(gateDraft.wakeJudgeMinIntervalSec),
              maxPerHourPerChat:Number(gateDraft.wakeJudgeMaxPerHour)
            }}:{})
          });
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:gateDraft.enabled,onChange:v=>setGateDraft({...gateDraft,enabled:v}),label:'启用群聊接话（关掉后只有真实 @ 才回，行为和以前完全一样）'}),
            h(SwitchRow,{checked:gateDraft.continuous,onChange:v=>setGateDraft({...gateDraft,continuous:v}),label:'连续观察已开启回应的常规群'}),
            h(SwitchRow,{checked:gateDraft.quiet,onChange:v=>setGateDraft({...gateDraft,quiet:v}),label:'群静默（只回 @）'}),
            !sparseGroupCapture&&h(SwitchRow,{checked:gateDraft.masterAlwaysReply,onChange:v=>setGateDraft({...gateDraft,masterAlwaysReply:v}),label:'主人永远回（主人的私聊账号在群里发言时绕过闸门）'}),
            !sparseGroupCapture&&h(SwitchRow,{checked:gateDraft.requireAt,onChange:v=>setGateDraft({...gateDraft,requireAt:v}),label:'必须 @ 才算叫她（关掉后叫名字也会接）'}),
            h(SwitchRow,{checked:gateDraft.questionMarkGuard,onChange:v=>setGateDraft({...gateDraft,questionMarkGuard:v}),label:'单发「？」不接（正在聊或 90 秒内刚说完除外）'}),
            !sparseGroupCapture&&h(SwitchRow,{checked:gateDraft.engagedQuota,onChange:v=>setGateDraft({...gateDraft,engagedQuota:v}),label:'续聊也受配额限制'}),
            h(SwitchRow,{checked:gateDraft.lifeState,onChange:v=>setGateDraft({...gateDraft,lifeState:v}),label:'带「现在/心情/在干嘛」（v1 的当下感；关掉后行为和以前完全一样）'})),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'主动接话概率',min:0,max:100,step:1,value:gateDraft.freeChatChance,onChange:v=>setGateDraft({...gateDraft,freeChatChance:v}),unit:'%'}),
            h(NumField,{label:'互动窗口',min:1,max:120,value:gateDraft.engagedMinutes,onChange:v=>setGateDraft({...gateDraft,engagedMinutes:v}),unit:'分钟'}),
            h(NumField,{label:'两次主动接话至少隔',min:0,max:3600,value:gateDraft.cooldownSec,onChange:v=>setGateDraft({...gateDraft,cooldownSec:v}),unit:'秒'}),
            h(NumField,{label:'每分钟最多',min:0,max:100,value:gateDraft.maxRepliesPerMinute,onChange:v=>setGateDraft({...gateDraft,maxRepliesPerMinute:v}),unit:'条'}),
            h(NumField,{label:'十分钟',min:0,max:1000,value:gateDraft.maxRepliesPerTenMinutes,onChange:v=>setGateDraft({...gateDraft,maxRepliesPerTenMinutes:v}),unit:'条'}),
            h(NumField,{label:'每小时',min:0,max:5000,value:gateDraft.maxRepliesPerHour,onChange:v=>setGateDraft({...gateDraft,maxRepliesPerHour:v}),unit:'条'}),
            h(NumField,{label:'被说「别说了」后静默',min:0,max:120,value:gateDraft.silentMinutes,onChange:v=>setGateDraft({...gateDraft,silentMinutes:v}),unit:'分钟'}),
            h(NumField,{label:'主动接话十分钟最多',min:0,max:100,value:gateDraft.coldReplyPer10Min,onChange:v=>setGateDraft({...gateDraft,coldReplyPer10Min:v}),unit:'条'}),
            h(NumField,{label:'全局每分钟最多',min:0,max:1000,value:gateDraft.globalRepliesPerMinute,onChange:v=>setGateDraft({...gateDraft,globalRepliesPerMinute:v}),unit:'条'}),
            h(NumField,{label:'一次回复最多气泡',min:1,max:3,value:gateDraft.maxBubbles,onChange:v=>setGateDraft({...gateDraft,maxBubbles:v}),unit:'个'})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'概率设成 0 就不会主动插话；配额填 0 表示不限。被真实 @ 时一律回，不受配额和概率限制；静默只压闲聊，@ 照回；长回复按段落或完整句子拆分。'),
          !sparseGroupCapture&&h('hr',{className:'yuyu-hr'}),
          !sparseGroupCapture&&h('div',{className:'yuyu-row'},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 280px'}},
              h('span',null,'接话判断'),
              h('select',{className:'yuyu-input',value:gateDraft.wakeJudgeMode,onChange:e=>setGateDraft({...gateDraft,wakeJudgeMode:e.target.value})},
                h('option',{value:'rules'},'只看规则（提到第三人就不接）'),
                h('option',{value:'rules+model'},'规则粗筛 + 模型判断（更像真人）')))),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},gateDraft.continuous?'群聊现场保留最近 100 条，接话时附带最多 12 条新消息和 4 条前文；可按需翻阅。参与后按互动窗口继续观察。':sparseGroupCapture?'抽中或被原生 @ 时才读取群消息正文。':'选「规则 + 模型」时：规则先筛掉 @、拍一拍、在点名别人这些确定的；剩下拿不准的才问一次模型，问不出来就当不接。'),
          !sparseGroupCapture&&h('div',{className:'yuyu-num-grid'},
            h('label',{className:'yuyu-num-field'},
              h('span',null,'模型只看字数'),
              h('span',{className:'yuyu-num-ctrl'},
                h('input',{className:'yuyu-input',type:'number',min:1,max:50,value:gateDraft.wakeJudgeMinChars,onChange:e=>setGateDraft({...gateDraft,wakeJudgeMinChars:e.target.value}),style:{width:54}}),
                h('span',{className:'yuyu-unit'},'—'),
                h('input',{className:'yuyu-input',type:'number',min:2,max:300,value:gateDraft.wakeJudgeMaxChars,onChange:e=>setGateDraft({...gateDraft,wakeJudgeMaxChars:e.target.value}),style:{width:58}}),
                h('span',{className:'yuyu-unit'},'字'))),
            h(NumField,{label:'同一个群至少隔',min:0,max:3600,value:gateDraft.wakeJudgeMinIntervalSec,onChange:v=>setGateDraft({...gateDraft,wakeJudgeMinIntervalSec:v}),unit:'秒才再问'}),
            h(NumField,{label:'每小时最多问',min:0,max:100,value:gateDraft.wakeJudgeMaxPerHour,onChange:v=>setGateDraft({...gateDraft,wakeJudgeMaxPerHour:v}),unit:'次'})),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存群聊设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const groupMemory=data?.dispatcher?.groupMemory??null;
    const groupState=React.useState(null);
    const groupDraft=groupState[0],setGroupDraft=groupState[1];
    React.useEffect(()=>{
      if(!groupMemory)return;
      setGroupDraft(current=>current??{
        enabled:groupMemory.enabled===true,
        budgetChars:groupMemory.budgetChars??1600,
        mentionedTurns:groupMemory.mentionedTurns??12,
        activeTurns:groupMemory.activeTurns??6,
        mentionedRecallCharacters:groupMemory.mentionedRecallCharacters??0,
        recallCharacters:groupMemory.recallCharacters??240,
        dedupe:groupMemory.dedupe!==false
      });
    },[groupMemory?.enabled]);

    const groupForm=gate?.continuous
      ?h('p',{className:'yuyu-muted',style:{margin:0}},'连续群聊使用最近 100 条消息窗口，每次附带最多 12 条新消息和 4 条前文，总预算约 6000 字。互动观察时长在上方「互动窗口」设置。')
      :(groupMemory&&groupDraft)
      ?h('form',{onSubmit:e=>{
          e.preventDefault();
          props.onSaveGroupContext({
            memoryGroupEnabled:groupDraft.enabled,
            groupContextBudgetChars:Number(groupDraft.budgetChars),
            memoryGroupMentionedContextTurns:Number(groupDraft.mentionedTurns),
            memoryGroupActiveContextTurns:Number(groupDraft.activeTurns),
            memoryGroupMentionedRecallCharacters:Number(groupDraft.mentionedRecallCharacters),
            memoryGroupRecallCharacters:Number(groupDraft.recallCharacters),
            memoryGroupDedupeContext:groupDraft.dedupe
          });
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:groupDraft.enabled,onChange:v=>setGroupDraft({...groupDraft,enabled:v}),label:'启用群记忆（在群里读取本群事实）'}),
            h(SwitchRow,{checked:groupDraft.dedupe,onChange:v=>setGroupDraft({...groupDraft,dedupe:v}),label:'上下文按行去重'})),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'整段上下文总预算',min:200,max:2000,step:50,value:groupDraft.budgetChars,onChange:v=>setGroupDraft({...groupDraft,budgetChars:v}),unit:'字',width:78}),
            h(NumField,{label:'被 @ 时带最近',min:0,max:sparseGroupCapture?4:30,value:groupDraft.mentionedTurns,onChange:v=>setGroupDraft({...groupDraft,mentionedTurns:v}),unit:'条群聊'}),
            h(NumField,{label:'被 @ 时带最近记忆',min:0,max:1200,step:20,value:groupDraft.mentionedRecallCharacters,onChange:v=>setGroupDraft({...groupDraft,mentionedRecallCharacters:v}),unit:'字',width:72}),
            h(NumField,{label:'主动接话带',min:0,max:sparseGroupCapture?3:30,value:groupDraft.activeTurns,onChange:v=>setGroupDraft({...groupDraft,activeTurns:v}),unit:'条群聊'}),
            h(NumField,{label:'主动接话带最近记忆',min:0,max:1200,step:20,value:groupDraft.recallCharacters,onChange:v=>setGroupDraft({...groupDraft,recallCharacters:v}),unit:'字',width:72})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'「最近群聊」和「刚才在聊」现在是同一条路径：已经进过本群会话的消息不会重复再喂一遍。条数填 0 = 完全不带群上下文（行为和以前一样）。'),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存群上下文设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const crossTalk=data?.dispatcher?.crossTalk??null;
    const crossState=React.useState(null);
    const crossDraft=crossState[0],setCrossDraft=crossState[1];
    React.useEffect(()=>{
      if(!crossTalk)return;
      setCrossDraft(current=>current??{
        mode:crossTalk.mode??'all',
        messages:crossTalk.messages??4,
        chars:crossTalk.chars??60
      });
    },[crossTalk?.mode]);

    const crossForm=(crossTalk&&crossDraft)
      ?h('form',{onSubmit:e=>{
          e.preventDefault();
          props.onSaveCrossTalk({
            mode:crossDraft.mode,
            messages:Number(crossDraft.messages),
            chars:Number(crossDraft.chars)
          });
        }},
          h('div',{className:'yuyu-row'},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 260px'}},
              h('span',null,'可见范围'),
              h('select',{className:'yuyu-input',value:crossDraft.mode,onChange:e=>setCrossDraft({...crossDraft,mode:e.target.value})},
                h('option',{value:'off'},'完全不看别的聊天'),
                h('option',{value:'private-sees-groups'},'只有私聊能看群聊'),
                h('option',{value:'all'},'都能看（群之间也互相看）')))),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'最多带',min:1,max:8,value:crossDraft.messages,onChange:v=>setCrossDraft({...crossDraft,messages:v}),unit:'条'}),
            h(NumField,{label:'每条截断',min:30,max:200,step:10,value:crossDraft.chars,onChange:v=>setCrossDraft({...crossDraft,chars:v}),unit:'字',width:72})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'只当背景，不会写进任何聊天的记忆。'),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存跨会话设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const rotation=data?.dispatcher?.sessionRotation??null;
    const rotationState=React.useState(null);
    const rotationDraft=rotationState[0],setRotationDraft=rotationState[1];
    React.useEffect(()=>{
      if(!rotation)return;
      setRotationDraft(current=>current??{
        enabled:rotation.enabled===true,
        maxTurns:rotation.maxTurns??24,
        maxChars:rotation.maxChars??60000,
        summaryEvery:rotation.summaryEvery??30
      });
    },[rotation?.enabled]);

    const rotationForm=(rotation&&rotationDraft)
      ?h('form',{onSubmit:e=>{
          e.preventDefault();
          props.onSaveSessionRotation({
            enabled:rotationDraft.enabled,
            maxTurns:Number(rotationDraft.maxTurns),
            maxChars:Number(rotationDraft.maxChars),
            summaryEvery:Number(rotationDraft.summaryEvery)
          });
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:rotationDraft.enabled,onChange:v=>setRotationDraft({...rotationDraft,enabled:v}),label:'启用会话轮转（关掉后行为和以前完全一样）'})),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'超过轮数',min:1,max:200,value:rotationDraft.maxTurns,onChange:v=>setRotationDraft({...rotationDraft,maxTurns:v}),unit:'轮换新会话'}),
            h(NumField,{label:'或超过字数',min:1000,max:400000,step:1000,value:rotationDraft.maxChars,onChange:v=>setRotationDraft({...rotationDraft,maxChars:v}),unit:'字',width:88}),
            h(NumField,{label:'滚动摘要间隔',min:1,max:200,value:rotationDraft.summaryEvery,onChange:v=>setRotationDraft({...rotationDraft,summaryEvery:v}),unit:'条消息'})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'旧会话不删除；把绑定指回旧会话就能回退。'),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存会话轮转'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const healthItems=[
      ['状态检查于',fmtTime(health?.at)],
      ['最近成功读取',health?.lastReadOkAt?fmtTime(health.lastReadOkAt)+'（'+fmtAgo(health.lastReadOkAgeSec)+'）':'还没有成功过'],
      ['连续失败',(health?.consecutiveReadFailures??0)+' 次'],
      ['读取尝试',(health?.readAttempts??'—')+' 次'],
      ['transport',build?.transportMatches?'与 worker 一致':'与 worker 不一致或未握手']
    ];

    const backupLine=props.backupFolder
      ?h('p',{className:'yuyu-muted',role:'status',style:{overflowWrap:'anywhere',marginTop:8,marginBottom:0}},'已保存到 ',props.backupFolder)
      :null;

    const jump=id=>{try{document.getElementById(id)?.scrollIntoView?.({behavior:'smooth',block:'start'});}catch{}};
    const anchorBar=h('div',{className:'yuyu-anchors'},
      ...[['yuyu-sec-gate','群聊接话与对话'],['yuyu-sec-memory','记忆与上下文'],['yuyu-sec-vision','识图设置'],['yuyu-sec-public-read','联网搜索'],['yuyu-sec-system','系统与备份']].map(([id,label])=>
        h('button',{key:id,type:'button',className:'yuyu-pill',onClick:()=>jump(id)},label)));

    return h('div',null,
      anchorBar,
      h('div',{id:'yuyu-sec-gate'},
        h(Card,{title:'群聊接话',icon:'wechat'},gateForm),
        h(NaturalChatCard,{data,busy:props.busy,onSave:props.onSaveNaturalChat}),
        h(GroupObserverCard,{data,busy:props.observerBusy,onSave:props.onSaveGroupObserver})),
      h('div',{id:'yuyu-sec-memory'},
        h(MemorySharingCard,{data,busy:props.busy,onSave:props.onSaveMemorySharing,onInspectSession:props.onInspectSession}),
        h(Card,{title:'群上下文',icon:'sessions'},groupForm),
        h(Card,{title:'跨会话',icon:'users'},crossForm),
        !sparseGroupCapture&&h(Card,{title:'会话轮转',icon:'refresh'},rotationForm)),
      h('div',{id:'yuyu-sec-vision'},
        h(Card,{title:'识图',icon:'eye'},visionStats,visionForm)),
      h('div',{id:'yuyu-sec-public-read'},
        h(PublicReadCard,{capability:'webSearch',data,busy:props.publicReadBusy,onSaveCapability:props.onSaveCapability})),
      h('div',{id:'yuyu-sec-system'},
        h('div',{className:'yuyu-grid-2'},
          h(Card,{title:'人设与能力',icon:'core'},h(KV,{items:abilityItems})),
          h(Card,{title:'健康与构建',icon:'activity'},h(KV,{items:healthItems}))),
        h(Card,{title:'备份',icon:'download'},
          h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'备份会先暂停运行，而且不会自动恢复，需要你手动点「恢复运行」。'),
          h('button',{className:'yuyu-btn','data-tone':'danger',disabled:!!props.busy,onClick:()=>props.onAction('backup')},h(Icon,{name:'download',size:14}),'暂停并备份'),
          backupLine)));
  };

  // ---------------------------------------------------------------- 主组件
  const Panel=props=>{
    const [data,setData]=React.useState(null);
    const [connectionError,setConnectionError]=React.useState('');
    const [actionError,setActionError]=React.useState('');
    const [busy,setBusy]=React.useState('');
    const [tab,setTab]=React.useState('overview');
    const [query,setQuery]=React.useState('');
    const [items,setItems]=React.useState(null);
    const [backupFolder,setBackupFolder]=React.useState('');

    const pendingSessionFilter=React.useRef('');
    const inspectSession=React.useCallback(target=>{
      pendingSessionFilter.current=String(target??'');
      setTab('sessions');
    },[]);
    const clearSearchItems=React.useCallback(()=>setItems(null),[]);

    // 递增序号：手动操作后发出的请求才能覆盖数据，迟到的旧轮询结果被丢弃。
    const seq=React.useRef(0);
    const applyData=React.useCallback(value=>{
      setData(current=>{
        if(current&&value?.stateSince!=null&&current.stateSince!=null&&value.stateSince<current.stateSince)return current;
        return value;
      });
    },[]);
    const refresh=React.useCallback(async signal=>{
      const mine=++seq.current;
      try{
        const value=await call('status',null,signal);
        if(signal?.aborted||mine!==seq.current)return;
        applyData(value);
        setConnectionError('');
      }catch(error){
        if(!signal?.aborted&&mine===seq.current)setConnectionError(error.message);
      }
    },[applyData]);
    React.useEffect(()=>{
      const abort=new AbortController();
      refresh(abort.signal);
      const timer=setInterval(()=>refresh(abort.signal),6000);
      return()=>{abort.abort();clearInterval(timer);};
    },[refresh]);
    React.useEffect(()=>{
      const tag=document.createElement('style');
      tag.dataset.dyn='@yvyv/dsh-plugin-yuyu';
      tag.textContent=CSS;
      document.head.append(tag);
      return()=>tag.remove();
    },[]);

    const control=async action=>{
      setBusy(action);setActionError('');
      try{
        if(['pauseDesktop','resumeDesktop'].includes(action))await call('core',{values:{op:action}});
        else{
          const res=await call(action);
          if(action==='backup'&&res?.folder)setBackupFolder(res.folder);
        }
        await refresh();
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveVision=async values=>{
      setBusy('vision');setActionError('');
      try{
        const value=await call('configure',{values:{vision:values}});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveSettings=async (capability,values)=>{
      setBusy(capability);setActionError('');
      try{
        const value=await call('configure',{values});
        applyData({...data,...value});
        return true;
      }catch(error){setActionError(error.message);return false;}
      finally{setBusy('');}
    };
    const saveCapability=(capability,values)=>saveSettings(capability,{[capability]:values});
    const triggerProactive=async op=>{
      setBusy(op);setActionError('');
      try{
        const result=await call('proactive',{values:{op}});
        if(!op.startsWith('preview'))await refresh();
        if(result.ok===false&&result.pending!==true)throw new Error(result.error??result.lastError??'主动触达暂未完成');
        return result;
      }catch(error){setActionError(error.message);return null;}
      finally{setBusy('');}
    };
    const refreshBili=async()=>{
      setBusy('biliRefresh');setActionError('');
      try{
        await call('bili',{values:{op:'refresh'}});
        await refresh();
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const biliAction=async (op,values={})=>{
      setBusy(op);setActionError('');
      try{
        const result=await call('bili',{values:{op,...values}});
        if(op!=='previewAlignment')await refresh();
        if(result.ok===false)throw new Error(result.lastError??result.error??'B 站操作未完成');
        return result;
      }catch(error){setActionError(error.message);return false;}
      finally{setBusy('');}
    };
    const saveGroupChat=async values=>{
      setBusy('groupChat');setActionError('');
      try{
        const value=await call('configure',{values:{groupChat:values}});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveGroupContext=async values=>{
      setBusy('groupContext');setActionError('');
      try{
        const value=await call('configure',{values});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveCrossTalk=async values=>{
      setBusy('crossTalk');setActionError('');
      try{
        const value=await call('configure',{values:{crossTalk:values}});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveSessionRotation=async values=>{
      setBusy('sessionRotation');setActionError('');
      try{
        const value=await call('configure',{values:{sessionRotation:values}});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveNaturalChat=async values=>{
      setBusy('naturalChat');setActionError('');
      try{
        const value=await call('configure',{values});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveGroupObserver=async values=>{
      setBusy('groupObserver');setActionError('');
      try{
        const value=await call('configure',{values});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveMemorySharing=async values=>{
      setBusy('memorySharing');setActionError('');
      try{
        const value=await call('configure',{values:{memorySharing:values}});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const toggleTrustedChat=async(chat,enable)=>{
      setBusy('memorySharing');setActionError('');
      try{
        const current=data?.capabilities?.memorySharing?.trustedChats??[];
        const next=enable?[...new Set([...current,chat.chatId])]:current.filter(id=>id!==chat.chatId);
        const currentBridge=data?.capabilities?.memorySharing?.trustedRecentBridgeChats??[];
        const patch={trustedChats:next};
        if(!enable&&currentBridge.includes(chat.chatId)){
          patch.trustedRecentBridgeChats=currentBridge.filter(id=>id!==chat.chatId);
        }
        const value=await call('configure',{values:{memorySharing:patch}});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const toggleTrustedRecentBridge=async(chat,enable)=>{
      setBusy('memorySharing');setActionError('');
      try{
        const current=data?.capabilities?.memorySharing?.trustedRecentBridgeChats??[];
        const next=enable?[...new Set([...current,chat.chatId])]:current.filter(id=>id!==chat.chatId);
        const value=await call('configure',{values:{memorySharing:{trustedRecentBridgeChats:next}}});
        applyData({...data,...value});
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const doSearch=async(event,scopeMode='private')=>{
      event.preventDefault();setActionError('');setItems(null);
      try{
        const extra=scopeMode&&scopeMode!=='private'?{query,values:{scopeMode}}:{query};
        setItems((await call('search',extra)).items);
      }
      catch(error){setActionError(error.message);}
    };
    const setReplying=async(chat,next)=>{
      setBusy('replying');setActionError('');
      try{
        await call('replying',{values:{chatType:chat.chatType,chatId:chat.chatId,replying:next}});
        await refresh();
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const resetSessions=async()=>{
      setBusy('resetSessions');setActionError('');
      try{
        const value=await call('resetSessions');
        await refresh();
        if(value?.unbound!=null)setActionError(`已解绑 ${value.unbound} 个会话，归档 ${value.archived??0} 个，重建中…`);
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const resetChat=async(chat)=>{
      setBusy('resetChat');setActionError('');
      try{
        const value=await call('resetChat',{values:{chatType:chat.chatType,chatId:chat.chatId}});
        await refresh();
        setActionError(`「${chat.name??chat.chatId}」已重置：解绑 ${value?.unbound??0} 个会话，归档 ${value?.archived??0} 个，重建中…`);
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };

    const tabs=[
      ['overview','总览','overview'],
      ['sessions','会话','sessions'],
      ['memory','记忆','memory'],
      ['growth','成长','growth'],
      ['diary','日记','diary'],
      ['bili','B 站','eye'],
      ['settings','设置与诊断','settings'],
    ];
    const onKeyDown=event=>{
      if(event.key!=='ArrowRight'&&event.key!=='ArrowLeft')return;
      event.preventDefault();
      const i=tabs.findIndex(t=>t[0]===tab);
      const step=event.key==='ArrowRight'?1:tabs.length-1;
      setTab(tabs[(i+step)%tabs.length][0]);
    };
    const tabButtons=tabs.map(([id,label,iconName])=>h('button',{key:id,className:'yuyu-tab',role:'tab','aria-selected':tab===id,onClick:()=>setTab(id),onKeyDown},
      h(Icon,{name:iconName,size:14}),label));

    const online=!connectionError;
    const staleBanner=connectionError
      ?h('div',{className:'yuyu-warn yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:16}),h('span',null,'暂时连不上面板接口：',connectionError,'。下面显示的是最后一次拿到的数据，可能已经过期。'))
      :null;
    const errorBanner=actionError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:16}),h('span',null,actionError)):null;

    const stateStr=data?.state??'';
    const running=data?['ready','starting','loading-ui'].includes(stateStr):false;
    const paused=data?['stopped','disabled','worker-stopped'].includes(stateStr):false;
    const headTone=!data?'idle':(running?'ok':(problemLive(data)?'err':'idle'));
    const headTag=data?h(Tag,{tone:headTone},runtimeStates[stateStr]??(stateStr.startsWith('blocked')?'当前操作被阻挡':'未知状态')):null;
    const verChip=data?.build?.loaded?.version?h('span',{className:'yuyu-ver'},'v',data.build.loaded.version):null;
    const sub=data?.health?.at?' · 面板数据更新于 '+fmtTime(data.health.at):'';
    const topActionKind=running?'pause':paused?'resume':null;
    const topBtn=topActionKind
      ?h('button',{className:'yuyu-btn','data-primary':paused,disabled:['pause','resume'].includes(busy),onClick:()=>control(topActionKind)},
          h(Icon,{name:topActionKind==='pause'?'pause':'play',size:14}),
          busy===topActionKind?(topActionKind==='pause'?'正在暂停…':'正在恢复…'):(topActionKind==='pause'?'暂停微信':'恢复微信'))
      :null;

    let body=null;
    if(tab==='overview')body=h(Overview,{data,onAction:control,busy:['pause','resume','pauseDesktop','resumeDesktop'].includes(busy),actionError:''});
    else if(tab==='sessions')body=h(Sessions,{data,uiWorkspace:props.uiWorkspace,busy,onReplying:setReplying,onToggleTrustedChat:toggleTrustedChat,onToggleTrustedRecentBridge:toggleTrustedRecentBridge,onReset:resetSessions,onResetChat:resetChat,initialSearchRef:pendingSessionFilter});
    else if(tab==='memory')body=h(Memory,{data,query,setQuery,items,onSearch:doSearch,onClearItems:clearSearchItems,busy:busy==='search'});
    else if(tab==='growth')body=h(Growth,{data});
    else if(tab==='diary')body=h(Diary);
    else if(tab==='bili')body=h(BiliTab,{data,busy,onSaveCapability:saveCapability,onRefreshBili:refreshBili,onBiliAction:biliAction,
      onSaveProactive:values=>saveSettings('proactive',values),onTriggerProactive:triggerProactive});
    else body=h(Settings,{data,busy:busy==='vision'||busy==='groupChat'||busy==='groupContext'||busy==='crossTalk'||busy==='sessionRotation'||busy==='naturalChat'||busy==='memorySharing',observerBusy:busy==='groupObserver',onAction:control,onInspectSession:inspectSession,onSaveVision:saveVision,onSaveGroupChat:saveGroupChat,onSaveGroupContext:saveGroupContext,onSaveCrossTalk:saveCrossTalk,onSaveSessionRotation:saveSessionRotation,onSaveNaturalChat:saveNaturalChat,onSaveGroupObserver:saveGroupObserver,onSaveMemorySharing:saveMemorySharing,publicReadBusy:busy,onSaveCapability:saveCapability,backupFolder});

    return h('main',{className:'yuyu-panel'},
      h('header',{className:'yuyu-hero'},
        h('div',{className:'yuyu-hero-left'},
          h('div',{className:'yuyu-avatar-wrap'},
            h('img',{className:'yuyu-avatar',src:YUYU_AVATAR,alt:'羽羽'}),
            h('span',{className:'yuyu-avatar-dot','data-tone':headTone,'aria-hidden':'true'})),
          h('div',{style:{minWidth:0}},
            h('div',{className:'yuyu-head-title'},h('h1',null,'羽羽'),headTag,verChip),
            h('p',{className:'yuyu-sub'},'微信会话与长期记忆',sub))),
        topBtn?h('div',{className:'yuyu-hero-actions'},topBtn):null),
      errorBanner,staleBanner,
      h('div',{className:'yuyu-tabs',role:'tablist','aria-label':'羽羽面板分区'},...tabButtons),
      online||data?body:h('p',{className:'yuyu-muted'},'正在连接面板…'));
  };

  return{inject:['slots','layout','uiWorkspace'],apply(ctx){
    ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'yuyu',inject:()=>({uiWorkspace:ctx.uiWorkspace})},Panel));
    ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'yuyu',order:8,label:()=>'羽羽'},()=>h('span',{className:'yuyu-side-icon'},h(Icon,{name:'feather',size:17}))));
  }};
}});
