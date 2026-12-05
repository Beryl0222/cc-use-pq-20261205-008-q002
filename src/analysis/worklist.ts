import { order } from '../text/spans.js';
import type { Claim } from '../meaning/extract.js';
import type { FindingDetail,Publication } from '../decision/editorial.js';
import { cellId,type Cell,type Interval,type Ledger } from '../decision/timeline.js';

export interface OpenItem {
  cell:Cell;
  interval:Interval;
  reasons:string[];
  drafts:string[];
  claims:string[];
  evidence:string[];
  status:'conflict'|'contradicted'|'unknown';
}

function priority(kind:FindingDetail['kind']) {
  if(kind==='ambiguous') return 3;
  if(kind==='contradicted') return 2;
  return 1;
}

function status(kind:FindingDetail['kind']):OpenItem['status'] {
  return kind==='ambiguous'?'conflict':kind==='contradicted'?'contradicted':'unknown';
}

function mergeable(a:OpenItem,b:OpenItem) {
  return a.interval.to===b.interval.from && a.status===b.status &&
    a.drafts.join('|')===b.drafts.join('|') && a.claims.join('|')===b.claims.join('|')
    && a.evidence.join('|')===b.evidence.join('|') && a.reasons.join('|')===b.reasons.join('|');
}

function unique(values:string[]) {
  return [...new Set(values)].sort(order);
}

export function worklist(reports:Publication[]) {
  type Link={draft:string;detail:FindingDetail};
  const grouped=new Map<string,Link[]>();
  const linguistic:{draft:string;text:string;reason:string;start:number;end:number}[]=[];
  for(const report of reports) {
    for(const detail of report.findings) {
      if(!detail.scope||!detail.interval) {
        linguistic.push({draft:report.draft,text:detail.source.text,reason:detail.reason,
          start:detail.source.start,end:detail.source.end});
        continue;
      }
      const key=cellId(detail.scope);
      const items=grouped.get(key)??[];
      items.push({draft:report.draft,detail});
      grouped.set(key,items);
    }
  }
  const items:OpenItem[]=[];
  for(const [,links] of [...grouped].sort(([a],[b])=>order(a,b))) {
    const edges=unique(links.flatMap(row=>[row.detail.interval!.from,row.detail.interval!.to]));
    const cells:OpenItem[]=[];
    for(let i=0;i<edges.length-1;i++) {
      const from=edges[i],to=edges[i+1];
      const current=links.filter(row=>row.detail.interval!.from<=from&&from<row.detail.interval!.to)
        .sort((a,b)=>priority(b.detail.kind)-priority(a.detail.kind)||order(a.draft,b.draft));
      if(!current.length) continue;
      const next:OpenItem={cell:current[0].detail.scope!,interval:{from,to},status:status(current[0].detail.kind),
        reasons:unique(current.map(row=>row.detail.reason)),drafts:unique(current.map(row=>row.draft)),
        claims:unique(current.flatMap(row=>row.detail.claim?[row.detail.claim]:[])),
        evidence:unique(current.flatMap(row=>row.detail.evidence))};
      const last=cells.at(-1);
      if(last&&mergeable(last,next)) last.interval.to=to;
      else cells.push(next);
    }
    items.push(...cells);
  }
  const states={conflict:0,contradicted:0,unknown:0};
  items.forEach(row=>states[row.status]++);
  return {drafts:reports.map(row=>row.draft).sort(order),states,items,linguistic};
}

export function evidenceRoutes(ledger:Ledger,items:OpenItem[]) {
  const ids=unique(items.flatMap(entry=>entry.evidence)).filter(id=>ledger.byClaim.has(id));
  const lookup=ids.map(id=>ledger.evidence(id));
  const byOrigin=new Map<string,{claims:Set<string>;zones:Set<string>;states:Set<Claim['state']>}>();
  for(const detail of lookup) {
    const origin=detail.origins.effective;
    for(const root of origin.roots) {
      const picked=byOrigin.get(root)??{claims:new Set(),zones:new Set(),states:new Set()};
      picked.claims.add(detail.claim.id);
      picked.zones.add(detail.claim.scope.road+'/'+detail.claim.scope.direction);
      picked.states.add(detail.claim.state);
      byOrigin.set(root,picked);
    }
  }
  return [...byOrigin].sort(([a],[b])=>order(a,b)).map(([root,detail])=>({
    root,claims:[...detail.claims].sort(order),zones:[...detail.zones].sort(order),states:[...detail.states].sort(order),
  }));
}
