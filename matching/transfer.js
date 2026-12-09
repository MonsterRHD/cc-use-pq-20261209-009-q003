import { code,date,demand,from,note,parks,slots,sum } from '../meters/rules.js';
import { availability,isLive,redeemedByHour } from './purchase.js';

function moment(value,label) {
  demand(typeof value==='string'&&!Number.isNaN(Date.parse(value)),'date',label+'无效');
  return new Date(value).toISOString();
}

export function approveTransfer(data,input,at) {
  const id=code(input.id,'调剂授权');
  demand(!data.transfers[id],'transfer-exists','已收录该调剂授权',409);
  const lot=data.lots[code(input.lot,'采购凭证')];
  demand(lot,'unknown','采购凭证不存在',404);
  date(input.day);
  demand(input.day===lot.day,'day-mismatch','调剂日期须与采购凭证一致');
  from(parks,input.toPark,'受让园区');
  demand(input.toPark!==lot.park,'same-park','调剂须面向另一园区');
  const hours=slots(input.hours,'调剂量');
  demand(sum(hours)>0,'empty-transfer','调剂授权须有正份额');
  const until=moment(input.until,'调剂截止时刻');
  demand(until>at,'until-past','调剂截止时刻须晚于当前办理时间');
  const remain=availability(data,lot.park,lot.day,undefined,at).find(row=>row.id===lot.id).remain;
  for(let hour=0;hour<24;hour++) {
    demand(hours[hour]<=remain[hour],'transfer-over','调剂超出该小时可办余量（含待复核占用）');
  }
  const transfer={id,lot:lot.id,fromPark:lot.park,toPark:input.toPark,day:lot.day,kind:lot.kind,
    hours,until,note:note(input.note),actor:input.actor,at,status:'active',recalledAt:null,recallNote:null};
  data.transfers[id]=transfer;
  return transfer;
}

export function recallTransfer(data,input,at) {
  const transfer=data.transfers[code(input.id,'调剂授权')];
  demand(transfer,'unknown','调剂授权不存在',404);
  demand(transfer.status==='active','transfer-closed','该调剂授权已收回',409);
  transfer.status='recalled';
  transfer.recalledAt=at;
  transfer.recallNote=note(input.note);
  const redeemed=sum(redeemedByHour(data,transfer));
  return {transfer,redeemed,returned:sum(transfer.hours)-redeemed};
}

export function transferView(data,park,day,now=null) {
  from(parks,park,'园区');
  date(day);
  return Object.values(data.transfers??{})
    .filter(row=>row.day===day&&(row.fromPark===park||row.toPark===park))
    .sort((a,b)=>a.id.localeCompare(b.id))
    .map(row=>{
      const out=row.fromPark===park;
      const live=isLive(row,now);
      const authorized=sum(row.hours);
      const redeemed=sum(redeemedByHour(data,row));
      return {id:row.id,direction:out?'out':'in',otherPark:out?row.toPark:row.fromPark,
        lot:row.lot,kind:row.kind,hours:authorized,redeemed,
        pending:live?authorized-redeemed:0,returned:live?0:authorized-redeemed,
        status:live?'live':row.status==='recalled'?'recalled':'expired',
        until:row.until,at:row.at,actor:row.actor,note:row.note,
        recalledAt:row.recalledAt,recallNote:row.recallNote};
    });
}
