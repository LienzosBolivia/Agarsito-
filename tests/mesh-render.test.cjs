const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const html=fs.readFileSync('index.html','utf8');
 const code='async function applyMeshAtOriginalSize('+html.split('async function applyMeshAtOriginalSize(')[1].split('\nself.onmessage =')[0];
 const decodes=[],surfaces=[],draws=[];let bands=0;
 class Canvas{
  constructor(width,height){this.width=width;this.height=height;surfaces.push([width,height]);}
  getContext(){const canvas=this;return {canvas,drawImage(...args){draws.push(args);},clearRect(){},getImageData(x,y,w,h){return {data:new Uint8Array(w*h*4)};}};}
  async convertToBlob(){return {width:this.width,height:this.height};}
 }
 const context=vm.createContext({Math,Error,Uint8Array,OffscreenCanvas:Canvas,self:{postMessage(){}},
  createImageBitmap:async(source,options)=>{
   decodes.push(options);
   const width=options?.resizeWidth || source.width;
   return {width,height:Math.round(width*source.height/source.width),kind:source.kind,close(){}};
  },createBandPng:(width,height)=>({async write(){bands++;},async finish(){return {png:{width,height}};},async abort(){}})
 });
 vm.runInContext(code,context);
 for(const overlay of [{width:4724,height:6495,kind:'catalog1'},{width:3955,height:5537,kind:'catalog2'},{width:3955,height:5537,kind:'catalog3'}]){
  const result=await context.applyMeshAtOriginalSize({photo:{width:1000,height:1400,kind:'photo'},overlay});
  assert.equal(result.png.width,1000);assert.equal(result.png.height,1400);
  assert(result.preview.width<=1200 && result.preview.height<=1200);
  assert(decodes.at(-1).resizeWidth<=2048);
  assert(draws.some(draw=>draw[0].kind===overlay.kind));
 }
 const native={width:1000,height:1400,kind:'native-layer'};
 await context.applyMeshAtOriginalSize({photo:{width:1000,height:1400,kind:'photo'},overlay:native,nativeSize:true});
 assert.equal(decodes.at(-1).resizeWidth,undefined,'No redimensiona la capa personalizada');
 const layerDraw=draws.find(draw=>draw[0].kind==='native-layer');
 assert.deepEqual(layerDraw.slice(1),[0,0,1000,1400]);
 await assert.rejects(()=>context.applyMeshAtOriginalSize({photo:{width:1000,height:1400},overlay:{width:900,height:1400},nativeSize:true}),/mismas dimensiones/);
 assert(!html.includes('id="mesh-x"'));assert(!html.includes('id="mesh-y"'));assert(!html.includes('id="mesh-scale"'));assert(!html.includes('draft.meshPosition'));
 surfaces.length=0;
 const large=await context.applyMeshAtOriginalSize({photo:{width:2500,height:3500,kind:'photo'},overlay:{width:4724,height:6495,kind:'catalog1'}});
 assert.equal(large.png.width,2500);assert.equal(large.png.height,3500);assert(bands>0);
 assert(!surfaces.some(([w,h])=>w===2500 && h===3500),'No canvas de salida gigante');
 assert(large.preview.height<=1200);
 console.log('OK: mallas 1–3, decodificación reducida, composición, vista previa ligera y salida por franjas a resolución original.');
})();
