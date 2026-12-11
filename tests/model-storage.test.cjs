const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {webcrypto}=require('node:crypto');
function context(extra={}){
 const events=[];
 const c=vm.createContext({Response,Headers,Blob,URL,Uint8Array,ArrayBuffer,crypto:webcrypto,
  performance,setInterval,clearInterval,postMessage:data=>events.push(data),...extra});
 vm.runInContext(fs.readFileSync('model-cache.js','utf8'),c);
 vm.runInContext(fs.readFileSync('storage-protection.js','utf8'),c);
 return {c,events};
}
function idb(){
 const files=new Map();
 return {files,open(){
  const req={};queueMicrotask(()=>{
   req.result={close(){},transaction(){
    const tx={};tx.objectStore=()=>Object.fromEntries(['get','put','delete'].map(action=>[action,(value,key)=>{
     const r={};queueMicrotask(()=>{
      if(action==='get')r.result=files.get(value);
      if(action==='put')files.set(key,value);
      if(action==='delete')files.delete(value);
      tx.oncomplete();
     });return r;
    }]));return tx;
   }};req.onsuccess();
  });return req;
 }};
}
function verified(c){
 const html=fs.readFileSync('index.html','utf8');
 vm.runInContext(html.slice(html.indexOf('async function loadVerifiedModel('),html.indexOf('\nfunction fsrcnnLuma')),c);
}
const bytes=new TextEncoder().encode('verified ONNX fixture');
async function hash(){return Buffer.from(await webcrypto.subtle.digest('SHA-256',bytes)).toString('hex');}
test('persist granted, declined, unsupported, exception and installed container',async()=>{
 const {c}=context();let calls=0;
 const nav={standalone:true,storage:{persisted:async()=>false,persist:async()=>{calls++;return true;},estimate:async()=>({usage:2,quota:10})}};
 const protection=c.createStorageProtection(nav,{});
 const states=await Promise.all([protection.request(),protection.request()]);
 assert.equal(calls,1);assert.equal(states[0].persistent,true);assert.equal(states[0].standalone,true);
 nav.storage.persist=async()=>false;assert.equal((await protection.request()).persistent,false);
 nav.storage.persist=async()=>{throw Error('denied');};assert.equal((await protection.request()).persistent,null);
 const unsupported=await c.createStorageProtection({},{}).request();assert.equal(unsupported.supported,false);
 nav.storage.persisted=async()=>true;await protection.request();assert.equal(calls,1);
});
test('verified cache hit uses previous cache without fetching',async()=>{
 const {c}=context({caches:{open:async name=>{assert.equal(name,'agarsito-verified-models-v1');return {match:async()=>new Response(bytes)};}},fetch:()=>{throw Error('unexpected network');}});
 verified(c);assert.equal(Buffer.from(await c.loadVerifiedModel('https://models.test/a',await hash())).toString(),Buffer.from(bytes).toString());
});
test('with progress callback, loader waits for committed write before returning',async()=>{
 let finish,settled=false,fetches=0;
 const saved=new Map();
 const {c}=context({caches:{open:async()=>({match:async key=>saved.get(key)?.clone(),put:async(key,response)=>{await new Promise(r=>{finish=r;});saved.set(key,response);}})},fetch:async()=>{fetches++;return new Response(bytes);}});
 verified(c);const expected=await hash();
 const loading=c.loadVerifiedModel('https://models.test/a',expected,()=>{}).then(()=>{settled=true;});
 while(!finish)await new Promise(r=>setImmediate(r));
 assert.equal(settled,false);finish();await loading;
 await c.loadVerifiedModel('https://models.test/a',expected);assert.equal(fetches,1);
});
test('Cache failure falls back to IndexedDB and survives a fresh cache instance',async()=>{
 const database=idb();let fetches=0;
 const {c,events}=context({indexedDB:database,caches:{open:async()=>{throw Error('Cache unavailable');}},fetch:async()=>{fetches++;return new Response(bytes);}});
 verified(c);const expected=await hash();
 await c.loadVerifiedModel('https://models.test/a',expected,()=>{});
 assert.equal(database.files.size,1);assert.equal(events.at(-1).modelStorage.state,'saved');
 await c.loadVerifiedModel('https://models.test/a',expected);assert.equal(fetches,1);
});
test('quota/storage failures warn and still allow this session to use the model',async()=>{
 const {c,events}=context({caches:{open:async()=>{throw Error('denied');}},fetch:async()=>new Response(bytes)});
 verified(c);assert.ok(await c.loadVerifiedModel('https://models.test/a',await hash(),()=>{}));
 assert.equal(events.at(-1).modelStorage.state,'warning');
});
test('corrupt saved model is replaced; corrupt network data is never stored',async()=>{
 let writes=0,deletes=0;
 const {c}=context({caches:{open:async()=>({match:async()=>new Response('bad'),delete:async()=>{deletes++;},put:async()=>{writes++;}})},fetch:async()=>new Response(bytes)});
 verified(c);await c.loadVerifiedModel('https://models.test/a',await hash());assert.equal(writes,1);assert.equal(deletes,1);
 c.fetch=async()=>new Response('also bad');await assert.rejects(c.loadVerifiedModel('https://models.test/a',await hash()));assert.equal(writes,1);
});
test('both entry points include standalone manifest and serialized cache helpers',()=>{
 for(const prefix of ['','docs/']){
  const html=fs.readFileSync(prefix+'index.html','utf8');assert.match(html,/helpers=\[createModelCache,loadVerifiedModel/);
  assert.match(html,/rel="manifest"/);assert.match(html,/consumeModelStorage\(data\)/);
  const manifest=JSON.parse(fs.readFileSync(prefix+'manifest.webmanifest'));assert.equal(manifest.display,'standalone');
  for(const icon of manifest.icons)assert.ok(fs.existsSync(prefix+icon.src));
  assert.match(fs.readFileSync(prefix+'object-selector-worker.js','utf8'),/useCustomCache=true/);
 }
});
test('service worker keeps model caches, serves offline shell, and preserves isolation',async()=>{
 const handlers={},stores=new Map();let offline=false;
 const cacheFor=name=>{if(!stores.has(name))stores.set(name,new Map());const store=stores.get(name);return {
  addAll:async urls=>{for(const url of urls)store.set(url,new Response('shell',{headers:{'content-type':url.endsWith('.js')?'text/javascript':'text/html'}}));},
  match:async key=>store.get(key)?.clone(),put:async(key,value)=>store.set(key,value)
 };};
 stores.set('agarsito-verified-models-v1',new Map());stores.set('transformers-cache',new Map());
 stores.set('agarsito-shell-/editor/-v0',new Map());
 stores.set('agarsito-shell-/another/-v0',new Map());
 const c=vm.createContext({URL,Response,Headers,Set,
  self:{registration:{scope:'https://app.test/editor/'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>{},clients:{claim:async()=>{}}},
  caches:{open:async name=>cacheFor(name),keys:async()=>[...stores.keys()],delete:async name=>stores.delete(name)},
  fetch:async()=>{if(offline)throw Error('offline');return new Response('fresh',{headers:{'content-type':'text/html'}});}
 });
 vm.runInContext(fs.readFileSync('lama-isolation-sw.js','utf8'),c);
 let task;handlers.install({waitUntil:p=>task=p});await task;
 handlers.activate({waitUntil:p=>task=p});await task;
 assert.ok(stores.has('agarsito-verified-models-v1'));assert.ok(stores.has('transformers-cache'));
 assert.ok(stores.has('agarsito-shell-/another/-v0'));assert.equal(stores.has('agarsito-shell-/editor/-v0'),false);
 const navigate=async()=>{let result;handlers.fetch({request:{method:'GET',url:'https://app.test/editor/?v=test',mode:'navigate'},respondWith:p=>result=p});return await result;};
 let response=await navigate();assert.equal(await response.text(),'fresh');assert.equal(response.headers.get('Cross-Origin-Opener-Policy'),'same-origin');
 offline=true;response=await navigate();assert.equal(await response.text(),'fresh');assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'),'credentialless');
 let intercepted=false;handlers.fetch({request:{method:'GET',url:'https://models.test/file.onnx'},respondWith:()=>intercepted=true});assert.equal(intercepted,false);
});
