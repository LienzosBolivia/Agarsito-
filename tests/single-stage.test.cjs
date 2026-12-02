const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
(async()=>{
 const records=new Map();
 const db={transaction(storeName,mode){
  assert.equal(storeName,'drafts');
  const transaction={objectStore(){return {
   put(value,key){assert.equal(mode,'readwrite');records.set(key,structuredClone(value));const request={result:key};queueMicrotask(()=>transaction.oncomplete());return request;},
   get(key){assert.equal(mode,'readonly');const request={result:structuredClone(records.get(key))};queueMicrotask(()=>transaction.oncomplete());return request;}
  };}};return transaction;
 }};
 const retouchJobs=[];
 const observers=[],workers=[],timers=[],outputs=[];let terminated=0,paintCount=0,sampleHasTransparency=false;
 class Node {
  constructor(tag='DIV'){this.tagName=tag;this.style={};this.children=[];this.width=1;this.height=1;this.disabled=false;}
  append(child){this.children.push(child);}
  setAttribute(){}
  removeAttribute(){}
  setPointerCapture(){}
  querySelector(selector){return this.nodes?.[selector];}
  getBoundingClientRect(){return {left:10,top:20,width:300,height:400};}
  getContext(){return {clearRect(){},drawImage(){},save(){},restore(){},beginPath(){},moveTo(){},lineTo(){},stroke(){},arc(){},fill(){paintCount++;},
   createImageData(w,h){return {data:new Uint8Array(w*h*4)};},putImageData(){},
   getImageData(x,y,w,h){const data=new Uint8Array(w*h*4);for(let i=3;i<data.length;i+=4)data[i]=255;if(sampleHasTransparency)data[3]=0;return {data};}};}
  async convertToBlob(){outputs.push([this.width,this.height]);return new Blob(['png']);}
  addEventListener(){}
 }
 const ids=['start','area','mode','brush','clear-area','reset','status','save','save-coordinates','load-coordinates','invert','delete'];
 const panel=new Node();panel.nodes=Object.fromEntries(ids.map(id=>['#object-'+id,new Node()]));
 panel.nodes['#object-mode'].value='paint';panel.nodes['#object-brush'].value='8';
 const image=new Node('IMG');image.naturalWidth=3000;image.naturalHeight=4000;image.src='blob:active';
 const view=new Node('FIGURE');view.nodes={img:image};
 const stage=new Node();stage.nodes={'.stage-view.is-active':view};stage.clientLeft=stage.clientTop=0;
 class Worker {constructor(url){this.export=String(url).startsWith('blob:');if(!this.export)workers.push(this);}postMessage(data){if(data.retouchJob){retouchJobs.push(data.retouchJob);queueMicrotask(()=>this.onmessage({data:{png:new Blob(['retouch'])}}));}else if(data.cutoutJob){outputs.push([image.naturalWidth,image.naturalHeight]);queueMicrotask(()=>this.onmessage({data:{png:new Blob(['export'])}}));}else this.message=data;}terminate(){if(!this.export)terminated++;}}
 class Observer {constructor(callback){this.callback=callback;observers.push(this);}observe(){}}
 const context=vm.createContext({console,Blob,URL,Uint8Array,Math,Number,Worker,stage,fetch:async()=>({blob:async()=>new Blob(['photo'])}),modelWorkerCode:()=>'',
  openEditDatabase:db,editDatabase:Promise.resolve(db),restoringDraft:false,workspaceStatus:new Node(),undoWorkspace:new Node(),redoWorkspace:new Node(),queueMicrotask,saveLatestWork(){},latestWork(){return {photo:context.workingPhoto,colors:[],strokes:[],eraseStrokes:[]};},recoverWork(){throw Error('Una acción SAM no debe recargar la foto');},editorBusy:false,eraseMode:false,workspaceTab:'cut',cutoutBlob:undefined,workingPhoto:new Blob(['photo']),
  document:{createElement:tag=>tag==='section'?panel:new Node(tag.toUpperCase()),getElementById:()=>new Node(),addEventListener(){}},
  OffscreenCanvas:class extends Node {constructor(w,h){super('CANVAS');this.width=w;this.height=h;}},
  MutationObserver:Observer,ResizeObserver:Observer,requestAnimationFrame:fn=>fn(),window:{addEventListener(){}},
  setTimeout:(fn,delay)=>timers.push({fn,delay}),createImageBitmap(){throw Error('No debe crear otra imagen completa');}
 });
 const historyCode=fs.readFileSync('index.html','utf8').split('let selectionHistoryController,pendingRecoveredSelection;')[1].split('function saveLatestWork(')[0];
 vm.runInContext('let selectionHistoryController,pendingRecoveredSelection;'+historyCode,context);
 vm.runInContext(fs.readFileSync('selection-mask.js','utf8').replaceAll('export function','function'),context);
 const code=fs.readFileSync('object-selector.js','utf8').replace(/^import .*\n/,'').replaceAll('import.meta.url',JSON.stringify('https://test/editor/object-selector.js'));
 vm.runInContext(code,context);
 assert(!panel.innerHTML.includes('<canvas'));assert(!panel.innerHTML.includes('object-stop'));assert(!panel.innerHTML.includes('object-full'));
 panel.nodes['#object-area'].onclick();assert.equal(workers.length,0,'El pincel no debe cargar la IA');
 const overlay=stage.children[0],canvas=overlay.children[0];
 assert.equal(canvas.width,768);assert.equal(canvas.height,1024);assert.equal(canvas.style.width,'300px');
 const event={clientX:100,clientY:100,pointerId:1,preventDefault(){}};
 canvas.onpointerdown(event);await canvas.onpointerup();assert(paintCount>0,'Pincel disponible antes de cargar');
 await panel.nodes['#object-start'].onclick();assert.equal(workers.length,1);
 assert.equal(panel.nodes['#object-start'].disabled,true);assert.equal(panel.nodes['#object-mode'].disabled,false);assert.equal(panel.nodes['#object-brush'].disabled,false);
 assert.equal(vm.runInContext('hasArea',context),true,'La carga conserva el área');
 const before=paintCount;canvas.onpointerdown(event);canvas.onpointermove(event);await canvas.onpointerup();assert(paintCount>before,'Pincel disponible durante carga');
 workers[0].onmessage({data:{ready:true}});
 panel.nodes['#object-mode'].value='1';canvas.onpointerdown(event);
 assert.equal(workers[0].message.points.length,1);
 const alpha=new Uint8Array(768*1024);alpha[100*768+100]=255;
 await workers[0].onmessage({data:{alpha,width:768,height:1024}});
 assert.deepEqual(outputs.at(-1),[3000,4000],'El PNG siempre conserva dimensiones originales');
 assert.equal(panel.nodes['#object-save'].hidden,false);
 const originalSelected=vm.runInContext('selectedMask().alpha.reduce((n,v)=>n+(v?1:0),0)',context);
 panel.nodes['#object-invert'].checked=true;await panel.nodes['#object-invert'].onchange();
 assert.equal(vm.runInContext('selectedMask().alpha[100*768+100]',context),0);
 assert.equal(vm.runInContext('selectedMask().alpha.reduce((n,v)=>n+(v?1:0),0)',context),768*1024-originalSelected);
 await context.undoWorkspace.onclick();assert.equal(panel.nodes['#object-invert'].checked,false);
 assert.equal(vm.runInContext('selectedMask().alpha[100*768+100]',context),255);
 await context.redoWorkspace.onclick();assert.equal(panel.nodes['#object-invert'].checked,true);
 await context.undoWorkspace.onclick();
 const workerTotal=workers.length;
 await context.undoWorkspace.onclick();
 assert.equal(vm.runInContext('points.length',context),0);
 assert.equal(vm.runInContext('!!mask',context),false);
 await context.redoWorkspace.onclick();
 assert.equal(vm.runInContext('points.length',context),1);
 assert.equal(vm.runInContext('mask.alpha[100*768+100]',context),255);
 assert.equal(workers.length,workerTotal,'Deshacer/Rehacer no vuelve a ejecutar ni cargar SAM');
 // Undo one entire brush stroke, then redo; a new stroke clears redo.
 await context.undoWorkspace.onclick();await context.undoWorkspace.onclick();
 await context.redoWorkspace.onclick();await context.undoWorkspace.onclick();
 panel.nodes['#object-mode'].value='paint';canvas.onpointerdown(event);await canvas.onpointerup();
 assert.equal(context.redoWorkspace.disabled,true);
 // Restore an AI result so the coordinate/download checks below continue normally.
 panel.nodes['#object-mode'].value='1';canvas.onpointerdown(event);
 await workers[0].onmessage({data:{alpha:new Uint8Array(alpha),width:768,height:1024}});

 await panel.nodes['#object-save-coordinates'].onclick();
 assert.equal(records.size,1);assert(records.has('object-selection-coordinates-v1'));
 const snapshot=records.get('object-selection-coordinates-v1');
 assert.equal(snapshot.photoWidth,3000);assert.equal(snapshot.photoHeight,4000);
 assert.equal(snapshot.alpha[100*768+100],255);
 records.set('latest',{photo:'otro avance'});
 panel.nodes['#object-save'].onclick({preventDefault(){throw Error('Descarga válida bloqueada');}});
 const cleanup=timers.find(t=>t.delay===0);assert(cleanup);cleanup.fn();
 assert.equal(terminated,1);assert.equal(overlay.style.display,'none');assert.equal(canvas.width,1);assert.equal(panel.nodes['#object-save'].hidden,true);
 assert.equal(vm.runInContext('modelReady || loadingModel || !!image || !!mask',context),false);
 // A new photo has no object; loading restores the shape without starting a worker.
 image.src='blob:photo-without-object';context.workingPhoto=new Blob(['edited']);
 const count=workers.length;
 await panel.nodes['#object-load-coordinates'].onclick();
 assert.equal(workers.length,count);
 assert.equal(vm.runInContext('mask.alpha[100*768+100]',context),255);
 assert.equal(vm.runInContext('mask.alpha.reduce((n,v)=>n+(v?1:0),0)',context),1);
 assert.deepEqual(outputs.at(-1),[3000,4000]);
 assert(records.has('object-selection-coordinates-v1'));
 // Same framing at a different resolution scales the saved mask.
 image.naturalWidth=1500;image.naturalHeight=2000;
 await panel.nodes['#object-load-coordinates'].onclick();
 assert.deepEqual(outputs.at(-1),[1500,2000]);
 image.naturalWidth=1600;image.naturalHeight=1600;
 await panel.nodes['#object-load-coordinates'].onclick();
 assert(panel.nodes['#object-status'].textContent.includes('otra proporción'));
 image.naturalWidth=3000;image.naturalHeight=4000;
 // Simulate a reload: a fresh module context reads the same persistent database.
 context.workspaceTab='frame';observers[0].callback();context.workspaceTab='cut';
 image.decode=async()=>{};
 const freshContext=vm.createContext({...context,before:image,busy(value){freshContext.editorBusy=value;},syncWorkspaceView(){},setWorkingPhoto(png){freshContext.workingPhoto=png;vm.runInContext('selectionHistoryController.clear()',freshContext);image.src='blob:retouched';}});
 vm.runInContext('let selectionHistoryController,pendingRecoveredSelection;'+historyCode,freshContext);
 vm.runInContext(fs.readFileSync('selection-mask.js','utf8').replaceAll('export function','function'),freshContext);
 vm.runInContext(code,freshContext);
 await panel.nodes['#object-load-coordinates'].onclick();
 assert.equal(vm.runInContext('mask.alpha[100*768+100]',freshContext),255);
 assert.equal(workers.length,count);
 panel.nodes['#object-area'].onclick();await panel.nodes['#object-start'].onclick();
 freshContext.workspaceTab='frame';observers[2].callback();assert.equal(terminated,2);assert.equal(vm.runInContext('!!mask',freshContext),true);
 freshContext.workspaceTab='cut';observers[2].callback();panel.nodes['#object-reset'].onclick();
 const workersBeforeManual=workers.length;
 panel.nodes['#object-mode'].value='manual';panel.nodes['#object-mode'].onchange();
 const manualOverlay=stage.children.at(-1),manualTarget=manualOverlay.children[0];
 manualTarget.onpointerdown(event);manualTarget.onpointermove(event);await manualTarget.onpointerup();
 assert.equal(workers.length,workersBeforeManual,'El recorte manual no carga un modelo');
 assert.equal(vm.runInContext('!!mask',freshContext),true);
 assert.equal(panel.nodes['#object-save'].hidden,false);
 assert.deepEqual(outputs.at(-1),[3000,4000]);
 assert.equal(vm.runInContext('manualCanvas.width',freshContext),1,'El lienzo temporal se libera al terminar el trazo');
 await freshContext.undoWorkspace.onclick();assert.equal(vm.runInContext('!!mask',freshContext),false);
 await freshContext.redoWorkspace.onclick();assert.equal(vm.runInContext('!!mask',freshContext),true);
 await panel.nodes['#object-save-coordinates'].onclick();
 panel.nodes['#object-reset'].onclick();
 await panel.nodes['#object-load-coordinates'].onclick();
 assert.equal(vm.runInContext('!!mask',freshContext),true);
 assert.equal(workers.length,workersBeforeManual);
 panel.nodes['#object-mode'].value='direct-erase';await panel.nodes['#object-mode'].onchange();
 manualTarget.onpointerdown(event);await manualTarget.onpointerup();
 assert.equal(retouchJobs.at(-1).mode,'erase');
 panel.nodes['#object-mode'].value='blend';await panel.nodes['#object-mode'].onchange();
 manualTarget.onpointerdown(event);manualTarget.onpointermove(event);await manualTarget.onpointerup();
 assert.equal(retouchJobs.at(-1).mode,'blend');assert.equal(retouchJobs.at(-1).stroke.length,2);
 assert.equal(freshContext.editorBusy,false);
 sampleHasTransparency=true;panel.nodes['#object-mode'].value='visible';await panel.nodes['#object-mode'].onchange();
 assert.equal(vm.runInContext('mask.alpha[0]',freshContext),0);assert.equal(vm.runInContext('mask.alpha[1]',freshContext),255);
 for(const t of timers.filter(t=>t.delay===60000))t.fn();
 console.log('OK: pincel y descarga; coordenadas persistentes tras descarga/cambio de foto/recarga, sin IA, escalado y validación de proporción.');
})();
