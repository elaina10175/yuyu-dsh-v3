import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {LOADED_BUILD,createBuildReader,diskBuild,transportFingerprint} from '../src/host/build.js';

// 与 transport/python/tests/test_build.py 使用同一夹具与同一期望值，
// 任何一侧算法漂移都会让这两个测试之一失败。
const FIXTURE='290e11af131ff07893d702eef75526fac3353771507a4972b5ab7a8944964241';

function fixture(){
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-build-'));
  mkdirSync(path.join(root,'sub'));
  writeFileSync(path.join(root,'a.py'),'print(1)\n');
  writeFileSync(path.join(root,'sub','c.py'),'x=1\n');
  return root;
}

test('已加载构建与磁盘构建读的是同一份 package.json',()=>{
  assert.match(LOADED_BUILD.version,/^\d+\.\d+\.\d+/);
  assert.equal(LOADED_BUILD.version,diskBuild().version);
});

test('换掉磁盘上的 package.json 后，已加载版本不跟着变',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-pkg-'));
  const file=path.join(root,'package.json');
  try{
    writeFileSync(file,JSON.stringify({name:'@yvyv/dsh-plugin-yuyu',version:'0.3.0-dev.18'}));
    const reader=createBuildReader(file);
    assert.equal(reader.loaded.version,'0.3.0-dev.18');
    writeFileSync(file,JSON.stringify({name:'@yvyv/dsh-plugin-yuyu',version:'0.3.0-dev.19'}));
    // 已加载视角保持旧版本；磁盘视角读到新版本。这正是面板要显示的差异。
    assert.equal(reader.loaded.version,'0.3.0-dev.18');
    assert.equal(reader.disk().version,'0.3.0-dev.19');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('transport 指纹与 Python 侧算法给出同一值',()=>{
  const root=fixture();
  try{
    const result=transportFingerprint(root);
    assert.equal(result.files,2);
    assert.equal(result.value,FIXTURE);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('指纹随内容变化，且忽略 __pycache__ 与非 Python 文件',()=>{
  const root=fixture();
  try{
    const before=transportFingerprint(root).value;
    mkdirSync(path.join(root,'__pycache__'));
    writeFileSync(path.join(root,'__pycache__','cached.py'),'ignored=1\n');
    writeFileSync(path.join(root,'notes.txt'),'not python\n');
    assert.equal(transportFingerprint(root).value,before);
    writeFileSync(path.join(root,'a.py'),'print(2)\n');
    assert.notEqual(transportFingerprint(root).value,before);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('5.0.0 候选包与锁文件根版本一致',()=>{
  const read=file=>JSON.parse(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
  const lock=read('package-lock.json');
  assert.ok(!read('package.json').files.some(entry=>entry.startsWith('docs/core-migration')));
  assert.deepEqual([read('package.json').version,lock.version,lock.packages[''].version],Array(3).fill('5.0.0'));
});
