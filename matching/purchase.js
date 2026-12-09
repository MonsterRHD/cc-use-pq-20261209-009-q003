import { code,date,from,parks,kinds,slots,note,demand,sum } from '../meters/rules.js';

export function registerLot(data,input,at) {
  const id=code(input.id,'采购批次');
  demand(!data.lots[id],'lot-exists','已收录该采购凭证',409);
  from(parks,input.park,'园区');
  from(kinds,input.kind,'电源类别');
  const day=date(input.day);
  const amount=slots(input.amount,'可核采购量');
  demand(sum(amount)>0,'empty-lot','采购凭证须有正份额');
  const lot={id,park:input.park,kind:input.kind,day,amount,supplier:note(input.supplier,'供应方',80),at};
  data.lots[id]=lot;
  return lot;
}

export function lotsFor(data,park,day) {
  from(parks,park,'园区');
  date(day);
  return Object.values(data.lots).filter(row=>row.park===park&&row.day===day)
    .sort((a,b)=>a.id.localeCompare(b.id));
}

export function latestByAccount(data,day) {
  return Object.values(data.certificates).map(stack=>stack.at(-1)).filter(row=>row.day===day);
}

export function isLive(transfer,now) {
  return transfer.status==='active'&&(now===null||now===undefined||transfer.until>now);
}

export function redeemedByHour(data,transfer,exclude) {
  const redeemed=Array(24).fill(0);
  for(const packet of latestByAccount(data,transfer.day)) {
    if(packet.status!=='issued'||packet.account===exclude||packet.park!==transfer.toPark) continue;
    for(const row of packet.allocations) {
      if(row.transfer===transfer.id) redeemed[row.hour]+=row.kwh;
    }
  }
  return redeemed;
}

function transferDeductions(data,lotId,exclude,now) {
  const deducted=Array(24).fill(0);
  for(const transfer of Object.values(data.transfers??{})) {
    if(transfer.lot!==lotId) continue;
    const share=isLive(transfer,now)?transfer.hours:redeemedByHour(data,transfer,exclude);
    for(let hour=0;hour<24;hour++) deducted[hour]+=share[hour];
  }
  return deducted;
}

export function availability(data,park,day,exclude,now=null) {
  const results=lotsFor(data,park,day).map(lot=>({...lot,remain:lot.amount.slice()}));
  const map=new Map(results.map(lot=>[lot.id,lot]));
  for(const packet of latestByAccount(data,day)) {
    if(packet.account===exclude||packet.status!=='issued') continue;
    for(const row of packet.allocations) {
      if(row.transfer) continue;
      const lot=map.get(row.lot);
      if(!lot) continue;
      lot.remain[row.hour]-=row.kwh;
      demand(lot.remain[row.hour]>=0,'negative-quota','采购凭证超出可用份额',500);
    }
  }
  for(const lot of results) {
    const deducted=transferDeductions(data,lot.id,exclude,now);
    for(let hour=0;hour<24;hour++) {
      lot.remain[hour]-=deducted[hour];
      demand(lot.remain[hour]>=0,'negative-quota','采购凭证超出可用份额',500);
    }
  }
  return results;
}

export function transferPool(data,park,day,exclude,now=null) {
  from(parks,park,'园区');
  date(day);
  return Object.values(data.transfers??{})
    .filter(row=>row.toPark===park&&row.day===day&&isLive(row,now))
    .sort((a,b)=>a.id.localeCompare(b.id))
    .map(row=>{
      const redeemed=redeemedByHour(data,row,exclude);
      return {id:row.id,transfer:true,lot:row.lot,kind:row.kind,park,day,
        amount:row.hours.slice(),remain:row.hours.map((v,h)=>v-redeemed[h]),
        supplier:parks[row.fromPark],until:row.until,at:row.at};
    });
}

export function purchaseBalances(data,park,day,now=null) {
  return availability(data,park,day,undefined,now).map(lot=>({...lot,
    purchased:sum(lot.amount),available:sum(lot.remain),used:sum(lot.amount)-sum(lot.remain)}));
}
