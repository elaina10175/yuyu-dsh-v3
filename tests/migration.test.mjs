import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLegacy } from '../migrations/classify.js';

test('已作废、过期事实不变 active；无原消息证据不得自动激活',()=>{
 const report=classifyLegacy({facts:[
  {id:'a',about:'u',origin:'private:x',text:'旧事实',supersededBy:'b'},
  {id:'b',about:'u',origin:'private:x',text:'过期事实',validUntil:10},
  {id:'c',about:'u',origin:'private:x',text:'自述',source:'user_stated'},
  {id:'d',about:'u',origin:'group:x',text:'推断',source:'inferred'},
  {id:'e',text:'失去来源'},
 ]},20);
 assert.equal(report.counts.invalidated,2);assert.equal(report.counts.pending,2);assert.equal(report.counts.unmapped,1);assert.equal(report.counts.importable,0);
});
test('同名不同人进入报告，不按昵称合并身份',()=>{
 const report=classifyLegacy({people:{a:{uid:'a',name:'同名'},b:{uid:'b',name:'同名'}}},20);
 assert.equal(report.counts.people,2);assert.equal(report.counts.duplicateNames,1);assert.equal(report.duplicateNames[0].action,'manual-review-no-merge');
});
