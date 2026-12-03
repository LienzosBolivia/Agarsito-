const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
for(const file of ['index.html','docs/index.html']){
 const html=fs.readFileSync(file,'utf8');
 const code='async function extendFrame('+html.split('async function extendFrame(')[1].split('async function regenerateEdge(')[0];
 let closed=0;const canvases=[];
 class Canvas{
  constructor(w,h){this.width=w;this.height=h;this.calls=[];canvases.push(this);}
  getContext(){const canvas=this;return {clearRect(...a){canvas.calls.push(['clear',...a]);},drawImage(...a){canvas.calls.push(['draw',...a]);},getImageData(){const data=new Uint8ClampedArray(canvas.width*canvas.height*4);for(let i=0;i<data.length;i+=4)data.set([40,100,180,255],i);return {data};},createImageData(w,h){return {data:new Uint8ClampedArray(w*h*4)};},putImageData(data){canvas.pixels=data.data;}};}
  async convertToBlob(options){return {width:this.width,height:this.height,type:options.type};}
 }
 const bitmap={width:800,height:1000,close(){closed++;}};
 const context=vm.createContext({OffscreenCanvas:Canvas,createImageBitmap:async()=>bitmap,self:{postMessage(){}},Uint8ClampedArray});
 vm.runInContext(code,context);
 const known={x:100,y:100,width:600,height:800};
 const result=await context.extendFrame({photo:{},known});
 assert.equal(result.width,800);assert.equal(result.height,1000);assert.equal(closed,1);
 const output=canvases.at(-1);
 assert.deepEqual(output.calls.at(-2),['clear',100,100,600,800]);
 assert.deepEqual(output.calls.at(-1),['draw',bitmap,100,100,600,800,100,100,600,800]);
 for(let i=0;i<canvases[1].pixels.length;i+=4)assert.deepEqual(Array.from(canvases[1].pixels.slice(i,i+4)),[40,100,180,255]);
 await assert.rejects(context.extendFrame({photo:{},known:{...known,x:-1}}));assert.equal(closed,2);
 console.log(file+': relleno sin modelo, color uniforme, tamaño original, copia intacta y validación OK');
}
})();
