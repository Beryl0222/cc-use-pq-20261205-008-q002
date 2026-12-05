import type { Document,Lexicon } from '../contract/corpus.js';
import { extract,type Claim } from '../meaning/extract.js';
import { scopeKey } from '../meaning/scope.js';
import { clauses,normalize,order,quoteRanges,span,validSpan } from '../text/spans.js';

export function justify(document:Document,dictionary:Lexicon) {
  const normalized=normalize(document.text);
  const results=extract(document,dictionary);
  const full=clauses(normalized);
  const marks=quoteRanges(normalized);
  const byClause=full.map(part=>{
    const readings=results.claims.filter(row=>row.clause===part.index);
    const issues=results.issues.filter(row=>row.clause===part.index);
    return {index:part.index,paragraph:part.paragraph,raw:part.span,
      normalized:part.text,quotations:marks.filter(row=>row.from<part.to&&part.from<row.to).map(item=>({
        raw:span(normalized,item.from,item.to),closed:item.closed,
      })),claims:readings.map(row=>({id:row.id,scope:scopeKey(row.scope),state:row.state,
        modality:row.modality,trigger:row.trigger,time:row.period.evidence,links:row.scopeEvidence})),issues};
  });
  return {document:document.id,checked:byClause.length,valid:results.claims.every(claim=>validReferences(document,claim)),
    sentences:byClause};
}

export function validReferences(doc:Document,claim:Claim) {
  return validSpan(doc.text,claim.statement) && validSpan(doc.text,claim.trigger)
    && claim.trigger.start>=claim.statement.start && claim.trigger.end<=claim.statement.end
    && [...claim.scopeEvidence,...claim.period.evidence].every(pointer=>validSpan(doc.text,pointer));
}

function descriptor(row:Claim) {
  return {scope:scopeKey(row.scope),state:row.state,modality:row.modality,
    from:row.period.from,to:row.period.to};
}

function lineKey(row:Claim) {
  const desc=descriptor(row);
  return [desc.scope,desc.state,desc.modality,desc.from,desc.to].join('|');
}

export function compareWording(left:Document,right:Document,dictionary:Lexicon) {
  const before=extract(left,dictionary),after=extract(right,dictionary);
  const a=new Map(before.claims.map(item=>[lineKey(item),item]));
  const b=new Map(after.claims.map(item=>[lineKey(item),item]));
  const same=[...a.keys()].filter(key=>b.has(key)).sort(order).map(key=>({
    meaning:descriptor(a.get(key)!),before:a.get(key)!.statement,after:b.get(key)!.statement,
  }));
  const removed=[...a].filter(([key])=>!b.has(key)).map(([,claim])=>({meaning:descriptor(claim),statement:claim.statement}));
  const added=[...b].filter(([key])=>!a.has(key)).map(([,claim])=>({meaning:descriptor(claim),statement:claim.statement}));
  return {left:left.id,right:right.id,same,removed,added,leftIssues:before.issues,rightIssues:after.issues};
}
