const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const src = fs.readFileSync('app.js','utf8');
const files = new Map(), local = new Map();
let row, fail = false, next;
const storage = {
  async upload(path,blob) {
    if (fail && path.endsWith('-1')) return {error: Error('offline')};
    files.set(path,blob);
    if (next) { const fn=next; next=null; fn(); }
    return {};
  },
  async remove(paths) { paths.forEach(path=>files.delete(path)); },
  async download(path) { return {data:files.get(path)}; }
};
const table = {
  select(){return this},eq(){return this},async maybeSingle(){return {data:row}},
  insert(value){assert(!row);row=value;return this},
  update(value){assert(row);row=value;return this},async single(){return {data:row}}
};
const owner={id:'alice'};
const ctx=vm.createContext({
  Blob,File,TextEncoder,crypto,accountUser:owner,
  accountClient:{schema:()=>({from:()=>table}),storage:{from:()=>storage}},
  localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v)},
  navigator:{onLine:true},renderCases(){},refreshAccountCases(){},showToast(){},setAccountStatus(){},
  caseDatabaseAction:async()=>record
});
vm.runInContext(src.slice(src.indexOf('const caseArchiveMagic'),src.indexOf("document.querySelector('#exportCase').addEventListener"))+
  src.slice(src.indexOf('let cloudListSerial'),src.indexOf("window.addEventListener('online', resumeCaseSync"))+
  'globalThis.states=syncStates;',ctx);
let record={id:'test',name:'A',syncRevision:'1',captures:[],videos:[],versions:[]};
async function run(){
  ctx.queueCaseSync(record.id);
  while(ctx.states.get(record.id)?.running) await new Promise(r=>setImmediate(r));
}
(async()=>{
  ctx.accountUser=null;await run();assert(!row);
  ctx.accountUser=owner;await run();assert.equal(files.size,1);
  const original=row.archive_key;
  const ply=new File(['ply',new Uint8Array(51000000),'end'],'scene.ply');
  record={...record,syncRevision:'2',versions:[{file:ply,meshFile:new File(['mesh'],'mesh.ply'),inspection:{notes:'test',snapshots:[new Blob(['image'])]}}]};
  fail=true;await run();assert.equal(row.archive_key,original);assert.equal(files.size,1);
  fail=false;await run();assert.equal(files.size,7);
  const restored=await ctx.readCaseArchive(await ctx.downloadArchive(owner,row));
  const result=restored.versions[0];
  assert.equal(result.file.size,ply.size);
  assert.equal(await result.file.slice(-3).text(),'end');
  assert.equal(await result.meshFile.text(),'mesh');
  assert.equal(await result.inspection.snapshots[0].text(),'image');
  record={...record,syncRevision:'3',name:'B',versions:[]};
  next=()=>{record={...record,syncRevision:'4',name:'C'};ctx.queueCaseSync(record.id)};
  await run();assert.equal(row.name,'C');assert.equal(files.size,1);
  row.archive_key='remote-change';record={...record,syncRevision:'5'};await run();
  assert.equal(row.archive_key,'remote-change');assert.match(ctx.syncLabel(record),/differs/);
  console.log('PASS guest, create, failed part, retry, large PLY, mesh, snapshot, rapid edits and conflict');
})().catch(e=>{console.error(e);process.exitCode=1});
