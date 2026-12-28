const resolutionPanel=document.createElement('section');
resolutionPanel.innerHTML=`<h2>Resolución original</h2>
<button id="resolution-save" type="button">Guardar resolución</button>
<label><input id="resolution-crop" type="checkbox"> Solo encuadrar, sin interpolar</label>
<button id="resolution-restore" type="button">Restaurar resolución</button>
<p id="resolution-status" role="status"></p>
<p>Guardá el ancho y alto originales antes de editar en otra IA. Sin la casilla, se interpola la imagen y luego podés hacer zoom en Encuadre. Con la casilla, se ajusta el encuadre a esa medida exacta <strong>sin cortar la foto</strong>, para que puedas mover, girar o hacer zoom y recién después tocar «Aplicar encuadre».</p>`;
document.getElementById('editor-panel-frame').append(resolutionPanel);
const resolutionSave=resolutionPanel.querySelector('#resolution-save');
const resolutionRestore=resolutionPanel.querySelector('#resolution-restore');
const resolutionCrop=resolutionPanel.querySelector('#resolution-crop');
const resolutionStatus=resolutionPanel.querySelector('#resolution-status');
let resolutionRunning=false;
const resolutionKey='image-resolution-v1';

async function resolveResolutionDb(){
 if(typeof getEditDatabase==='function') return getEditDatabase();
 return openEditDatabase || await editDatabase;
}
async function resolutionRecord(value){
 const run=async()=>{
  const db=await resolveResolutionDb();
  return new Promise((resolve,reject)=>{
   const transaction=db.transaction('drafts',value?'readwrite':'readonly');
   const store=transaction.objectStore('drafts'),request=value?store.put(value,resolutionKey):store.get(resolutionKey);
   transaction.oncomplete=()=>resolve(request.result);
   transaction.onerror=()=>reject(transaction.error || Error('No se pudo acceder a la resolución guardada.'));
   transaction.onabort=()=>reject(transaction.error || Error('No se pudo acceder a la resolución guardada.'));
  });
 };
 try{
  return await run();
 }catch(error){
  if((error?.name==='InvalidStateError' || error?.name==='AbortError') && typeof resetEditDatabase==='function'){
   resetEditDatabase();
   return run();
  }
  throw error;
 }
}
async function resolutionPhoto({ignoreFrame=false}={}){
 if(workspaceHasPendingResult() && !(ignoreFrame && workspaceTab==='frame')){
  const output=await workspaceOutput();return output.cutoutActive?output.cutout:output.photo;
 }
 return activeEditingBlob();
}
async function resolutionDimensions(photo){
 const image=await createImageBitmap(photo);
 try{return {width:image.width,height:image.height};}finally{image.close();}
}
function computeResolutionFrameSize(currentWidth,currentHeight,targetWidth,targetHeight){
 const ratio=targetWidth/targetHeight;
 const baseCropW=Math.min(currentWidth,currentHeight*ratio);
 const baseCropH=Math.min(currentHeight,currentWidth/ratio);
 const scale=targetWidth/Math.max(1e-9,baseCropW);
 const rawSize=scale<1?-100*(1/scale-1):100*(scale-1);
 const candidates=[
  Math.floor(rawSize*100)/100,
  Math.round(rawSize*100)/100,
  Math.ceil(rawSize*100)/100,
 ];
 let best=candidates[1],bestErr=Infinity;
 for(const val of candidates){
  const zoom=1+Math.max(0,-val)/100;
  const expand=Math.max(0,val)/100;
  const cw=Math.max(1,Math.round(baseCropW/zoom*(1+expand)));
  const ch=Math.max(1,Math.round(baseCropH/zoom*(1+expand)));
  const err=Math.abs(cw-targetWidth)+Math.abs(ch-targetHeight);
  if(err<bestErr){bestErr=err;best=val;}
 }
 return best;
}
function ensureSavedResolutionOption(selectEl,width,height){
 const value=Math.min(width,height)+','+Math.max(width,height);
 if(!selectEl) return value;
 let opt=typeof document.getElementById==='function'?document.getElementById('saved-resolution-option'):null;
 if(!opt && typeof document.createElement==='function'){
  opt=document.createElement('option');
  opt.id='saved-resolution-option';
  selectEl.append(opt);
 }
 if(opt){
  opt.value=value;
  opt.textContent='Resolución guardada ('+width+' × '+height+' px)';
 }
 return value;
}
function resolutionLock(value){resolutionRunning=value;resolutionSave.disabled=resolutionRestore.disabled=resolutionCrop.disabled=value;}
resolutionSave.onclick=async()=>{
 if(resolutionRunning || editorBusy || selectionHistoryController?.blocked())return;
 resolutionLock(true);busy(true);
 try{
  const photo=await resolutionPhoto();if(!photo)throw Error('Primero cargá la imagen original.');
  const dimensions=await resolutionDimensions(photo);
  await resolutionRecord({version:1,...dimensions});
  resolutionStatus.textContent='Resolución guardada: '+dimensions.width+' × '+dimensions.height+' px. Se conserva al cambiar de foto o cerrar el navegador.';
 }catch(e){resolutionStatus.textContent=e.message || String(e);}
 finally{resolutionLock(false);busy(false);}
};
resolutionRestore.onclick=async()=>{
 if(resolutionRunning || editorBusy || selectionHistoryController?.blocked())return;
 const cropOnly=resolutionCrop.checked;
 resolutionLock(true);rememberWorkspaceChange();busy(true);
 let task,url;
 try{
  const saved=await resolutionRecord();
  if(!saved)throw Error('Primero guardá la resolución de la imagen original.');
  if(saved.version!==1 || !Number.isInteger(saved.width) || !Number.isInteger(saved.height) || saved.width<1 || saved.height<1 || saved.width*saved.height>64000000 || Math.max(saved.width,saved.height)>16384)throw Error('La resolución guardada no es válida o supera los límites del editor.');
  const photo=await resolutionPhoto({ignoreFrame:cropOnly});if(!photo)throw Error('Cargá la imagen editada que querés ajustar.');
  const current=await resolutionDimensions(photo);
  if(current.width===saved.width && current.height===saved.height){resolutionStatus.textContent='La imagen ya tiene la resolución exacta: '+saved.width+' × '+saved.height+' px.';return;}
  if(cropOnly){
   // Non-destructive framing: keep workingPhoto uncut so the user can pan, rotate, or zoom before applying.
   const source=(typeof savedCutoutActive!=='undefined' && savedCutoutActive && typeof cutoutBlob!=='undefined' && cutoutBlob)?after:before;
   if(typeof openFraming==='function' && (typeof frameImage==='undefined' || !frameImage || (typeof framing!=='undefined' && framing.hidden))){
    await openFraming(source,'Resolución guardada');
   }
   const optionValue=ensureSavedResolutionOption(typeof format!=='undefined'?format:null,saved.width,saved.height);
   if(typeof format!=='undefined' && format) format.value=optionValue;
   if(typeof orientation!=='undefined' && orientation) orientation.value=saved.width>saved.height?'landscape':'portrait';
   if(typeof frameX!=='undefined' && frameX){frameX.min='0';frameX.max='100';}
   if(typeof frameY!=='undefined' && frameY){frameY.min='0';frameY.max='100';}
   const targetSize=computeResolutionFrameSize(current.width,current.height,saved.width,saved.height);
   if(typeof frameSize!=='undefined' && frameSize){
    const extent=Math.max(150,Math.ceil(Math.abs(targetSize)));
    frameSize.min=String(-extent);frameSize.max=String(extent);
   }
   if(typeof setSliderValue==='function'){
    if(typeof frameX!=='undefined' && frameX) setSliderValue(frameX,50);
    if(typeof frameY!=='undefined' && frameY) setSliderValue(frameY,50);
    if(typeof frameRotation!=='undefined' && frameRotation) setSliderValue(frameRotation,0);
    if(typeof frameSize!=='undefined' && frameSize) setSliderValue(frameSize,targetSize);
   }else{
    if(typeof frameX!=='undefined' && frameX) frameX.value='50';
    if(typeof frameY!=='undefined' && frameY) frameY.value='50';
    if(typeof frameRotation!=='undefined' && frameRotation) frameRotation.value='0';
    if(typeof frameSize!=='undefined' && frameSize) frameSize.value=String(targetSize);
   }
   if(typeof sliderHoldControls!=='undefined') sliderHoldControls?.sync?.();
   selectWorkspaceTool('frame');
   if(typeof showFramePreview==='function') showFramePreview();
   const msg='Encuadre ajustado a '+saved.width+' × '+saved.height+' px sin cortar la foto. Podés mover, girar o hacer zoom y luego tocar «Aplicar encuadre».';
   resolutionStatus.textContent=msg;
   if(typeof workspaceStatus!=='undefined' && workspaceStatus) workspaceStatus.textContent=msg;
   return;
  }
  const changedProportion=Math.abs(current.width/current.height-saved.width/saved.height)>Math.max(1/current.height,1/saved.height);
  resolutionStatus.textContent='Interpolando '+current.width+' × '+current.height+' → '+saved.width+' × '+saved.height+' px…'+(changedProportion?' Se ajustará también la proporción.':'');
  url=URL.createObjectURL(new Blob([modelWorkerCode('restore-worker')],{type:'text/javascript'}));task=new Worker(url,{type:'module'});
  const {png}=await new Promise((resolve,reject)=>{
   task.onmessage=({data})=>data.png?resolve(data):data.error?reject(Error(data.error)):null;
   task.onerror=()=>reject(Error('El navegador interrumpió el ajuste de resolución.'));
   task.postMessage({resizeJob:{photo,width:saved.width,height:saved.height,cropOnly:false}});
  });
  setWorkingPhoto(png,'Imagen con resolución restaurada',true);
  if(typeof openFraming==='function' && typeof before!=='undefined'){
   if(typeof format!=='undefined' && format) format.value='original';
   await openFraming(before,'Imagen con resolución restaurada');
   selectWorkspaceTool('frame');
  }else{
   selectWorkspaceTool('cut');
  }
  resolutionStatus.textContent='Resolución restaurada: '+saved.width+' × '+saved.height+' px.'+(changedProportion?' Se ajustó la proporción del lienzo completo.':'')+' Podés hacer zoom o ajustar el encuadre.';
 }catch(e){resolutionStatus.textContent=e.message || String(e);}
 finally{task?.terminate();if(url)URL.revokeObjectURL(url);resolutionLock(false);busy(false);await saveLatestWork();syncWorkspaceView();}
};
resolutionRecord().then(saved=>{if(saved && !resolutionRunning)resolutionStatus.textContent='Resolución guardada: '+saved.width+' × '+saved.height+' px.';}).catch(()=>{});
