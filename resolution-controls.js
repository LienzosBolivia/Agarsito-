const resolutionPanel=document.createElement('section');
resolutionPanel.innerHTML=`<h2>Resolución original</h2>
<button id="resolution-save" type="button">Guardar resolución</button>
<label><input id="resolution-crop" type="checkbox"> Solo encuadrar, sin interpolar</label>
<button id="resolution-restore" type="button">Restaurar resolución</button>
<p id="resolution-status" role="status"></p>
<p>Guardá el ancho y alto originales antes de editar en otra IA. Sin la casilla, se interpola la imagen. Con la casilla, se recorta el lienzo desde el centro sin escalar los píxeles; si falta espacio se añade transparencia. El encuadre también corta contenido visible que quede fuera.</p>`;
document.getElementById('editor-panel-frame').append(resolutionPanel);
const resolutionSave=resolutionPanel.querySelector('#resolution-save');
const resolutionRestore=resolutionPanel.querySelector('#resolution-restore');
const resolutionCrop=resolutionPanel.querySelector('#resolution-crop');
const resolutionStatus=resolutionPanel.querySelector('#resolution-status');
let resolutionRunning=false;
const resolutionKey='image-resolution-v1';
async function resolutionRecord(value){
 const db=openEditDatabase || await editDatabase;
 return new Promise((resolve,reject)=>{
  const transaction=db.transaction('drafts',value?'readwrite':'readonly');
  const store=transaction.objectStore('drafts'),request=value?store.put(value,resolutionKey):store.get(resolutionKey);
  transaction.oncomplete=()=>resolve(request.result);
  transaction.onabort=()=>reject(transaction.error || Error('No se pudo acceder a la resolución guardada.'));
 });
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
  const changedProportion=Math.abs(current.width/current.height-saved.width/saved.height)>Math.max(1/current.height,1/saved.height);
  resolutionStatus.textContent=(cropOnly?'Encuadrando sin interpolar ':'Interpolando ')+current.width+' × '+current.height+' → '+saved.width+' × '+saved.height+' px…'+(!cropOnly && changedProportion?' Se ajustará también la proporción.':'');
  url=URL.createObjectURL(new Blob([modelWorkerCode('restore-worker')],{type:'text/javascript'}));task=new Worker(url,{type:'module'});
  const {png}=await new Promise((resolve,reject)=>{
   task.onmessage=({data})=>data.png?resolve(data):data.error?reject(Error(data.error)):null;
   task.onerror=()=>reject(Error('El navegador interrumpió el ajuste de resolución.'));
   task.postMessage({resizeJob:{photo,width:saved.width,height:saved.height,cropOnly}});
  });
  setWorkingPhoto(png,'Imagen con resolución restaurada',true);
  // Keep the restored image visible; opening framing would suggest another crop.
  selectWorkspaceTool('cut');
  resolutionStatus.textContent='Resolución restaurada: '+saved.width+' × '+saved.height+' px.'+(cropOnly?' Encuadre centrado, sin cambiar el tamaño de los píxeles.':changedProportion?' Se ajustó la proporción del lienzo completo.':'');
 }catch(e){resolutionStatus.textContent=e.message || String(e);}
 finally{task?.terminate();if(url)URL.revokeObjectURL(url);resolutionLock(false);busy(false);await saveLatestWork();syncWorkspaceView();}
};
resolutionRecord().then(saved=>{if(saved && !resolutionRunning)resolutionStatus.textContent='Resolución guardada: '+saved.width+' × '+saved.height+' px.';}).catch(()=>{});
