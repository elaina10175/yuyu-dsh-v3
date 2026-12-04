import { mkdirSync, copyFileSync, cpSync, symlinkSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { profile, sha } from './paths.mjs';

export function stageMeow(root){
  const resolver=createRequire(path.join(profile,'package.json'));
  const original=resolver.resolve('meow-memory'),source=path.dirname(path.dirname(original));
  const target=path.join(root,'meow-package');mkdirSync(target,{recursive:true});
  copyFileSync(path.join(source,'package.json'),path.join(target,'package.json'));cpSync(path.join(source,'lib'),path.join(target,'lib'),{recursive:true});
  symlinkSync(path.join(process.env.YUYU_DSH_APP,'node_modules'),path.join(target,'node_modules'),'junction');
  const entry=createRequire(path.join(target,'package.json')).resolve('meow-memory');
  if(sha(readFileSync(original))!==sha(readFileSync(entry)))throw new Error('meow 入口副本与已安装包不一致');
  return entry;
}
