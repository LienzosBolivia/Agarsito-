const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const records=new Map(),dimensions=new WeakMap(),jobs=[];let current=new Blob(['original']),saves=0,history=0;
 dimensions.set(current,{width:1760,height:2376});
 const nodes=Object.fromEntries(['save','restore','status','crop'].map(k=>['#resolution-'+k,{}]));
 const panel={querySelector:id=>nodes[id]};
 const db={transaction(){const t={objectStore(){return {put(value,key){records.set(key,structuredClone(value));const req={result:key};queueMicrotask(()=>t.oncomplete());return req;},get(key){const req={result:structuredClone(records.get(key))};queueMicrotask(()=>t.oncomplete());return req;}};}};return t;}};
 class Worker{postMessage({resizeJob}){jobs.push(resizeJob);const png=new Blob(['resized']);dimensions.set(png,{width:resizeJob.width,height:resizeJob.height});queueMicrotask(()=>this.onmessage({data:{png}}));}terminate(){}}
 const context=vm.createContext({Blob,URL,JSON,Number,Math,Error,Promise,Worker,document:{createElement:()=>panel,getElementById:()=>({append(){}})},openEditDatabase:db,editDatabase:Promise.resolve(db),editorBusy:false,selectionHistoryController:{blocked:()=>false},workspaceHasPendingResult:()=>false,activeEditingBlob:()=>current,
  createImageBitmap:async blob=>({...dimensions.get(blob),close(){}}),busy(value){context.editorBusy=value;},rememberWorkspaceChange(){history++;},setWorkingPhoto(blob){current=blob;},selectWorkspaceTool(){},saveLatestWork:async()=>{saves++;},syncWorkspaceView(){},modelWorkerCode:()=>''});
 const code=fs.readFileSync('resolution-controls.js','utf8');vm.runInContext(code,context);
 await nodes['#resolution-save'].onclick();assert.equal(records.get('image-resolution-v1').width,1760);
 current=new Blob(['AI edit']);dimensions.set(current,{width:1092,height:1474});
 // A fresh page/module context retains the original dimensions.
 const fresh=vm.createContext({...context});fresh.busy=v=>{fresh.editorBusy=v;};vm.runInContext(code,fresh);
 await nodes['#resolution-restore'].onclick();
 assert.deepEqual(dimensions.get(current),{width:1760,height:2376});assert(history>0 && saves>0);
 assert.equal(records.get('image-resolution-v1').height,2376);
 assert(nodes['#resolution-status'].textContent.includes('1760 × 2376'));
 current=new Blob(['transparent borders']);dimensions.set(current,{width:2000,height:2800});
 nodes['#resolution-crop'].checked=true;fresh.workspaceTab='frame';fresh.workspaceHasPendingResult=()=>true;
 fresh.workspaceOutput=()=>{throw Error('No debe interpolar el encuadre pendiente');};
 await nodes['#resolution-restore'].onclick();
 assert.equal(jobs.at(-1).cropOnly,true);assert.deepEqual(dimensions.get(current),{width:1760,height:2376});
 assert(nodes['#resolution-status'].textContent.includes('sin cambiar el tamaño de los píxeles'));
 console.log('OK: guardado independiente, recuperación tras recarga, restauración de imagen IA, historial y guardado automático.');
})();
