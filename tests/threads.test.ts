import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { index,review } from '../src/decision/editorial.js';
import { replayFeed } from '../src/analysis/replay.js';
import { Archive } from '../src/evidence/archive.js';
import { receivedAt } from '../src/contract/corpus.js';
import { extract } from '../src/meaning/extract.js';
import { dictionary } from './sample.js';
import {
  threadDataset,threadDoc,threadDocuments,southDraft,shoreDraft,
  beforeLate,afterLate,eveningFrom,eveningTo,r0900,r0902,rShort,rLate,
  pShort,p0800,p0802,
} from './thread-sample.js';

const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
function invoke(...args:string[]) {
  const result=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:18000,maxBuffer:4_000_000});
  assert.equal(result.status,0,result.stderr);
  return JSON.parse(result.stdout);
}

const southCell={road:'fir',direction:'south',lane:1,vehicle:'car'};
const shoreSouthCell={road:'shore',direction:'south',lane:2,vehicle:'truck'};

test('显式声明的晚入库原文消除「另一侧」歧义：翻转方向并继承车道车型',()=>{
  const input=threadDataset();
  const analysis=index(input);
  const binding=analysis.threads.find(row=>row.source==='tshort')!;
  assert.ok(binding);
  assert.equal(binding.status,'bound');
  assert.equal(binding.relation,'declared');
  assert.equal(binding.target,'tlater');
  assert.equal(binding.targetClaim,'tlater:0:fir/north/1/car');
  assert.deepEqual(binding.scope,{road:'fir',direction:'south',lanes:[1],vehicles:['car']});
  assert.equal(binding.state,'closed');
  const claim=analysis.claims.find(row=>row.id==='tshort:0:thread:fir/south/1/car')!;
  assert.ok(claim);
  assert.equal(claim.state,'closed');
  assert.deepEqual(claim.thread,{antecedent:'tlater',antecedentClaim:'tlater:0:fir/north/1/car',
    transform:'opposite',dependsOn:['tlater']});

  const after=analysis.ledger.slices(southCell,{from:eveningFrom,to:eveningTo},afterLate);
  assert.deepEqual(after.map(row=>row.status),['closed']);
  assert.deepEqual(after[0].supporting,['tshort:0:thread:fir/south/1/car']);
  // 晚到原文入库前，承接声明因依赖未到达而不可见。
  const before=analysis.ledger.slices(southCell,{from:eveningFrom,to:eveningTo},beforeLate);
  assert.deepEqual(before.map(row=>row.status),['unknown']);

  assert.equal(review(analysis.ledger,southDraft(),afterLate).release,'allowed');
  const pending=review(analysis.ledger,southDraft(),beforeLate);
  assert.equal(pending.release,'needs-review');
  assert.ok(pending.findings.some(row=>row.kind==='unverified'));
  // 错误配给 tshore 会得到浅湾南行货车范围，那里始终没有证据。
  assert.equal(review(analysis.ledger,shoreDraft(),afterLate).release,'needs-review');
});

test('晚到原文入库前两个同渠道先行词并存时保留待核，不按路名时间最近混管',()=>{
  const visible=threadDocuments().filter(doc=>receivedAt(doc)<=beforeLate);
  const view=threadDataset(visible);
  const analysis=index(view);
  const binding=analysis.threads.find(row=>row.source==='tshort')!;
  assert.equal(binding.status,'ambiguous');
  assert.equal(binding.relation,null);
  assert.deepEqual(binding.alternatives,['fir/south/1/car','missing:tlater','shore/south/2/truck']);
  assert.deepEqual(binding.missingDeclared,['tlater']);
  const issue=analysis.extracted.find(row=>row.source==='tshort')!.issues[0];
  assert.equal(issue.reason,'continuation-ambiguous');
  assert.equal(analysis.claims.some(row=>row.source==='tshort'),false);
  assert.deepEqual(analysis.ledger.slices(southCell,{from:eveningFrom,to:eveningTo},beforeLate)
    .map(row=>row.status),['unknown']);
  assert.deepEqual(analysis.ledger.slices(shoreSouthCell,{from:eveningFrom,to:eveningTo},beforeLate)
    .map(row=>row.status),['unknown']);

  // 没有显式声明时，两条相邻通知同样构成两个有效先行词。
  const noLink=threadDoc('tsolo','上述路段另一侧暂未恢复。',{published:pShort,received:rShort});
  const ambiguousNoLink=index(threadDataset([
    threadDoc('tnorth','冷杉隧道北行第1车道小客车20:00至22:00禁止通行。',{published:p0800,received:r0900}),
    threadDoc('tshore','浅湾大道北行第2车道货车20:00至22:00禁止通行。',{published:p0802,received:r0902}),
    noLink,
  ]));
  const b2=ambiguousNoLink.threads.find(row=>row.source==='tsolo')!;
  assert.equal(b2.status,'ambiguous');
  assert.deepEqual(b2.alternatives,['fir/south/1/car','shore/south/2/truck']);

  // 只有一个结构相容先行词时，按同渠道相邻关系唯一承接。
  const unique=index(threadDataset([
    threadDoc('tnorth','冷杉隧道北行第1车道小客车20:00至22:00禁止通行。',{published:p0800,received:r0900}),
    noLink,
  ]));
  const b3=unique.threads.find(row=>row.source==='tsolo')!;
  assert.equal(b3.status,'bound');
  assert.equal(b3.relation,'channel-adjacent');
  assert.equal(b3.target,'tnorth');
  assert.deepEqual(b3.scope,{road:'fir',direction:'south',lanes:[1],vehicles:['car']});
});

test('按接收顺序重放：核对来源、范围改变与始终可用的独立通知',()=>{
  const replay=replayFeed(threadDataset(),{from:eveningFrom,to:eveningTo});
  assert.deepEqual(replay.order.map(row=>row.id),['tnorth','tshore','tshort','tlater']);
  assert.deepEqual(replay.order.map(row=>row.received),[r0900,r0902,rShort,rLate]);

  const southChange=replay.changes.find(row=>row.cell==='fir/south/1/car')!;
  assert.ok(southChange);
  assert.equal(southChange.at,rLate);
  assert.equal(southChange.before,'unknown');
  assert.equal(southChange.after,'closed');
  assert.deepEqual(southChange.afterEvidence,['tshort:0:thread:fir/south/1/car']);

  const correction=replay.changes.find(row=>row.cell==='fir/north/1/car'&&row.before==='closed')!;
  assert.equal(correction.after,'open');
  assert.equal(correction.from,'2026-12-05T12:30:00.000Z');
  assert.deepEqual(correction.afterEvidence,['tlater:0:fir/north/1/car']);

  const independent=replay.changes.find(row=>row.cell==='shore/north/2/truck')!;
  assert.equal(independent.at,r0902);
  assert.equal(independent.after,'closed');

  const atShort=replay.checkpoints.find(cp=>cp.at===rShort)!;
  assert.equal(atShort.bindings[0].status,'ambiguous');
  const atLate=replay.checkpoints.find(cp=>cp.at===rLate)!;
  assert.equal(atLate.bindings[0].status,'bound');

  const shoreUsable=replay.checkpoints
    .filter(cp=>cp.visibleIds.includes('tshore'))
    .map(cp=>cp.usable.find(row=>row.id==='tshore')!);
  assert.ok(shoreUsable.length>=2);
  assert.ok(shoreUsable.every(row=>row.status==='usable'&&row.replacedBy.length===0));
  const northFinal=atLate.usable.find(row=>row.id==='tnorth')!;
  assert.equal(northFinal.status,'superseded');
  assert.deepEqual(northFinal.replacedBy,['tlater']);
  assert.ok(replay.summary.alwaysUsable.includes('tshore'));
  assert.ok(!replay.summary.alwaysUsable.includes('tnorth'));

  // 独立通知 tshore 自身范围在所有入库后时点保持 closed。
  for(const cp of replay.checkpoints.filter(cp=>cp.visibleIds.includes('tshore'))) {
    const slices=cp.cells['shore/north/2/truck']!;
    assert.ok(slices.some(row=>row.status==='closed'&&row.supporting.includes('tshore:0:shore/north/2/truck')));
  }
});

test('归档报告按当时已知时刻复现，晚到语料不改变旧报告结论',t=>{
  const folder=mkdtempSync(join(tmpdir(),'thread-archive-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const archive=new Archive(folder);
  const input=threadDataset();
  const p1=archive.save('south-p1',input,southDraft(),beforeLate);
  assert.equal(p1.release,'needs-review');
  assert.equal(p1.findings,1);
  assert.equal(archive.replay('south-p1').identical,true);
  assert.equal(archive.replay('south-p1',input).release,'needs-review');
  const saved=archive.read('south-p1');
  assert.equal(saved.report.knownAt,beforeLate);
  assert.equal(saved.report.release,'needs-review');
  const p2=archive.save('south-p2',input,southDraft(),afterLate);
  assert.equal(p2.release,'allowed');
  assert.equal(p2.findings,0);
  assert.equal(archive.read('south-p2').report.release,'allowed');
});

test('同一文档内“另一侧”就近翻转方向并继承车型与车道限定',()=>{
  const intra=threadDoc('intra-side','冷杉隧道北行第1车道小客车20:00至22:00禁止通行。另一侧暂未恢复。',
    {published:p0800,received:r0900});
  const reading=extract(intra,dictionary);
  const flip=reading.claims.find(claim=>claim.clause===1);
  assert.ok(flip);
  assert.deepEqual(flip.scope,{road:'fir',direction:'south',lanes:[1],vehicles:['car']});
  assert.equal(flip.state,'closed');
  assert.deepEqual(reading.issues,[]);
});

test('转发短句来自不同消息串时，按 refersTo 显式链而非最近路名配对',()=>{
  const corpus=threadDataset([
    threadDoc('forig','冷杉隧道北行第1车道小客车20:00至22:00禁止通行。',{published:p0800,received:r0900}),
    threadDoc('fwd','上述路段另一侧暂未恢复。',
      {kind:'relay',channel:'news-feed',published:pShort,received:rShort,refersTo:['forig']}),
  ]);
  const analysis=index(corpus);
  const binding=analysis.threads.find(row=>row.source==='fwd')!;
  assert.equal(binding.status,'bound');
  assert.equal(binding.relation,'declared');
  assert.equal(binding.target,'forig');
  assert.deepEqual(binding.scope,southCellShape());
  const claim=analysis.claims.find(row=>row.id==='fwd:0:thread:fir/south/1/car')!;
  assert.equal(claim.thread?.antecedent,'forig');
  // 转载链的声明在台账中只作待证转述，不冒充权威证据。
  const slices=analysis.ledger.slices(southCell,{from:eveningFrom,to:eveningTo},afterLate);
  assert.equal(slices[0].status,'unknown');
  assert.ok(slices[0].provisional.includes('fwd:0:thread:fir/south/1/car'));
});

function southCellShape(){return {road:'fir',direction:'south',lanes:[1],vehicles:['car']};}

test('CLI threads 与 feed-replay 输出承接裁决和接收重放',t=>{
  const folder=mkdtempSync(join(tmpdir(),'thread-cli-'));
  const data=join(folder,'input.json');
  writeFileSync(data,JSON.stringify(threadDataset()));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));

  const before=invoke('threads','--data',data,'--known',beforeLate);
  assert.equal(before.counts.ambiguous,1);
  assert.equal(before.bindings[0].status,'ambiguous');
  const after=invoke('threads','--data',data,'--known',afterLate);
  assert.equal(after.counts.bound,1);
  assert.equal(after.bindings[0].target,'tlater');
  assert.equal(after.bindings[0].scope.direction,'south');

  const replay=invoke('feed-replay','--data',data,'--from',eveningFrom,'--to',eveningTo);
  assert.equal(replay.checkpoints.length,4);
  assert.ok(replay.changes.some((c:{cell:string;after:string})=>c.cell==='fir/south/1/car'&&c.after==='closed'));
  assert.ok(replay.summary.alwaysUsable.includes('tshore'));

  // 命令别名指向同一实现。
  const alias=invoke('feed','--data',data,'--from',eveningFrom,'--to',eveningTo);
  assert.equal(alias.checkpoints.length,4);
});
