import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeSamples,noon,end,later } from './sample.js';

const node=fileURLToPath(new URL('../src/cli.js',import.meta.url));
const work=mkdtempSync(join(tmpdir(),'road-notice-check-'));
function invoke(name:string,...args:string[]) {
 const result=spawnSync(process.execPath,[node,name,...args],{encoding:'utf8',timeout:18000,maxBuffer:4_000_000});
 assert.equal(result.status,0,result.stderr);
 return JSON.parse(result.stdout);
}
try {
 const samples=writeSamples(work);
 const input=['--data',join(work,'input.json')],known=['--known',later];
 const good=['--draft',join(work,'good.json')],bad=['--draft',join(work,'bad.json')];
 const archive=['--archive',join(work,'reports'),'--name','broad'];
 const status=invoke('verify',...input,...known,...bad,'--full');
 assert.equal(status.release,'needs-review');
 assert.equal(status.findings.length,3);
 assert.equal(status.findings[0].kind,'contradicted');
 assert.equal(invoke('verify',...input,...known,...good).release,'allowed');
 const sources=invoke('sources',...input,'--doc','relay');
 assert.deepEqual(sources.effective.roots,['open']);
 const trace=invoke('explain',...input,'--claim',status.findings[0].evidence.find((id:string)=>id.startsWith('close:')));
 assert.equal(trace.claim.trigger.text,'禁止通行');
 const overview=invoke('range',...input,...known,'--road','fir','--direction','north',
  '--lane','1','--vehicle','car','--from',noon,'--to',end);
 assert.deepEqual(overview.outcomes[0].slices.map((s:{status:string})=>s.status),['closed','open']);
 const search=invoke('search',...input,...known,'--road','fir','--term','小客车允许通行');
 assert.equal(search.results[0].document,'open');
 const audit=invoke('check-labels',...input,'--labels',join(work,'labels.json'));
 assert.equal(audit.counts.matched,1);
 const spans=invoke('check-periods',...input,'--labels',join(work,'intervalLabels.json'));
 assert.equal(spans.exact,1);
 const receipt=invoke('save',...input,...known,...bad,...archive);
 const back=invoke('read',...archive,'--full');
 assert.equal(receipt.entry.hash,back.entry.hash);
 assert.equal(invoke('replay',...archive,...input).identical,true);
 const draftList=invoke('worklist',...input,...known,'--drafts',join(work,'drafts.json'));
 assert.equal(draftList.items.length,3);
 assert.ok(draftList.origins.some((row:{root:string})=>row.root==='close'));
 const packet=invoke('packet',...input,...known,...bad);
 assert.equal(packet.sections.length,1);
 assert.ok(packet.sections[0].linked.length>0);
 const copy=invoke('safe-copy',...input,...known,'--road','fir','--direction','north','--from',noon,'--to',end);
 assert.ok(copy.ready>=4);
 const amended={...samples.input,documents:samples.input.documents.slice(0,-1)};
 const other=join(work,'changed.json');
 writeFileSync(other,JSON.stringify(amended));
 const different=spawnSync(process.execPath,[node,'replay',...archive,'--data',other],{encoding:'utf8'});
 assert.equal(different.status,1);
 assert.match(different.stderr,/来源不一致/);
 console.log(JSON.stringify({可发布:1,待核对:1,扩范围问题:status.findings.length,
  转载来源:sources.effective.roots,报告重放:true,不同语料拒绝:true},null,2));
} finally {
 rmSync(work,{recursive:true,force:true});
}
