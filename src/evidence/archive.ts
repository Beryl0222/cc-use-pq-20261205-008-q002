import { createHash,randomUUID } from 'node:crypto';
import { lstatSync,linkSync,mkdirSync,readdirSync,readFileSync,realpathSync,unlinkSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { corpus,document,instant,type Corpus,type Document } from '../contract/corpus.js';
import { index,review,type Publication } from '../decision/editorial.js';
import { id,order,record,requireInput,validSpan } from '../text/spans.js';

export const VERSION=1;

export function canonical(value:unknown):string {
  return JSON.stringify(value,(_,v)=>{
    if(!v || typeof v!=='object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.keys(v).sort(order).map(k=>[k,v[k]]));
  });
}

export function digest(value:string|Buffer):string {
  return createHash('sha256').update(value).digest('hex');
}

interface Pointer {
  version:1;
  hash:string;
  corpusHash:string;
  draft:string;
  knownAt:string;
}

interface Body {
  version:1;
  inputs:Corpus;
  draft:Document;
  report:Publication;
}

function pathToken(v:unknown):string {
  requireInput(typeof v==='string'&&/^[0-9a-f]{64}$/.test(v),'hash','不合法的报告指针');
  return v;
}

function dir(path:string) {
  mkdirSync(path,{recursive:true,mode:0o700});
  const status=lstatSync(path);
  requireInput(status.isDirectory()&&!status.isSymbolicLink(),'archive','归档目录必须是普通目录');
  return realpathSync(path);
}

function read(path:string) {
  const info=lstatSync(path);
  requireInput(info.isFile()&&!info.isSymbolicLink()&&info.size<=24_000_000,'archive','归档对象无效');
  return readFileSync(path,'utf8');
}

function errorIs(error:unknown,code:string) {
  return Boolean(error && typeof error==='object' && 'code' in error && error.code===code);
}

function commit(directory:string,key:string,text:string) {
  const stage=join(directory,'.stage-'+randomUUID());
  writeFileSync(stage,text,{flag:'wx',mode:0o600,encoding:'utf8'});
  try {
    const destination=join(directory,key);
    try {
      linkSync(stage,destination);
    } catch(error) {
      if(!errorIs(error,'EEXIST')) throw error;
      requireInput(read(destination)===text,'archive','归档名称已绑定不同内容');
    }
  } finally {
    unlinkSync(stage);
  }
}

function pointer(value:unknown):Pointer {
  const p=record(value,'pointer');
  requireInput(p.version===VERSION,'version','归档版本不兼容');
  return {version:VERSION,hash:pathToken(p.hash),corpusHash:pathToken(p.corpusHash),
    draft:id(p.draft,'draft'),knownAt:instant(p.knownAt,'knownAt')};
}

export class Archive {
  private readonly named:string;
  private readonly objects:string;
  constructor(path:string) {
    const base=dir(resolve(path));
    this.named=dir(join(base,'named'));
    this.objects=dir(join(base,'objects'));
  }

  save(name:string,input:Corpus,draft:Document,knownAt:string) {
    name=id(name,'archive');
    const report=review(index(input).ledger,draft,knownAt);
    const body:Body={version:VERSION,inputs:input,draft,report};
    const raw=canonical(body);
    requireInput(Buffer.byteLength(raw)<=24_000_000,'archive','报告超出保存限制');
    const entry:Pointer={version:VERSION,hash:digest(raw),corpusHash:digest(canonical(input)),draft:draft.id,knownAt};
    commit(this.objects,entry.hash+'.json',raw);
    commit(this.named,name+'.json',canonical(entry));
    return {entry,release:report.release,findings:report.findings.length};
  }

  read(name:string) {
    const entry=pointer(JSON.parse(read(join(this.named,id(name,'archive')+'.json'))));
    const bodyText=read(join(this.objects,entry.hash+'.json'));
    requireInput(digest(bodyText)===entry.hash,'archive','报告内容摘要不一致');
    const body=record(JSON.parse(bodyText),'archive');
    requireInput(body.version===VERSION,'version','归档版本不兼容');
    const inputs=corpus(body.inputs);
    const draft=document(body.draft,'draft');
    const report=body.report as Publication;
    requireInput(report&&report.draft===draft.id&&entry.draft===draft.id&&report.knownAt===entry.knownAt &&
      digest(canonical(inputs))===entry.corpusHash,'archive','报告索引与内容来源不一致');
    for(const row of report.findings) requireInput(validSpan(draft.text,row.source),'archive','报告引用和原文不一致');
    return {entry,inputs,draft,report};
  }

  replay(name:string,input?:Corpus) {
    const saved=this.read(name);
    if(input) requireInput(digest(canonical(input))===saved.entry.corpusHash,'archive','重放输入与归档来源不一致');
    const current=review(index(input??saved.inputs).ledger,saved.draft,saved.entry.knownAt);
    const savedHash=digest(canonical(saved.report));
    const currentHash=digest(canonical(current));
    return {entry:saved.entry,identical:currentHash===savedHash,savedHash,currentHash,
      release:current.release,findings:current.findings.length};
  }

  list() {
    return readdirSync(this.named,{withFileTypes:true}).filter(row=>row.isFile()&&row.name.endsWith('.json'))
      .map(row=>row.name.slice(0,-5)).sort(order).map(name=>{
        try {
          const {entry,report}=this.read(name);
          return {name,state:'verified',entry,release:report.release};
        } catch(error) {
          return {name,state:'damaged',reason:error instanceof Error?error.message:'无法读取'};
        }
      });
  }
}
