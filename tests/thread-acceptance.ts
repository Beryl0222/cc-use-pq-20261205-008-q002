import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeThreadSamples,beforeLate,afterLate,eveningFrom,eveningTo } from './thread-sample.js';

/**
 * pq-20261205-008-002 端到端验收：
 * 同渠道两条相邻通知（tnorth / tshore）+ 只提「另一侧」的补充（tshort）
 * + 关系清楚但较晚入库的引用更正（tlater，发布更早、接收更晚）。
 * 按接收前后重放，核对来源、范围改变与仍可使用的独立通知。
 */
const node=fileURLToPath(new URL('../src/cli.js',import.meta.url));
const work=mkdtempSync(join(tmpdir(),'thread-acceptance-'));
function invoke(name:string,...args:string[]) {
  const result=spawnSync(process.execPath,[node,name,...args],{encoding:'utf8',timeout:18000,maxBuffer:8_000_000});
  assert.equal(result.status,0,result.stderr);
  return JSON.parse(result.stdout);
}
try {
  writeThreadSamples(work);
  const input=['--data',join(work,'thread-input.json')];
  const south=['--draft',join(work,'south.json')];
  const shore=['--draft',join(work,'shore.json')];
  const archive=['--archive',join(work,'reports'),'--name','thread-broad'];

  // 1) 接收前（短句已到、晚到原文未入库）：两个同渠道先行词并存 → 待核。
  const before=invoke('threads',...input,'--known',beforeLate);
  assert.equal(before.counts.ambiguous,1);
  const pending=before.bindings[0];
  assert.equal(pending.source,'tshort');
  assert.equal(pending.marker,'other-side');
  assert.deepEqual(pending.alternatives,['fir/south/1/car','missing:tlater','shore/south/2/truck']);
  assert.deepEqual(pending.candidates.map((row:{doc:string})=>row.doc).sort(),['tnorth','tshore']);

  // 2) 晚到原文入库后：显式声明链唯一确定来源，“另一侧”翻方向并继承车型/车道。
  const after=invoke('threads',...input,'--known',afterLate);
  assert.equal(after.counts.bound,1);
  const bound=after.bindings[0];
  assert.equal(bound.status,'bound');
  assert.equal(bound.relation,'declared');
  assert.equal(bound.target,'tlater');
  assert.deepEqual(bound.scope,{road:'fir',direction:'south',lanes:[1],vehicles:['car']});

  // 3) 按接收顺序重放：来源顺序、三处范围变化、独立通知仍可用。
  const replay=invoke('feed-replay',...input,'--from',eveningFrom,'--to',eveningTo);
  assert.deepEqual(replay.order.map((row:{id:string})=>row.id),
    ['tnorth','tshore','tshort','tlater']);
  const southChange=replay.changes.find((row:{cell:string})=>row.cell==='fir/south/1/car');
  assert.ok(southChange);
  assert.equal(southChange.before,'unknown');
  assert.equal(southChange.after,'closed');
  assert.deepEqual(southChange.afterEvidence,['tshort:0:thread:fir/south/1/car']);
  const northChange=replay.changes.find((row:{cell:string;before:string})=>
    row.cell==='fir/north/1/car'&&row.before==='closed');
  assert.equal(northChange.after,'open');
  const independentChange=replay.changes.find((row:{cell:string})=>row.cell==='shore/north/2/truck');
  assert.equal(independentChange.after,'closed');
  const tshoreAtLate=replay.checkpoints.at(-1).usable.find((row:{id:string})=>row.id==='tshore');
  assert.equal(tshoreAtLate.status,'usable');
  assert.equal(tshoreAtLate.replacedBy.length,0);
  assert.ok(replay.summary.alwaysUsable.includes('tshore'));
  const tnorthAtLate=replay.checkpoints.at(-1).usable.find((row:{id:string})=>row.id==='tnorth');
  assert.deepEqual(tnorthAtLate.replacedBy,['tlater']);

  // 4) range 两个已知时点：南行另一侧由未知变封闭；独立的浅湾管制始终封闭。
  const southBefore=invoke('range',...input,'--road','fir','--direction','south','--lane','1',
    '--vehicle','car','--from',eveningFrom,'--to',eveningTo,'--known',beforeLate);
  assert.deepEqual(southBefore.outcomes[0].slices.map((s:{status:string})=>s.status),['unknown']);
  const southAfter=invoke('range',...input,'--road','fir','--direction','south','--lane','1',
    '--vehicle','car','--from',eveningFrom,'--to',eveningTo,'--known',afterLate);
  assert.deepEqual(southAfter.outcomes[0].slices.map((s:{status:string})=>s.status),['closed']);
  const shoreRange=invoke('range',...input,'--road','shore','--direction','north','--lane','2',
    '--vehicle','truck','--from',eveningFrom,'--to',eveningTo,'--known',afterLate);
  assert.equal(shoreRange.outcomes[0].slices[0].status,'closed');

  // 5) 待发简讯：当时版本待核；晚到原文后的新一版可发布；错误配给另一管制仍被拦。
  assert.equal(invoke('verify',...input,...south,'--known',beforeLate).release,'needs-review');
  const verified=invoke('verify',...input,...south,'--known',afterLate);
  assert.equal(verified.release,'allowed');
  assert.equal(invoke('verify',...input,...shore,'--known',afterLate).release,'needs-review');

  // 6) 人工标注把短消息核到继承后的南行范围。
  const labels=invoke('check-labels',...input,'--labels',join(work,'thread-labels.json'));
  assert.equal(labels.counts.matched,1);

  // 7) 旧报告按当时已知时刻归档且可重放；同一语料下 P1 结论不被晚到资料改写。
  const receipt=invoke('save',...input,...south,'--known',beforeLate,...archive);
  assert.equal(receipt.release,'needs-review');
  const back=invoke('read',...archive,'--full');
  assert.equal(receipt.entry.hash,back.entry.hash);
  assert.equal(back.report.knownAt,beforeLate);
  assert.equal(back.report.release,'needs-review');
  assert.equal(invoke('replay',...archive,...input).identical,true);
  const p2=invoke('save',...input,...south,'--known',afterLate,'--archive',join(work,'reports'),'--name','thread-v2');
  assert.equal(p2.release,'allowed');
  assert.equal(invoke('replay','--archive',join(work,'reports'),'--name','thread-broad').release,'needs-review');

  console.log(JSON.stringify({
    接收顺序:replay.order.map((row:{id:string})=>row.id),
    入库前承接:'ambiguous（两个先行词，保留待核）',
    入库后来源:bound.target+' -> '+bound.scope.road+'/'+bound.scope.direction+
      '/'+bound.scope.lanes.join('+')+'/'+bound.scope.vehicles.join('+'),
    范围变化:replay.changes.map((c:{at:string;cell:string;before:string;after:string})=>
      c.at.slice(11,16)+' '+c.cell+' '+c.before+'->'+c.after),
    仍可使用的独立通知:replay.summary.alwaysUsable.filter((id:string)=>id==='tshore'),
    旧报告重放:true,
    新一版发布:'allowed',
  },null,2));
} finally {
  rmSync(work,{recursive:true,force:true});
}
