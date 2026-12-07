import type { Corpus,Document } from '../contract/corpus.js';
import { extract,type Claim,type ExtractionIssue } from '../meaning/extract.js';
import { applyThreadAdditions,resolveThreads,type ThreadBinding } from '../meaning/threads.js';
import { expandScope,Ledger,type Cell,type Outcome,type Slice,cellId } from './timeline.js';
import { order,requireInput,type Span } from '../text/spans.js';

export type Finding='contradicted'|'ambiguous'|'unverified'|'planned'|'quoted'|'needs-scope';

export interface FindingDetail {
  kind:Finding;
  claim:string|null;
  interval:{from:string;to:string}|null;
  scope:Cell|null;
  source:Span;
  evidence:string[];
  reason:string;
}

export interface Publication {
  draft:string;
  knownAt:string;
  release:'allowed'|'needs-review';
  findings:FindingDetail[];
  checks:{claim:Claim;cells:number;confirmed:number;failed:number}[];
  extracted:number;
}

export function index(corpus:Corpus) {
  const extracted=corpus.documents.map(doc=>extract(doc,corpus.lexicon));
  const threads=resolveThreads(corpus,extracted);
  applyThreadAdditions(extracted,threads);
  const claims=extracted.flatMap(item=>item.claims);
  const issues=extracted.flatMap(item=>item.issues);
  return {extracted,claims,issues,ledger:new Ledger(corpus.lexicon,corpus.documents,claims),
    threads:threads.bindings as ThreadBinding[]};
}

function kindFor(expected:Claim['state'],actual:Outcome):Finding|null {
  if(actual===expected) return null;
  return actual==='conflict'?'ambiguous':actual==='unknown'?'unverified':'contradicted';
}

function sourceIssue(item:ExtractionIssue):FindingDetail {
  return {kind:'needs-scope',claim:null,interval:null,scope:null,source:item.text,reason:item.reason,evidence:item.alternatives};
}

function note(claim:Claim):FindingDetail {
  return {kind:claim.modality==='planned'?'planned':claim.modality==='quoted'?'quoted':'unverified',claim:claim.id,
    interval:{from:claim.period.from,to:claim.period.to},scope:null,source:claim.statement,evidence:[],
    reason:'句子不是能立即发布的通行事实'};
}

function explain(finding:Finding,slice:Slice) {
  if(finding==='contradicted') return slice.status==='open'?'证据显示该范围开放，而稿件写成封闭':'证据显示该范围关闭，而稿件写成开放';
  if(finding==='ambiguous') return '同一范围和时段有相反说法，需要人工核对';
  if(slice.reason==='single-witness') return '只有一份独立现场观察';
  if(slice.provisional.length) return '该范围只有转述、计划或待证内容';
  return '该范围和时段缺少可确认的证据';
}

export function review(ledger:Ledger,draft:Document,knownAt:string):Publication {
  const reading=extract(draft,ledger.dictionary);
  const findings=reading.issues.map(sourceIssue);
  const checks:Publication['checks']=[];
  for(const claim of reading.claims) {
    const cells=expandScope(claim.scope,ledger.dictionary);
    if(claim.modality!=='asserted') {
      findings.push(note(claim));
      checks.push({claim,cells:cells.length,confirmed:0,failed:cells.length});
      continue;
    }
    let confirmed=0,failed=0;
    for(const cell of cells) {
      const timeline=ledger.slices(cell,claim.period,knownAt);
      let all=true;
      for(const slice of timeline) {
        const kind=kindFor(claim.state,slice.status);
        if(kind===null) continue;
        all=false;
        findings.push({kind,claim:claim.id,interval:{from:slice.from,to:slice.to},scope:cell,
          source:claim.statement,evidence:[...new Set([...slice.supporting,...slice.opposing,...slice.provisional])].sort(order),
          reason:explain(kind,slice)});
      }
      if(all) confirmed++;
      else failed++;
    }
    checks.push({claim,cells:cells.length,confirmed,failed});
    requireInput(findings.length<=16000,'review','疑点过多，请按道路或日期拆分文稿后核查');
  }
  if(!reading.claims.length && !reading.issues.length) {
    findings.push({kind:'unverified',claim:null,interval:null,scope:null,
      source:{start:0,end:draft.text.length,text:draft.text},evidence:[],reason:'未提取到可核对的道路通行断言'});
  }
  return {draft:draft.id,knownAt,release:findings.length?'needs-review':'allowed',
    findings,checks,extracted:reading.claims.length};
}

export function distinctFindingSummary(report:Publication) {
  const grouped=new Map<string,{kind:Finding;reason:string;claims:Set<string>;evidence:Set<string>;cells:Set<string>;source:Span}>();
  for(const note of report.findings) {
    const key=[note.source.start,note.source.end,note.kind,note.reason].join('/');
    const group=grouped.get(key)??{kind:note.kind,reason:note.reason,claims:new Set(),evidence:new Set(),
      cells:new Set(),source:note.source};
    if(note.claim) group.claims.add(note.claim);
    if(note.scope) group.cells.add(cellId(note.scope));
    note.evidence.forEach(value=>group.evidence.add(value));
    grouped.set(key,group);
  }
  return {draft:report.draft,release:report.release,findings:[...grouped.values()].map(note=>({
    ...note,claims:[...note.claims].sort(order),evidence:[...note.evidence].sort(order),cells:[...note.cells].sort(order),
  })),confirmed:report.checks.reduce((acc,row)=>acc+row.confirmed,0)};
}

export function compareDrafts(ledger:Ledger,left:Document,right:Document,knownAt:string) {
  const before=review(ledger,left,knownAt);
  const after=review(ledger,right,knownAt);
  const byKind=(report:Publication)=>report.findings.reduce((acc,row)=>{
    acc[row.kind]=(acc[row.kind]??0)+1;
    return acc;
  },{} as Partial<Record<Finding,number>>);
  const rows=after.findings.map(note=>({kind:note.kind,source:note.source,
    persists:before.findings.some(old=>old.kind===note.kind && old.reason===note.reason
      && (old.scope&&note.scope?cellId(old.scope)===cellId(note.scope):old.scope===note.scope))}));
  return {knownAt,before:{draft:before.draft,release:before.release,findings:byKind(before)},
    after:{draft:after.draft,release:after.release,findings:byKind(after)},rows};
}
