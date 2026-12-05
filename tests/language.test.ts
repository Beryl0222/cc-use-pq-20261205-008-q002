import assert from 'node:assert/strict';
import { test } from 'node:test';
import { corpus,document,instant,lexicon } from '../src/contract/corpus.js';
import { clauses,key,normalize,quoteRanges,span,validSpan } from '../src/text/spans.js';
import { extract } from '../src/meaning/extract.js';
import { scopeKey } from '../src/meaning/scope.js';
import { contains,intersect } from '../src/meaning/time.js';
import { compareWording,justify,validReferences } from '../src/analysis/wording.js';
import { aliasCatalog,nameEvidence } from '../src/analysis/aliases.js';
import { dataset,dictionary,doc,draft,supported,noon,start,end } from './sample.js';

test('全角数字和补充平面字符保留可核对的原始位置',()=>{
 const raw='𠮷牌　ＡＢ　２０１号。';
 const normalized=normalize(raw);
 assert.equal(normalized.text,'𠮷牌 ab 201号.');
 const start=normalized.text.indexOf('201');
 const location=span(normalized,start,start+3);
 assert.equal(location.text,'２０１');
 assert.equal(location.start,7);
 assert.equal(location.end,10);
 assert.ok(validSpan(raw,location));
 assert.equal(span(normalized,0,2).text,'𠮷');
 assert.equal(key('ＮＬ１'),'nl1');
 const grown=normalize('排班㎞抵达');
 assert.equal(grown.text,'排班km抵达');
 assert.equal(span(grown,2,4).text,'㎞');
 assert.throws(()=>span(normalized,-1,3),/越界/);
});

test('引号内标点保留在同一短句，段落断开未闭引号',()=>{
 const text='说：“只放行，不限行”；然后撤回。\n未闭“接下来。\n另段。';
 const normalized=normalize(text);
 const parts=clauses(normalized);
 assert.equal(parts.length,4);
 assert.match(parts[0].span.text,/只放行，不限行/);
 assert.equal(parts[1].paragraph,0);
 assert.equal(parts[2].paragraph,1);
 assert.equal(parts[3].paragraph,2);
 const quotes=quoteRanges(normalized);
 assert.equal(quotes.length,2);
 assert.equal(quotes[0].closed,true);
 assert.equal(quotes[1].closed,false);
 assert.ok(quotes.every(item=>validSpan(text,span(normalized,item.from,item.to))));
});

test('文档校验拒绝时间滚动、字典别名重复和无效区域',()=>{
 assert.throws(()=>instant('2026-02-31T12:00:00.000Z','date'),/不合法/);
 assert.equal(instant('2026-12-05T08:00:00Z','date'),'2026-12-05T08:00:00.000Z');
 assert.throws(()=>document({...doc('one','比对'),refersTo:['one']}),/自身/);
 assert.throws(()=>document({...doc('one','比对'),offset:845}),/整数/);
 assert.throws(()=>document({...doc('one','比对'),kind:'draft',supersedes:['original']}),/草稿不能/);
 assert.throws(()=>corpus({lexicon:dictionary,documents:[doc('wrong','测试',{area:'north'})]}),/区域不存在/);
 const conflicting={...dictionary,vehicles:[...dictionary.vehicles,{id:'another',aliases:['客车']}]};
 assert.throws(()=>lexicon(conflicting),/不得重复/);
});

test('最长匹配不把有前后字母的道路编号识别成真实路段',()=>{
 const input=dataset();
 const found=extract(doc('one','路段NL11北行第1车道允许通行。'),input.lexicon);
 assert.equal(found.claims.length,0);
 assert.equal(found.issues[0].reason,'scope-unset');
 const selected=extract(doc('found','路段ＮＬ１北行第1车道允许通行。'),input.lexicon);
 assert.equal(selected.claims.length,1);
 assert.equal(selected.claims[0].scope.road,'fir');
 assert.ok(selected.claims[0].scopeEvidence.some(row=>row.text==='ＮＬ１'));
});

test('歧义地名须有正确区域提示，不能用当前词表第一条代替',()=>{
 const words=dataset().lexicon;
 const bare=doc('bare','北岭北行第１车道允许通行。');
 const result=extract(bare,words);
 assert.deepEqual(result.issues[0].alternatives,['fir','shore']);
 const official=doc('with-area',bare.text,{area:'east'});
 const resolved=extract(official,words);
 assert.equal(resolved.claims[0].scope.road,'shore');
 const catalog=aliasCatalog(words);
 assert.equal(catalog.ambiguities[0].term,'北岭');
 assert.equal(catalog.ambiguities[0].qualification,'area-can-resolve');
 assert.deepEqual(nameEvidence(official,words,'北岭').hits[0].possible,['shore']);
});

test('显式车道分开，紧邻剩余范围继承；换段不借方向',()=>{
 const words=dataset().lexicon;
 const passage=doc('parts','冷杉隧道北行第1车道恢复通行，剩余车道仍封闭。\n该段后来恢复通行。');
 const read=extract(passage,words);
 assert.equal(read.claims.length,2);
 const [one,two]=read.claims;
 assert.deepEqual(one.scope.lanes,[1]);
 assert.deepEqual(two.scope.lanes,[2]);
 assert.equal(one.state,'open');
 assert.equal(two.state,'closed');
 assert.ok(two.scopeEvidence.some(item=>item.text==='北行'));
 assert.equal(read.issues[0].reason,'scope-unset');
 assert.equal(read.claims.every(claim=>validReferences(passage,claim)),true);
});

test('未指明车道的单道和复合歧义均交给人工',()=>{
 const words=dataset().lexicon;
 const read=extract(doc('special','冷杉隧道北行恢复单道通行。冷杉隧道北行第6车道允许通行。冷杉隧道北行除货车以外允许通行。'),words);
 assert.deepEqual(read.issues.map(row=>row.reason),['lane-unspecified','lane-invalid','vehicle-ambiguous']);
 assert.equal(read.claims.length,0);
 const options=extract(doc('directions','冷杉隧道北行南行第1车道允许通行。冷杉隧道双向全车道封闭。'),words);
 assert.equal(options.issues[0].reason,'direction-ambiguous');
 assert.equal(options.claims.length,2);
 assert.deepEqual(options.claims.map(value=>value.scope.direction),['north','south']);
});

test('否定、转述、计划与当前状态不会被同一触发词覆盖',()=>{
 const words=dataset().lexicon;
 const a=extract(doc('sample','冷杉隧道北行尚未恢复通行。冷杉隧道南行预计21:00恢复通行。冷杉隧道南行可能开放。'),words);
 assert.deepEqual(a.claims.map(item=>[item.state,item.modality]),[
  ['closed','asserted'],['open','planned'],['open','uncertain'],
 ]);
 assert.equal(a.claims[0].trigger.text,'尚未恢复通行');
 const q=extract(doc('q','消息称“冷杉隧道南行已恢复通行”。'),words);
 assert.equal(q.claims[0].modality,'quoted');
 const b=extract(doc('c','冷杉隧道北行并非已经开放。冷杉隧道北行禁止通行但放行。'),words);
 assert.deepEqual(b.issues.map(row=>row.reason),['negated-assertion','competing-predicates']);
});

test('时区、日界、左闭右开及无法解决的相对时间',()=>{
 const words=dataset().lexicon;
 const row=extract(doc('hours','冷杉隧道北行第1车道小客车20:30至22:00允许通行。冷杉隧道南行23:00至01:00允许通行。冷杉隧道南行次日开放。'),words);
 assert.deepEqual(row.issues.map(item=>item.reason),['ambiguous-time','unsupported-relative-time']);
 const period=row.claims[0].period;
 assert.equal(period.from,start);
 assert.equal(period.to,end);
 assert.ok(contains(period,start));
 assert.ok(!contains(period,end));
 assert.equal(intersect(period,{from:noon,to:start}),null);
 const explicit=extract(doc('midnight','冷杉隧道南行23:00至明日01:00禁止通行。'),words).claims[0].period;
 assert.equal(explicit.from,'2026-12-05T15:00:00.000Z');
 assert.equal(explicit.to,'2026-12-05T17:00:00.000Z');
 assert.equal(explicit.evidence[1].text,'明日01:00');
 const half=extract(doc('half','冷杉隧道南行明日8点半起禁止通行。'),words).claims[0];
 assert.equal(half.period.from,'2026-12-06T00:30:00.000Z');
});

test('草稿写法只换全角空白时仍可定位相同含义，范围扩大可审计',()=>{
 const words=dataset().lexicon;
 const old=draft(supported);
 const next=draft('冷杉隧道北行第1车道小客车20:30至22:00允许通行。','updated');
 const reading=justify(old,words);
 assert.equal(reading.valid,true);
 assert.equal(reading.sentences[0].claims[0].scope,'fir/north/1/car');
 const delta=compareWording(old,next,words);
 assert.equal(delta.same.length,1);
 assert.equal(delta.added.length,0);
 assert.equal(delta.removed.length,0);
 const broad=compareWording(old,{...next,text:next.text.replace('第1车道','全车道')},words);
 assert.equal(broad.same.length,0);
 assert.equal(broad.removed[0].meaning.scope,'fir/north/1/car');
 assert.equal(broad.added[0].meaning.scope,'fir/north/*/car');
 assert.equal(scopeKey(extract(old,words).claims[0].scope),'fir/north/1/car');
});
