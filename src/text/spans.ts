export interface Span {
  start: number;
  end: number;
  text: string;
}

export class InputError extends Error {
  constructor(readonly field:string, message:string) {
    super(field + '：' + message);
  }
}

export function requireInput(value:unknown, field:string, message:string):asserts value {
  if (!value) throw new InputError(field,message);
}

export function record(value:unknown,path:string):Record<string,unknown> {
  requireInput(value && typeof value==='object' && !Array.isArray(value),path,'需要对象');
  return value as Record<string,unknown>;
}

export function list(value:unknown,path:string,min:number,max:number):unknown[] {
  requireInput(Array.isArray(value) && value.length>=min && value.length<=max,path,`需要 ${min} 至 ${max} 项`);
  return value;
}

export function string(value:unknown,path:string,min:number,max:number):string {
  requireInput(typeof value==='string' && value.trim().length>=min && value.length<=max,path,'文本为空或长度超限');
  requireInput(!value.includes('\0'),path,'不得含空字符');
  return value;
}

export function integer(value:unknown,path:string,min:number,max:number):number {
  requireInput(typeof value==='number' && Number.isInteger(value) && value>=min && value<=max,path,`需要 ${min} 至 ${max} 间的整数`);
  return value;
}

export function id(value:unknown,path:string):string {
  requireInput(typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(value),path,'标识格式无效');
  return value;
}

export function order(a:string,b:string):number {
  return a<b?-1:a>b?1:0;
}

const ignored = /[\u200b-\u200d\ufeff]/u;
const foldPunctuation:Record<string,string>={'。':'.','！':'!','？':'?','；':';','，':',','：':':'};

export interface Normalized {
  source:string;
  text:string;
  starts:number[];
  ends:number[];
}

export function normalize(source:string):Normalized {
  const starts:number[]=[],ends:number[]=[];
  let text='', cursor=0;
  const segments=new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(source);
  for(const piece of segments) {
    const raw=piece.segment;
    const start=cursor;
    cursor+=raw.length;
    for(let char of raw.normalize('NFKC').toLowerCase()) {
      if (ignored.test(char)) continue;
      if(char==='\r' || char==='\n') char='\n';
      else if(/\s/u.test(char)) char=' ';
      char=foldPunctuation[char]??char;
      if ((char===' '||char==='\n') && text.endsWith(char)) {
        ends[ends.length-1]=cursor;
        continue;
      }
      text+=char;
      for(let i=0;i<char.length;i++) {
        starts.push(start);
        ends.push(cursor);
      }
    }
  }
  return {source,text,starts,ends};
}

export function span(doc:Normalized,start:number,end:number):Span {
  requireInput(Number.isInteger(start)&&Number.isInteger(end)&&start>=0&&end<=doc.text.length&&start<end,'span','归一化位置越界');
  const first=doc.starts[start], last=doc.ends[end-1];
  return {start:first,end:last,text:doc.source.slice(first,last)};
}

export function key(value:string):string {
  return normalize(value).text.trim();
}

export interface Clause {
  index:number;
  from:number;
  to:number;
  paragraph:number;
  span:Span;
  text:string;
}

const quotePairs=new Map([['“','”'],['‘','’'],['「','」'],['『','』'],['"','"']]);
const closing=new Set(quotePairs.values());

export function clauses(doc:Normalized):Clause[] {
  const items:Clause[]=[];
  const stack:string[]=[];
  let start=0,paragraph=0;
  function flush(end:number) {
    let a=start,b=end;
    while(a<b && /\s/u.test(doc.text[a])) a++;
    while(b>a && /\s/u.test(doc.text[b-1])) b--;
    if(b>a) {
      items.push({index:items.length,from:a,to:b,paragraph,span:span(doc,a,b),text:doc.text.slice(a,b)});
    }
  }
  for(let i=0;i<doc.text.length;i++) {
    const c=doc.text[i];
    if(c===stack.at(-1)) {
      stack.pop();
      continue;
    }
    if(quotePairs.has(c)) {
      stack.push(quotePairs.get(c)!);
      continue;
    }
    if(closing.has(c)) continue;
    const decimal=c==='.' && /[0-9]/.test(doc.text[i-1]??'') && /[0-9]/.test(doc.text[i+1]??'');
    if(stack.length && c!=='\n') continue;
    if(!decimal && ('!?;.,\n'.includes(c))) {
      flush(i);
      if(c==='\n') {
        paragraph++;
        stack.length=0;
      }
      start=i+1;
    }
  }
  flush(doc.text.length);
  return items;
}

export interface Quote {
  from:number;
  to:number;
  closed:boolean;
}

export function quoteRanges(doc:Normalized):Quote[] {
  const output:Quote[]=[];
  const stack:{close:string;from:number}[]=[];
  for(let i=0;i<doc.text.length;i++) {
    const c=doc.text[i], top=stack.at(-1);
    if(c===top?.close) {
      stack.pop();
      output.push({from:top.from,to:i+1,closed:true});
    } else if(quotePairs.has(c)) {
      stack.push({close:quotePairs.get(c)!,from:i});
    } else if(c==='\n' && stack.length) {
      output.push(...stack.splice(0).map(row=>({from:row.from,to:i,closed:false})));
    }
  }
  output.push(...stack.map(row=>({from:row.from,to:doc.text.length,closed:false})));
  return output.sort((a,b)=>a.from-b.from || b.to-a.to);
}

export function validSpan(raw:string,value:Span):boolean {
  return Number.isInteger(value.start)&&Number.isInteger(value.end)&&value.start>=0&&
    value.end>value.start&&value.end<=raw.length&&raw.slice(value.start,value.end)===value.text;
}

export function literalOccurrences(text:string,needle:string):number[] {
  requireInput(needle.length>0,'literal','查找文本不能为空');
  const locations:number[]=[];
  for(let at=text.indexOf(needle);at!==-1;at=text.indexOf(needle,at+needle.length)) locations.push(at);
  return locations;
}
