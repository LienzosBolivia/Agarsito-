const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const html=fs.readFileSync('index.html','utf8');
 const code='async function exportSelectedPixels('+html.split('async function exportSelectedPixels(')[1].split('\nasync function applyMeshAtOriginalSize')[0];
 let exported=[],aborted=false;
 const context=vm.createContext({Math,Error,Uint8Array,createImageBitmap:async p=>({...p,close(){}}),
  OffscreenCanvas:class{getContext(){return {clearRect(){},drawImage(){},getImageData(x,y,w,h){const data=new Uint8Array(w*h*4);for(let i=0;i<data.length;i+=4){data[i]=123;data[i+3]=255;}return {data};}};}},
  createBandPng:(width,height)=>({async write(pixels){exported.push(new Uint8Array(pixels));},async finish(){return {png:{width,height}};},async abort(){aborted=true;}})
 });
 vm.runInContext(code,context);
 const result=await context.exportSelectedPixels({photo:{width:4,height:2},alpha:new Uint8Array([0,255]),maskWidth:2,maskHeight:1});
 assert.equal(result.png.width,4);assert.equal(result.png.height,2);
 assert.deepEqual([...exported[0]].filter((v,i)=>i%4===3),[0,0,255,255,0,0,255,255]);
 assert.equal(exported[0][8],123,'Conserva RGB de la foto original');
 await assert.rejects(()=>context.exportSelectedPixels({photo:{width:4,height:2},alpha:new Uint8Array([0,0]),maskWidth:2,maskHeight:1}),/píxeles visibles/);
 assert(aborted);
 const empty=await context.exportSelectedPixels({photo:{width:4,height:2},alpha:new Uint8Array([0,0]),maskWidth:2,maskHeight:1,allowEmpty:true});assert.equal(empty.png.width,4);
 console.log('OK: recorte con alfa real, posición y tamaño completos, RGB original y rechazo de PNG vacío.');
})();
