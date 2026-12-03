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
 draws.length=0;
 const cropped=await context.resizeToSavedResolution({photo:{width:2000,height:2800},width:1760,height:2376,cropOnly:true});
 assert.equal(cropped.png.width,1760);assert.equal(cropped.png.height,2376);
 assert.deepEqual(draws[0].slice(1),[-120,-212],'Recorta desde el centro sin escalado');
 assert(draws.every(draw=>draw.length===3),'Ningún trazo redimensiona la imagen');
 draws.length=0;
 await context.resizeToSavedResolution({photo:{width:1000,height:1400},width:1760,height:2376,cropOnly:true});
 assert.deepEqual(draws[0].slice(1),[380,488],'Centra la imagen y amplía el lienzo sin escalar');
 draws.length=0;
 await context.resizeToSavedResolution({photo:{width:800,height:1080},width:727,height:982,cropOnly:true,sourceBox:{x:61,y:49,width:727,height:982}});
 assert.deepEqual(draws[0].slice(1),[-61,-49],'La exportación usa el mismo encuadre que la vista previa');
 console.log('OK: interpolación al tamaño exacto, transparencia, salida por franjas y reutilización sin cambio de dimensiones.');
})();
