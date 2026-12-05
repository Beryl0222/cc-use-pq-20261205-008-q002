import assert from 'node:assert/strict';
import { test } from 'node:test';
import { index,review,compareDrafts,distinctFindingSummary } from '../src/decision/editorial.js';
import { conflictGroups,statusChanges,uncertainty } from '../src/analysis/conflicts.js';
import { safeCopy } from '../src/decision/safecopy.js';
import { OriginIndex } from '../src/evidence/origin.js';
import { packet,renderPacket } from '../src/evidence/packet.js';
import { worklist,evidenceRoutes } from '../src/analysis/worklist.js';
import { benchmark,labels,documentAt } from '../src/analysis/bench.js';
import { intervalBenchmark,intervalLabels,prioritizeErrors } from '../src/analysis/interval-bench.js';
import { extractionQuality,termCoverage } from '../src/analysis/quality.js';
import { catalogReport } from '../src/contract/inspect.js';
import { dataset,doc,draft,supported,unsupported,openArea,range,scope,morning,later,noon,start,end,close } from './sample.js';

test('同渠道修订只影响重叠的方向、车道、车型和时间',()=>{
 const {ledger}=index(dataset());
 const all=ledger.slices(openArea,range,later);
 assert.deepEqual(all.map(row=>[row.from,row.to,row.status]),[[noon,start,'closed'],[start,end,'open']]);
 assert.ok(all[1].superseded.some(row=>row.startsWith('close:')));
 assert.ok(all[1].provisional.some(row=>row.startsWith('relay:')));
 const otherVehicle=ledger.slices({...openArea,vehicle:'truck'},range,later);
 assert.deepEqual(otherVehicle.map(row=>row.status),['closed']);
 const otherLane=ledger.slices({...openArea,lane:2},range,later);
 assert.equal(otherLane.some(row=>row.status==='open'),false);
 const opposite=ledger.slices({...openArea,direction:'south'},range,later);
 assert.ok(opposite.every(row=>row.status==='unknown'));
 const noLookahead=ledger.slices(openArea,range,morning);
 assert.equal(noLookahead.length,1);
 assert.equal(noLookahead[0].status,'closed');
 const beyond=ledger.slices(openArea,{from:end,to:close},later);
 assert.equal(beyond.length,1);
 assert.equal(beyond[0].status,'unknown');
});

test('同源转载不能构成第二个观察，独立来源可以确认',()=>{
 const text='冷杉隧道北行第1车道小客车20:00至22:00允许通行。';
 const first=doc('first',text,{channel:'observer-a',kind:'observer'});
 const duplicate=doc('same',text,{channel:'observer-a',kind:'observer'});
 const relay=doc('relay-copy',text,{channel:'news',kind:'relay',refersTo:['first']});
 const independent=doc('other',text,{channel:'observer-b',kind:'observer',published:later});
 const {ledger}=index(dataset([first,duplicate,relay,independent]));
 let slice=ledger.slices(openArea,range,morning)[0];
 assert.equal(slice.status,'unknown');
 assert.equal(slice.reason,'single-witness');
 assert.equal(slice.supporting.length,2);
 assert.equal(slice.provisional.length,1);
 slice=ledger.slices(openArea,range,later)[0];
 assert.equal(slice.status,'open');
 assert.equal(slice.reason,'independent-witnesses');
 assert.deepEqual(ledger.origins.resolve('relay-copy').independent,['observer:observer-a']);
 assert.deepEqual(ledger.origins.ancestry('relay-copy').layers.map(group=>group.items[0].document),['relay-copy','first']);
});

test('跨渠道更正不能掩盖冲突，更正引用环需要保留可查原因',()=>{
 const first=doc('prior','冷杉隧道北行第1车道小客车20:00至22:00禁止通行。');
 const correction=doc('outside','冷杉隧道北行第1车道小客车20:00至22:00允许通行。',
     {channel:'county',published:later,supersedes:['prior']});
 const cyclic=doc('cycle-a','转述',{kind:'relay',refersTo:['cycle-b']});
 const partner=doc('cycle-b','转述',{kind:'relay',refersTo:['cycle-a']});
 const {ledger}=index(dataset([first,correction,cyclic,partner]));
 const conflict=ledger.slices(openArea,range,later)[0];
 assert.equal(conflict.status,'conflict');
 assert.equal(conflict.supporting.length,1);
 assert.equal(conflict.opposing.length,1);
 assert.equal(ledger.origins.resolve('outside').problems[0].kind,'unrelated-correction');
 assert.equal(ledger.origins.resolve('cycle-a').interpretation,'unverified');
 assert.equal(ledger.origins.resolve('cycle-a').problems[0].kind,'cycle');
 const conflicts=conflictGroups(ledger,scope,range,later);
 assert.equal(conflicts.conflicts.length,1);
 assert.deepEqual(conflicts.conflicts[0].cells,[openArea]);
 assert.equal(conflicts.conflicts[0].closed[0].source,'prior');
 assert.equal(conflicts.conflicts[0].open[0].source,'outside');
});

test('通告晚到应明确区分已知时点，全量时间状态有实际可读变化',()=>{
 const input=dataset();
 const {ledger}=index(input);
 const diff=statusChanges(ledger,scope,range,morning,later);
 assert.equal(diff.stable,3);
 assert.equal(diff.changed.length,1);
 assert.deepEqual(diff.changed[0].cell,openArea);
 assert.deepEqual(diff.changed[0].changes.map(row=>[row.before,row.after,row.from]),[['closed','open',start]]);
 const at=documentAt(input,morning);
 assert.equal(at.sources,1);
 assert.equal(at.notYetReceived,3);
 assert.equal(at.byState.asserted,1);
 assert.throws(()=>statusChanges(ledger,scope,range,later,morning),/不得反转/);
 const all=uncertainty(ledger,input.lexicon,{from:noon,to:close},later,'fir');
 assert.equal(all.directions.length,2);
 assert.equal(all.directions.find(row=>row.direction==='south')!.unresolvedCells,4);
 assert.ok(all.directions.every(row=>row.milliseconds.unknown>0));
});

test('把一条车道一类车写成全线恢复会被明确拦下',()=>{
 const {ledger}=index(dataset());
 const okay=review(ledger,draft(supported),later);
 assert.equal(okay.release,'allowed');
 assert.equal(okay.checks[0].confirmed,1);
 const wrong=review(ledger,draft(unsupported,'broad'),later);
 assert.equal(wrong.release,'needs-review');
 assert.equal(wrong.findings.length,3);
 assert.ok(wrong.findings.every(row=>row.kind==='contradicted'));
 const confirmed=wrong.checks[0];
 assert.equal(confirmed.confirmed,1);
 assert.equal(confirmed.failed,3);
 const summary=distinctFindingSummary(wrong);
 assert.equal(summary.findings.length,1);
 assert.equal(summary.findings[0].cells.length,3);
 const compare=compareDrafts(ledger,draft(unsupported,'broad'),draft(supported),later);
 assert.equal(compare.before.release,'needs-review');
 assert.equal(compare.after.release,'allowed');
 assert.deepEqual(compare.rows,[]);
});

test('超出权威通告结束时间的稿件保留具体未证明区间',()=>{
 const {ledger}=index(dataset());
 const tooLong=draft(supported.replace('２２：００','２３：００'));
 const result=review(ledger,tooLong,later);
 assert.equal(result.checks[0].confirmed,0);
 assert.equal(result.findings.length,1);
 const f=result.findings[0];
 assert.equal(f.kind,'unverified');
 assert.equal(f.interval?.from,end);
 assert.equal(f.interval?.to,'2026-12-05T15:00:00.000Z');
 const other=draft('冷杉隧道南行第1车道计划开放。');
 assert.equal(review(ledger,other,later).findings[0].kind,'planned');
 assert.equal(review(ledger,draft('空白话语'),later).release,'needs-review');
 const unscoped=review(ledger,draft('冷杉隧道单道通行。'),later);
 assert.equal(unscoped.findings[0].kind,'needs-scope');
});

test('同一范围的多份公开稿合并待核时，来源证据不重复占待办',()=>{
 const {ledger}=index(dataset());
 const first=review(ledger,draft(unsupported,'broad'),later);
 const second=review(ledger,draft(unsupported,'another'),later);
 const queue=worklist([first,second]);
 assert.equal(queue.items.length,3);
 assert.equal(queue.states.contradicted,3);
 assert.deepEqual(queue.items[0].drafts,['another','broad']);
 assert.equal(queue.items[0].status,'contradicted');
 const routes=evidenceRoutes(ledger,queue.items);
 assert.ok(routes.some(row=>row.root==='close' && row.states.includes('closed')));
 const views=packet(ledger,first,draft(unsupported,'broad'));
 assert.equal(views.sections.length,1);
 assert.ok(views.sections[0].linked.length>0);
 assert.match(renderPacket(views),/冷杉隧道北行全车道/);
 assert.match(renderPacket(views),/contradicted/);
 assert.throws(()=>packet(ledger,first,draft(unsupported,'broad'),7),/不在报告/);
});

test('控制安全文案回读，同一候选只写有实证的范围并单列未解决部分',()=>{
 const {ledger}=index(dataset());
 const observed=safeCopy(ledger,scope,{from:noon,to:close},later,480);
 assert.ok(observed.ready>=3);
 assert.equal(observed.unresolved.length,4);
 assert.ok(observed.unresolved.every(row=>row.from===end && row.status==='unknown'));
 assert.equal(review(ledger,observed.document!,later).release,'allowed');
 const noEvidence=safeCopy(ledger,{...scope,direction:'south'},{from:noon,to:close},later,480);
 assert.equal(noEvidence.document,null);
 assert.ok(noEvidence.unresolved.length>=4);
});

test('文本标注和范围时长分别衡量，并保留真实错漏类型',()=>{
 const input=dataset();
 const labelInputs=[{id:'confirmed',doc:'open',...openArea,state:'open',modality:'asserted',
  quote:'小客车20:30至22:00允许通行'}];
 const sampled=benchmark(input,labels(labelInputs,input));
 assert.equal(sampled.counts.matched,1);
 assert.deepEqual(sampled.unchecked,[]);
 const mistaken=benchmark(input,labels(labelInputs.map(row=>({...row,state:'closed'})),input));
 assert.equal(mistaken.counts['wrong-state'],1);
 const lexicalMiss=benchmark(input,labels(labelInputs.map(row=>({...row,lane:2})),input));
 assert.equal(lexicalMiss.counts.missing,1);
 const timeSamples=intervalLabels([{id:'wide',...openArea,from:noon,to:end,knownAt:later,expected:'open'}],input.lexicon);
 const numeric=intervalBenchmark(index(input).ledger,timeSamples);
 assert.equal(numeric.coverage,.75);
 assert.equal(numeric.totals.open.closed,30*60000);
 assert.equal(numeric.totals.open.open,90*60000);
 assert.equal(numeric.exact,0);
 const misses=prioritizeErrors(numeric,10);
 assert.equal(misses.ranked[0].actual,'closed');
 assert.equal(misses.ranked[0].to,start);
});

test('材料诊断区分未确认文本、未知引用与实际替代',()=>{
 const records=dataset([...dataset().documents,doc('unverified','冷杉隧道南行第2车道允许通行。',
   {kind:'relay',channel:'newspaper',refersTo:['absent']})]);
 const summary=extractionQuality(records);
 const catalog=catalogReport(records);
 const coverage=termCoverage(records);
 assert.equal(summary.records.find(row=>row.id==='plan')!.plans,1);
 assert.equal(summary.sourceProblems.filter(row=>row.doc==='unverified').length,2);
 assert.ok(summary.records.every(row=>!row.citationsBad.length));
 assert.equal(catalog.orphanLinks[0].type,'citation');
 assert.deepEqual(catalog.orphanLinks[0],{source:'unverified',target:'absent',type:'citation'});
 assert.equal(coverage.groups.find(row=>row.road==='fir'&&row.direction==='north')!.scopedLanes,1);
 assert.equal(new OriginIndex(records.documents).resolve('unverified').roots.length,0);
});
