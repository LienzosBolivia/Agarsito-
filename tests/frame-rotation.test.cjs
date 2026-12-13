const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('index.html','utf8');
function raster(width,height){
 const data=new Uint8Array(width*height*4);let matrix=[1,0,0,1,0,0],stack=[];
 function mult([a,b,c,d,e,f]){const [A,B,C,D,E,F]=matrix;matrix=[A*a+C*b,B*a+D*b,A*c+C*d,B*c+D*d,A*e+C*f+E,B*e+D*f+F];}
 return {data,save(){stack.push([...matrix]);},restore(){matrix=stack.pop();},translate(x,y){mult([1,0,0,1,x,y]);},scale(x,y){mult([x,0,0,y,0,0]);},rotate(t){mult([Math.cos(t),Math.sin(t),-Math.sin(t),Math.cos(t),0,0]);},
  clearRect(){data.fill(0);},
  drawImage(image,dx,dy,dw=image.width,dh=image.height){const [a,b,c,d,e,f]=matrix,det=a*d-b*c;
   for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const X=x+.5-e,Y=y+.5-f,ux=(d*X-c*Y)/det,uy=(-b*X+a*Y)/det;
    const ix=Math.floor((ux-dx)/dw*image.width),iy=Math.floor((uy-dy)/dh*image.height);
    if(ix<0||iy<0||ix>=image.width||iy>=image.height)continue;
    data.set(image.data.subarray((iy*image.width+ix)*4,(iy*image.width+ix+1)*4),(y*width+x)*4);
   }
  },getImageData(x,y,w,h){const result=new Uint8Array(w*h*4);for(let row=0;row<h;row++)result.set(data.subarray(((y+row)*width+x)*4,((y+row)*width+x+w)*4),row*w*4);return {data:result};}
 };
}
function image(width,height){const data=new Uint8Array(width*height*4);for(let i=0;i<width*height;i++)data.set([i%251,Math.floor(i/width)%251,30,i%7===0?0:255],i*4);return {width,height,data};}
function context(){
 const c=vm.createContext({Math,Number,Uint8Array,Error,createImageBitmap:async photo=>({...photo,close(){}}),
  OffscreenCanvas:class{constructor(w,h){this.ctx=raster(w,h);}getContext(){return this.ctx;}},
  createBandPng:(width,height)=>{const output=new Uint8Array(width*height*4);let offset=0;return {write:async data=>{output.set(data,offset);offset+=data.length;},finish:async()=>({png:{width,height,data:output}}),abort:async()=>{}};}
 });
 vm.runInContext(fs.readFileSync('frame-geometry.js','utf8'),c);
 vm.runInContext(html.slice(html.indexOf('function scaleFrameBox('),html.indexOf('\nasync function exportSelectedPixels')),c);
 return c;
}
test('clockwise and counterclockwise rotation preserve transparent pixels',()=>{
 const c=context(),src={width:2,height:2,data:Uint8Array.from([1,0,0,255,2,0,0,0,3,0,0,255,4,0,0,255])};
 for(const [angle,expected] of [[90,[3,1,4,2]],[-90,[2,4,1,3]]]){
  const target=raster(2,2);c.drawFramedImage(target,src,{x:0,y:0,width:2,height:2,rotation:angle},2,2);
  assert.deepEqual([...target.data].filter((_,i)=>i%4===0),expected);assert.equal([...target.data].filter((_,i)=>i%4===3&&target.data[i]===0).length,1);
 }
});
test('tiled PNG export exactly matches full-image transform across tile and band edges',async()=>{
 const c=context();
 for(const [src,box] of [[image(6,4),{x:-1,y:-2,width:8,height:8,rotation:90}],[image(2050,35),{x:0,y:0,width:2050,height:35,rotation:-180}],[image(80,60),{x:4,y:-3,width:72,height:68,rotation:-12.5}]]){
  const expected=raster(box.width,box.height);c.drawFramedImage(expected,src,box,box.width,box.height);
  const result=await c.resizeToSavedResolution({photo:src,width:box.width,height:box.height,cropOnly:true,sourceBox:box,frameSourceSize:{width:src.width,height:src.height}});
  assert.equal(result.png.width,box.width);assert.equal(result.png.height,box.height);assert.deepEqual(result.png.data,expected.data);
 }
});
test('rotation survives source-resolution conversion and neutral frame is an exact no-op',async()=>{
 const c=context(),src=image(8,12);
 const box=c.scaleFrameBox({x:1,y:-1,width:4,height:6,rotation:23},4,6,8,12);
 assert.deepEqual(JSON.parse(JSON.stringify(box)),{x:2,y:-2,width:8,height:12,rotation:23});
 const out=await c.resizeToSavedResolution({photo:src,width:8,height:12,cropOnly:true,sourceBox:{x:0,y:0,width:8,height:12}});assert.equal(out.png,src);
});
test('saved rotation is distinct from legacy independent zoom/expansion',()=>{
 const controls=Array.from({length:6},()=>({type:'range',value:''}));controls[0].type=controls[1].type='select';
 const c=vm.createContext({frameControls:controls,setSliderValue:(input,value)=>input.value=String(value)});
 vm.runInContext(html.slice(html.indexOf('function legacyFrameSize('),html.indexOf('\nfunction currentFrame')),c);
 vm.runInContext(html.slice(html.indexOf('function restoreFrameControls('),html.indexOf('\nfunction snapshotSliderStates')),c);
 c.restoreFrameControls(['20,27','portrait','62','41','125','25']);assert.equal(controls[4].value,'0');assert.equal(controls[5].value,'0');
 c.restoreFrameControls(['20,27','portrait','62','41','-25']);assert.equal(controls[4].value,'-25');assert.equal(controls[5].value,'0');
 c.restoreFrameControls(['20,27','portrait','62','41','100','-12.5','rotation-v1']);assert.equal(controls[4].value,'100');assert.equal(controls[5].value,'-12.5');
});
test('rotation is recorded in workspace undo/redo',async()=>{
 const photo=new Blob(['photo']);let current={photo,colors:[],strokes:[],eraseStrokes:[],frame:{source:0,values:['20,27','portrait','50','50','0','0','rotation-v1']}};
 const c=vm.createContext({Blob,WeakMap,queueMicrotask,editorBusy:false,restoringDraft:false,workingPhoto:photo,undoWorkspace:{},redoWorkspace:{},workspaceStatus:{},latestWork:()=>current,recoverWork:async draft=>{current=draft;},saveLatestWork(){},document:{addEventListener(){}}});
 vm.runInContext(html.slice(html.indexOf('let selectionHistoryController,pendingRecoveredSelection;'),html.indexOf('\nfunction saveLatestWork(')),c);
 c.rememberWorkspaceChange();current={...current,frame:{...current.frame,values:['20,27','portrait','50','50','0','17','rotation-v1']}};c.rememberWorkspaceChange();
 await c.undoWorkspace.onclick();assert.equal(current.frame.values[5],'0');await c.redoWorkspace.onclick();assert.equal(current.frame.values[5],'17');
});
test('undo restores the visible rotation thumb from the frame, overriding stale generic values',()=>{
 const ids=['print-format','print-orientation','frame-x','frame-y','frame-size','frame-rotation'];
 const controls=ids.map((id,i)=>({id,type:i<2?'select':'range',value:i<2?'':'17',min:'-180',max:'180',step:'.1'}));
 let synchronized=0;
 const c=vm.createContext({frameControls:controls,frameRotation:controls[5],frameImage:undefined,sliderHoldControls:{sync(){synchronized++;}},document:{getElementById:id=>controls.find(input=>input.id===id)}});
 vm.runInContext(html.slice(html.indexOf('function legacyFrameSize('),html.indexOf('\nfunction currentFrame')),c);
 vm.runInContext(html.slice(html.indexOf('function sliderFloor('),html.indexOf('\nfor (const control of frameControls)')),c);
 const draft={frame:{values:['20,27','portrait','50','50','0','0','rotation-v1']},sliderStates:{'frame-rotation':['17','-360','360']}};
 c.restoreEditorControls(draft);assert.equal(controls[5].value,'0');assert.equal(synchronized,1);
 draft.frame.values[5]='-12.5';c.restoreEditorControls(draft);assert.equal(controls[5].value,'-12.5');assert.equal(synchronized,2);
 c.restoreEditorControls({sliderStates:{'frame-rotation':['17','-180','180']}});assert.equal(controls[5].value,'0','A history entry without framing cannot retain the previous angle');
});
