import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { corpus,document,type Corpus,type Document } from '../src/contract/corpus.js';
import { dictionary,draft } from './sample.js';

/**
 * pq-20261205-008-002 承接与晚入库重放场景。
 *
 * 接收顺序（received）与发布顺序（published）刻意不同：
 *  1. tnorth  同渠道相邻通知之一：冷杉隧道北行第1车道小客车晚间管制；
 *  2. tshore  同渠道相邻通知之二：浅湾大道北行第2车道货车的另一起管制
 *             （同一天、同一时段，路名别名“北岭”还与冷杉隧道冲突）；
 *  3. tshort  只写“上述路段另一侧暂未恢复”的补充，显式声明承接 tlater，
 *             但 tlater 此刻尚未入库；
 *  4. tlater  关系清楚的更正原文：发布更早（08:10，晚于 tnorth 的 08:00
 *             可合法替代），却最后入库（09:20），并 supersedes tnorth。
 */
export const p0800='2026-12-05T08:00:00.000Z';
export const p0802='2026-12-05T08:02:00.000Z';
export const p0810='2026-12-05T08:10:00.000Z';
export const pShort='2026-12-05T09:05:00.000Z';
export const r0900='2026-12-05T09:00:00.000Z';
export const r0902='2026-12-05T09:02:00.000Z';
export const rShort='2026-12-05T09:10:00.000Z';
export const rLate='2026-12-05T09:20:00.000Z';
/** 短句已到、晚到原文未到的已知时点。 */
export const beforeLate='2026-12-05T09:15:00.000Z';
/** 晚到原文入库之后的已知时点。 */
export const afterLate='2026-12-05T09:25:00.000Z';
/** 当地 20:00-22:00（offset +480）对应 UTC 12:00-14:00。 */
export const eveningFrom='2026-12-05T12:00:00.000Z';
export const eveningTo='2026-12-05T14:00:00.000Z';
export const reopenAt='2026-12-05T12:30:00.000Z';

export const threadDictionary=dictionary;

export function threadDoc(id:string,text:string,params:Partial<Document>={}):Document {
  return document({id,text,channel:'duty',kind:'authority',published:p0800,offset:480,
    refersTo:[],supersedes:[],continues:[],...params});
}

export function threadDocuments():Document[] {
  return [
    threadDoc('tnorth','冷杉隧道北行第1车道小客车20:00至22:00禁止通行。',
      {published:p0800,received:r0900}),
    threadDoc('tshore','浅湾大道北行第2车道货车20:00至22:00禁止通行。',
      {published:p0802,received:r0902}),
    threadDoc('tshort','上述路段另一侧暂未恢复。',
      {published:pShort,received:rShort,continues:['tlater']}),
    threadDoc('tlater','冷杉隧道北行第1车道小客车20:30至22:00允许通行。',
      {published:p0810,received:rLate,supersedes:['tnorth']}),
  ];
}

export function threadDataset(values?:Document[]):Corpus {
  return corpus({lexicon:threadDictionary,documents:values??threadDocuments()});
}

/** 把“另一侧”落实为南行第1车道小客车封闭的待发简讯。 */
export function southDraft() {
  return draft('冷杉隧道南行第1车道小客车20:00至22:00禁止通行。',
    'draft-south',{published:afterLate});
}

/** 若错误地把短句配给 tshore，会得到的浅湾南行货车范围（实际无证据）。 */
export function shoreDraft() {
  return draft('浅湾大道南行第2车道货车20:00至22:00禁止通行。',
    'draft-shore',{published:afterLate});
}

export function writeThreadSamples(dir:string) {
  const input=threadDataset();
  const files={
    'thread-input':input,
    'south':southDraft(),
    'shore':shoreDraft(),
    'thread-labels':[
      {id:'south-other',doc:'tshort',road:'fir',direction:'south',lane:1,vehicle:'car',
        state:'closed',modality:'asserted',quote:'上述路段另一侧暂未恢复'},
    ],
  };
  for(const [key,value] of Object.entries(files)) {
    writeFileSync(join(dir,key+'.json'),JSON.stringify(value));
  }
  return files;
}
