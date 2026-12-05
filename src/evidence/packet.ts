import { order,requireInput,type Span } from '../text/spans.js';
import { cellId,type Ledger } from '../decision/timeline.js';
import type { FindingDetail,Publication } from '../decision/editorial.js';
import type { Document } from '../contract/corpus.js';
import type { Claim } from '../meaning/extract.js';

interface ClaimNote {
  id:string;
  source:string;
  state:Claim['state'];
  modality:Claim['modality'];
  scope:string;
  period:{from:string;to:string};
  raw:Span;
  trigger:Span;
  sourceLabel:string;
  rootIds:string[];
}

function compact(scope:Claim['scope']):string {
  return [scope.road,scope.direction,scope.lanes?.join('+')??'all',scope.vehicles?.join('+')??'all'].join('/');
}

function evidence(ledger:Ledger, id:string):ClaimNote|null {
  if(!ledger.byClaim.has(id)) return null;
  const proof=ledger.evidence(id);
  const {claim,source}=proof;
  const roots=proof.origins.effective.roots;
  return {id:claim.id,source:source.id,sourceLabel:source.channel,raw:claim.statement,trigger:claim.trigger,
    period:{from:claim.period.from,to:claim.period.to},state:claim.state,modality:claim.modality,
    scope:compact(claim.scope),rootIds:roots};
}

function summarize(rows:FindingDetail[]) {
  const matches=new Map<string,FindingDetail[]>();
  for(const row of rows) {
    const id=[row.source.start,row.source.end].join('/');
    const group=matches.get(id)??[];
    group.push(row);
    matches.set(id,group);
  }
  return [...matches.values()].sort((a,b)=>a[0].source.start-b[0].source.start);
}

function quotes(text:string, spans:Span[],radius:number) {
  const result:{start:number;end:number;text:string;highlights:Span[]}[]=[];
  for(const raw of spans) {
    const start=Math.max(0,raw.start-radius);
    const end=Math.min(text.length,raw.end+radius);
    const prior=result.at(-1);
    if(prior&&start<=prior.end) {
      prior.end=Math.max(end,prior.end);
      prior.text=text.slice(prior.start,prior.end);
      prior.highlights.push(raw);
    } else result.push({start,end,text:text.slice(start,end),highlights:[raw]});
  }
  return result;
}

export function packet(ledger:Ledger, report:Publication, draft:Document, selected?:number) {
  requireInput(report.draft===draft.id,'packet','发布稿和核对结果不匹配');
  const groups=summarize(report.findings);
  if(selected!==undefined) requireInput(selected>=0 && selected<groups.length,'section','核对项不在报告中');
  const picked=selected===undefined?groups:[groups[selected]];
  const sections=picked.map(rows=>{
    const line=rows[0].source;
    const ids=[...new Set(rows.flatMap(row=>row.evidence))].sort(order);
    const linked=ids.flatMap(id=>{
      const proof=evidence(ledger,id);
      return proof?[proof]:[];
    });
    const rawReasons=[...new Set(rows.map(row=>row.reason))].sort(order);
    const examples=rows.map(row=>({kind:row.kind,cell:row.scope?cellId(row.scope):null,
      from:row.interval?.from??null,to:row.interval?.to??null,alternatives:row.scope?[]:
      row.evidence.filter(id=>!ledger.byClaim.has(id)),associated:row.evidence.filter(id=>ledger.byClaim.has(id))}));
    return {line,rawReasons,examples,linked};
  });
  const spans=sections.map(section=>section.line);
  return {draft:report.draft,knownAt:report.knownAt,release:report.release,sections,
    snippets:quotes(draft.text,spans,16)};
}

function asCell(value:unknown) {
  return String(value??'').replaceAll('\n',' ').replaceAll('|','\\|');
}

export function renderPacket(packetValue:ReturnType<typeof packet>) {
  const lines=['# 通告核对结果','','文稿 '+packetValue.draft+' · 已知时点 '+packetValue.knownAt,
    packetValue.release==='allowed'?'可按现有证据发布。':'存在需要人工核查的内容。'];
  for(const block of packetValue.sections) {
    lines.push('','## '+(block.line.start+1)+' 至 '+block.line.end,'',block.line.text,'',
      ...block.rawReasons.map(reason=>'- '+reason));
    if(block.examples.length) {
      lines.push('','|范围|起点|终点|问题|','|---|---|---|---|');
      for(const part of block.examples) {
        lines.push('|'+[part.cell,part.from,part.to,part.kind].map(asCell).join('|')+'|');
      }
    }
    if(block.linked.length) {
      lines.push('');
      for(const item of block.linked) lines.push('- '+item.source+' '+item.raw.text+'（'+item.scope+'）');
    }
  }
  return lines.join('\n')+'\n';
}
