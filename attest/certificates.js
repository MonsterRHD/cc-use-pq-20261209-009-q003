import { customers,date,count,demand,from,note,sum } from '../meters/rules.js';
import { readingOf } from '../meters/readings.js';
import { currentPlan } from '../matching/allocate.js';

const identity=(account,day)=>account+'/'+day;

export function issue(data,input,at) {
  const plan=currentPlan(data,input.account,input.day,input.kind === '' ? null : input.kind ?? null,at);
  demand(count(input.expected,'最新凭证版',0,99999)===plan.certificateVersion,
    'certificate-moved','已有新的正式凭证',409);
  demand(input.fingerprint===plan.fingerprint,'plan-moved','计量或可覆盖份额已变，请重新核对',409);
  demand(plan.covered>0,'unmatched','当前没有可签发的绿电覆盖量',409);
  const id=identity(plan.account,plan.day);
  const history=data.certificates[id]??[];
  const last=history.at(-1);
  demand(last?.fingerprint!==plan.fingerprint && !(last?.status==='issued' &&
    last.reading.revision===plan.reading.revision && last.kind===plan.kind &&
    JSON.stringify(last.allocations)===JSON.stringify(plan.allocations)),
    'no-change','相同依据已经核证',409);
  const transfers=[...new Set(plan.allocations.filter(row=>row.transfer).map(row=>row.transfer))].sort()
    .map(key=>{
      const record=data.transfers[key];
      return {id:record.id,lot:record.lot,until:record.until};
    });
  const packet={
    account:plan.account,day:plan.day,park:plan.park,version:plan.certificateVersion+1,
    status:'issued',previous:last?.version??null,kind:plan.kind,at,actor:input.actor,note:note(input.note),
    reading:structuredClone(plan.reading),allocations:plan.allocations,transfers,
    total:plan.total,covered:plan.covered,fingerprint:plan.fingerprint,
  };
  history.push(packet);
  data.certificates[id]=history;
  return packet;
}

export function cancel(data,input,at) {
  from(customers,input.account,'用电户');
  date(input.day);
  const list=data.certificates[identity(input.account,input.day)]??[];
  const latest=list.at(-1);
  demand(latest?.status==='issued','not-active','没有可撤回的当前凭证',409);
  demand(count(input.expected,'最新凭证版',1,99999)===latest.version,
    'certificate-moved','已有新的正式凭证',409);
  const record={...latest,version:latest.version+1,previous:latest.version,status:'cancelled',
    allocations:[],transfers:[],covered:0,actor:input.actor,at,note:note(input.note)};
  list.push(record);
  return record;
}

export function certificate(data,account,day,version=null) {
  from(customers,account,'用电户');
  date(day);
  const history=data.certificates[identity(account,day)]??[];
  const latest=history.at(-1);
  const current=version?history.find(row=>row.version===version):latest;
  demand(current,'certificate','没有这一版正式凭证',404);
  const expected=readingOf(data,account,day);
  const state=current.version!==latest.version?'replaced':
    current.status==='cancelled'?'cancelled':expected?.revision===current.reading.revision?'current':'review';
  return {packet:current,state,latest:latest.version};
}

export function historyOf(data,account,day) {
  from(customers,account,'用电户');
  date(day);
  return (data.certificates[identity(account,day)]??[]).slice().reverse().map(row=>({
    version:row.version,status:row.status,covered:row.covered,total:row.total,at:row.at,note:row.note,
    reading:row.reading.revision,
  }));
}

export function compare(data,account,day,first,last) {
  const before=certificate(data,account,day,count(first,'旧凭证',1)).packet;
  const after=certificate(data,account,day,count(last,'新凭证',1)).packet;
  demand(before.version!==after.version,'same-version','请选择不同凭证版本');
  const perHour=packet=>{
    const values=Array(24).fill(0);
    for(const portion of packet.allocations) values[portion.hour]+=portion.kwh;
    return values;
  };
  const a=perHour(before),b=perHour(after);
  const rows=a.flatMap((covered,hour)=>
    covered===b[hour]&&before.reading.load[hour]===after.reading.load[hour]?[]:[{
      hour,before:covered,after:b[hour],beforeLoad:before.reading.load[hour],afterLoad:after.reading.load[hour],
    }]);
  return {first,last,rows,covered:sum(b)-sum(a),consumption:after.total-before.total};
}
