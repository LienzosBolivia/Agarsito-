import {clipSelection,restrictExclusion,invertSelection} from './selection-mask.js?v=3';
const panel=document.createElement('section');
panel.innerHTML=`<h2>Seleccionar objeto con IA</h2>
<p>Tocá el objeto y SlimSAM detectará su contorno. Añadí toques para afinarlo. La foto se procesa en este navegador; el modelo se descarga al primer uso.</p>
<button id="object-area">Delimitar con pincel</button>
<button id="object-start">Cargar modelo IA</button>
<label>Tipo de toque <select id="object-mode"><option value="1" selected>Incluir</option><option value="0">Excluir</option><option value="paint">Pincel · zona permitida</option><option value="erase">Pincel · borrar zona</option><option value="manual">Pincel de recorte manual · sin IA</option><option value="manual-erase">Borrar recorte manual · sin IA</option><option value="visible">Seleccionar todo sin transparencia</option><option value="direct-erase">Borrador directo · transparente</option><option value="blend">Integrar unión · pincel suave</option></select></label>
<p>Con el pincel de recorte manual, todo lo pintado se selecciona directamente, sin cargar la IA. Para pintar: tocá dos veces rápido en el mismo punto y mantené sin soltar (así podés hacer zoom con dos dedos).</p>
<label>Tamaño de pincel <input id="object-brush" type="range" min="1" max="30" value="8"> %</label>
<button id="object-clear-area" disabled>Quitar límite de área</button>
<p>Pintá toda la zona permitida (por ejemplo, el traje). Después elegí Incluir y tocá el objeto: la IA seleccionará solamente dentro de lo pintado. Azul: área permitida. Verde: selección final.</p>
<button id="object-delete" type="button" disabled>Eliminar área seleccionada</button>
<label><input id="object-invert" type="checkbox" disabled> Invertir selección</label>
<button id="object-reset" disabled>Nueva selección</button>
<div style="display:flex;gap:5px;flex-wrap:wrap">
<button id="object-save-coordinates" type="button" style="font-size:.72rem;padding:.3rem .45rem" disabled>Guardar coordenadas</button>
<button id="object-load-coordinates" type="button" style="font-size:.72rem;padding:.3rem .45rem">Cargar coordenadas</button>
</div>
<p id="object-status" role="status"></p>

<a id="object-save" download="objeto-transparente.png" hidden>Descargar parte seleccionada · PNG</a>
<p>El PNG mantiene siempre el tamaño y la posición originales. Al descargar se cierra el selector y se libera el modelo.</p>`;
document.getElementById('editor-panel-cut').append(panel);
const el=id=>panel.querySelector('#object-'+id);
const overlay=document.createElement('div');
overlay.style.cssText='position:absolute;inset:0;pointer-events:none;z-index:3;display:none';
const canvas=document.createElement('canvas');
canvas.id='object-canvas';canvas.setAttribute('aria-label','Selección con IA sobre la imagen principal');
canvas.style.cssText='position:absolute;display:block;touch-action:none;cursor:crosshair;pointer-events:auto;background:transparent';
overlay.append(canvas);(globalThis.stageCanvasWrap || stage).append(overlay);
const ctx=canvas.getContext('2d');
const area=new OffscreenCanvas(1,1),areaCtx=area.getContext('2d',{willReadFrequently:true});
const manualCanvas=new OffscreenCanvas(1,1),manualCtx=manualCanvas.getContext('2d',{willReadFrequently:true});
let worker,workerUrl,watchdog,photo,image,imageKey,points=[],mask,link,busySelection=false,hasArea=false,drawing=false,lastBrush,pendingExclusion,requestVersion=0,loadingModel=false,modelReady=false,selectionState,selectionSequence=0,pendingSelectionBefore,inverted=false,retouchPoints=[];
function selectedMask(){
 if(!mask)return;
 const allowed=hasArea ? areaCtx.getImageData(0,0,area.width,area.height).data : undefined;
 const alpha=clipSelection(mask.alpha,mask.width,mask.height,allowed,area.width,area.height);
 return {...mask,alpha:inverted ? invertSelection(alpha) : alpha};
}
function lock(value){busySelection=value;el('delete').disabled=value||drawing||!mask;el('invert').disabled=value||drawing||!mask;el('start').disabled=value||loadingModel||modelReady;el('area').disabled=value;el('reset').disabled=value||!image||drawing;el('mode').disabled=value;el('brush').disabled=value;el('clear-area').disabled=value||!hasArea;el('save-coordinates').disabled=value||drawing||!mask;el('load-coordinates').disabled=value||drawing;refreshHistoryButtons();}
function clearDownload(){if(link) URL.revokeObjectURL(link);link=undefined;el('save').hidden=true;el('save').removeAttribute('href');}
function draw(){
 ctx.clearRect(0,0,canvas.width,canvas.height);
 if(hasArea){ctx.save();ctx.globalAlpha=.25;ctx.drawImage(area,0,0,canvas.width,canvas.height);ctx.restore();}
 const visible=selectedMask();
 if(visible){const mask=visible;const m=new OffscreenCanvas(mask.width,mask.height),mc=m.getContext('2d'),pixels=mc.createImageData(mask.width,mask.height);
 for(let i=0;i<mask.alpha.length;i++){pixels.data[i*4]=20;pixels.data[i*4+1]=180;pixels.data[i*4+2]=110;pixels.data[i*4+3]=mask.alpha[i]?100:0;}mc.putImageData(pixels,0,0);ctx.drawImage(m,0,0,canvas.width,canvas.height);}
 for(const p of points){ctx.beginPath();ctx.arc(p.x*canvas.width,p.y*canvas.height,5,0,Math.PI*2);ctx.fillStyle=p.label?'#00f090':'#ff4040';ctx.fill();ctx.strokeStyle='white';ctx.stroke();}
}
async function exportMask(override,allowEmpty=false){
 clearDownload();const version=requestVersion;const mask=override || selectedMask();if(!mask)return;
 if(!allowEmpty && !mask.alpha.some(value=>value>0))throw Error('No se detectó una parte. Probá otro toque.');
 let exportWorker,exportUrl;
 let png;
 try{
  const photo=typeof globalThis.activeStageFullBlob==='function'
   ? await globalThis.activeStageFullBlob()
   : image.tagName==='IMG'
    ? await (await fetch(image.currentSrc || image.src)).blob()
    : await new Promise((resolve,reject)=>image.toBlob(blob=>blob?resolve(blob):reject(Error('No se pudo leer la imagen activa.')),'image/png'));
  if(version!==requestVersion)return;
  exportUrl=URL.createObjectURL(new Blob([modelWorkerCode('restore-worker')],{type:'text/javascript'}));
  exportWorker=new Worker(exportUrl,{type:'module'});
  const alpha=new Uint8Array(mask.alpha);
  const result=await new Promise((resolve,reject)=>{
   exportWorker.onmessage=({data})=>data.png?resolve(data):reject(Error(data.error || 'No se pudo exportar el recorte.'));
   exportWorker.onerror=()=>reject(Error('El navegador interrumpió la exportación del recorte.'));
   exportWorker.postMessage({cutoutJob:{photo,alpha,maskWidth:mask.width,maskHeight:mask.height,allowEmpty}},[alpha.buffer]);
  });
  png=result.png;
 }finally{exportWorker?.terminate();if(exportUrl)URL.revokeObjectURL(exportUrl);}
 if(version!==requestVersion)return;
 link=URL.createObjectURL(png);el('save').href=link;el('save').hidden=false;return png;
}
function stopSam(){
 clearTimeout(watchdog);worker?.terminate();worker=undefined;
 if(workerUrl)URL.revokeObjectURL(workerUrl);workerUrl=undefined;loadingModel=modelReady=false;
}
function watchSam(){
 clearTimeout(watchdog);
 watchdog=setTimeout(()=>{stopSam();fail(Error('SAM dejó de responder. Volvé a cargar el modelo; se conserva la selección.'));},300000);
}
function fail(error){el('status').textContent=error.message||String(error);lock(false);}
function prepareImage(){
 const source=mainImage();if(!source)throw Error('Primero cargá una foto.');
 if(image && sameSource())return;
 releaseSelection('');
 if(eraseMode)setEraseMode(false);
 photo=activePhotoIdentity();image=source;imageKey=sourceKey(source);
 if(imageWidth()*imageHeight()>64000000 || Math.max(imageWidth(),imageHeight())>16384){releaseSelection('');throw Error('La selección admite fotos de hasta 64 megapíxeles.');}
 const scale=Math.min(1,1024/Math.max(imageWidth(),imageHeight()));
 canvas.width=Math.max(1,Math.round(imageWidth()*scale));canvas.height=Math.max(1,Math.round(imageHeight()*scale));
 area.width=canvas.width;area.height=canvas.height;positionOverlay();draw();lock(false);
}
el('area').onclick=()=>{
 if(editorBusy||busySelection)return;
 try{prepareImage();el('mode').value='paint';el('status').textContent=loadingModel?'Pintá el área mientras la IA carga en segundo plano.':'Pintá el área. Podés cargar la IA cuando quieras.';}catch(e){fail(e);}
};
el('mode').onchange=async()=>{
 if(el('mode').value==='visible'){await selectVisiblePixels();return;}
 if(['direct-erase','blend'].includes(el('mode').value) && !editorBusy)try{prepareImage();}catch(e){fail(e);}
 if(['paint','erase','manual','manual-erase'].includes(el('mode').value) && !image && !editorBusy)try{prepareImage();}catch(e){fail(e);}
};
el('start').onclick=async()=>{
 if(editorBusy||busySelection||loadingModel||modelReady)return;
 let version;
 try{
  prepareImage();version=requestVersion;loadingModel=true;lock(false);
  const entry=new URL('./object-selector-worker.js?v=5',import.meta.url).href;
  workerUrl=URL.createObjectURL(new Blob(['import '+JSON.stringify(entry)+';'],{type:'text/javascript'}));
  worker=new Worker(workerUrl,{type:'module'});watchSam();
  worker.onerror=event=>{stopSam();fail(Error('SAM no pudo iniciar o ejecutar el modelo. '+(event.message||'Revisá la conexión y volvé a cargarlo.')));};
  worker.onmessageerror=()=>{stopSam();fail(Error('No se pudo leer la respuesta de SAM.'));};
  worker.onmessage=async({data})=>{
   if(consumeModelStorage(data))return;
   if(version!==requestVersion)return;
   if(data.error){
    clearTimeout(watchdog);if(loadingModel)stopSam();
    if(pendingSelectionBefore){const previous=pendingSelectionBefore;pendingSelectionBefore=undefined;await selectionHistoryController.restore(previous);}
    fail(Error(data.error));return;
   }
   if(data.status){watchSam();el('status').textContent=data.status;return;}
   if(data.ready){clearTimeout(watchdog);loadingModel=false;modelReady=true;if(!drawing && el('mode').value==='paint')el('mode').value='1';lock(false);el('status').textContent='SAM listo. Elegí Incluir y tocá el objeto para seleccionar.';return;}
   if(data.alpha){
    clearTimeout(watchdog);
    if(pendingExclusion && mask)data.alpha=restrictExclusion(data.alpha,mask.alpha,data.width,data.height,pendingExclusion);
    pendingExclusion=undefined;pendingSelectionBefore=undefined;mask=data;commitSelectionAction();
    try{draw();clearDownload();el('save').hidden=!selectedMask()?.alpha.some(v=>v>0);el('save').href='#';el('status').textContent=el('save').hidden?'No se detectó el objeto. Probá otro toque.':'Selección lista. Podés afinarla o descargar el PNG.';}
    catch(e){if(version===requestVersion)fail(e);}finally{if(version===requestVersion)lock(false);}
   }
  };
  el('status').textContent='Cargando IA en segundo plano. Podés seguir delimitando con el pincel.';
  const small=new OffscreenCanvas(canvas.width,canvas.height);small.getContext('2d').drawImage(image,0,0,small.width,small.height);
  const input=await small.convertToBlob({type:'image/png'});small.width=small.height=1;
  if(version!==requestVersion)return;worker.postMessage({photo:input});
 }catch(e){if(version===undefined||version===requestVersion){stopSam();fail(e);}}
};
function selectPoint(event){
 if(busySelection||editorBusy||!image)return;
 if(!modelReady){el('status').textContent=loadingModel?'La IA todavía está cargando. Podés seguir pintando el área.':'Cargá el modelo IA para seleccionar. El pincel ya está disponible.';return;}
 if(!sameSource()){el('status').textContent='La foto activa cambió. Pulsá Preparar foto activa.';return;}
 if(el('mode').value==='0' && !mask){el('status').textContent='Primero seleccioná una parte con Incluir.';return;}
 const bp=brushPoint(event);
 if(hasArea && areaCtx.getImageData(Math.min(area.width-1,Math.floor(bp.x)),Math.min(area.height-1,Math.floor(bp.y)),1,1).data[3]<128){el('status').textContent='Tocá dentro de la zona azul o ampliá el área con el pincel.';return;}
 beginSelectionAction();pendingSelectionBefore=selectionState;
 const r=canvas.getBoundingClientRect();points.push({x:Math.max(0,Math.min(1,(event.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(event.clientY-r.top)/r.height)),label:Number(el('mode').value)});
 pendingExclusion=points.at(-1).label===0 ? points.at(-1) : undefined;
 clearDownload();lock(true);draw();el('status').textContent='La IA está detectando el contorno…';watchSam();worker.postMessage({points});
};
function brushPoint(event){const r=canvas.getBoundingClientRect();return {x:Math.max(0,Math.min(canvas.width,(event.clientX-r.left)*canvas.width/r.width)),y:Math.max(0,Math.min(canvas.height,(event.clientY-r.top)*canvas.height/r.height))};}
function paint(event){
 if(['direct-erase','blend'].includes(el('mode').value)){
  const r=canvas.getBoundingClientRect();retouchPoints.push({x:Math.max(0,Math.min(1,(event.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(event.clientY-r.top)/r.height))});
  const p=brushPoint(event);ctx.beginPath();ctx.arc(p.x,p.y,Number(el('brush').value)*Math.min(canvas.width,canvas.height)/200,0,Math.PI*2);ctx.strokeStyle=el('mode').value==='blend'?'#ffa62b':'#ff5555';ctx.stroke();return;
 }
 const p=brushPoint(event),radius=Number(el('brush').value)*Math.min(canvas.width,canvas.height)/200;
 if(['manual','manual-erase'].includes(el('mode').value)){
  manualCtx.globalCompositeOperation=el('mode').value==='manual-erase'?'destination-out':'source-over';
  manualCtx.fillStyle=manualCtx.strokeStyle='white';manualCtx.lineWidth=radius*2;manualCtx.lineCap='round';
  if(lastBrush){manualCtx.beginPath();manualCtx.moveTo(lastBrush.x,lastBrush.y);manualCtx.lineTo(p.x,p.y);manualCtx.stroke();}
  manualCtx.beginPath();manualCtx.arc(p.x,p.y,radius,0,Math.PI*2);manualCtx.fill();lastBrush=p;
  const data=manualCtx.getImageData(0,0,manualCanvas.width,manualCanvas.height).data;
  const alpha=new Uint8Array(manualCanvas.width*manualCanvas.height);
  for(let i=0;i<alpha.length;i++)alpha[i]=data[i*4+3];
  mask={width:manualCanvas.width,height:manualCanvas.height,alpha};clearDownload();draw();return;
 }
 areaCtx.globalCompositeOperation=el('mode').value==='erase'?'destination-out':'source-over';
 areaCtx.fillStyle=areaCtx.strokeStyle='#408cff';areaCtx.lineWidth=radius*2;areaCtx.lineCap='round';
 if(lastBrush){areaCtx.beginPath();areaCtx.moveTo(lastBrush.x,lastBrush.y);areaCtx.lineTo(p.x,p.y);areaCtx.stroke();}
 areaCtx.beginPath();areaCtx.arc(p.x,p.y,radius,0,Math.PI*2);areaCtx.fill();lastBrush=p;hasArea=true;clearDownload();draw();
}
const BRUSH_MODES=['paint','erase','manual','manual-erase','direct-erase','blend'];
function beginBrushStroke(event){
 if(busySelection||editorBusy||!image||drawing)return false;
 if(!sameSource()){el('status').textContent='La foto activa cambió. Pulsá Preparar foto activa.';return false;}
 const mode=el('mode').value;
 if(['direct-erase','blend'].includes(mode)){
  rememberWorkspaceChange();retouchPoints=[];event.preventDefault?.();canvas.setPointerCapture?.(event.pointerId);drawing=true;lock(false);paint(event);return true;
 }
 if(['paint','erase','manual','manual-erase'].includes(mode)){
  if(mode==='erase'&&!hasArea)return false;
  beginSelectionAction();
  if(['manual','manual-erase'].includes(mode)){
   const previous=selectedMask();manualCanvas.width=canvas.width;manualCanvas.height=canvas.height;
   if(previous){
    const m=new OffscreenCanvas(previous.width,previous.height),mc=m.getContext('2d'),pixels=mc.createImageData(previous.width,previous.height);
    for(let i=0;i<previous.alpha.length;i++)pixels.data[i*4+3]=previous.alpha[i];
    mc.putImageData(pixels,0,0);manualCtx.drawImage(m,0,0,manualCanvas.width,manualCanvas.height);m.width=m.height=1;
   }
   inverted=false;el('invert').checked=false;hasArea=false;areaCtx.clearRect(0,0,area.width,area.height);points=[];
  }
  event.preventDefault?.();canvas.setPointerCapture?.(event.pointerId);drawing=true;lastBrush=undefined;lock(false);paint(event);return true;
 }
 return false;
}
async function finishBrush(){
 if(!drawing)return;
 if(['direct-erase','blend'].includes(el('mode').value)){drawing=false;await applyRetouchStroke();return;}
 drawing=false;lastBrush=undefined;manualCanvas.width=manualCanvas.height=1;commitSelectionAction();lock(true);
 try{await exportMask();el('status').textContent=['manual','manual-erase'].includes(el('mode').value)?'Recorte manual listo. Podés seguir pintando, guardar coordenadas o descargar el PNG.':loadingModel?'Área delimitada. La IA sigue cargando; podés seguir pintando.':modelReady?'Área delimitada. Elegí Incluir y tocá el objeto dentro de la zona azul.':'Área delimitada. Cargá el modelo IA cuando quieras.';}catch(e){fail(e);}finally{lock(false);}
}
if(typeof globalThis.attachDoubleTapBrush==='function'){
 globalThis.attachDoubleTapBrush(canvas,{
  stage,
  getExternalPointerCount:()=>globalThis.stageViewport?.getPointerCount?.() || 0,
  getZoom:()=>globalThis.stageViewport?.getState?.().zoom || 1,
  isBrushMode:()=>BRUSH_MODES.includes(el('mode').value),
  canStart:()=>!busySelection && !editorBusy && !!image && !globalThis.showingBefore && sameSource(),
  onStrokeStart:event=>beginBrushStroke(event),
  onStrokeMove:event=>{if(drawing)paint(event);},
  onStrokeEnd:()=>finishBrush(),
  onSingleTap:event=>selectPoint(event),
  onBrushStateChange:active=>globalThis.setStageBrushActive?.(active),
  onHint:msg=>{el('status').textContent=msg;globalThis.showStageHint?.(msg);}
 });
}else{
 canvas.onpointerdown=event=>{
  if(BRUSH_MODES.includes(el('mode').value))beginBrushStroke(event);
  else if(!busySelection&&!editorBusy&&image&&!drawing){
   if(!sameSource()){el('status').textContent='La foto activa cambió. Pulsá Preparar foto activa.';return;}
   selectPoint(event);
  }
 };
 canvas.onpointermove=event=>{if(drawing)paint(event);};
 canvas.onpointerup=finishBrush;canvas.onpointercancel=finishBrush;canvas.onlostpointercapture=finishBrush;
}
el('clear-area').onclick=async()=>{if(busySelection)return;beginSelectionAction();hasArea=false;areaCtx.clearRect(0,0,area.width,area.height);commitSelectionAction();draw();lock(true);try{await exportMask();el('status').textContent='Límite eliminado.';}catch(e){fail(e);}finally{lock(false);}};
el('delete').onclick=async()=>{
 if(busySelection||editorBusy||drawing||!image||!sameSource())return;
 const selected=selectedMask();if(!selected?.alpha.some(value=>value>0))return;
 rememberWorkspaceChange();lock(true);busy(true);
 try{
  const png=await exportMask({...selected,alpha:invertSelection(selected.alpha)},true);
  if(!png)return;
  setWorkingPhoto(png,'Imagen con área eliminada',true);
  workspaceStatus.textContent='Área eliminada. Podés recuperarla con Deshacer.';
 }catch(error){el('status').textContent=error.message || String(error);}
 finally{lock(false);busy(false);await saveLatestWork();syncWorkspaceView();}
};
el('invert').onchange=async()=>{
 if(busySelection||editorBusy||drawing||!mask){el('invert').checked=inverted;return;}
 const next=el('invert').checked;beginSelectionAction();inverted=next;commitSelectionAction();lock(true);
 try{draw();await exportMask();el('status').textContent=inverted?'Selección invertida: toda la imagen menos la parte marcada.':'Selección original recuperada.';}catch(e){fail(e);}finally{lock(false);}
};
el('reset').onclick=()=>{if(busySelection)return;beginSelectionAction();inverted=false;el('invert').checked=false;points=[];mask=undefined;pendingExclusion=undefined;commitSelectionAction();clearDownload();draw();el('status').textContent='Tocá otro objeto para seleccionarlo.';};
function mainImage(){
 const view=stage.querySelector('.stage-view.is-active');
 if(!view)return;
 const candidate=(view.tagName==='CANVAS' || view.tagName==='IMG') ? view : view.querySelector('img');
 return candidate && (candidate.naturalWidth || candidate.width)>0 ? candidate : undefined;
}
function imageWidth(){return image?.naturalWidth || image?.width || 0;}
function imageHeight(){return image?.naturalHeight || image?.height || 0;}
function sourceKey(node){return node?.currentSrc || node?.src || '';}
function activePhotoIdentity(){return cutoutBlob || workingPhoto;}
function sameSource(){return image===mainImage() && imageKey===sourceKey(image) && photo===activePhotoIdentity();}
function positionOverlay(){
 if(!image || workspaceTab!=='cut' || globalThis.showingBefore){overlay.style.display='none';return;}
 const parentEl=overlay.parentElement || stage;
 const bounds=image.getBoundingClientRect(),parent=parentEl.getBoundingClientRect();
 if(!bounds.width||!bounds.height){overlay.style.display='none';return;}
 const zoom=globalThis.stageViewport?.getState?.().zoom || 1;
 const bw=bounds.width/zoom,bh=bounds.height/zoom;
 const scale=Math.min(bw/imageWidth(),bh/imageHeight()),width=imageWidth()*scale,height=imageHeight()*scale;
 const left=(bounds.left-parent.left)/zoom+(bw-width)/2-(parentEl.clientLeft || 0);
 const top=(bounds.top-parent.top)/zoom+(bh-height)/2-(parentEl.clientTop || 0);
 overlay.style.display='block';
 Object.assign(canvas.style,{left:left+'px',top:top+'px',width:width+'px',height:height+'px'});
}
function releaseSelection(message='Selección finalizada. Memoria del selector liberada.'){
 requestVersion++;stopSam();image=photo=imageKey=mask=pendingExclusion=undefined;
 inverted=false;el('invert').checked=false;points=[];hasArea=false;drawing=false;lastBrush=undefined;selectionState=pendingSelectionBefore=undefined;
 canvas.width=canvas.height=area.width=area.height=manualCanvas.width=manualCanvas.height=1;
 overlay.style.display='none';clearDownload();lock(false);el('status').textContent=message;
}
const coordinatesKey='object-selection-coordinates-v1';
async function storedCoordinates(value){
 const db=openEditDatabase || await editDatabase;
 return new Promise((resolve,reject)=>{
  const transaction=db.transaction('drafts',value?'readwrite':'readonly');
  const store=transaction.objectStore('drafts');
  const request=value ? store.put(value,coordinatesKey) : store.get(coordinatesKey);
  transaction.oncomplete=()=>resolve(request.result);
  transaction.onabort=()=>reject(transaction.error || Error('No se pudieron guardar o leer las coordenadas.'));
 });
}
el('save-coordinates').onclick=async()=>{
 if(editorBusy||busySelection||drawing||!image||!sameSource())return;
 const selection=selectedMask();
 if(!selection?.alpha.some(value=>value>0)){el('status').textContent='Primero seleccioná una parte para guardar sus coordenadas.';return;}
 const version=requestVersion;
 const record={version:1,width:selection.width,height:selection.height,alpha:new Uint8Array(selection.alpha),photoWidth:imageWidth(),photoHeight:imageHeight()};
 lock(true);
 try{await storedCoordinates(record);if(version===requestVersion)el('status').textContent='Coordenadas guardadas en este navegador. Podés cambiar la foto o descargarla.';}
 catch(e){if(version===requestVersion)el('status').textContent='No se guardaron las coordenadas. '+(e.message || String(e));}
 finally{if(version===requestVersion)lock(false);}
};
el('load-coordinates').onclick=async()=>{
 if(editorBusy||busySelection||drawing)return;
 const source=mainImage();if(!source){el('status').textContent='Primero cargá la imagen donde querés recuperar la selección.';return;}
 const originalKey=sourceKey(source),version=requestVersion;lock(true);
 try{
  const saved=await storedCoordinates();
  if(version!==requestVersion || source!==mainImage() || originalKey!==sourceKey(source))return;
  if(!saved){el('status').textContent='Todavía no hay coordenadas guardadas.';return;}
  if(saved.version!==1 || !Number.isInteger(saved.width) || !Number.isInteger(saved.height) || saved.width<1 || saved.height<1 || saved.width>1024 || saved.height>1024 || !(saved.alpha instanceof Uint8Array) || saved.alpha.length!==saved.width*saved.height || !(saved.photoWidth>0 && saved.photoHeight>0))throw Error('Las coordenadas guardadas no son válidas. Guardá una selección de nuevo.');
  const width=source.naturalWidth || source.width,height=source.naturalHeight || source.height;
  if(Math.abs(width/height-saved.photoWidth/saved.photoHeight)>Math.max(1/height,1/saved.photoHeight))throw Error('La imagen tiene otra proporción. Usá una con el mismo encuadre y proporción para conservar la posición.');
  prepareImage();beginSelectionAction();
  // Restore the saved shape directly, without asking AI to find the absent object.
  requestVersion++;stopSam();
  points=[];pendingExclusion=undefined;hasArea=false;areaCtx.clearRect(0,0,area.width,area.height);
  inverted=false;el('invert').checked=false;mask={width:saved.width,height:saved.height,alpha:new Uint8Array(saved.alpha)};commitSelectionAction();
  lock(true);draw();await exportMask();
  el('status').textContent='Coordenadas recuperadas sobre la imagen actual. No hace falta cargar la IA.';
 }catch(e){el('status').textContent=e.message || String(e);}
 finally{lock(false);}
};
el('save').onclick=async event=>{
 if(busySelection){event.preventDefault();return;}
 if(!link){
  event.preventDefault();lock(true);
  try{const png=await exportMask();if(!png)return;await downloadEdit(png,'objeto-transparente.png');releaseSelection('Descarga iniciada. Modelo y memoria de selección liberados.');}
  catch(error){fail(error);}finally{lock(false);}return;
 }
 const downloadedUrl=link,version=requestVersion;
 // Let the browser begin the native download before clearing its anchor.
 setTimeout(()=>{
  if(link===downloadedUrl)link=undefined;
  if(version===requestVersion)releaseSelection('Descarga iniciada. Modelo y memoria de selección liberados.');
  setTimeout(()=>URL.revokeObjectURL(downloadedUrl),60000);
 },0);
};
let syncQueued=false;
function syncOverlay(){
 if(syncQueued)return;syncQueued=true;
 requestAnimationFrame(()=>{
  syncQueued=false;
  if(!image)return;
  if(workspaceTab!=='cut'){
   overlay.style.display='none';
   if(!busySelection){stopSam();lock(false);}
   return;
  }
  if(eraseMode || !sameSource()){
   releaseSelection('La selección se cerró. Activala de nuevo sobre la imagen actual.');return;
  }
  positionOverlay();
 });
}
new MutationObserver(syncOverlay).observe(stage,{subtree:true,attributes:true,attributeFilter:['src','hidden','class']});
new ResizeObserver(syncOverlay).observe(stage);
stage.addEventListener('load',syncOverlay,true);
window.addEventListener('resize',syncOverlay);
window.addEventListener('pagehide',()=>releaseSelection());

function captureSelection(id){
 let painted;
 if(hasArea){
  const pixels=areaCtx.getImageData(0,0,area.width,area.height).data;
  painted=new Uint8Array(area.width*area.height);
  for(let i=0;i<painted.length;i++)painted[i]=pixels[i*4+3];
 }
 return {id,inverted,width:canvas.width,height:canvas.height,painted,mask:mask ? {width:mask.width,height:mask.height,alpha:mask.alpha} : undefined,points:points.map(p=>({...p}))};
}
function beginSelectionAction(){
 selectionState=captureSelection(selectionState?.id || 0);
 startSelectionHistory(selectionState);
}
function commitSelectionAction(){
 selectionState=captureSelection(++selectionSequence);
 rememberWorkspaceChange();saveLatestWork();refreshHistoryButtons();
}
selectionHistoryController={
 clear:()=>releaseSelection(''),
 snapshot:()=>selectionState,
 blocked:()=>busySelection || drawing,
 async restore(state){
  if(!state){releaseSelection('Selección deshecha.');return;}
  const view=stage.querySelector('.stage-view.is-active');
  const source=view?.tagName==='CANVAS' ? view : view?.querySelector('img');if(source?.decode)await source.decode();
  prepareImage();
  lock(true);
  try{
   canvas.width=area.width=state.width;canvas.height=area.height=state.height;
   areaCtx.clearRect(0,0,area.width,area.height);hasArea=!!state.painted;
   if(hasArea){
    const pixels=areaCtx.createImageData(area.width,area.height);
    for(let i=0;i<state.painted.length;i++){pixels.data[i*4]=64;pixels.data[i*4+1]=140;pixels.data[i*4+2]=255;pixels.data[i*4+3]=state.painted[i];}
    areaCtx.putImageData(pixels,0,0);
   }
   inverted=!!state.inverted;el('invert').checked=inverted;mask=state.mask;points=state.points.map(p=>({...p}));pendingExclusion=undefined;selectionState=state;
   positionOverlay();draw();
   if(mask?.alpha.some(value=>value>0))await exportMask();else clearDownload();
   el('status').textContent='Paso de selección recuperado.';
  }finally{lock(false);}
 }
};
refreshHistoryButtons();
if(pendingRecoveredSelection){
 const saved=pendingRecoveredSelection;pendingRecoveredSelection=undefined;
 selectionHistoryController.restore(saved).then(()=>{rememberWorkspaceChange();saveLatestWork();}).catch(fail);
}

async function selectVisiblePixels(){
 if(editorBusy||busySelection||drawing)return;
 try{
  prepareImage();beginSelectionAction();
  const sample=new OffscreenCanvas(canvas.width,canvas.height),sc=sample.getContext('2d',{willReadFrequently:true});
  sc.drawImage(image,0,0,sample.width,sample.height);
  const pixels=sc.getImageData(0,0,sample.width,sample.height).data,alpha=new Uint8Array(sample.width*sample.height);
  for(let i=0;i<alpha.length;i++)alpha[i]=pixels[i*4+3]>0?255:0;
  sample.width=sample.height=1;
  inverted=false;el('invert').checked=false;hasArea=false;areaCtx.clearRect(0,0,area.width,area.height);points=[];
  mask={width:canvas.width,height:canvas.height,alpha};commitSelectionAction();lock(true);draw();await exportMask();
  el('status').textContent='Seleccionados todos los píxeles visibles. La transparencia queda fuera.';
 }catch(e){fail(e);}finally{lock(false);}
}
async function applyRetouchStroke(){
 if(!retouchPoints.length)return;
 const tool=el('mode').value,stroke=retouchPoints.slice(),radius=Number(el('brush').value)/200;
 let task,url;
 lock(true);busy(true);
 try{
  const photo=typeof globalThis.activeStageFullBlob==='function'
   ? await globalThis.activeStageFullBlob()
   : image.tagName==='IMG' ? await (await fetch(image.currentSrc || image.src)).blob() : await new Promise(resolve=>image.toBlob(resolve,'image/png'));
  url=URL.createObjectURL(new Blob([modelWorkerCode('restore-worker')],{type:'text/javascript'}));task=new Worker(url,{type:'module'});
  const {png}=await new Promise((resolve,reject)=>{
   task.onmessage=({data})=>data.png?resolve(data):reject(Error(data.error||'No se pudo aplicar el pincel.'));
   task.onerror=()=>reject(Error('El navegador interrumpió el pincel.'));
   task.postMessage({retouchJob:{photo,stroke,radius,mode:tool==='blend'?'blend':'erase'}});
  });
  setWorkingPhoto(png,tool==='blend'?'Imagen con unión integrada':'Imagen con borrado transparente',true);
  await before.decode();prepareImage();
  workspaceStatus.textContent=tool==='blend'?'Unión suavizada. Podés deshacer el trazo.':'Trazo borrado a transparente. Podés deshacerlo.';
 }catch(e){fail(e);}finally{task?.terminate();if(url)URL.revokeObjectURL(url);retouchPoints=[];lock(false);busy(false);await saveLatestWork();syncWorkspaceView();}
}
