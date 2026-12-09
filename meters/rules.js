export const parks={ LIN:'林桥园区', JIANG:'江湾园区' };
export const customers={
  MILL:{ park:'LIN', title:'云梭织造' },
  DATA:{ park:'LIN', title:'新岸机房' },
  COLD:{ park:'JIANG', title:'南桥冷链' },
};
export const kinds={ wind:'风电', solar:'光伏', hydro:'水电' };
export const roles={ LI:'meter', XU:'purchase', ZHAO:'certifier' };

export class TicketError extends Error {
  constructor(code,message,status=422,detail) {
    super(message);
    this.code=code;
    this.status=status;
    this.detail=detail;
  }
}

export function demand(ok,code,message,status,detail) {
  if (!ok) throw new TicketError(code,message,status,detail);
}

export function code(value,label) {
  demand(typeof value==='string' && /^[A-Z0-9][A-Z0-9_-]{0,47}$/.test(value),
    'code',label+'编号无效');
  return value;
}

export function count(value,label,min=0,max=1_000_000) {
  demand(Number.isSafeInteger(value)&&value>=min&&value<=max,'count',label+'超出范围');
  return value;
}

export function note(value,label='办理说明',max=240) {
  demand(typeof value==='string'&&value.trim().length>0&&value.trim().length<=max,
    'note',label+'缺失或超过 '+max+' 字');
  return value.trim();
}

export function date(value) {
  demand(typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value),'date','请选择有效服务日');
  const timestamp=new Date(value+'T00:00:00Z');
  demand(!isNaN(+timestamp)&&timestamp.toISOString().slice(0,10)===value,'date','服务日不存在');
  return value;
}

export function from(table,id,label) {
  demand(typeof id==='string'&&Object.hasOwn(table,id),'unknown',label+'不存在',404);
  return table[id];
}

export function role(actor,duty) {
  demand(typeof actor==='string'&&Object.hasOwn(roles,actor)&&roles[actor]===duty,'role','此岗位不能办理',403);
}

export function slots(values,label) {
  demand(Array.isArray(values)&&values.length===24,'slots',label+'须有 24 个小时');
  return Array.from(values,(value,index)=>count(value,label+' '+index+' 时',0,500000));
}

export function sum(values) {
  return values.reduce((x,y)=>x+y,0);
}
