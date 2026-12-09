import { createHash } from 'node:crypto';
import { customers,date,demand,from,kinds,sum } from '../meters/rules.js';
import { readingOf } from '../meters/readings.js';
import { availability,transferPool } from './purchase.js';

export function currentPlan(data,account,day,kind=null,now=null) {
  const customer=from(customers,account,'用电户');
  date(day);
  if(kind!==null) from(kinds,kind,'电源类别');
  const reading=readingOf(data,account,day);
  demand(reading,'reading-missing','该客户当日计量尚未收录',409);
  const lots=[...availability(data,customer.park,day,account,now),
    ...transferPool(data,customer.park,day,account,now)].filter(row=>!kind||row.kind===kind);
  const allocations=[];
  const hours=reading.load.map((load,hour)=>{
    let balance=load;
    const used=[];
    for(const lot of lots) {
      if(!balance) break;
      const kwh=Math.min(balance,lot.remain[hour]);
      if(!kwh) continue;
      const portion=lot.transfer?{transfer:lot.id,kind:lot.kind,hour,kwh}:{lot:lot.id,kind:lot.kind,hour,kwh};
      allocations.push(portion);
      used.push(portion);
      balance-=kwh;
    }
    return {hour,load,covered:load-balance,unmatched:balance,used};
  });
  const covered=sum(hours.map(row=>row.covered));
  const total=sum(reading.load);
  const certificateVersion=(data.certificates[account+'/'+day]??[]).length;
  const fingerprint=createHash('sha256').update(JSON.stringify({
    account,day,kind,revision:reading.revision,document:reading.document,certificateVersion,allocations,
  })).digest('hex');
  return {account,day,park:customer.park,kind,reading,hours,allocations,covered,total,
    unmatched:total-covered,certificateVersion,fingerprint};
}
