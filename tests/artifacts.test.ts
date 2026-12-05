import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Archive,canonical,digest } from '../src/evidence/archive.js';
import { TextIndex } from '../src/retrieval/search.js';
import { grams,terms,matchedSpan,frequencies } from '../src/retrieval/terms.js';
import { supportingPassages } from '../src/retrieval/sources.js';
import { normalize,validSpan } from '../src/text/spans.js';
import { index } from '../src/decision/editorial.js';
import { dataset,doc,draft,supported,unsupported,later,morning } from './sample.js';

test('报告同名可重读，摘要可验证，替换语料不能冒充原报告',t=>{
 const folder=mkdtempSync(join(tmpdir(),'notice-json-'));
 t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const archive=new Archive(folder);
 const input=dataset();
 const saved=archive.save('release',input,draft(supported),later);
 const again=archive.save('release',input,draft(supported),later);
 assert.deepEqual(saved,again);
 assert.equal(saved.release,'allowed');
 const read=archive.read('release');
 assert.equal(read.report.findings.length,0);
 assert.equal(read.entry.corpusHash,digest(canonical(input)));
 assert.equal(archive.replay('release').identical,true);
 assert.equal(archive.replay('release',input).release,'allowed');
 const changed=dataset([...input.documents,doc('external','其他情况')]);
 assert.throws(()=>archive.replay('release',changed),/来源不一致/);
 assert.throws(()=>archive.save('release',input,draft(unsupported),later),/绑定不同内容/);
 assert.equal(archive.list().length,1);
});

test('报告损坏以失败结果呈现，别名文件不能作有效索引',t=>{
 const folder=mkdtempSync(join(tmpdir(),'notice-damaged-'));
 t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const archive=new Archive(folder);
 const good=archive.save('report',dataset(),draft(unsupported),later);
 const object=join(folder,'objects',good.entry.hash+'.json');
 writeFileSync(object,readFileSync(object,'utf8')+' ');
 assert.throws(()=>archive.read('report'),/摘要不一致/);
 assert.equal(archive.list().find(row=>row.name==='report')!.state,'damaged');
 symlinkSync(join(folder,'named','report.json'),join(folder,'named','link.json'));
 assert.throws(()=>archive.read('link'),/归档对象无效/);
 assert.throws(()=>archive.read('../outside'),/标识格式/);
});

test('关键词排序只使用当时已知短句，有道路限制时不借同名段',()=>{
 const input=dataset([...dataset().documents,
  doc('unrelated','浅湾大道北行第1车道小客车允许通行。',{area:'east'})]);
 const analysis=index(input);
 const search=new TextIndex(input.documents,analysis.claims);
 const before=search.search('小客车允许通行',{knownAt:morning,limit:8,road:'fir',direction:'north'});
 assert.equal(before.results.some(row=>row.document==='open'),false);
 assert.equal(before.results.some(row=>row.document==='unrelated'),false);
 const after=search.search('小客车允许通行',{knownAt:later,limit:8,road:'fir',direction:'north',onlyAssertions:true});
 assert.equal(after.results[0].document,'open');
 const raw=input.documents.find(doc=>doc.id==='open')!.text;
 assert.ok(after.results[0].matches.every(item=>validSpan(raw,item)));
 assert.ok(after.results[0].claims.every(id=>id.startsWith('open:')));
 assert.ok(search.vocabulary(later,10).vocabulary>search.vocabulary(morning,10).vocabulary);
});

test('文字检索的词组保留源 Unicode 原样，转述可查上游依据',()=>{
 const near=normalize('货车进入ＮＬ１');
 const items=terms(near);
 const order=grams('货车进入ＮＬ１');
 assert.ok(order.some(row=>row.term==='货车'&&row.pair));
 assert.ok(order.some(row=>row.term==='nl1'&&!row.pair));
 const indexed=frequencies(items);
 assert.equal(indexed.get('nl1')!.snippets[0].text,'ＮＬ１');
 const excerpt=matchedSpan([indexed.get('货车')!,indexed.get('nl1')!],2);
 assert.deepEqual(excerpt.map(row=>row.text),['货车','ＮＬ１']);
 const passages=supportingPassages(dataset(),later,'全车道恢复通行',6);
 const relay=passages.results.find(row=>row.document==='relay')!;
 assert.equal(relay.interpretation,'relay');
 assert.equal(relay.parents[0].id,'open');
 assert.ok(relay.referenceIssues.length===0);
});
