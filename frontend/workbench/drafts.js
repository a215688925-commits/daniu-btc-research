(function(root, factory) {
  'use strict';
  const api=factory(root);
  if(typeof module==='object' && module.exports) module.exports=api;
  else root.DaniuDrafts=api;
})(typeof window!=='undefined'?window:globalThis,function(root) {
  'use strict';
  // Manual simulation drafts only. No snapshot, account access, network or Journal writes.
  const KEY='daniu.workbench.drafts.v1';
  const VERSION='daniu-workbench-drafts/v1';
  const MAX_DRAFTS=50;
  const fail=message=>{throw new Error(message);};
  const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
  function text(value,max,label,required=false) {
    if(typeof value!=='string' || value.length>max || (required && !value.trim())) fail(label+'格式无效或过长');
    return value;
  }
  function jsonValue(value,depth=0) {
    if(depth>10) fail('草案结构过深');
    if(value===null || typeof value==='boolean') return value;
    if(typeof value==='number') {if(!Number.isFinite(value)) fail('草案含无效数字');return value;}
    if(typeof value==='string') return text(value,5000,'草案文字');
    if(Array.isArray(value)) {if(value.length>100) fail('草案列表过长');return value.map(v=>jsonValue(v,depth+1));}
    if(!object(value)) fail('草案只能保存普通 JSON 数据');
    const entries=Object.entries(value);
    if(entries.length>100) fail('草案字段过多');
    return Object.fromEntries(entries.map(([key,v])=>{
      if(['__proto__','constructor','prototype'].includes(key)) fail('草案字段无效');
      text(key,100,'字段名',true);return [key,jsonValue(v,depth+1)];
    }));
  }
  function validate(record) {
    if(!object(record) || record.kind!=='SIMULATION_PLAN_DRAFT') fail('草案类型不匹配');
    const id=text(record.id,100,'草案编号',true);
    const title=text(record.title,80,'标题',true).trim();
    const note=text(record.note,4000,'备注');
    const createdAt=text(record.createdAt,40,'记录时间',true);
    if(!Number.isFinite(Date.parse(createdAt))) fail('记录时间无效');
    const sourceMode=text(record.sourceMode,40,'来源模式',true);
    if(!object(record.inputs) || !object(record.calculation) || record.calculation.simulation_only!==true || record.calculation.ok!==true) fail('只能保存计算有效的模拟计划');
    const clean={kind:'SIMULATION_PLAN_DRAFT',id,title,note,createdAt,sourceMode,inputs:jsonValue(record.inputs),calculation:jsonValue(record.calculation)};
    if(JSON.stringify(clean).length>30000) fail('单条草案过大');
    return clean;
  }
  function createStore(storage,options={}) {
    const now=options.now || (()=>new Date().toISOString());
    const id=options.id || (()=>root.crypto?.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
    function getStorage() {
      try {const s=storage || root.localStorage;if(!s) fail('当前浏览器不支持本地草案');return s;}
      catch(_) {return fail('本地存储不可用；请导出或保留输入后再试');}
    }
    function list() {
      let raw;
      try {raw=getStorage().getItem(KEY);} catch(_) {return fail('无法读取本地草案；未覆盖已有记录');}
      if(raw===null) return [];
      if(typeof raw!=='string' || raw.length>1600000) fail('本地草案格式异常；未覆盖已有记录');
      let envelope;
      try {envelope=JSON.parse(raw);} catch(_) {return fail('本地草案无法解析；未覆盖已有记录');}
      if(!object(envelope) || envelope.schema_version!==VERSION || envelope.kind!=='SIMULATION_PLAN_DRAFTS' || !Array.isArray(envelope.drafts) || envelope.drafts.length>MAX_DRAFTS) fail('本地草案版本或格式不匹配；未覆盖已有记录');
      const drafts=envelope.drafts.map(validate);
      if(new Set(drafts.map(d=>d.id)).size!==drafts.length) fail('本地草案编号重复；未覆盖已有记录');
      return drafts;
    }
    function write(drafts) {
      const payload=JSON.stringify({schema_version:VERSION,kind:'SIMULATION_PLAN_DRAFTS',drafts});
      try {getStorage().setItem(KEY,payload);} catch(_) {fail('保存失败：本地存储不可用或空间不足，已有草案未替换');}
    }
    function save(draft) {
      if(!object(draft)) fail('缺少模拟草案');
      const drafts=list();
      if(drafts.length>=MAX_DRAFTS) fail('最多保存 50 条草案，请先导出或删除不需要的记录');
      const record=validate({kind:'SIMULATION_PLAN_DRAFT',id:id(),createdAt:now(),title:draft.title,note:draft.note??'',inputs:draft.inputs,calculation:draft.calculation,sourceMode:draft.sourceMode || 'manual'});
      if(drafts.some(d=>d.id===record.id)) fail('草案编号冲突，请重试');
      write([record,...drafts]);return record;
    }
    function remove(id) {
      const drafts=list();const next=drafts.filter(d=>d.id!==id);
      if(next.length===drafts.length) return false;
      write(next);return true;
    }
    function exportAll() {
      return JSON.stringify({schema_version:VERSION,kind:'SIMULATION_PLAN_DRAFTS',exported_at:now(),notice:'人工模拟计划草案；不是实盘成交、交易建议或收益证明；仅在本浏览器保存。',drafts:list()},null,2);
    }
    return Object.freeze({list,save,remove,exportAll});
  }
  const local=createStore();
  return Object.freeze({KEY,VERSION,MAX_DRAFTS,createStore,...local});
});
