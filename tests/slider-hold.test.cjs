const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

function setup(options={}){
 let time=0,next=0,rafId=0,allowed=true,starts=[],ends=[],inputsSeen=[],changesSeen=[],vibrations=[],announced=[];
 const timers=new Map(),rafs=new Map(),observers=[];
 const schedule=(fn,delay)=>{timers.set(++next,{at:time+delay,fn});return next;};
 const scheduleRaf=fn=>{const id=++rafId;rafs.set(id,fn);return id;};
 function advance(ms){
  const end=time+ms;
  while(true){
   const job=[...timers].filter(([,j])=>j.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
   if(!job)break;
   time=Math.max(time,job[1].at);
   timers.delete(job[0]);
   job[1].fn();
  }
  time=end;
 }
 function flushRaf(stepMs=16){
  time+=stepMs;
  const pending=[...rafs];rafs.clear();
  for(const [,fn] of pending)fn(time);
 }
 class Events{
  constructor(){this.events={};}
  addEventListener(type,fn,opts){(this.events[type]??=[]).push({fn,capture:opts===true || !!opts?.capture});}
  fire(type,target,props={}){
   const event={type,target,isTrusted:true,cancelable:true,button:0,pointerId:1,pointerType:'mouse',clientX:100,clientY:20,
    preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...props};
   const list=this.events[type]||[];
   for(const item of list.filter(x=>x.capture)){item.fn(event);if(event.stopped)return event;}
   for(const item of list.filter(x=>!x.capture)){item.fn(event);if(event.stopped)break;}
   return event;
  }
 }
 const view=new Events();
 view.setTimeout=schedule;view.clearTimeout=id=>timers.delete(id);
 if(options.withRaf!==false){
  view.requestAnimationFrame=scheduleRaf;
  view.cancelAnimationFrame=id=>rafs.delete(id);
 }
 view.performance={now:()=>time};
 view.navigator={vibrate:ms=>{vibrations.push(ms);return true;}};
 view.CSS={escape:s=>String(s)};
 view.getComputedStyle=node=>({direction:'ltr',overflowY:node===scrollPanel?'auto':'visible'});
 view.Event=class{constructor(type,opts={}){this.type=type;this.bubbles=!!opts.bubbles;this.isTrusted=false;}};

 const doc=new Events();doc.defaultView=view;doc.visibilityState='visible';
 const scrollPanel={scrollTop:100,scrollHeight:800,clientHeight:300,parentElement:doc};
 const root=new Events(),inputs=[],labels=new Map(),extraNodes=[];
 root.ownerDocument=doc;
 root.contains=node=>inputs.includes(node) || [...labels.values()].includes(node) || extraNodes.includes(node);
 root.querySelectorAll=()=>inputs;
 root.querySelector=sel=>{
  const m=/^label\[for="(.+)"\]$/.exec(sel);
  return m?labels.get(m[1]) || null:null;
 };
 root.addEventListener('input',e=>{if(!e.isTrusted && inputs.includes(e.target))inputsSeen.push([e.target.id,e.target.value]);});
 root.addEventListener('change',e=>{if(!e.isTrusted && inputs.includes(e.target))changesSeen.push([e.target.id,e.target.value]);});

 function makeLabel(forId,wrappedInput){
  const label={
   dataset:{},
   contains:node=>wrappedInput?node===wrappedInput || node===labelChild:false
  };
  const labelChild={dataset:{}};
  if(forId)labels.set(forId,label);
  return {label,labelChild};
 }

 function input(id,props={}){
  const attrs={};
  const captures=new Set();
  const style={
   values:{},
   setProperty(k,v){this.values[k]=v;if(k==='pointer-events')this.pointerEvents=v;},
   removeProperty(k){delete this.values[k];if(k==='pointer-events')delete this.pointerEvents;}
  };
  const wrapped=!!props.wrapped;
  const {label,labelChild}=makeLabel(wrapped?null:id,null);
  const el={
   id,type:'range',value:'50',min:'0',max:'100',step:'1',dataset:{},disabled:false,style,
   parentElement:scrollPanel,
   labels:wrapped?undefined:[label],
   captures,
   matches:selector=>selector==='input[type="range"]',
   closest:sel=>sel==='label' && wrapped?label:null,
   getAttribute:k=>attrs[k] ?? null,
   setAttribute:(k,v)=>{attrs[k]=String(v);},
   removeAttribute:k=>{delete attrs[k];},
   getBoundingClientRect:()=>({width:227,height:44,left:10,top:100}),
   setPointerCapture:pid=>{captures.add(pid);},
   hasPointerCapture:pid=>captures.has(pid),
   releasePointerCapture:pid=>{captures.delete(pid);},
   dispatchEvent:ev=>{ev.target=el;return root.fire(ev.type,el,ev);},
   ...props
  };
  if(wrapped){
   label.contains=node=>node===el || node===labelChild;
   el.closest=sel=>sel==='label'?label:null;
   el.labels=[label];
  }
  inputs.push(el);
  return {el,label,labelChild,attrs};
 }

 const aObj=input('a'),bObj=input('b'),rotObj=input('rot',{min:'-180',max:'180',step:'0.1',value:'0'}),wrapObj=input('wrap',{wrapped:true,min:'-5',max:'5',step:'0.01',value:'0'});
 const otherBtn={matches:()=>false,closest:()=>null};extraNodes.push(otherBtn);
 const c=vm.createContext({Date,MutationObserver:class{constructor(fn){observers.push(fn);}observe(){}}});
 vm.runInContext(fs.readFileSync('slider-hold.js','utf8'),c);
 const control=c.installSliderHoldControls(root,{
  canEdit:()=>allowed,
  onStart:el=>starts.push([el.id,el.value]),
  onEnd:el=>{ends.push([el.id,el.value]);options.onEnd?.(el);},
  announce:msg=>announced.push(msg)
 });
 const native=(el,value)=>{el.value=String(value);return root.fire('input',el);};
 const nativeChange=(el,value)=>{el.value=String(value);return root.fire('change',el);};
 return {
  root,view,doc,scrollPanel,otherBtn,
  a:aObj.el,labelA:aObj.label,attrsA:aObj.attrs,
  b:bObj.el,labelB:bObj.label,
  rot:rotObj.el,labelRot:rotObj.label,
  wrap:wrapObj.el,labelWrap:wrapObj.label,labelChild:wrapObj.labelChild,
  control,native,nativeChange,advance,flushRaf,elapse:ms=>{time+=ms;},
  starts,ends,inputsSeen,changesSeen,vibrations,announced,observers,input,deny(){allowed=false;},allow(){allowed=true;}
 };
}

const finger=(id,x=100,y=100)=>({identifier:id,clientX:x,clientY:y});

test('short tap and trusted native edits are blocked and never change slider values',()=>{
 const s=setup(),{root,view,a,labelA}=s;
 const down=root.fire('touchstart',a,{changedTouches:[finger(1,160,100)]});
 assert.equal(down.prevented,true);assert.equal(down.stopped,true);
 assert.equal(a.dataset.sliderHolding,'true');assert.equal(labelA.dataset.sliderLabelState,'holding');
 assert.equal(labelA.dataset.sliderLabelBadge,'holding');
 const nat=s.native(a,90);assert.equal(nat.prevented,true);assert.equal(a.value,'50');
 const natCh=s.nativeChange(a,95);assert.equal(natCh.prevented,true);assert.equal(a.value,'50');
 s.advance(400);
 view.fire('touchend',a,{changedTouches:[finger(1,160,100)]});
 assert.equal(s.control.unlocked,undefined);assert.equal(a.dataset.sliderLocked,'true');
 assert.equal(a.dataset.sliderHolding,'false');assert.equal(labelA.dataset.sliderLabelState,undefined);
 assert.equal(s.starts.length,0);assert.equal(s.inputsSeen.length,0);
});

test('hold unlocks at 650ms with progress, label feedback, vibration, and smooth zero-jump drag without lifting',()=>{
 const s=setup(),{root,view,a,labelA}=s;
 root.fire('touchstart',a,{changedTouches:[finger(1,180,100)]});
 s.flushRaf(325);
 assert.equal(Number(a.style.values['--hold-progress'])>=0.45,true);
 assert.equal(s.control.unlocked,undefined);
 s.flushRaf(340);
 assert.equal(s.control.unlocked,a);
 assert.equal(a.dataset.sliderLocked,'false');assert.equal(a.dataset.sliderHolding,'false');
 assert.equal(a.style.values['--hold-progress'],undefined);
 assert.equal(labelA.dataset.sliderLabelState,'unlocked');assert.equal(labelA.dataset.sliderLabelBadge,'unlocked');
 assert.deepEqual(s.vibrations,[18]);
 // Continuous slide without lifting, anchored at touch point (180), NOT jumping to 90%!
 // width = 227 - 27 = 200; moving +20px on 0..100 => +10 units -> 60
 const mv=view.fire('touchmove',a,{changedTouches:[finger(1,200,100)]});
 assert.equal(mv.prevented,true);
 assert.equal(a.value,'60');
 assert.deepEqual(s.starts,[['a','50']],'onStart must snapshot pre-edit value before mutation');
 assert.deepEqual(s.inputsSeen,[['a','60']]);
 view.fire('touchend',a,{changedTouches:[finger(1,200,100)]});
 assert.deepEqual(s.changesSeen,[['a','60']]);
 assert.deepEqual(s.ends,[['a','60']]);
 // Remains unlocked across mobile focusout after touchend
 root.fire('focusout',a);
 assert.equal(s.control.unlocked,a);
 // Second drag works immediately without another hold
 root.fire('touchstart',a,{changedTouches:[finger(2,80,100)]});
 view.fire('touchmove',a,{changedTouches:[finger(2,60,100)]});
 assert.equal(a.value,'50');
 view.fire('touchend',a,{changedTouches:[finger(2,60,100)]});
 s.advance(4999);assert.equal(s.control.unlocked,a);
 s.advance(1);assert.equal(s.control.unlocked,undefined);
 assert.equal(a.dataset.sliderLocked,'true');assert.equal(labelA.dataset.sliderLabelState,undefined);
});

test('wrapping label omits inline ::after badge while setting label state and tolerates label grazes',()=>{
 const s=setup(),{root,view,wrap,labelWrap,labelChild,otherBtn}=s;
 root.fire('touchstart',wrap,{changedTouches:[finger(1,100,100)]});
 s.advance(650);
 assert.equal(s.control.unlocked,wrap);
 assert.equal(labelWrap.dataset.sliderLabelState,'unlocked');
 assert.equal(labelWrap.dataset.sliderLabelBadge,undefined);
 view.fire('touchend',wrap,{changedTouches:[finger(1,100,100)]});
 // Grazing unlocked slider's own label keeps it unlocked
 root.fire('touchstart',labelChild,{changedTouches:[finger(2,100,90)]});
 assert.equal(s.control.unlocked,wrap);
 // Dragging works cleanly with negative/fractional step and normalizes -0 to 0
 root.fire('touchstart',wrap,{changedTouches:[finger(3,100,100)]});
 view.fire('touchmove',wrap,{changedTouches:[finger(3,110,100)]}); // +0.5
 assert.equal(wrap.value,'0.5');
 view.fire('touchmove',wrap,{changedTouches:[finger(3,100,100)]});
 assert.equal(wrap.value,'0');
 view.fire('touchend',wrap,{changedTouches:[finger(3,100,100)]});
 // Tapping an unrelated button locks it
 root.fire('touchstart',otherBtn,{changedTouches:[finger(4,10,10)]});
 assert.equal(s.control.unlocked,undefined);
});

test('suspended timers unlock from elapsed time on touchmove and touchend',()=>{
 const s=setup({withRaf:false}),{root,view,a,b}=s;
 root.fire('touchstart',a,{changedTouches:[finger(1,100,100)]});
 s.elapse(700);
 assert.equal(s.control.unlocked,undefined);
 view.fire('touchmove',a,{changedTouches:[finger(1,120,100)]});
 assert.equal(s.control.unlocked,a);
 assert.equal(a.value,'60');
 view.fire('touchend',a,{changedTouches:[finger(1,120,100)]});

 root.fire('touchstart',b,{changedTouches:[finger(2,100,100)]});
 s.elapse(700);
 view.fire('touchend',b,{changedTouches:[finger(2,100,100)]});
 assert.equal(s.control.unlocked,b);
});

test('both Chrome (pointerdown->touchstart) and Safari (touchstart->pointerdown) orders ignore compat pointercancel',()=>{
 const s=setup(),{root,view,a,b}=s;
 // Order A: Chrome Android
 root.fire('pointerdown',a,{pointerType:'touch',pointerId:11,clientX:100,clientY:100});
 s.advance(200);
 root.fire('touchstart',a,{changedTouches:[finger(21,100,100)]});
 view.fire('pointercancel',a,{pointerType:'touch',pointerId:11});
 s.advance(450);
 assert.equal(s.control.unlocked,a);
 view.fire('touchmove',a,{changedTouches:[finger(21,120,100)]});
 assert.equal(a.value,'60');
 view.fire('pointerup',a,{pointerType:'touch',pointerId:11});
 assert.equal(s.ends.length,0,'pointerup must not end active touchId drag before touchend');
 view.fire('touchend',a,{changedTouches:[finger(21,120,100)]});
 assert.deepEqual(s.ends,[['a','60']]);

 // Order B: iOS Safari
 root.fire('touchstart',b,{changedTouches:[finger(22,100,100)]});
 root.fire('pointerdown',b,{pointerType:'touch',pointerId:12,clientX:100,clientY:100});
 s.advance(650);
 view.fire('pointercancel',b,{pointerType:'touch',pointerId:12});
 assert.equal(s.control.unlocked,b);
 view.fire('touchmove',b,{changedTouches:[finger(22,80,100)]});
 assert.equal(b.value,'40');
 view.fire('touchend',b,{changedTouches:[finger(22,80,100)]});
});

test('small thumb wobble passes hold; vertical swipe scrolls panel; fast horizontal swipe cancels hold',()=>{
 const s=setup(),{root,view,a,scrollPanel}=s;
 // 12px vertical + 8px horizontal wobble still unlocks
 root.fire('touchstart',a,{changedTouches:[finger(1,100,100)]});
 s.advance(200);
 view.fire('touchmove',a,{changedTouches:[finger(1,108,112)]});
 s.advance(460);
 assert.equal(s.control.unlocked,a);
 view.fire('touchend',a,{changedTouches:[finger(1,108,112)]});
 s.control.lock();

 // Vertical scroll swipe on locked bar scrolls panel and never edits value
 const startTop=scrollPanel.scrollTop;
 root.fire('touchstart',a,{changedTouches:[finger(2,100,200)]});
 s.advance(100);
 const mv1=view.fire('touchmove',a,{changedTouches:[finger(2,102,175)]});
 assert.equal(mv1.prevented,true);
 assert.equal(scrollPanel.scrollTop,startTop+25);
 const mv2=view.fire('touchmove',a,{changedTouches:[finger(2,102,155)]});
 assert.equal(mv2.prevented,true);
 assert.equal(scrollPanel.scrollTop,startTop+45);
 s.advance(1000);
 view.fire('touchend',a,{changedTouches:[finger(2,102,155)]});
 assert.equal(s.control.unlocked,undefined);assert.equal(a.value,'50');

 // Fast horizontal swipe across locked bar cancels hold without editing
 root.fire('touchstart',a,{changedTouches:[finger(3,100,100)]});
 s.advance(100);
 view.fire('touchmove',a,{changedTouches:[finger(3,140,102)]});
 s.advance(1000);
 assert.equal(s.control.unlocked,undefined);assert.equal(a.value,'50');
 view.fire('touchend',a,{changedTouches:[finger(3,140,102)]});
});

test('single-owner invariant and stray second finger protection',()=>{
 const s=setup(),{root,view,a,b,otherBtn}=s;
 root.fire('touchstart',a,{changedTouches:[finger(1,100,100)]});
 s.advance(650);
 // Stray palm touch on background or second finger on A does not break active drag
 root.fire('touchstart',otherBtn,{changedTouches:[finger(9,10,10)]});
 root.fire('touchstart',a,{changedTouches:[finger(8,140,100)]});
 view.fire('touchmove',a,{changedTouches:[finger(8,190,100)]});
 assert.equal(a.value,'50');
 view.fire('touchmove',a,{changedTouches:[finger(1,120,100)]});
 assert.equal(a.value,'60');
 view.fire('touchend',a,{changedTouches:[finger(1,120,100)]});

 // Touching B immediately revokes A and requires a full hold on B
 root.fire('touchstart',b,{changedTouches:[finger(2,100,100)]});
 assert.equal(s.control.unlocked,undefined);
 assert.equal(a.dataset.sliderLocked,'true');
 view.fire('touchmove',b,{changedTouches:[finger(2,110,100)]});
 assert.equal(b.value,'50');
 s.advance(650);
 assert.equal(s.control.unlocked,b);
 view.fire('touchmove',b,{changedTouches:[finger(2,130,100)]});
 assert.equal(b.value,'60');
 view.fire('touchend',b,{changedTouches:[finger(2,130,100)]});
});

test('desktop mouse pointer capture, history sync, and lock resilience on onEnd error',()=>{
 const s=setup({onEnd(){if(throwOnEnd)throw Error('save failed');}}),{root,view,a}=s;
 let throwOnEnd=false;
 const down=root.fire('pointerdown',a,{pointerType:'mouse',pointerId:4,clientX:100,clientY:100});
 assert.equal(down.prevented,true);
 s.advance(650);
 assert.equal(a.captures.has(4),true);
 view.fire('pointermove',a,{pointerType:'mouse',pointerId:4,clientX:120,clientY:100});
 assert.equal(a.value,'60');
 view.fire('pointerup',a,{pointerType:'mouse',pointerId:4,clientX:120,clientY:100});
 assert.equal(a.captures.has(4),false);

 // Undo sync resets baseline and cancels pending hold
 a.value='25';s.control.sync();
 root.fire('pointerdown',a,{pointerType:'mouse',pointerId:5,clientX:100,clientY:100});
 s.elapse(300);s.control.sync();s.elapse(700);
 assert.equal(s.control.unlocked,undefined);assert.equal(a.value,'25');

 // Callback error still leaves bar locked
 throwOnEnd=true;
 root.fire('pointerdown',a,{pointerType:'mouse',pointerId:6,clientX:100,clientY:100});
 s.advance(650);
 view.fire('pointermove',a,{pointerType:'mouse',pointerId:6,clientX:120,clientY:100});
 assert.throws(()=>s.control.lock(),/save failed/);
 assert.equal(s.control.unlocked,undefined);assert.equal(a.dataset.sliderLocked,'true');
});

test('keyboard hold, arrows, Home/End, Escape, and keyboard focusout',()=>{
 const s=setup(),{root,a}=s;
 assert.equal(root.fire('keydown',a,{key:'ArrowRight'}).prevented,true);
 root.fire('keydown',a,{key:' '});
 s.elapse(660);
 root.fire('keyup',a,{key:' '});
 assert.equal(s.control.unlocked,a);
 assert.equal(root.fire('keydown',a,{key:'ArrowRight'}).prevented,true);
 assert.equal(a.value,'51');
 root.fire('keydown',a,{key:'PageUp'});assert.equal(a.value,'61');
 root.fire('keydown',a,{key:'Home'});assert.equal(a.value,'0');
 root.fire('keydown',a,{key:'End'});assert.equal(a.value,'100');
 root.fire('keyup',a,{key:'End'});
 assert.equal(s.ends.at(-1)[1],'100');
 root.fire('keydown',a,{key:'Escape'});
 assert.equal(s.control.unlocked,undefined);
 root.fire('keydown',a,{key:'Enter'});s.advance(650);assert.equal(s.control.unlocked,a);
 root.fire('focusout',a);assert.equal(s.control.unlocked,undefined);
});

test('disabled, hidden, canEdit false, dynamic inputs, and legacy wrappers stay safe',()=>{
 const s=setup(),{root,view,a}=s;
 const oldWrapper={before(node){this.moved=node;},remove(){this.removed=true;},classList:{contains:cls=>cls==='slider-hold-track'}};
 const dyn=s.input('dyn',{parentElement:oldWrapper});
 s.observers[0]();
 assert.equal(oldWrapper.moved,dyn.el);assert.equal(oldWrapper.removed,true);
 assert.equal(dyn.el.dataset.sliderLocked,'true');

 a.disabled=true;
 root.fire('touchstart',a,{changedTouches:[finger(1,100,100)]});
 s.advance(800);
 assert.equal(s.control.unlocked,undefined);

 a.disabled=false;
 root.fire('touchstart',a,{changedTouches:[finger(2,100,100)]});
 s.advance(650);assert.equal(s.control.unlocked,a);
 s.deny();
 view.fire('touchmove',a,{changedTouches:[finger(2,140,100)]});
 assert.equal(a.value,'50');assert.equal(s.control.unlocked,undefined);
});
