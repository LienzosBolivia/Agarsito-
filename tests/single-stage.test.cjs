const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
(async()=>{
 const observers=[];let workerCount=0,terminated=0;
 class Node {
  constructor(tag='DIV'){this.tagName=tag;this.style={};this.children=[];this.width=1;this.height=1;this.disabled=false;}
  append(child){this.children.push(child);}
  setAttribute(){}
  removeAttribute(){}
  querySelector(selector){return this.nodes?.[selector];}
  getBoundingClientRect(){return {left:10,top:20,width:300,height:400};}
  getContext(){return {clearRect(){},drawImage(){},save(){},restore(){},getImageData(){return {data:new Uint8Array(4)};}};}
  async convertToBlob(){return new Blob(['png']);}
  addEventListener(){}
 }
 const ids=['start','stop','mode','brush','clear-area','reset','status','save','full'];
 const panel=new Node();panel.nodes=Object.fromEntries(ids.map(id=>['#object-'+id,new Node()]));
 const image=new Node('IMG');image.naturalWidth=3000;image.naturalHeight=4000;image.src='blob:active';
 const view=new Node('FIGURE');view.nodes={img:image};
 const stage=new Node();stage.nodes={'.stage-view.is-active':view};stage.clientLeft=stage.clientTop=0;
 class Worker {constructor(){workerCount++;}postMessage(){this.onmessage({data:{ready:true}});}terminate(){terminated++;}}
 class Observer {constructor(callback){this.callback=callback;observers.push(this);}observe(){}}
 const context=vm.createContext({console,Blob,URL,Uint8Array,Math,Number,Worker,stage,
  editorBusy:false,eraseMode:false,workspaceTab:'cut',cutoutBlob:undefined,workingPhoto:new Blob(['photo']),
  document:{createElement:tag=>tag==='section'?panel:new Node(tag.toUpperCase()),getElementById:()=>new Node()},
  OffscreenCanvas:class extends Node {constructor(w,h){super('CANVAS');this.width=w;this.height=h;}},
  MutationObserver:Observer,ResizeObserver:Observer,requestAnimationFrame:fn=>fn(),window:{addEventListener(){}},
  createImageBitmap(){throw Error('No debe crear otra imagen completa');}
 });
 let code=fs.readFileSync('object-selector.js','utf8').replace(/^import .*\n/,'').replaceAll('import.meta.url',JSON.stringify('https://test/editor/object-selector.js'));
 vm.runInContext(code,context);
 assert(!panel.innerHTML.includes('<canvas'),'No debe insertar una segunda vista en el panel');
 assert.equal(stage.children.length,1);
 await panel.nodes['#object-start'].onclick();
 assert.equal(workerCount,1);
 const overlay=stage.children[0],canvas=overlay.children[0];
 assert.equal(overlay.style.display,'block');
 assert.equal(canvas.width,768);assert.equal(canvas.height,1024);
 assert.equal(canvas.style.width,'300px');assert.equal(canvas.style.height,'400px');
 context.workspaceTab='frame';observers[0].callback();
 assert.equal(terminated,1);assert.equal(overlay.style.display,'none');
 assert.equal(canvas.width,1);assert.equal(canvas.height,1);
 context.workspaceTab='cut';await panel.nodes['#object-start'].onclick();
 panel.nodes['#object-stop'].onclick();assert.equal(terminated,2);
 assert.equal(canvas.width,1);assert.equal(panel.nodes['#object-stop'].disabled,true);
 console.log('OK: única imagen principal, sin ImageBitmap adicional, máscara reducida y liberación al salir/cerrar.');
})();
