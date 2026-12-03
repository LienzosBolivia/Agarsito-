const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
for(const file of ['index.html','docs/index.html']){
 const html=fs.readFileSync(file,'utf8');
 const code='async function extendFrame('+html.split('async function extendFrame(')[1].split('async function regenerateEdge(')[0];
 let closed=0;
 class Canvas{
  constructor(width,height){this.width=width;this.height=height;this.data=new Uint8ClampedArray(width*height*4);}
  getContext(){const canvas=this;return {imageSmoothingEnabled:true,fillStyle:'',fillRect(x,y,w,h){const rgb=this.fillStyle.match(/\d+/g).map(Number);for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++)canvas.data.set([...rgb,255],(row*canvas.width+col)*4);},clearRect(x,y,w,h){for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++)canvas.data.fill(0,(row*canvas.width+col)*4,(row*canvas.width+col)*4+4);},getImageData(){return {data:canvas.data};},drawImage(src,sx,sy,sw,sh,dx,dy,dw,dh){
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
 const known={x:5,y:5,width:30,height:30};
 for(const bg of [[51,128,197],[15,16,31],[223,219,204],[18,18,18]]){
  const photo=new Canvas(40,40);
  for(let y=5;y<35;y++)for(let x=5;x<35;x++)photo.data.set([...bg,255],(y*40+x)*4);
  // A dark hair reaches the top border; a skin-colored object reaches the side.
  for(let y=5;y<35;y++)photo.data.set([1,2,3,255],(y*40+20)*4);
  for(let y=17;y<21;y++)photo.data.set([200,120,80,255],(y*40+5)*4);
  // Transparency in the original must survive the fill.
  photo.data.set([0,0,0,0],(20*40+15)*4);
  const output=await context.extendFrame({photo,known});
  assert.equal(output.width,40);assert.equal(output.height,40);
  for(let y=0;y<40;y++)for(let x=0;x<40;x++){
   const at=(y*40+x)*4;
   const expected=x>=5&&x<35&&y>=5&&y<35?Array.from(photo.data.slice(at,at+4)):[...bg,255];
   assert.deepEqual(Array.from(output.data.slice(at,at+4)),expected);
  }
 }
 await assert.rejects(context.extendFrame({photo:new Canvas(9,8),known:{x:-1,y:0,width:3,height:3}}));
 assert.equal(closed,5);
 console.log(file+': dominant tone, stray hair/skin rejection, dark background, bin boundaries, original transparency and bounds OK');
}
})();
