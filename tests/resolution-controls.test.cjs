const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');

function cropBoxFromControls(width,height,formatVal,orientationVal,frameX,frameY,frameSize){
 let [rw,rh]=formatVal==='original'?[width,height]:formatVal.split(',').map(Number);
 if(formatVal!=='original' && orientationVal==='landscape')[rw,rh]=[rh,rw];
 const ratio=rw/rh;
 const zoom=1+Math.max(0,-frameSize)/100;
 const expand=Math.max(0,frameSize)/100;
 return {
  width:Math.max(1,Math.round(Math.min(width,height*ratio)/zoom*(1+expand))),
  height:Math.max(1,Math.round(Math.min(height,width/ratio)/zoom*(1+expand))),
 };
}

(async()=>{
 const records=new Map(),dimensions=new WeakMap(),jobs=[];
 let current=new Blob(['original']),saves=0,history=0,lastTool='',openCalls=0;
 dimensions.set(current,{width:1760,height:2376});
 const nodes=Object.fromEntries(['save','restore','status','crop'].map(k=>['#resolution-'+k,{}]));
 const panel={querySelector:id=>nodes[id]};
 const savedOpt={id:'saved-resolution-option',value:'',textContent:''};
 const format={value:'20,27',options:[{value:'20,27'}],append(el){this.options.push(el);}};
 const orientation={value:'portrait'};
 const frameX={value:'50',min:'0',max:'100'};
 const frameY={value:'50',min:'0',max:'100'};
 const frameSize={value:'0',min:'-150',max:'150'};
 const frameRotation={value:'0',min:'-180',max:'180'};
 const workspaceStatus={textContent:''};

 const db={transaction(){const t={objectStore(){return {put(value,key){records.set(key,structuredClone(value));const req={result:key};queueMicrotask(()=>t.oncomplete());return req;},get(key){const req={result:structuredClone(records.get(key))};queueMicrotask(()=>t.oncomplete());return req;}};}};return t;}};
 let failOnce=false,resets=0;
 const flakyDb={transaction(){if(failOnce){failOnce=false;const e=Error('closed');e.name='InvalidStateError';throw e;}return db.transaction();}};

 class Worker{postMessage({resizeJob}){jobs.push(resizeJob);const png=new Blob(['resized']);dimensions.set(png,{width:resizeJob.width,height:resizeJob.height});queueMicrotask(()=>this.onmessage({data:{png}}));}terminate(){}}
 const context=vm.createContext({
  Blob,URL,JSON,Number,Math,Error,Promise,Worker,
  document:{createElement:tag=>tag==='option'?savedOpt:panel,getElementById:id=>id==='saved-resolution-option'?savedOpt:({append(){}})},
  getEditDatabase:async()=>resets>0?db:flakyDb,
  resetEditDatabase:()=>{resets++;},
  editorBusy:false,selectionHistoryController:{blocked:()=>false},
  workspaceTab:'frame',workspaceHasPendingResult:()=>false,activeEditingBlob:()=>current,
  format,orientation,frameX,frameY,frameSize,frameRotation,workspaceStatus,
  before:{},after:{},framing:{hidden:true},frameImage:undefined,
  setSliderValue(input,v){input.min=String(Math.min(Number(input.min),v));input.max=String(Math.max(Number(input.max),v));input.value=String(v);},
  openFraming:async()=>{openCalls++;context.frameImage={};context.framing.hidden=false;},
  showFramePreview(){},
  sliderHoldControls:{sync(){}},
  createImageBitmap:async blob=>({...dimensions.get(blob),close(){}}),
  busy(value){context.editorBusy=value;},
  rememberWorkspaceChange(){history++;},
  setWorkingPhoto(blob){current=blob;},
  selectWorkspaceTool(t){lastTool=t;},
  saveLatestWork:async()=>{saves++;},
  syncWorkspaceView(){},
  modelWorkerCode:()=>''
 });
 const code=fs.readFileSync('resolution-controls.js','utf8');
 vm.runInContext(code,context);

 // Retry via resetEditDatabase on InvalidStateError
 failOnce=true;
 await nodes['#resolution-save'].onclick();
 assert.equal(resets,1,'Should retry once via resetEditDatabase on InvalidStateError');
 assert.equal(records.get('image-resolution-v1').width,1760);

 // Interpolated restore (cropOnly = false)
 current=new Blob(['AI edit']);dimensions.set(current,{width:1092,height:1474});
 const fresh=vm.createContext({...context});fresh.busy=v=>{fresh.editorBusy=v;};
 vm.runInContext(code,fresh);
 await nodes['#resolution-restore'].onclick();
 assert.equal(jobs.at(-1).cropOnly,false);
 assert.deepEqual(dimensions.get(current),{width:1760,height:2376});
 assert(history>0 && saves>0);
 assert.equal(records.get('image-resolution-v1').height,2376);
 assert.equal(lastTool,'frame','Interpolation should keep user on Encuadre to allow zooming');
 assert(nodes['#resolution-status'].textContent.includes('1760 × 2376'));

 // Non-destructive framing on LARGER photo (2000×2800 -> frame 1760×2376 without cutting)
 const jobsBeforeLarger=jobs.length;
 const largerPhoto=new Blob(['transparent borders']);dimensions.set(largerPhoto,{width:2000,height:2800});
 current=largerPhoto;
 nodes['#resolution-crop'].checked=true;fresh.workspaceTab='frame';fresh.workspaceHasPendingResult=()=>true;
 fresh.workspaceOutput=()=>{throw Error('No debe interpolar el encuadre pendiente');};
 await nodes['#resolution-restore'].onclick();
 assert.equal(jobs.length,jobsBeforeLarger,'Non-destructive cropOnly must NOT run worker crop');
 assert.equal(current,largerPhoto,'workingPhoto must remain uncut');
 assert.equal(lastTool,'frame');
 assert.equal(orientation.value,'portrait');
 assert.equal(format.value,'1760,2376');
 const largerBox=cropBoxFromControls(2000,2800,format.value,orientation.value,Number(frameX.value),Number(frameY.value),Number(frameSize.value));
 assert.deepEqual(largerBox,{width:1760,height:2376});
 assert(nodes['#resolution-status'].textContent.includes('sin cortar la foto'));

 // Non-destructive framing on SMALLER photo (1092×1474 -> expand frame to 1760×2376 without cutting)
 const smallerPhoto=new Blob(['smaller']);dimensions.set(smallerPhoto,{width:1092,height:1474});
 current=smallerPhoto;
 await nodes['#resolution-restore'].onclick();
 assert.equal(jobs.length,jobsBeforeLarger,'Non-destructive expand must NOT run worker');
 assert.equal(current,smallerPhoto,'workingPhoto must remain untouched');
 const smallerBox=cropBoxFromControls(1092,1474,format.value,orientation.value,Number(frameX.value),Number(frameY.value),Number(frameSize.value));
 assert.deepEqual(smallerBox,{width:1760,height:2376});

 // Landscape saved resolution (400×320) on 600×500 photo
 records.set('image-resolution-v1',{version:1,width:400,height:320});
 const landscapeSrc=new Blob(['landscape600']);dimensions.set(landscapeSrc,{width:600,height:500});
 current=landscapeSrc;
 await nodes['#resolution-restore'].onclick();
 assert.equal(current,landscapeSrc);
 assert.equal(orientation.value,'landscape');
 assert.equal(format.value,'320,400');
 const landscapeBox=cropBoxFromControls(600,500,format.value,orientation.value,Number(frameX.value),Number(frameY.value),Number(frameSize.value));
 assert.deepEqual(landscapeBox,{width:400,height:320});

 console.log('OK: guardado/recuperación resiliente, interpolación en Encuadre, y encuadre no destructivo exacto para fotos grandes, pequeñas y horizontales.');
})();
