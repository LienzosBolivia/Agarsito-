const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
for(const file of ['index.html','docs/index.html']){
 const html=fs.readFileSync(file,'utf8');
 const code='async function extendFrame('+html.split('async function extendFrame(')[1].split('async function regenerateEdge(')[0];
 let closed=0;
 class Canvas{
  constructor(width,height){this.width=width;this.height=height;this.data=new Uint8ClampedArray(width*height*4);}
  getContext(){const canvas=this;return {imageSmoothingEnabled:true,drawImage(src,sx,sy,sw,sh,dx,dy,dw,dh){
   assert.equal(this.imageSmoothingEnabled,false);
   for(let row=0;row<dh;row++)for(let col=0;col<dw;col++){
    const from=((sy+Math.floor(row*sh/dh))*src.width+sx+Math.floor(col*sw/dw))*4;
    const to=((dy+row)*canvas.width+dx+col)*4;
    canvas.data.set(src.data.slice(from,from+4),to);
   }
  }};}
  async convertToBlob(){return this;}
 }
 const context=vm.createContext({OffscreenCanvas:Canvas,createImageBitmap:async photo=>({...photo,close(){closed++;}}),self:{postMessage(){}}});
 vm.runInContext(code,context);
 for(const known of [{x:2,y:3,width:4,height:3},{x:0,y:0,width:4,height:3},{x:5,y:5,width:4,height:3},{x:3,y:2,width:1,height:1}]){
  const photo=new Canvas(9,8);
  for(let y=known.y;y<known.y+known.height;y++)for(let x=known.x;x<known.x+known.width;x++)
   photo.data.set([x*23,y*29,(x+y)*11,255],(y*9+x)*4);
  const output=await context.extendFrame({photo,known});
  assert.equal(output.width,9);assert.equal(output.height,8);
  for(let y=0;y<8;y++)for(let x=0;x<9;x++){
   const sx=Math.max(known.x,Math.min(known.x+known.width-1,x));
   const sy=Math.max(known.y,Math.min(known.y+known.height-1,y));
   assert.deepEqual(Array.from(output.data.slice((y*9+x)*4,(y*9+x)*4+4)),Array.from(photo.data.slice((sy*9+sx)*4,(sy*9+sx)*4+4)));
  }
 }
 await assert.rejects(context.extendFrame({photo:new Canvas(9,8),known:{x:-1,y:0,width:3,height:3}}));
 assert.equal(closed,5);
 console.log(file+': exact border colors, all margins, original pixels, one-pixel source, bounds and cleanup OK');
}
})();
