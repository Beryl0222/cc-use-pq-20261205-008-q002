import { instant,receivedAt,type Corpus,type Document } from '../contract/corpus.js';
import type { Claim,Motion,Modality } from '../meaning/extract.js';
import { cellId,expandScope,type Cell } from '../decision/timeline.js';
import { id,list,order,record,requireInput,string } from '../text/spans.js';
import { index } from '../decision/editorial.js';

export interface Label {
  id:string;
  doc:string;
  road:string;
  direction:string;
  lane:number;
  vehicle:string;
  state:Motion;
  modality:Modality;
  quote:string;
}

interface Actual {
  claim:Claim;
  cell:Cell;
}

function field(value:unknown,path:string) {
  return id(value,path);
}

export function labels(value:unknown,input:Corpus):Label[] {
  const docs=new Map(input.documents.map(item=>[item.id,item]));
  const options=list(value,'labels',1,1200).map((raw,i):Label=>{
    const key='labels['+i+']';
    const row=record(raw,key);
    const source=field(row.doc,key+'.doc');
    const doc=docs.get(source);
    requireInput(doc,key,'标注文档不存在');
    const road=field(row.road,key+'.road'),direction=field(row.direction,key+'.direction');
    const route=input.lexicon.roads.find(item=>item.id===road);
    const dir=route?.directions.find(item=>item.id===direction);
    requireInput(dir,key,'标注道路或方向未知');
    requireInput(typeof row.lane==='number'&&dir.lanes.includes(row.lane),key,'标注车道未知');
    const vehicle=field(row.vehicle,key+'.vehicle');
    requireInput(input.lexicon.vehicles.some(item=>item.id===vehicle),key,'标注车型未知');
    requireInput(row.state==='open'||row.state==='closed',key,'标注状态无效');
    requireInput(row.modality==='asserted'||row.modality==='planned'||row.modality==='quoted'||row.modality==='uncertain',key,'标注语气无效');
    const quote=string(row.quote,key+'.quote',1,1000);
    requireInput(doc.text.includes(quote)&&doc.text.indexOf(quote)===doc.text.lastIndexOf(quote),key,'标注引句需在原文唯一出现');
    return {id:field(row.id,key+'.id'),doc:source,road,direction,lane:row.lane,vehicle,
      state:row.state,modality:row.modality,quote};
  });
  requireInput(new Set(options.map(item=>item.id)).size===options.length,'labels','标注编号重复');
  const targetKeys=options.map(row=>[row.doc,cellId(row),row.quote].join('|'));
  requireInput(new Set(targetKeys).size===options.length,'labels','同一范围与引句不得重复标注');
  return options.sort((a,b)=>order(a.id,b.id));
}

function supported(row:Actual,label:Label,doc:Document) {
  if(row.claim.source!==label.doc || cellId(row.cell)!==cellId(label)) return false;
  const start=doc.text.indexOf(label.quote),end=start+label.quote.length;
  return row.claim.statement.start<=start && row.claim.statement.end>=end;
}

type Judgment='matched'|'missing'|'wrong-state'|'wrong-modality'|'multiple';

export function benchmark(input:Corpus,expected:Label[]) {
  const produced=index(input);
  const docs=new Map(input.documents.map(item=>[item.id,item]));
  const hits=produced.claims.flatMap(claim=>expandScope(claim.scope,input.lexicon).map(cell=>({claim,cell})));
  const used=new Set<string>();
  const rows=expected.map(label=>{
    const doc=docs.get(label.doc)!;
    const found=hits.filter(item=>supported(item,label,doc));
    found.forEach(row=>used.add(row.claim.id+'|'+cellId(row.cell)));
    const first=found[0];
    const status:Judgment=found.length===0?'missing':found.length>1?'multiple'
      :first.claim.state!==label.state?'wrong-state':first.claim.modality!==label.modality?'wrong-modality':'matched';
    return {label:label.id,status,claimIds:found.map(row=>row.claim.id),scope:cellId(label)};
  });
  const count:Record<Judgment,number>={matched:0,missing:0,'wrong-state':0,'wrong-modality':0,multiple:0};
  rows.forEach(row=>count[row.status]++);
  const annotatedDocs=new Set(expected.map(row=>row.doc));
  const unchecked=hits.filter(row=>annotatedDocs.has(row.claim.source)&&!used.has(row.claim.id+'|'+cellId(row.cell)));
  return {labels:expected.length,counts:count,rows,unchecked:unchecked.map(row=>({source:row.claim.source,
    scope:cellId(row.cell),claim:row.claim.id})),coverage:count.matched/expected.length};
}

export function documentAt(input:Corpus, moment:unknown) {
  const at=instant(moment,'knownAt');
  const available=input.documents.filter(doc=>receivedAt(doc)<=at);
  const absent=input.documents.length-available.length;
  requireInput(available.length,'knownAt','该时刻没有已到达的资料');
  const outcome=index({...input,documents:available});
  const byState={asserted:0,planned:0,quoted:0,uncertain:0};
  for(const row of outcome.claims) byState[row.modality]++;
  return {knownAt:at,sources:available.length,notYetReceived:absent,
    received:input.documents.map(doc=>({id:doc.id,published:doc.published,received:receivedAt(doc),arrived:receivedAt(doc)<=at})),
    byState,issues:outcome.issues,origins:outcome.ledger.origins.report()};
}
