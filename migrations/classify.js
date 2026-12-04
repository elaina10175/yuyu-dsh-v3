// 仅分类，不把旧系统的标签升级为已核验证据。
export function classifyLegacy(store, now) {
  const people=Object.values(store.people??{});
  const facts=(store.facts??[]).map(f=>{
    const invalid=Boolean(f.supersededBy)||(Number(f.validUntil)>0&&Number(f.validUntil)<=now);
    return {sourceId:String(f.id??''),subjectId:String(f.about??''),origin:String(f.origin??''),text:String(f.text??''),
      category:invalid?'invalidated':!f.about||!f.origin?'unmapped':'pending',
      source:f.source,reason:invalid?'superseded-or-expired':f.source==='inferred'?'inference-not-evidence':'requires-original-message-verification'};
  });
  const names=new Map();
  for(const p of people){ const name=String(p.name??'');if(!name)continue;const ids=names.get(name)??[];ids.push(p.uid);names.set(name,ids); }
  return {counts:{sessions:Object.keys(store.sessions??{}).length,people:people.length,peopleWithNotes:people.filter(p=>p.notes?.length).length,
    facts:facts.length,invalidated:facts.filter(f=>f.category==='invalidated').length,pending:facts.filter(f=>f.category==='pending').length,
    unmapped:facts.filter(f=>f.category==='unmapped').length,importable:0,duplicateNames:[...names.values()].filter(ids=>ids.length>1).length},
    facts,duplicateNames:[...names].filter(([,ids])=>ids.length>1).map(([name,ids])=>({name,ids,action:'manual-review-no-merge'})),
    policy:'只读 dry-run；未核对原消息的事实均不激活；人物笔记保留候选；同名不合并；不写旧库或新记忆库'};
}
