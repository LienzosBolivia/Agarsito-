import {clipSelection,restrictExclusion} from './selection-mask.js?v=2';
const panel=document.createElement('section');
panel.innerHTML=`<h2>Seleccionar objeto con IA</h2>
<p>Tocá el objeto y SlimSAM detectará su contorno. Añadí toques para afinarlo. La foto se procesa en este navegador; el modelo se descarga al primer uso.</p>
<button id="object-start">Activar selección en la imagen de arriba</button>
<button id="object-stop" disabled>Terminar selección y liberar memoria</button>
<label>Tipo de toque <select id="object-mode"><option value="1">Incluir</option><option value="0">Excluir</option><option value="paint">Pincel · zona permitida</option><option value="erase">Pincel · borrar zona</option></select></label>
<label>Tamaño de pincel <input id="object-brush" type="range" min="1" max="30" value="8"> %</label>
<button id="object-clear-area" disabled>Quitar límite de área</button>
<p>Pintá toda la zona permitida (por ejemplo, el traje). Después elegí Incluir y tocá el objeto: la IA seleccionará solamente dentro de lo pintado. Azul: área permitida. Verde: selección final.</p>
<button id="object-reset" disabled>Nueva selección</button>
<p id="object-status" role="status"></p>

<a id="object-save" download="objeto-transparente.png" hidden>Descargar parte seleccionada · PNG</a>
<p><label><input id="object-full" type="checkbox"> Conservar tamaño y posición de la foto para volver a superponerla</label></p>`;
document.getElementById('editor-panel-cut').append(panel);
const el=id=>panel.querySelector('#object-'+id);
const overlay=document.createElement('div');
overlay.style.cssText='position:absolute;inset:0;pointer-events:none;z-index:3;display:none';
const canvas=document.createElement('canvas');
canvas.id='object-canvas';canvas.setAttribute('aria-label','Selección con IA sobre la imagen principal');
canvas.style.cssText='position:absolute;display:block;touch-action:none;cursor:crosshair;pointer-events:auto;background:transparent';
overlay.append(canvas);stage.append(overlay);
const ctx=canvas.getContext('2d');
const area=new OffscreenCanvas(1,1),areaCtx=area.getContext('2d',{willReadFrequently:true});
let worker,photo,image,imageKey,points=[],mask,link,busySelection=false,hasArea=false,drawing=false,lastBrush,pendingExclusion,requestVersion=0;
function selectedMask(){
 if(!mask)return;
 const allowed=hasArea ? areaCtx.getImageData(0,0,area.width,area.height).data : undefined;
 return {...mask,alpha:clipSelection(mask.alpha,mask.width,mask.height,allowed,area.width,area.height)};
}
function lock(value){busySelection=value;el('stop').disabled=!image;el('start').disabled=value;el('reset').disabled=value||!image||drawing;el('mode').disabled=value;el('brush').disabled=value;el('full').disabled=value;el('clear-area').disabled=value||!hasArea;}
function clearDownload(){if(link) URL.revokeObjectURL(link);link=undefined;el('save').hidden=true;el('save').removeAttribute('href');}
function draw(){
 ctx.clearRect(0,0,canvas.width,canvas.height);
 if(hasArea){ctx.save();ctx.globalAlpha=.25;ctx.drawImage(area,0,0,canvas.width,canvas.height);ctx.restore();}
 const visible=selectedMask();
 if(visible){const mask=visible;const m=new OffscreenCanvas(mask.width,mask.height),mc=m.getContext('2d'),pixels=mc.createImageData(mask.width,mask.height);
 for(let i=0;i<mask.alpha.length;i++){pixels.data[i*4]=20;pixels.data[i*4+1]=180;pixels.data[i*4+2]=110;pixels.data[i*4+3]=mask.alpha[i]?100:0;}mc.putImageData(pixels,0,0);ctx.drawImage(m,0,0,canvas.width,canvas.height);}
 for(const p of points){ctx.beginPath();ctx.arc(p.x*canvas.width,p.y*canvas.height,5,0,Math.PI*2);ctx.fillStyle=p.label?'#00f090':'#ff4040';ctx.fill();ctx.strokeStyle='white';ctx.stroke();}
}
async function exportMask(){
 clearDownload();const version=requestVersion;const mask=selectedMask();if(!mask)return;
 let left=mask.width,top=mask.height,right=-1,bottom=-1;
 for(let y=0;y<mask.height;y++)for(let x=0;x<mask.width;x++)if(mask.alpha[y*mask.width+x]){left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);}
 if(right<0)throw Error('No se detectó una parte. Probá otro toque.');
 const full=el('full').checked,sx=imageWidth()/mask.width,sy=imageHeight()/mask.height;
 const x=full?0:Math.floor(left*sx),y=full?0:Math.floor(top*sy);
 const w=full?imageWidth():Math.ceil((right+1)*sx)-x,h=full?imageHeight():Math.ceil((bottom+1)*sy)-y;
 const output=new OffscreenCanvas(w,h),out=output.getContext('2d');
 const m=new OffscreenCanvas(mask.width,mask.height),mc=m.getContext('2d'),pixels=mc.createImageData(mask.width,mask.height);
 for(let i=0;i<mask.alpha.length;i++)pixels.data[i*4+3]=mask.alpha[i];
 mc.putImageData(pixels,0,0);out.drawImage(image,-x,-y);out.globalCompositeOperation='destination-in';out.imageSmoothingEnabled=false;out.drawImage(m,-x,-y,imageWidth(),imageHeight());
 const png=await output.convertToBlob({type:'image/png'});output.width=output.height=m.width=m.height=1;
 if(version!==requestVersion)return;
 link=URL.createObjectURL(png);el('save').href=link;el('save').hidden=false;
}
function fail(error){el('status').textContent=error.message||String(error);lock(false);}
el('start').onclick=async()=>{
 if(editorBusy||busySelection)return;
 const source=mainImage();if(!source){el('status').textContent='Primero cargá una foto.';return;}
 if(eraseMode)setEraseMode(false);
 const version=++requestVersion;
 lock(true);clearDownload();mask=undefined;points=[];hasArea=false;pendingExclusion=undefined;photo=activePhotoIdentity();image=source;imageKey=sourceKey(source);
 try{
  // Reuse the already decoded main image; retain no full-size ImageBitmap.
  if(imageWidth()*imageHeight()>64000000)throw Error('La selección admite fotos de hasta 64 megapíxeles.');
  const scale=Math.min(1,1024/Math.max(imageWidth(),imageHeight()));canvas.width=Math.max(1,Math.round(imageWidth()*scale));canvas.height=Math.max(1,Math.round(imageHeight()*scale));overlay.style.display='block';positionOverlay();area.width=canvas.width;area.height=canvas.height;draw();
  if(worker){worker.terminate();worker=undefined;}
  if(!worker){worker=new Worker(new URL('./object-selector-worker.js?v=2',import.meta.url),{type:'module'});
   worker.onerror=()=>releaseSelection('No se pudo iniciar el selector. Revisá la conexión y activalo de nuevo.');
   worker.onmessage=async({data})=>{
    if(data.error){fail(Error(data.error));return;}
    if(data.status){el('status').textContent=data.status;return;}
    if(data.ready){el('status').textContent='Lista. Tocá la parte que querés recortar.';lock(false);return;}
    if(data.alpha){
     if(pendingExclusion && mask) data.alpha=restrictExclusion(data.alpha,mask.alpha,data.width,data.height,pendingExclusion);
     pendingExclusion=undefined;mask=data;try{draw();await exportMask();el('status').textContent='Contorno detectado. Podés afinarlo con más toques o descargarlo.';}catch(e){fail(e);}finally{lock(false);}}
   };
  }
  el('status').textContent='Preparando la foto con IA…';
  const small=new OffscreenCanvas(canvas.width,canvas.height);small.getContext('2d').drawImage(image,0,0,small.width,small.height);
  const input=await small.convertToBlob({type:'image/png'});small.width=small.height=1;if(version!==requestVersion)return;worker.postMessage({photo:input});
 }catch(e){if(version===requestVersion)releaseSelection(e.message || String(e));}
};
function selectPoint(event){
 if(busySelection||editorBusy||!image||!worker)return;
 if(!sameSource()){el('status').textContent='La foto activa cambió. Pulsá Preparar foto activa.';return;}
 if(el('mode').value==='0' && !mask){el('status').textContent='Primero seleccioná una parte con Incluir.';return;}
 const bp=brushPoint(event);
 if(hasArea && areaCtx.getImageData(Math.min(area.width-1,Math.floor(bp.x)),Math.min(area.height-1,Math.floor(bp.y)),1,1).data[3]<128){el('status').textContent='Tocá dentro de la zona azul o ampliá el área con el pincel.';return;}
 const r=canvas.getBoundingClientRect();points.push({x:Math.max(0,Math.min(1,(event.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(event.clientY-r.top)/r.height)),label:Number(el('mode').value)});
 pendingExclusion=points.at(-1).label===0 ? points.at(-1) : undefined;
 clearDownload();lock(true);draw();el('status').textContent='La IA está detectando el contorno…';worker.postMessage({points});
};
function brushPoint(event){const r=canvas.getBoundingClientRect();return {x:Math.max(0,Math.min(canvas.width,(event.clientX-r.left)*canvas.width/r.width)),y:Math.max(0,Math.min(canvas.height,(event.clientY-r.top)*canvas.height/r.height))};}
function paint(event){
 const p=brushPoint(event),radius=Number(el('brush').value)*Math.min(canvas.width,canvas.height)/200;
 areaCtx.globalCompositeOperation=el('mode').value==='erase'?'destination-out':'source-over';
 areaCtx.fillStyle=areaCtx.strokeStyle='#408cff';areaCtx.lineWidth=radius*2;areaCtx.lineCap='round';
 if(lastBrush){areaCtx.beginPath();areaCtx.moveTo(lastBrush.x,lastBrush.y);areaCtx.lineTo(p.x,p.y);areaCtx.stroke();}
 areaCtx.beginPath();areaCtx.arc(p.x,p.y,radius,0,Math.PI*2);areaCtx.fill();lastBrush=p;hasArea=true;clearDownload();draw();
}
canvas.onpointerdown=event=>{
 if(busySelection||editorBusy||!image||drawing)return;
 if(!sameSource()){el('status').textContent='La foto activa cambió. Pulsá Preparar foto activa.';return;}
 if(['paint','erase'].includes(el('mode').value)){
  if(el('mode').value==='erase'&&!hasArea)return;
  event.preventDefault();canvas.setPointerCapture(event.pointerId);drawing=true;lastBrush=undefined;lock(false);paint(event);
 }else selectPoint(event);
};
canvas.onpointermove=event=>{if(drawing)paint(event);};
async function finishBrush(){
 if(!drawing)return;drawing=false;lastBrush=undefined;lock(true);
 try{await exportMask();el('status').textContent='Área delimitada. Elegí Incluir y tocá el objeto dentro de la zona azul.';}catch(e){fail(e);}finally{lock(false);}
}
canvas.onpointerup=finishBrush;canvas.onpointercancel=finishBrush;canvas.onlostpointercapture=finishBrush;
el('clear-area').onclick=async()=>{if(busySelection)return;hasArea=false;areaCtx.clearRect(0,0,area.width,area.height);draw();lock(true);try{await exportMask();el('status').textContent='Límite eliminado.';}catch(e){fail(e);}finally{lock(false);}};
el('reset').onclick=()=>{if(busySelection)return;points=[];mask=undefined;pendingExclusion=undefined;clearDownload();draw();el('status').textContent='Tocá otro objeto para seleccionarlo.';};
function mainImage(){
 const view=stage.querySelector('.stage-view.is-active');
 if(!view)return;
 const candidate=view.tagName==='CANVAS' ? view : view.querySelector('img');
 return candidate && (candidate.naturalWidth || candidate.width)>0 ? candidate : undefined;
}
function imageWidth(){return image?.naturalWidth || image?.width || 0;}
function imageHeight(){return image?.naturalHeight || image?.height || 0;}
function sourceKey(node){return node?.currentSrc || node?.src || '';}
function activePhotoIdentity(){return cutoutBlob || workingPhoto;}
function sameSource(){return image===mainImage() && imageKey===sourceKey(image) && photo===activePhotoIdentity();}
function positionOverlay(){
 if(!image || workspaceTab!=='cut'){overlay.style.display='none';return;}
 const r=image.getBoundingClientRect(),parent=stage.getBoundingClientRect();
 if(!r.width||!r.height){overlay.style.display='none';return;}
 overlay.style.display='block';
 Object.assign(canvas.style,{left:(r.left-parent.left-stage.clientLeft)+'px',top:(r.top-parent.top-stage.clientTop)+'px',width:r.width+'px',height:r.height+'px'});
}
function releaseSelection(message='Selección finalizada. Memoria del selector liberada.'){
 requestVersion++;worker?.terminate();worker=undefined;image=photo=imageKey=mask=pendingExclusion=undefined;
 points=[];hasArea=false;drawing=false;lastBrush=undefined;
 canvas.width=canvas.height=area.width=area.height=1;
 overlay.style.display='none';clearDownload();lock(false);el('status').textContent=message;
}
el('stop').onclick=()=>releaseSelection();
let syncQueued=false;
function syncOverlay(){
 if(syncQueued)return;syncQueued=true;
 requestAnimationFrame(()=>{
  syncQueued=false;
  if(!image)return;
  if(workspaceTab!=='cut' || eraseMode || !sameSource()){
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
el('full').onchange=async()=>{if(!busySelection)try{await exportMask();}catch(e){fail(e);}};
