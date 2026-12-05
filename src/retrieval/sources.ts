import type { Corpus } from '../contract/corpus.js';
import { index } from '../decision/editorial.js';
import { order,requireInput,validSpan } from '../text/spans.js';
import { TextIndex } from './search.js';

export function supportingPassages(corpus:Corpus,knownAt:string,term:string,limit:number) {
  const ledger=index(corpus);
  const lookup=new Map(corpus.documents.map(row=>[row.id,row]));
  const matches=new TextIndex(corpus.documents,ledger.claims).search(term,{knownAt,limit});
  return {...matches,results:matches.results.map(row=>{
    const doc=lookup.get(row.document)!;
    requireInput(validSpan(doc.text,row.raw)&&row.matches.every(place=>validSpan(doc.text,place)),
      'retrieval','关键词引用位置与原文不一致');
    const origin=ledger.ledger.origins.resolve(row.document);
    const parents=origin.roots.filter(root=>root!==row.document).map(id=>{
      const parent=lookup.get(id)!;
      const claims=ledger.claims.filter(item=>item.source===id);
      return {id,channel:parent.channel,published:parent.published,relatedClaims:claims.map(claim=>claim.id).sort(order)};
    });
    return {...row,interpretation:origin.interpretation,parents,referenceIssues:origin.problems};
  })};
}
