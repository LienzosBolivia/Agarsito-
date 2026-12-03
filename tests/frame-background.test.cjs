const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
for(const file of ['index.html','docs/index.html']){
 const html=fs.readFileSync(file,'utf8');
 const margins='function frameMargins('+html.split('function frameMargins(')[1].split('function extendThinMargin(')[0];
 const code=margins+'async function extendFrame('+html.split('async function extendFrame(')[1].split('async function regenerateEdge(')[0];
 let closed=0;
 class Canvas{
  constructor(width,height){this.width=width;this.height=height;this.data=new Uint8ClampedArray(width*height*4);}
  getContext(){const canvas=this;return {imageSmoothingEnabled:true,createImageData(w,h){return {width:w,height:h,data:new Uint8ClampedArray(w*h*4)};},putImageData(patch,x,y){for(let j=0;j<patch.height;j++)for(let i=0;i<patch.width;i++){const at=(j*patch.width+i)*4;canvas.data.set(patch.data.slice(at,at+4),((y+j)*canvas.width+x+i)*4);}},fillStyle:'',fillRect(x,y,w,h){const rgb=this.fillStyle.match(/\d+/g).map(Number);for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++)canvas.data.set([...rgb,255],(row*canvas.width+col)*4);},clearRect(x,y,w,h){for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++)canvas.data.fill(0,(row*canvas.width+col)*4,(row*canvas.width+col)*4+4);},getImageData(){return {data:canvas.data};},drawImage(src,sx,sy,sw,sh,dx,dy,dw,dh){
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
 const photo=new Canvas(40,40);
 for(let y=5;y<35;y++)for(let x=5;x<35;x++)photo.data.set([180+x,165+y,150,255],(y*40+x)*4);
 // Obscure the entire sampling depth at the top and left.
 for(let y=5;y<13;y++)for(let x=18;x<22;x++)photo.data.set([10,12,9,255],(y*40+x)*4);
 for(let y=18;y<22;y++)for(let x=5;x<13;x++)photo.data.set([10,12,9,255],(y*40+x)*4);
 const output=await context.extendFrame({photo,known});
 const pixel=(x,y)=>Array.from(output.data.slice((y*40+x)*4,(y*40+x)*4+4));
 // Track horizontal/vertical lighting rather than a single global tone.
 assert.notDeepEqual(pixel(6,0),pixel(33,0));
 assert.notDeepEqual(pixel(0,6),pixel(0,33));
 assert.ok(pixel(20,0)[0]>180); assert.ok(pixel(0,20)[0]>180);
 // Original dark hair remains exact.
 assert.deepEqual(pixel(20,5),[10,12,9,255]);
 // No step where an unobstructed background meets the top margin (small strip median tolerance).
 assert.ok(pixel(10,4).every((v,c)=>Math.abs(v-pixel(10,5)[c])<=2));
 assert.ok(pixel(4,10).every((v,c)=>Math.abs(v-pixel(5,10)[c])<=2));
 assert.ok(pixel(35,10).every((v,c)=>Math.abs(v-pixel(34,10)[c])<=2));
 assert.ok(pixel(10,35).every((v,c)=>Math.abs(v-pixel(10,34)[c])<=2));
 // A near-background hair stripe used to pass the base-color filter and be extended forever.
 const streak=new Canvas(120,100), region={x:10,y:10,width:100,height:80};
 for(let y=10;y<90;y++)for(let x=10;x<110;x++)streak.data.set([200,180,160,255],(y*120+x)*4);
 for(let y=10;y<18;y++)for(let x=55;x<58;x++)streak.data.set([186,166,146,255],(y*120+x)*4);
 const clean=await context.extendFrame({photo:streak,known:region});
 for(let x=10;x<110;x++){
  const at=x*4;
  assert.ok([200,180,160].every((v,c)=>Math.abs(clean.data[at+c]-v)<=1));
 }
 // No jumps between generated top and lateral areas at the corners.
 for(const x of [0,119])for(const c of [0,1,2])
  assert.ok(Math.abs(clean.data[(9*120+x)*4+c]-clean.data[(10*120+x)*4+c])<=1);
 await assert.rejects(context.extendFrame({photo:new Canvas(9,8),known:{x:-1,y:0,width:3,height:3}}));
 assert.equal(closed,7);
 console.log(file+': dominant tone, stray hair/skin rejection, dark background, bin boundaries, original transparency and bounds OK');
}
})();
