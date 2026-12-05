import type { Lexicon } from '../contract/corpus.js';
import type { Claim } from '../meaning/extract.js';
import type { Scope } from '../meaning/scope.js';
import { cellId,expandScope, type Cell,type Interval,type Ledger } from '../decision/timeline.js';
import { order,requireInput } from '../text/spans.js';

interface Difference {
  cell:Cell;
  changes:{from:string;to:string;before:string;after:string;oldEvidence:string[];newEvidence:string[]}[];
}

export function statusChanges(ledger:Ledger,scope:Scope,range:Interval,before:string,after:string) {
  requireInput(before<=after,'knownAt','比较的已知时点不得反转');
  const changed:Difference[]=[];
  let stable=0;
  for(const cell of expandScope(scope,ledger.dictionary)) {
    const old=ledger.slices(cell,range,before),next=ledger.slices(cell,range,after);
    const changes:Difference['changes']=[];
    let a=0,b=0;
    while(a<old.length&&b<next.length) {
      const left=old[a],right=next[b];
      const from=left.from>right.from?left.from:right.from;
      const to=left.to<right.to?left.to:right.to;
      const former=left.supporting.join('|'),latter=right.supporting.join('|');
      if(from<to&&(left.status!==right.status||left.reason!==right.reason||former!==latter)) {
        changes.push({from,to,before:left.status,after:right.status,oldEvidence:left.supporting,newEvidence:right.supporting});
      }
      if(left.to<=right.to) a++;
      if(right.to<=left.to) b++;
    }
    if(changes.length) changed.push({cell,changes});
    else stable++;
  }
  return {range,before,after,stable,changed};
}

export function conflictGroups(ledger:Ledger,scope:Scope,range:Interval,knownAt:string) {
  const coverage=ledger.coverage(scope,range,knownAt);
  const groups=new Map<string,{from:string;to:string;cells:Cell[];open:Claim[];closed:Claim[]}>();
  for(const {cell,slices} of coverage.outcomes) {
    for(const slice of slices) {
      if(slice.status!=='conflict') continue;
      const key=[slice.from,slice.to,...slice.supporting,...slice.opposing].join('|');
      const existing=groups.get(key);
      if(existing) {
        existing.cells.push(cell);
        continue;
      }
      const open=slice.supporting.map(id=>ledger.byClaim.get(id)!);
      const closed=slice.opposing.map(id=>ledger.byClaim.get(id)!);
      groups.set(key,{from:slice.from,to:slice.to,cells:[cell],open,closed});
    }
  }
  return {range,knownAt,scope,conflicts:[...groups.values()].sort((a,b)=>order(a.from,b.from)||order(cellId(a.cells[0]),cellId(b.cells[0])))};
}

export function uncertainty(ledger:Ledger,dictionary:Lexicon,range:Interval,knownAt:string,roadId:string) {
  const road=dictionary.roads.find(row=>row.id===roadId);
  requireInput(road,'road','道路不存在');
  const output=road.directions.map(direction=>{
    const scope={road:roadId,direction:direction.id,lanes:null,vehicles:null};
    const summary=ledger.coverage(scope,range,knownAt);
    const marked=summary.outcomes.map(({cell,slices})=>{
      const blocked=slices.filter(slice=>slice.status==='conflict'||slice.status==='unknown');
      return {cell,blocked,knownDuration:Date.parse(range.to)-Date.parse(range.from)-
        blocked.reduce((n,slice)=>n+Date.parse(slice.to)-Date.parse(slice.from),0)};
    });
    return {direction:direction.id,
      unresolvedCells:marked.filter(row=>row.blocked.length>0).length,
      count:summary.count,milliseconds:summary.milliseconds,marked};
  });
  return {road:road.id,range,knownAt,directions:output};
}
