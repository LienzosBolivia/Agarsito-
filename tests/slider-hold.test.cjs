const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function setup(options={}){
 let now=0,sequence=0,allowed=true,starts=0,ends=0;const jobs=new Map(),observers=[];
 const schedule=(fn,delay)=>{jobs.set(++sequence,{at:now+delay,fn});return sequence;};
 const cancel=id=>jobs.delete(id);
 function advance(ms){const end=now+ms;while(true){const next=[...jobs].filter(([,j])=>j.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;jobs.delete(next[0]);next[1].fn();}now=end;}
 class Events{
  constructor(){this.listeners={};}
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  emit(type,target,props={}){const e={type,target,button:0,pointerId:1,clientX:100,clientY:20,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...props};for(const fn of this.listeners[type]||[]){fn(e);if(e.stopped)break;}return e;}
 }
 const view=new Events();view.setTimeout=schedule;view.clearTimeout=cancel;view.Event=class{constructor(type){this.type=type;this.isTrusted=false;}};view.getComputedStyle=()=>({direction:'ltr'});
 const doc=new Events();doc.defaultView=view;doc.visibilityState='visible';
 doc.createElement=()=>({style:{cssText:''},setAttribute(){},append(...children){this.children=children;for(const child of children)child.parentElement=this;},setPointerCapture(id){this.pointer=id;},hasPointerCapture(id){return this.pointer===id;},releasePointerCapture(){this.pointer=undefined;}});
 const root=new Events();root.ownerDocument=doc;const inputs=[];root.querySelectorAll=()=>inputs;root.contains=target=>inputs.includes(target);
 function input(id){const el={id,value:'50',min:'0',max:'100',step:'1',dataset:{},disabled:false,attributes:{},style:{setProperty(){}},before(wrapper){this.parentElement=wrapper;},
  matches:()=>true,closest:()=>null,removeAttribute(name){delete this.attributes[name];},setAttribute(name,value){this.attributes[name]=value;},
  focus(){if(doc.activeElement && doc.activeElement!==this)root.emit('focusout',doc.activeElement);doc.activeElement=this;},
  setPointerCapture(id){this.pointer=id;},hasPointerCapture(id){return this.pointer===id;},releasePointerCapture(){this.pointer=undefined;},
  getBoundingClientRect:()=>({width:227}),dispatchEvent(e){root.emit(e.type,this);}
 };inputs.push(el);return el;}
 const a=input('a'),b=input('b');
 const c=vm.createContext({Event:class{constructor(type){this.type=type;}},clearTimeout:cancel,MutationObserver:class{constructor(fn){observers.push(fn);}observe(){}},console});
 vm.runInContext(fs.readFileSync('slider-hold.js','utf8'),c);
 const controller=c.installSliderHoldControls(root,{canEdit:()=>allowed,onStart:()=>starts++,onEnd:()=>{ends++;options.onEnd?.();}});
 return {root,view,doc,a,b,input,controller,advance,observers,shield:el=>el.parentElement.children[1],get starts(){return starts;},get ends(){return ends;},deny(){allowed=false;}};
}
test('tap and swipe never edit; a 2-second hold unlocks without jumping',()=>{
 const s=setup();const {root,view,a}=s;
 assert.equal(a.dataset.sliderLocked,'true');root.emit('pointerdown',a);s.advance(100);view.emit('pointerup',a);s.advance(2500);
 assert.equal(a.value,'50');assert.equal(s.controller.unlocked,undefined);
 root.emit('pointerdown',a);view.emit('pointermove',a,{clientX:150});s.advance(2500);assert.equal(s.controller.unlocked,undefined);
 root.emit('pointerdown',s.shield(a));s.advance(1999);assert.equal(s.controller.unlocked,undefined);s.advance(1);
 assert.equal(s.controller.unlocked,a);assert.equal(a.value,'50');
 view.emit('pointermove',a,{clientX:150});assert.equal(a.value,'75');assert.equal(s.starts,1);
 view.emit('pointermove',a,{clientX:160});assert.equal(s.starts,1);view.emit('pointerup',a);assert.equal(s.ends,1);
 s.advance(3999);assert.equal(s.controller.unlocked,a);s.advance(1);assert.equal(s.controller.unlocked,undefined);assert.equal(a.dataset.sliderLocked,'true');
});
test('only one slider unlocks; changing controls requires another hold',()=>{
 const s=setup(),{root,view,a,b}=s;
 root.emit('pointerdown',a);s.advance(2000);view.emit('pointermove',a,{clientX:120});view.emit('pointerup',a);
 root.emit('pointerdown',b);assert.equal(a.dataset.sliderLocked,'true');assert.equal(s.controller.unlocked,undefined);
 s.advance(2000);assert.equal(s.controller.unlocked,b);assert.equal(b.value,'50');assert.equal(a.dataset.sliderLocked,'true');
 view.emit('pointermove',a,{pointerId:2,clientX:180});assert.equal(a.value,'60');
 view.emit('pointercancel',b);assert.equal(s.controller.unlocked,undefined);
});
test('disabled, hidden, blur, cancelled gesture and new controls stay protected',()=>{
 const s=setup(),{root,view,a}=s;
 root.emit('pointerdown',a);a.disabled=true;s.observers[0]();s.advance(2500);assert.equal(s.controller.unlocked,undefined);
 a.disabled=false;root.emit('pointerdown',a);s.advance(2000);view.emit('blur',a);assert.equal(s.controller.unlocked,undefined);
 const c=s.input('dynamic-brush');s.observers[0]();assert.equal(c.dataset.sliderLocked,'true');
 root.emit('pointerdown',a);view.emit('pointercancel',a);s.advance(2000);assert.equal(s.controller.unlocked,undefined);
 s.deny();root.emit('pointerdown',a);s.advance(2000);assert.equal(s.controller.unlocked,undefined);
});
test('keyboard adjustment requires holding Space or Enter, then relocks',()=>{
 const s=setup(),{root,a}=s;
 root.emit('keydown',a,{key:'ArrowRight'});assert.equal(a.value,'50');
 root.emit('keydown',a,{key:' '});s.advance(200);root.emit('keyup',a,{key:' '});s.advance(2200);assert.equal(s.controller.unlocked,undefined);
 root.emit('keydown',a,{key:'Enter'});s.advance(2000);root.emit('keyup',a,{key:'Enter'});assert.equal(s.controller.unlocked,a);
 root.emit('keydown',a,{key:'ArrowRight'});root.emit('keyup',a,{key:'ArrowRight'});assert.equal(a.value,'51');assert.equal(s.starts,1);assert.equal(s.ends,1);
 root.emit('keydown',a,{key:'Escape'});assert.equal(s.controller.unlocked,undefined);
});
test('native range events cannot bypass expired locks or unlock another control',()=>{
 const s=setup(),{root,view,a,b}=s;
 for(let cycle=0;cycle<3;cycle++){
  root.emit('pointerdown',s.shield(a));s.advance(2000);view.emit('pointermove',s.shield(a),{clientX:120});view.emit('pointerup',s.shield(a));
  const kept=a.value;
  b.value='90';assert.equal(root.emit('input',b,{isTrusted:true}).stopped,true);assert.equal(b.value,'50');
  s.advance(4000);assert.equal(s.controller.unlocked,undefined);
  a.value='99';assert.equal(root.emit('input',a,{isTrusted:true}).stopped,true);assert.equal(a.value,kept);
  a.value='1';root.emit('change',a,{isTrusted:true});assert.equal(a.value,kept);
  root.emit('pointerdown',s.shield(b));s.advance(100);view.emit('pointerup',s.shield(b));assert.equal(b.value,'50');
 }
});
test('undo synchronization cancels both an active drag and an incomplete hold',()=>{
 const s=setup(),{root,view,a}=s;
 root.emit('pointerdown',s.shield(a));s.advance(2000);view.emit('pointermove',s.shield(a),{clientX:140});assert.equal(a.value,'70');
 s.controller.lock();a.value='0';s.controller.sync();
 view.emit('pointermove',s.shield(a),{clientX:180});view.emit('pointerup',s.shield(a));assert.equal(a.value,'0');
 a.value='70';root.emit('input',a,{isTrusted:true});assert.equal(a.value,'0');
 root.emit('pointerdown',s.shield(a));s.advance(1000);s.controller.sync();s.advance(2000);assert.equal(s.controller.unlocked,undefined);
 root.emit('pointerdown',s.shield(a));s.advance(2000);view.emit('pointermove',s.shield(a),{clientX:120});assert.equal(a.value,'10','New drag starts at the restored value, not the previous angle');
});
test('relocking revokes the active range even if autosave throws',()=>{
 const s=setup({onEnd(){throw Error('autosave failed');}}),{root,view,a}=s;
 root.emit('pointerdown',s.shield(a));s.advance(2000);view.emit('pointermove',s.shield(a),{clientX:140});
 assert.throws(()=>s.advance(4000),/autosave failed/);assert.equal(s.controller.unlocked,undefined);assert.equal(a.dataset.sliderLocked,'true');
 view.emit('pointermove',s.shield(a),{clientX:180});assert.equal(a.value,'70');
});
test('history restoration synchronizes the native guard and cancels the old rotation pointer',()=>{
 const s=setup(),{root,view,a}=s;
 root.emit('pointerdown',s.shield(a));s.advance(2000);view.emit('pointermove',s.shield(a),{clientX:140});
 const html=fs.readFileSync('index.html','utf8');
 const helper=html.slice(html.indexOf('function restoreEditorControls('),html.indexOf('\nfor (const control of frameControls)'));
 const c=vm.createContext({sliderHoldControls:s.controller,frameRotation:a,restoreSliderStates(states){a.value=states['frame-rotation'][0];},restoreFrameControls(values){a.value=values[5];},setSliderValue(input,value){input.value=String(value);}});
 vm.runInContext(helper,c);c.restoreEditorControls({frame:{values:['20,27','portrait','50','50','0','0','rotation-v1']},sliderStates:{'frame-rotation':['70','0','100']}});
 assert.equal(a.value,'0');assert.equal(s.controller.unlocked,undefined);
 view.emit('pointermove',s.shield(a),{clientX:180});assert.equal(a.value,'0');
 a.value='70';root.emit('input',a,{isTrusted:true});assert.equal(a.value,'0');
});
test('a native browser input cannot move any locked thumb, even after the first successful unlock',()=>{
 const s=setup(),{root,view,a,b}=s;
 a.value='95';root.emit('input',a,{isTrusted:true});assert.equal(a.value,'50');
 root.emit('pointerdown',s.shield(a));s.advance(2000);view.emit('pointermove',s.shield(a),{clientX:120});view.emit('pointerup',s.shield(a));
 b.value='95';root.emit('input',b,{isTrusted:true});assert.equal(b.value,'50');
 s.advance(4000);const previous=a.value;a.value='95';root.emit('input',a,{isTrusted:true});assert.equal(a.value,previous);
});
const finger=(identifier,x=100,y=20)=>({identifier,clientX:x,clientY:y});
test('phone hold survives compatibility pointer cancellation and small finger movement',()=>{
 const s=setup(),{root,view,a}=s,target=s.shield(a);
 root.emit('pointerdown',target,{pointerType:'touch',pointerId:7});
 const start=root.emit('touchstart',target,{changedTouches:[finger(3)]});assert.equal(start.prevented,true);
 view.emit('pointercancel',target,{pointerType:'touch',pointerId:7});
 root.emit('focusout',a); // Mobile browsers may move native focus independently.
 view.emit('touchmove',target,{changedTouches:[finger(3,108,32)]});
 s.advance(1999);assert.equal(s.controller.unlocked,undefined);s.advance(1);
 assert.equal(s.controller.unlocked,a);assert.equal(a.value,'50');assert.equal(s.doc.activeElement,undefined,'Touch never focuses the native range');
 view.emit('touchmove',target,{changedTouches:[finger(3,148,32)]});assert.equal(a.value,'70');
 view.emit('touchend',target,{changedTouches:[finger(3,148,32)]});assert.equal(s.ends,1);
 s.advance(4000);assert.equal(s.controller.unlocked,undefined);
});
test('touch-only phones can unlock, drag and relock repeatedly without pointer events',()=>{
 const s=setup(),{root,view,a}=s,target=s.shield(a);
 for(let n=0;n<2;n++){
  root.emit('touchstart',target,{changedTouches:[finger(n)]});s.advance(2000);assert.equal(s.controller.unlocked,a);
  view.emit('touchmove',target,{changedTouches:[finger(n,140)]});assert.equal(a.value,String(70+n*20));
  view.emit('touchend',target,{changedTouches:[finger(n,140)]});s.advance(4000);assert.equal(s.controller.unlocked,undefined);
 }
 assert.equal(s.starts,2);assert.equal(s.ends,2);
});
test('a second finger owns only its range; ending the first finger cannot cancel it',()=>{
 const s=setup(),{root,view,a,b}=s;
 root.emit('touchstart',s.shield(a),{changedTouches:[finger(1)]});s.advance(2000);
 view.emit('touchmove',s.shield(a),{changedTouches:[finger(1,120)]});assert.equal(a.value,'60');
 root.emit('touchstart',s.shield(b),{changedTouches:[finger(2)]});assert.equal(a.dataset.sliderLocked,'true');assert.equal(s.controller.unlocked,undefined);
 view.emit('touchmove',s.shield(a),{changedTouches:[finger(1,180)]});view.emit('touchend',s.shield(a),{changedTouches:[finger(1,180)]});
 s.advance(2000);assert.equal(s.controller.unlocked,b);assert.equal(a.value,'60');
 view.emit('touchmove',s.shield(b),{changedTouches:[finger(2,140)]});assert.equal(b.value,'70');
 view.emit('touchend',s.shield(b),{changedTouches:[finger(2,140)]});s.advance(4000);assert.equal(s.controller.unlocked,undefined);
});
test('a vertical swipe over a locked range scrolls the panel without changing values',()=>{
 const s=setup(),{root,view,a}=s;
 const panel={scrollTop:100,scrollHeight:1000,clientHeight:100,parentElement:null};
 a.parentElement.parentElement=panel;view.getComputedStyle=node=>({direction:'ltr',overflowY:node===panel?'auto':'visible'});
 root.emit('touchstart',s.shield(a),{changedTouches:[finger(1,100,100)]});
 view.emit('touchmove',s.shield(a),{changedTouches:[finger(1,100,60)]});assert.equal(panel.scrollTop,140);
 view.emit('touchmove',s.shield(a),{changedTouches:[finger(1,100,30)]});assert.equal(panel.scrollTop,170);
 view.emit('touchend',s.shield(a),{changedTouches:[finger(1,100,30)]});s.advance(3000);
 assert.equal(s.controller.unlocked,undefined);assert.equal(a.value,'50');assert.equal(s.starts,0);
});
test('real touch cancellation stops a pending hold and permits the next attempt',()=>{
 const s=setup(),{root,view,a}=s;
 root.emit('touchstart',s.shield(a),{changedTouches:[finger(1)]});s.advance(1000);
 view.emit('touchcancel',s.shield(a),{changedTouches:[finger(1)]});s.advance(3000);assert.equal(s.controller.unlocked,undefined);
 root.emit('touchstart',s.shield(a),{changedTouches:[finger(2)]});s.advance(2000);assert.equal(s.controller.unlocked,a);
 view.emit('touchcancel',s.shield(a),{changedTouches:[finger(2)]});assert.equal(s.controller.unlocked,undefined);
});
test('pointer-only touch devices still support the hold without native focus',()=>{
 const s=setup(),{root,view,a}=s;
 root.emit('pointerdown',s.shield(a),{pointerType:'touch'});
 view.emit('pointermove',s.shield(a),{pointerType:'touch',clientX:108,clientY:32});s.advance(2000);
 assert.equal(s.controller.unlocked,a);assert.equal(s.doc.activeElement,undefined);
 view.emit('pointermove',s.shield(a),{pointerType:'touch',clientX:148,clientY:32});assert.equal(a.value,'70');
 view.emit('pointerup',s.shield(a),{pointerType:'touch'});s.advance(4000);assert.equal(s.controller.unlocked,undefined);
});
test('phone focusout after releasing a long press does not cancel the adjustment window',()=>{
 const s=setup(),{root,view,a}=s;
 root.emit('touchstart',s.shield(a),{changedTouches:[finger(1)]});s.advance(2000);
 view.emit('touchend',s.shield(a),{changedTouches:[finger(1)]});root.emit('focusout',a);
 assert.equal(s.controller.unlocked,a,'A phone may change native focus after touchend; the idle timer owns relocking');
 root.emit('touchstart',s.shield(a),{changedTouches:[finger(2)]});
 view.emit('touchmove',s.shield(a),{changedTouches:[finger(2,140)]});assert.equal(a.value,'70');
 view.emit('touchend',s.shield(a),{changedTouches:[finger(2,140)]});s.advance(4000);assert.equal(s.controller.unlocked,undefined);
});
