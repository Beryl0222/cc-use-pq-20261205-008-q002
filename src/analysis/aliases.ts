import type { Document,Lexicon } from '../contract/corpus.js';
import { key,literalOccurrences,normalize,order,span } from '../text/spans.js';

interface AliasEntry {
  term:string;
  road:string;
  area:string;
}

function reverse(dictionary:Lexicon) {
  const names=new Map<string,AliasEntry[]>();
  for(const road of dictionary.roads) {
    for(const term of road.aliases) {
      const rows=names.get(term)??[];
      rows.push({term,road:road.id,area:road.area});
      names.set(term,rows);
    }
  }
  return names;
}

function nameClass(rows:AliasEntry[]) {
  if(rows.length===1) return 'unique';
  if(new Set(rows.map(row=>row.area)).size===rows.length) return 'area-can-resolve';
  return 'area-cannot-resolve';
}

export function aliasCatalog(dictionary:Lexicon) {
  const all=reverse(dictionary);
  const ambiguities=[...all].filter(([,values])=>values.length>1).sort(([a],[b])=>order(a,b))
    .map(([term,values])=>({term,qualification:nameClass(values),values}));
  const nested=[...all].flatMap(([term,values])=>[...all].filter(([longer])=>term!==longer && longer.includes(term))
    .map(([word,other])=>({shorter:term,longer:word,crossRoad:values.some(a=>other.some(b=>a.road!==b.road))})));
  return {names:all.size,ambiguities,nested};
}

function findTerm(sentence:string,term:string) {
  const latin=/^[0-9a-z-]+$/u.test(term);
  return literalOccurrences(sentence,term).filter(location=>!latin ||
    (!/[a-z0-9_-]/u.test(sentence[location-1]??'') && !/[a-z0-9_-]/u.test(sentence[location+term.length]??'')));
}

export function nameEvidence(doc:Document,dictionary:Lexicon,query?:string) {
  const normal=normalize(doc.text);
  const all=reverse(dictionary);
  const group=query===undefined?[...all]:[...all].filter(([term])=>term===key(query));
  const hits=group.flatMap(([term,rows])=>findTerm(normal.text,term).map(at=>{
    const containing=group.flatMap(([a])=>a.length>term.length&&a.includes(term)?findTerm(normal.text,a)
      .filter(start=>start<=at && start+a.length>=at+term.length).map(start=>({a,start})):[]);
    const literal=span(normal,at,at+term.length);
    const narrowed=doc.area?rows.filter(row=>row.area===doc.area):rows;
    const hint=doc.roadHint?narrowed.filter(row=>row.road===doc.roadHint):[];
    const possible=hint.length?hint:narrowed.length?narrowed:rows;
    return {term,literal,possible:possible.map(row=>row.road).sort(order),
      qualification:nameClass(possible),containedIn:containing.map(item=>span(normal,item.start,item.start+item.a.length))};
  }));
  return {source:doc.id,hits:hits.sort((a,b)=>a.literal.start-b.literal.start||b.term.length-a.term.length),
    query:query??null};
}
