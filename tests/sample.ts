import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { corpus,document,type Document } from '../src/contract/corpus.js';

export const morning='2026-12-05T08:00:00.000Z';
export const seen='2026-12-05T10:00:00.000Z';
export const later='2026-12-05T11:00:00.000Z';
export const noon='2026-12-05T12:00:00.000Z';
export const start='2026-12-05T12:30:00.000Z';
export const end='2026-12-05T14:00:00.000Z';
export const close='2026-12-05T16:00:00.000Z';
export const range={from:noon,to:end};
export const openArea={road:'fir',direction:'north',lane:1,vehicle:'car'};
export const scope={road:'fir',direction:'north',lanes:null,vehicles:null};

export const dictionary={
 roads:[
  {id:'fir',name:'冷杉隧道',aliases:['冷杉隧道','冷杉口','北岭','NL1'],area:'west',
   directions:[{id:'north',aliases:['北行','往北方向'],lanes:[1,2]},
    {id:'south',aliases:['南行','往南方向'],lanes:[1,2]}]},
  {id:'shore',name:'浅湾大道',aliases:['北岭','浅湾大道'],area:'east',
   directions:[{id:'north',aliases:['北行'],lanes:[1,2,3]},{id:'south',aliases:['南行'],lanes:[1,2,3]}]},
 ],
 vehicles:[{id:'car',aliases:['小客车','客车']},{id:'truck',aliases:['货车','重型车']}],
 maxDefaultHours:12,
};

export function doc(id:string,text:string,params:Partial<Document>={}) {
 return document({id,text,channel:'dispatch',kind:'authority',published:morning,offset:480,...params});
}

export function dataset(values?:Document[]) {
 return corpus({lexicon:dictionary,documents:values??[
  doc('close','冷杉隧道北行全车道20:00至22:00禁止通行。'),
  doc('open','冷杉隧道北行第1车道小客车20:30至22:00允许通行。',
   {published:seen,supersedes:['close']}),
  doc('relay','冷杉隧道北行全车道20:00至22:00恢复通行。',
   {kind:'relay',channel:'street',published:later,refersTo:['open']}),
  doc('plan','冷杉隧道南行第2车道计划21:30起恢复通行。',{published:later}),
 ]});
}

export function draft(text:string,id='draft-one',params:Partial<Document>={}) {
 return doc(id,text,{kind:'draft',channel:'editor',published:noon,...params});
}

export const supported='冷杉隧道北行第１车道小客车２０：３０至２２：００允许通行。';
export const unsupported='冷杉隧道北行全车道20:30至22:00恢复通行。';

export function writeSamples(dir:string) {
 const input=dataset();
 const files={
  input,
  good:draft(supported),
  bad:draft(unsupported,'draft-bad'),
  drafts:[draft(supported),draft(unsupported,'draft-bad')],
  intervalLabels:[{id:'limited',...openArea,from:start,to:end,knownAt:later,expected:'open'}],
  labels:[{id:'limited',doc:'open',...openArea,state:'open',modality:'asserted',quote:'小客车20:30至22:00允许通行'}],
 };
 for(const [key,value] of Object.entries(files)) writeFileSync(join(dir,key+'.json'),JSON.stringify(value));
 return files;
}
