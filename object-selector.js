const panel=document.createElement('section');
panel.innerHTML=`<h2>Seleccionar objeto con IA</h2>
<p>Tocá el objeto y SlimSAM detectará su contorno. Añadí toques para afinarlo. La foto se procesa en este navegador; el modelo se descarga al primer uso.</p>
<button id="object-start">Preparar foto activa</button>
<label>Tipo de toque <select id="object-mode"><option value="1">Incluir</option><option value="0">Excluir</option></select></label>
<button id="object-reset" disabled>Nueva selección</button>
<p id="object-status" role="status"></p>
<canvas id="object-canvas" hidden style="width:100%;height:auto;touch-action:manipulation;cursor:crosshair"></canvas>
<a id="object-save" download="objeto-transparente.png" hidden>Descargar parte seleccionada · PNG</a>
<p><label><input id="object-full" type="checkbox"> Conservar tamaño y posición de la foto para volver a superponerla</label></p>`;
document.getElementById('editor-panel-cut').append(panel);
const el=id=>panel.querySelector('#object-'+id);
const canvas=el('canvas'),ctx=canvas.getContext('2d');
let worker,photo,bitmap,points=[],mask,link,busySelection=false;
function lock(value){busySelection=value;el('start').disabled=value;el('reset').disabled=value||!bitmap;el('mode').disabled=value;}
function clearDownload(){if(link) URL.revokeObjectURL(link);link=undefined;el('save').hidden=true;el('save').removeAttribute('href');}
function draw(){
 ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
 if(mask){const m=new OffscreenCanvas(mask.width,mask.height),mc=m.getContext('2d'),pixels=mc.createImageData(mask.width,mask.height);
 for(let i=0;i<mask.alpha.length;i++){pixels.data[i*4]=20;pixels.data[i*4+1]=180;pixels.data[i*4+2]=110;pixels.data[i*4+3]=mask.alpha[i]?100:0;}mc.putImageData(pixels,0,0);ctx.drawImage(m,0,0,canvas.width,canvas.height);}
 for(const p of points){ctx.beginPath();ctx.arc(p.x*canvas.width,p.y*canvas.height,5,0,Math.PI*2);ctx.fillStyle=p.label?'#00f090':'#ff4040';ctx.fill();ctx.strokeStyle='white';ctx.stroke();}
}
async function exportMask(){
 clearDownload();if(!mask)return;
 let left=mask.width,top=mask.height,right=-1,bottom=-1;
 for(let y=0;y<mask.height;y++)for(let x=0;x<mask.width;x++)if(mask.alpha[y*mask.width+x]){left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);}
 if(right<0)throw Error('No se detectó una parte. Probá otro toque.');
 const full=el('full').checked,sx=bitmap.width/mask.width,sy=bitmap.height/mask.height;
 const x=full?0:Math.floor(left*sx),y=full?0:Math.floor(top*sy);
 const w=full?bitmap.width:Math.ceil((right+1)*sx)-x,h=full?bitmap.height:Math.ceil((bottom+1)*sy)-y;
 const output=new OffscreenCanvas(w,h),out=output.getContext('2d');
 const m=new OffscreenCanvas(mask.width,mask.height),mc=m.getContext('2d'),pixels=mc.createImageData(mask.width,mask.height);
 for(let i=0;i<mask.alpha.length;i++)pixels.data[i*4+3]=mask.alpha[i];
 mc.putImageData(pixels,0,0);out.drawImage(bitmap,-x,-y);out.globalCompositeOperation='destination-in';out.drawImage(m,-x,-y,bitmap.width,bitmap.height);
 link=URL.createObjectURL(await output.convertToBlob({type:'image/png'}));el('save').href=link;el('save').hidden=false;
}
function fail(error){el('status').textContent=error.message||String(error);lock(false);}
el('start').onclick=async()=>{
 if(editorBusy||busySelection)return;
 const source=meshSource().blob;if(!source){el('status').textContent='Primero cargá una foto.';return;}
 lock(true);clearDownload();mask=undefined;points=[];photo=source;
 try{
  bitmap?.close();bitmap=await createImageBitmap(photo);
  if(bitmap.width*bitmap.height>64000000)throw Error('La selección admite fotos de hasta 64 megapíxeles.');
  const scale=Math.min(1,1024/Math.max(bitmap.width,bitmap.height));canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));canvas.hidden=false;draw();
  if(!worker){worker=new Worker(new URL('./object-selector-worker.js',import.meta.url),{type:'module'});
   worker.onerror=()=>{worker.terminate();worker=undefined;fail(Error('No se pudo iniciar el selector. Revisá la conexión y volvé a preparar la foto.'));};
   worker.onmessage=async({data})=>{
    if(data.error){fail(Error(data.error));return;}
    if(data.status){el('status').textContent=data.status;return;}
    if(data.ready){el('status').textContent='Lista. Tocá la parte que querés recortar.';lock(false);return;}
    if(data.alpha){mask=data;try{draw();await exportMask();el('status').textContent='Contorno detectado. Podés afinarlo con más toques o descargarlo.';}catch(e){fail(e);}finally{lock(false);}}
   };
  }
  el('status').textContent='Preparando la foto con IA…';
  const small=new OffscreenCanvas(canvas.width,canvas.height);small.getContext('2d').drawImage(bitmap,0,0,small.width,small.height);
  worker.postMessage({photo:await small.convertToBlob({type:'image/png'})});
 }catch(e){fail(e);}
};
canvas.onclick=event=>{
 if(busySelection||editorBusy||!bitmap||!worker)return;
 if(meshSource().blob!==photo){el('status').textContent='La foto activa cambió. Pulsá Preparar foto activa.';return;}
 const r=canvas.getBoundingClientRect();points.push({x:Math.max(0,Math.min(1,(event.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(event.clientY-r.top)/r.height)),label:Number(el('mode').value)});
 clearDownload();lock(true);draw();el('status').textContent='La IA está detectando el contorno…';worker.postMessage({points});
};
el('reset').onclick=()=>{if(busySelection)return;points=[];mask=undefined;clearDownload();draw();el('status').textContent='Tocá otro objeto para seleccionarlo.';};
el('full').onchange=async()=>{if(!busySelection)try{await exportMask();}catch(e){fail(e);}};
