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
 vm.runInContext('function meshVisibleAnchor('+html.split('function meshVisibleAnchor(')[1].split('function modelWorkerCode(')[0],context);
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
 const different=await context.applyMeshAtOriginalSize({photo:{width:1000,height:1400},overlay:{width:900,height:1400},nativeSize:true});
 assert.equal(different.png.width,1000);assert(different.dimensionsNotice.includes('distinta proporción'));
 assert(different.dimensionsNotice.includes('900 × 1400'));assert(different.dimensionsNotice.includes('1000 × 1400'));
 // Exact dimensions are no longer required when the full-frame proportions match.
 draws.length=0;
 const screenshotCase=await context.applyMeshAtOriginalSize({photo:{width:1760,height:2376,kind:'photo'},overlay:{width:1092,height:1474,kind:'screenshot-layer'},nativeSize:true});
 assert.equal(screenshotCase.png.width,1760);assert.equal(screenshotCase.png.height,2376);assert(screenshotCase.dimensionsNotice.includes('diferente resolución'));
 const scaled=draws.find(draw=>draw[0].kind==='screenshot-layer');
 assert.deepEqual(scaled.slice(1),[0,0,1760,2376]);
 // A larger layer also maps to the entire smaller image with no centering/crop.
 draws.length=0;
 await context.applyMeshAtOriginalSize({photo:{width:1000,height:1400},overlay:{width:2000,height:2800,kind:'large-layer'},nativeSize:true});
 assert.deepEqual(draws.find(draw=>draw[0].kind==='large-layer').slice(1),[0,0,1000,1400]);
 draws.length=0;
 await context.applyMeshAtOriginalSize({photo:{width:1000,height:1400},overlay:{width:1000,height:1400,kind:'adjusted-layer'},nativeSize:true,placement:{x:.1,y:.2,scale:.5}});
 assert.deepEqual(draws.find(draw=>draw[0].kind==='adjusted-layer' && draw[3]===500 && draw[4]===700).slice(1),[350,630,500,700]);
 draws.length=0;
 await context.applyMeshAtOriginalSize({photo:{width:1000,height:1400},overlay:{width:1000,height:1400,kind:'anchored-layer'},nativeSize:true,placement:{x:0,y:0,scale:.5,anchor:{x:.8,y:.2}}});
 const anchored=draws.find(draw=>draw[0].kind==='anchored-layer');assert.deepEqual(anchored.slice(1),[400,140,500,700]);
 assert.equal(anchored[1]+.8*anchored[3],800);assert.equal(anchored[2]+.2*anchored[4],280);
 const alphaPixels=new Uint8Array(10*10*4);alphaPixels[(2*10+8)*4+3]=255;
 const visibleAnchor=context.meshVisibleAnchor(alphaPixels,10,10);assert.equal(visibleAnchor.x,.85);assert.equal(visibleAnchor.y,.25);
 assert(!html.includes('id="mesh-x"'));assert(!html.includes('id="mesh-y"'));assert(!html.includes('id="mesh-scale"'));assert(!html.includes('draft.meshPosition'));
 surfaces.length=0;
 const large=await context.applyMeshAtOriginalSize({photo:{width:2500,height:3500,kind:'photo'},overlay:{width:4724,height:6495,kind:'catalog1'}});
 assert.equal(large.png.width,2500);assert.equal(large.png.height,3500);assert(bands>0);
 assert(!surfaces.some(([w,h])=>w===2500 && h===3500),'No canvas de salida gigante');
 assert(large.preview.height<=1200);
 console.log('OK: mallas 1–3, decodificación reducida, composición, vista previa ligera y salida por franjas a resolución original.');
})();
