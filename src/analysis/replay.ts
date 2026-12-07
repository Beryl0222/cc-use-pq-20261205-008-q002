import { corpus,receivedAt,type Corpus,type Document } from '../contract/corpus.js';
import { index } from '../decision/editorial.js';
import { cellId,type Interval,type Outcome,type Slice } from '../decision/timeline.js';
import type { Scope } from '../meaning/scope.js';
import type { ThreadBinding } from '../meaning/threads.js';
import { order } from '../text/spans.js';

export interface ReplayOrderRow {
  id:string;channel:string;kind:Document['kind'];published:string;received:string;
}

export interface UsableSource {
  id:string;channel:string;kind:Document['kind'];published:string;received:string;
  status:'usable'|'superseded';replacedBy:string[];
}

export interface CellSliceView {
  from:string;to:string;status:Outcome;reason:string;
  supporting:string[];opposing:string[];superseded:string[];provisional:string[];roots:string[];
}

export interface ReplayCheckpoint {
  at:string;
  receivedIds:string[];
  visibleIds:string[];
  bindings:ThreadBinding[];
  usable:UsableSource[];
  cells:Record<string,CellSliceView[]>;
}

export interface ReplayChange {
  at:string;cell:string;from:string;to:string;
  before:Outcome;after:Outcome;beforeEvidence:string[];afterEvidence:string[];
}

export interface FeedReplay {
  window:Interval;
  order:ReplayOrderRow[];
  checkpoints:ReplayCheckpoint[];
  changes:ReplayChange[];
  summary:{
    checkpoints:number;
    bindingStatus:Record<'bound'|'ambiguous'|'pending'|'unresolved',number>;
    changedCells:string[];
    alwaysUsable:string[];
  };
}

function sliceView(slice:Slice):CellSliceView {
  return {from:slice.from,to:slice.to,status:slice.status,reason:slice.reason,
    supporting:slice.supporting,opposing:slice.opposing,superseded:slice.superseded,
    provisional:slice.provisional,roots:slice.roots};
}

function evidenceKey(slice:Slice):string {
  return [slice.status,slice.reason,slice.supporting.join('|'),slice.opposing.join('|')].join('//');
}

function diffCells(before:Map<string,Slice[]>,after:Map<string,Slice[]>,at:string,out:ReplayChange[]):void {
  for(const [cell,next] of after) {
    const old=before.get(cell);
    if(!old) continue;
    let a=0,b=0;
    while(a<old.length&&b<next.length) {
      const left=old[a],right=next[b];
      const from=left.from>right.from?left.from:right.from;
      const to=left.to<right.to?left.to:right.to;
      if(from<to && evidenceKey(left)!==evidenceKey(right)) {
        out.push({at,cell,from,to,before:left.status,after:right.status,
          beforeEvidence:left.supporting,afterEvidence:right.supporting});
      }
      if(left.to<=right.to) a++;
      if(right.to<=left.to) b++;
    }
  }
}

/**
 * 按入库（接收）时刻重放语料：每个接收时刻生成一个当时可见的语料快照，
 * 重跑抽取与跨文档承接，核对承接来源、范围变化以及仍可独立使用的通知。
 */
export function replayFeed(input:Corpus,window:Interval,scopes?:Scope[]):FeedReplay {
  const ordered=[...input.documents].sort((a,b)=>
    order(receivedAt(a),receivedAt(b))||order(a.published,b.published)||order(a.id,b.id));
  const times=[...new Set(ordered.map(receivedAt))].sort(order);
  const watch=scopes&&scopes.length?scopes:
    input.lexicon.roads.flatMap(road=>road.directions.map(direction=>({
      road:road.id,direction:direction.id,lanes:null,vehicles:null})));

  const checkpoints:ReplayCheckpoint[]=[];
  const changes:ReplayChange[]=[];
  let previousCells:Map<string,Slice[]> | null=null;

  for(const at of times) {
    const visibleDocs=input.documents.filter(doc=>receivedAt(doc)<=at);
    const view=corpus({lexicon:input.lexicon,documents:visibleDocs});
    const analysis=index(view);
    const receivedIds=ordered.filter(doc=>receivedAt(doc)===at).map(doc=>doc.id).sort(order);

    const cells:Record<string,CellSliceView[]>={};
    const currentCells=new Map<string,Slice[]>();
    for(const scope of watch) {
      const coverage=analysis.ledger.coverage(scope,window,at);
      for(const outcome of coverage.outcomes) {
        const key=cellId(outcome.cell);
        currentCells.set(key,outcome.slices);
        cells[key]=outcome.slices.map(sliceView);
      }
    }

    const usable:UsableSource[]=visibleDocs
      .filter(doc=>doc.kind==='authority'||doc.kind==='observer')
      .map(doc=>{
        const replacedBy=visibleDocs
          .filter(other=>other.id!==doc.id && analysis.ledger.origins.replaces(other.id,doc.id))
          .map(other=>other.id).sort(order);
        return {id:doc.id,channel:doc.channel,kind:doc.kind,published:doc.published,
          received:receivedAt(doc),status:(replacedBy.length?'superseded':'usable') as UsableSource['status'],replacedBy};
      })
      .sort((a,b)=>order(a.id,b.id));

    checkpoints.push({at,receivedIds,visibleIds:visibleDocs.map(doc=>doc.id).sort(order),
      bindings:analysis.threads,usable,cells});
    if(previousCells) diffCells(previousCells,currentCells,at,changes);
    previousCells=currentCells;
  }

  const lastBindings=checkpoints.at(-1)?.bindings??[];
  const bindingStatus={bound:0,ambiguous:0,pending:0,unresolved:0} as Record<ThreadBinding['status'],number>;
  for(const binding of lastBindings) bindingStatus[binding.status]++;
  const alwaysUsable=[...new Set(checkpoints.flatMap(cp=>cp.usable.map(row=>row.id)))]
    .filter(id=>checkpoints.every(cp=>!cp.visibleIds.includes(id) ||
      cp.usable.find(row=>row.id===id)?.status==='usable'))
    .sort(order);

  return {
    window,
    order:ordered.map(doc=>({id:doc.id,channel:doc.channel,kind:doc.kind,
      published:doc.published,received:receivedAt(doc)})),
    checkpoints,changes:changes.sort((a,b)=>order(a.at,b.at)||order(a.cell,b.cell)||order(a.from,b.from)),
    summary:{checkpoints:checkpoints.length,bindingStatus,
      changedCells:[...new Set(changes.map(change=>change.cell))].sort(order),alwaysUsable},
  };
}
