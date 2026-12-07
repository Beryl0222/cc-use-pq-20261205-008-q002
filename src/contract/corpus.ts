import { id,integer,key,list,order,record,requireInput,string } from '../text/spans.js';

export interface Direction {
  id:string;
  aliases:string[];
  lanes:number[];
}

export interface Road {
  id:string;
  name:string;
  aliases:string[];
  area:string;
  directions:Direction[];
}

export interface Vehicle {
  id:string;
  aliases:string[];
}

export interface Lexicon {
  roads:Road[];
  vehicles:Vehicle[];
  maxDefaultHours:number;
}

export type SourceKind='authority'|'observer'|'relay'|'draft';

export interface Document {
  id:string;
  channel:string;
  kind:SourceKind;
  published:string;
  offset:number;
  text:string;
  refersTo:string[];
  supersedes:string[];
  /** 入库（被核对台接收）时刻；缺省与 published 相同，保证旧语料行为不变。 */
  received?:string;
  /** 显式声明本条短句承接、补充的既有通告编号（跨文档承接链）。 */
  continues:string[];
  area?:string;
  roadHint?:string;
}

/** 资料在核对台“当时是否已可见”所依据的时刻：优先入库时刻，否则用发布时刻。 */
export function receivedAt(doc:Document):string {
  return doc.received ?? doc.published;
}

export interface Corpus {
  lexicon:Lexicon;
  documents:Document[];
}

export function unique<T>(values:T[],field:string):T[] {
  requireInput(new Set(values).size===values.length,field,'不得重复');
  return values;
}

function ids(value:unknown,path:string):string[] {
  return unique(list(value??[],path,0,30).map((entry,i)=>id(entry,path+'['+i+']')),path).sort(order);
}

function aliases(value:unknown,path:string):string[] {
  const values=list(value,path,1,24).map((item,i)=>key(string(item,path+'['+i+']',1,70)));
  requireInput(values.every(value=>value.length>0),path,'含不可用别名');
  return unique(values,path).sort(order);
}

function direction(value:unknown,path:string):Direction {
  const v=record(value,path);
  return {
    id:id(v.id,path+'.id'),
    aliases:aliases(v.aliases,path+'.aliases'),
    lanes:unique(list(v.lanes,path+'.lanes',1,10)
      .map((entry,i)=>integer(entry,path+'.lanes['+i+']',1,16)),path+'.lanes').sort((a,b)=>a-b),
  };
}

function road(value:unknown,index:number):Road {
  const path='roads['+index+']';
  const v=record(value,path);
  const name=string(v.name,path+'.name',1,80);
  const directions=list(v.directions,path+'.directions',1,4).map((entry,j)=>direction(entry,path+'.directions['+j+']'));
  unique(directions.map(row=>row.id),path+'.directions');
  const names=directions.flatMap(row=>row.aliases);
  unique(names,path+'.directions.aliases');
  return {id:id(v.id,path+'.id'),name,area:id(v.area,path+'.area'),
    aliases:[...new Set([...aliases(v.aliases??[name],path+'.aliases'),key(name)])].sort(order),
    directions:directions.sort((a,b)=>order(a.id,b.id))};
}

export function lexicon(value:unknown):Lexicon {
  const v=record(value,'lexicon');
  const roads=list(v.roads,'roads',1,120).map(road).sort((a,b)=>order(a.id,b.id));
  const vehicles=list(v.vehicles,'vehicles',1,12).map((entry,i)=>{
    const path='vehicles['+i+']';
    const item=record(entry,path);
    return {id:id(item.id,path+'.id'),aliases:aliases(item.aliases,path+'.aliases')};
  }).sort((a,b)=>order(a.id,b.id));
  unique(roads.map(r=>r.id),'roads.id');
  unique(vehicles.map(r=>r.id),'vehicles.id');
  unique(vehicles.flatMap(r=>r.aliases),'vehicles.aliases');
  return {roads,vehicles,maxDefaultHours:integer(v.maxDefaultHours??12,'maxDefaultHours',1,96)};
}

export function instant(value:unknown,path:string):string {
  requireInput(typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value),path,'需要 UTC ISO 时刻');
  const num=Date.parse(value);
  requireInput(Number.isFinite(num),path,'时间不合法');
  const canonical=new Date(num).toISOString();
  requireInput(canonical===value || canonical.replace('.000Z','Z')===value,path,'日期或时钟不合法');
  return canonical;
}

export function document(value:unknown,path='document'):Document {
  const v=record(value,path);
  const allowed=['authority','observer','relay','draft'];
  requireInput(typeof v.kind==='string' && allowed.includes(v.kind),path+'.kind','来源类型不合法');
  // 接收时刻允许使用 received / receivedAt / ingestedAt 等常见入库字段名。
  const receivedRaw=v.received ?? v.receivedAt ?? v.ingestedAt ?? v.arrivedAt;
  const received=receivedRaw===undefined?undefined:instant(receivedRaw,path+'.received');
  // 补充承接关系的主字段为 continues，兼容 supplements / continuesFrom / follows。
  const continuesRaw=v.continues ?? v.supplements ?? v.continuesFrom ?? v.follows ?? [];
  const result:Document={
    id:id(v.id,path+'.id'),channel:id(v.channel,path+'.channel'),kind:v.kind as SourceKind,
    published:instant(v.published,path+'.published'),offset:integer(v.offset??480,path+'.offset',-720,840),
    text:string(v.text,path+'.text',1,16000),
    refersTo:ids(v.refersTo,path+'.refersTo'),supersedes:ids(v.supersedes,path+'.supersedes'),
    continues:ids(continuesRaw,path+'.continues'),
  };
  if(received!==undefined) result.received=received;
  if(v.area!==undefined) result.area=id(v.area,path+'.area');
  if(v.roadHint!==undefined) result.roadHint=id(v.roadHint,path+'.roadHint');
  requireInput(result.kind!=='draft' || (!result.refersTo.length && !result.supersedes.length && !result.continues.length),path,'公开草稿不能代替原始来源或承接原始通告');
  requireInput(!result.refersTo.includes(result.id)&&!result.supersedes.includes(result.id)&&!result.continues.includes(result.id),path,'文档不能引用自身');
  return result;
}

export function corpus(value:unknown):Corpus {
  const raw=record(value,'corpus');
  const dictionary=lexicon(raw.lexicon);
  const docs=list(raw.documents,'documents',1,160).map((v,i)=>document(v,'documents['+i+']'));
  unique(docs.map(doc=>doc.id),'documents.id');
  requireInput(docs.every(doc=>doc.kind!=='draft'),'documents','草稿请单独核查');
  requireInput(docs.reduce((size,doc)=>size+doc.text.length,0)<=500000,'documents','合计文本过长');
  const roadIds=new Set(dictionary.roads.map(item=>item.id));
  const areas=new Set(dictionary.roads.map(item=>item.area));
  for(const doc of docs) {
    requireInput(!doc.roadHint || roadIds.has(doc.roadHint),'roadHint','道路参考不存在 '+doc.id);
    requireInput(!doc.area || areas.has(doc.area),'area','区域不存在 '+doc.id);
    if(doc.roadHint && doc.area) {
      requireInput(dictionary.roads.find(road=>road.id===doc.roadHint)!.area===doc.area,'roadHint','道路与区域不一致 '+doc.id);
    }
  }
  return {lexicon:dictionary,documents:docs.sort((a,b)=>order(a.published,b.published)||order(a.id,b.id))};
}
