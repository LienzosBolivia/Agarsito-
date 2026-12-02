const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const html=fs.readFileSync('index.html','utf8');
 const code='async function resizeToSavedResolution('+html.split('async function resizeToSavedResolution(')[1].split('\nasync function exportSelectedPixels')[0];
 const draws=[],surfaces=[],bands=[];
 const context=vm.createContext({Number,Math,Error,Uint8Array,
  createImageBitmap:async p=>({...p,close(){}}),
  OffscreenCanvas:class{constructor(w,h){surfaces.push([w,h]);}getContext(){return {clearRect(){},drawImage(...args){draws.push(args);},getImageData(x,y,w,h){const data=new Uint8Array(w*h*4).fill(128);return {data};}};}},
  createBandPng:(width,height)=>({async write(pixels){bands.push(pixels);},async finish(){return {png:{width,height}};},async abort(){}})
 });
 vm.runInContext(code,context);
 const source={width:1092,height:1474};
 const result=await context.resizeToSavedResolution({photo:source,width:1760,height:2376});
 assert.equal(result.png.width,1760);assert.equal(result.png.height,2376);
 assert.deepEqual(draws[0].slice(1),[-0,-0,1760,2376]);
 assert(surfaces.every(([w,h])=>w<=2048 && h<=32));
 assert(bands.every(b=>b.every(value=>value===128)),'La transparencia no se aplana');
 const same=await context.resizeToSavedResolution({photo:source,width:1092,height:1474});assert.equal(same.png,source);
 await assert.rejects(()=>context.resizeToSavedResolution({photo:source,width:0,height:1}));
 console.log('OK: interpolación al tamaño exacto, transparencia, salida por franjas y reutilización sin cambio de dimensiones.');
})();
