import { code, count, date, demand, from, customers, note, slots, sum } from './rules.js';

export const key=(account,day)=>account+'/'+day;

export function acceptReading(data,input,at) {
  from(customers,input.account,'用电户');
  const reading={
    account:input.account,day:date(input.day),
    revision:count(input.revision,'计量版本',1,9999),
    document:code(input.document,'计量凭据'),
    load:slots(input.load,'计量电量'),
    comment:note(input.comment),
  };
  const id=key(reading.account,reading.day);
  const list=data.readings[id]??[];
  const same=list.find(row=>row.revision===reading.revision);
  if(same) {
    const {at:ignored,...known}=same;
    demand(JSON.stringify(known)===JSON.stringify(reading),'reading-conflict','计量同一版已有不同内容',409);
    return {reading:same,current:list.at(-1).revision,outcome:'duplicate'};
  }
  const other=Object.entries(data.readings).find(([name,list])=>name!==id&&list.some(row=>row.document===reading.document));
  demand(!other,'document-conflict','此计量凭据已用于另一客户或服务日',409);
  const entry={...reading,at};
  list.push(entry);
  list.sort((a,b)=>a.revision-b.revision);
  data.readings[id]=list;
  const current=list.at(-1).revision;
  return {reading:entry,current,outcome:current===entry.revision?'current':'late'};
}

export function readingOf(data,account,day) {
  from(customers,account,'用电户');
  date(day);
  return data.readings[key(account,day)]?.at(-1)??null;
}

export function history(data,account,day) {
  readingOf(data,account,day);
  return (data.readings[key(account,day)]??[]).slice().reverse();
}

export function listReadings(data,day,park) {
  date(day);
  return Object.entries(customers).filter(([id,row])=>!park||row.park===park).map(([id,row])=>{
    const current=readingOf(data,id,day);
    const versions=data.readings[key(id,day)]?.length??0;
    return {account:id,title:row.title,park:row.park,revision:current?.revision??null,
      total:current?sum(current.load):null,document:current?.document??null,versions};
  });
}
