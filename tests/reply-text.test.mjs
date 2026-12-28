import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeReplyText,sanitizeMemoryText} from '../src/text/reply-text.js';

test('单条回复：成对标签连内容删除，残留标签只删标记',()=>{
  assert.equal(sanitizeReplyText('<system_warning>内部提示</system_warning>正常回复'),'正常回复');
  assert.equal(sanitizeReplyText('<p>重开你个头</tokens>'),'重开你个头');
});

test('单条回复：未闭合标签从标签处截断，避免把推理当正文发出去',()=>{
  assert.equal(sanitizeReplyText('第一句\n<system_warning>后面的推理\n不应该出现'),'第一句');
});

test('拼接记忆：中间某行有残留标签时，只丢那一行，不吞掉后面的合法对话',()=>{
  const body='【群聊经历】2026-11-09\n群友：怎么还在撅境\n羽羽：<system_warning>\n群友：B3WOLF很关键我说\n羽羽：又';
  assert.equal(sanitizeMemoryText(body),'【群聊经历】2026-11-09\n群友：怎么还在撅境\n群友：B3WOLF很关键我说\n羽羽：又');
});

test('拼接记忆：成对块与散落标签都清掉，空壳发言行不保留',()=>{
  assert.equal(sanitizeMemoryText('羽羽：\n羽羽：<p>重开你个头</tokens>\n群友：'),
    '羽羽：重开你个头');
});

test('代理流错误整行删除，不能当成羽羽的正文发出去或写进记忆',()=>{
  assert.equal(sanitizeReplyText('在呢\n❌ [ACP] stream error: upstream 502'),'在呢');
  assert.equal(sanitizeReplyText('❌ [ACP] stream error: upstream 502'),'');
  assert.equal(sanitizeMemoryText('羽羽：在呢\n❌ [ACP] stream error: 502\n群友：好'),'羽羽：在呢\n群友：好');
});

test('未闭合 system 丢弃后续正文，记忆清洗保留下一位发言人',()=>{
  assert.equal(sanitizeReplyText('<system>'),'');
  assert.equal(sanitizeReplyText('正常回复<system role="internal">计划\n细节'),'正常回复');
  assert.equal(sanitizeReplyText('\n\n<system>\n'),'');
  assert.equal(sanitizeReplyText('<system>\n你问我，我问谁去'),'');
  assert.equal(sanitizeMemoryText('羽羽：<system>\n群友：在打'),'群友：在打');
});

test('孤立闭标签不吞掉后面的正常回复',()=>{
  assert.equal(sanitizeReplyText('</think>我在这里'),'我在这里');
});
test('记忆清洗移除跨行推理并保留下一位发言',()=>{
  assert.equal(sanitizeMemoryText('羽羽：<think>\n内部推理\n</think>正常回复\n群友：好'),'羽羽：正常回复\n群友：好');
  assert.equal(sanitizeMemoryText('羽羽：<think>\n内部推理\n群友：好'),'群友：好');
});

test('清洗 Qwen/Anthropic/DSML XML 工具调用碎片并保留正常尖括号与代码块',()=>{
  // 2026-11-26 23:50-23:51 群里实发 turn 158 / turn 159 原文载荷
  assert.equal(sanitizeReplyText('复苏怪配鞭子抽，纯纯给对面打工呢\n</text>\n</function>\n</tool_call>'),'复苏怪配鞭子抽，纯纯给对面打工呢');
  assert.equal(sanitizeReplyText('……行，复读机环节\n</text>\n</function>\n</tool_call>'),'……行，复读机环节');

  // 同行闭标签与纯脚手架
  assert.equal(sanitizeReplyText('复苏怪配鞭子抽</text></function>'),'复苏怪配鞭子抽');
  assert.equal(sanitizeReplyText('正常一句</custom_param></function>'),'正常一句');
  assert.equal(sanitizeReplyText('</text>\n</function>\n</tool_call>'),'');

  // 外壳包着正常话时保留正文
  assert.equal(sanitizeReplyText('<text>正常的话</text>'),'正常的话');
  assert.equal(sanitizeReplyText('<parameter=text>正常的话</parameter>'),'正常的话');

  // 内嵌工具调用块与非正文参数块整块删除
  assert.equal(sanitizeReplyText('好的呀\n<tool_call>\n<function=yuyu_group_skip>\n</function>\n</tool_call>'),'好的呀');
  assert.equal(sanitizeReplyText('好的呀\n<tool_call>{"name":"yuyu_group_skip","arguments":{}}</tool_call>'),'好的呀');
  assert.equal(sanitizeReplyText('好的呀\n<function=yuyu_group_skip>\n<parameter=reason>done'),'好的呀');
  assert.equal(sanitizeReplyText('<antml:function_calls><antml:invoke name="skip"><antml:parameter name="x">1</antml:parameter></antml:invoke></antml:function_calls>'),'');
  assert.equal(sanitizeReplyText('<parameter=reason>done</parameter>'),'');

  // 未知独占行闭标签、截断协议闭标签与控制符
  assert.equal(sanitizeReplyText('正常一句\n</nextOpening>'),'正常一句');
  assert.equal(sanitizeReplyText('好的\n</anth'),'好的');
  assert.equal(sanitizeReplyText('好的</func'),'好的');
  assert.equal(sanitizeReplyText('好的<|im_end|>'),'好的');
  assert.equal(sanitizeReplyText('好的<｜DSML｜function_calls><｜DSML｜invoke name="skip"></｜DSML｜invoke></｜DSML｜function_calls>'),'好的');

  // 自闭合与误伤防护
  assert.equal(sanitizeReplyText('<function/>正常回复'),'正常回复');
  assert.equal(sanitizeReplyText('a < b 且 c > d'),'a < b 且 c > d');
  assert.equal(sanitizeReplyText('给你比个 <3 或者 </3 还有 >_<'),'给你比个 <3 或者 </3 还有 >_<');
  assert.equal(sanitizeReplyText('HTML 里闭合要写 </div>'),'HTML 里闭合要写 </div>');
  assert.equal(sanitizeReplyText('```html\n<div>\n  hi\n</div>\n```'),'```html\n<div>\n  hi\n</div>\n```');

  // sanitizeMemoryText 兼容与防投毒
  assert.equal(sanitizeMemoryText('羽羽：复苏怪配鞭子抽\n</text>\n</function>'),'羽羽：复苏怪配鞭子抽');
  assert.equal(sanitizeMemoryText('羽羽：</function>\n羽羽：</content>\n</nextOpening>\n群友：在吗'),'群友：在吗');
  assert.equal(sanitizeMemoryText('好的\n<tool_call>{"name":"skip"}</tool_call>\n羽羽：<function=yuyu_group_skip>\n<parameter=reason>skip\n群友：好'),'好的\n群友：好');
  assert.equal(sanitizeMemoryText('群友：@羽羽 </reboot>'),'群友：@羽羽 </reboot>');
});



test('成对 system 块和无冒号代理报错均不进入消息或记忆',()=>{
  for(const clean of [sanitizeReplyText,sanitizeMemoryText]){
    assert.equal(clean('<system role="internal">内部计划\n甲</system>正常回复'),'正常回复');
    for(const line of ['[ACP] stream error','❌ [ACP] stream error','[ACP] stream error：故障'])assert.equal(clean(line),'');
  }
});
