// Pointer input belongs to a shield, never to the native range. Only one owner
// may change values; native input/change events cannot bypass the hold or timer.
function installSliderHoldControls(root,{onStart=()=>{},onEnd=()=>{},canEdit=()=>true,announce=()=>{},holdMs=2000,idleMs=4000}={}){
 const doc=root.ownerDocument,view=doc.defaultView;
 const shields=new WeakMap(),controls=new WeakMap(),values=new WeakMap();
 let unlocked,pending,gesture,holdTimer,idleTimer,idleVersion=0;
 const sliders=()=>root.querySelectorAll('input[type="range"]');
 const range=target=>controls.get(target) || (target?.matches?.('input[type="range"]') && root.contains(target)?target:null);
 const editable=input=>input && root.contains(input) && !input.disabled && !input.closest('[hidden]') && canEdit();
 const help='Mantené presionada una barra 2 segundos para ajustarla. Se bloquea tras 4 segundos sin uso.';
 const suppress=event=>{event.preventDefault();event.stopImmediatePropagation();};
 function decorate(){for(const input of sliders()){
  if(!shields.has(input)){
   const wrapper=doc.createElement('div'),shield=doc.createElement('span');
   wrapper.className='slider-hold-track';shield.className='slider-hold-hit';
   wrapper.style.cssText='position:relative;display:block;touch-action:pan-y';
   shield.style.cssText='position:absolute;inset:0;z-index:2;display:block;touch-action:pan-y;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none';
   input.style.setProperty('pointer-events','none','important');
   shield.setAttribute('aria-hidden','true');
   input.before(wrapper);wrapper.append(input,shield);
   shields.set(input,shield);controls.set(shield,input);values.set(input,input.value);
  }
  input.removeAttribute('inert');
  input.dataset.sliderLocked=String(input!==unlocked);
  input.setAttribute('aria-readonly',String(input!==unlocked));
  input.setAttribute('aria-description','Mantené pulsado 2 segundos para ajustar. Con teclado, mantené Espacio o Enter; después usá las flechas.');
 }}
 function end(old){
  if(!old)return;
  try{if(old.pointerId!=null && old.shield.hasPointerCapture?.(old.pointerId))old.shield.releasePointerCapture(old.pointerId);}catch{}
  if(old.changed){
   try{old.input.dispatchEvent(new view.Event('change',{bubbles:true}));}
   finally{onEnd(old.input);}
  }
 }
 function finish(){const old=gesture;gesture=undefined;end(old);}
 function cancelHold(){view.clearTimeout(holdTimer);holdTimer=undefined;pending=undefined;}
 function lock(){
  ++idleVersion;view.clearTimeout(idleTimer);idleTimer=undefined;cancelHold();
  const old=gesture;gesture=undefined;unlocked=undefined;
  // Revoke ownership before callbacks, including autosave, can run or fail.
  decorate();announce(help);end(old);
 }
 function idle(){
  view.clearTimeout(idleTimer);const version=++idleVersion;
  idleTimer=view.setTimeout(()=>{if(version===idleVersion)lock();},idleMs);
 }
 function sync(){lock();for(const input of sliders())values.set(input,input.value);}
 function unlock(input){unlocked=input;decorate();announce('Barra desbloqueada. Deslizá para ajustar.');idle();}
 function begin(input,pointerId,x){gesture={input,shield:shields.get(input),pointerId,x,start:Number(input.value),changed:false};}
 function change(value){
  if(!gesture || gesture.input!==unlocked || !editable(gesture.input)){lock();return;}
  const input=gesture.input,min=input.min===''?0:Number(input.min),max=input.max===''?100:Number(input.max),step=Number(input.step)||1;
  const next=Math.max(min,Math.min(max,min+Math.round((value-min)/step)*step));
  if(Math.abs(next-Number(input.value))<step/100)return;
  if(!gesture.changed){onStart(input);gesture.changed=true;}
  input.value=String(Number(next.toFixed(8)));values.set(input,input.value);
  input.dispatchEvent(new view.Event('input',{bubbles:true}));idle();
 }
 // Guard native edits as well as pointer/key handlers. Programmatic restoration
 // uses assignments or synthetic events and is synchronized after recovery.
 for(const type of ['input','change'])root.addEventListener(type,event=>{
  const input=range(event.target);if(!input)return;
  if(event.isTrusted){input.value=values.get(input) ?? input.value;suppress(event);return;}
  values.set(input,input.value);
 },true);
 function hold(input,kind,event){
  cancelHold();pending={input,kind,pointerId:event.pointerId,x:event.clientX,y:event.clientY};
  const start=pending;
  holdTimer=view.setTimeout(()=>{
   if(pending!==start || !editable(input)){cancelHold();return;}
   pending=undefined;unlock(input);
   if(kind==='pointer'){
    begin(input,start.pointerId,start.x);
    try{gesture.shield.setPointerCapture(start.pointerId);}catch{}
   }
  },holdMs);
 }
 root.addEventListener('pointerdown',event=>{
  const input=range(event.target);
  if(!input){lock();return;}
  suppress(event);
  if((event.button!=null && event.button!==0) || !editable(input))return;
  finish();cancelHold();
  if(unlocked && unlocked!==input)lock();
  input.focus({preventScroll:true});values.set(input,input.value);
  if(unlocked===input){begin(input,event.pointerId,event.clientX);try{gesture.shield.setPointerCapture(event.pointerId);}catch{}idle();}
  else hold(input,'pointer',event);
 },true);
 view.addEventListener('pointermove',event=>{
  if(pending?.kind==='pointer' && event.pointerId===pending.pointerId){
   if(Math.hypot(event.clientX-pending.x,event.clientY-pending.y)>10)cancelHold();
   return; // Vertical swipes remain available for scrolling.
  }
  if(!gesture || event.pointerId!==gesture.pointerId)return;
  if(gesture.input!==unlocked){lock();return;}
  suppress(event);idle();
  const input=gesture.input,width=Math.max(1,input.getBoundingClientRect().width-27);
  const direction=view.getComputedStyle(input).direction==='rtl'?-1:1;
  change(gesture.start+direction*(event.clientX-gesture.x)/width*(Number(input.max)-Number(input.min)));
 },true);
 function release(event){
  if(pending?.kind==='pointer' && event.pointerId===pending.pointerId)cancelHold();
  if(gesture && event.pointerId===gesture.pointerId){try{finish();}finally{if(unlocked)idle();}}
 }
 view.addEventListener('pointerup',release,true);
 view.addEventListener('pointercancel',event=>{if(event.pointerId===pending?.pointerId || event.pointerId===gesture?.pointerId)lock();},true);
 root.addEventListener('lostpointercapture',event=>{if(gesture?.pointerId===event.pointerId){try{finish();}finally{if(unlocked)idle();}}},true);
 root.addEventListener('keydown',event=>{
  const input=range(event.target);if(!input || event.ctrlKey || event.metaKey || event.altKey)return;
  if(event.key==='Escape'){suppress(event);lock();return;}
  if([' ','Enter'].includes(event.key)){
   suppress(event);if(event.repeat || !editable(input))return;
   if(unlocked && unlocked!==input)lock();
   if(unlocked===input)idle();else hold(input,'keyboard',event);
   return;
  }
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key))return;
  suppress(event);if(unlocked!==input || !editable(input))return;
  if(!gesture)begin(input,null,0);
  const step=Number(input.step)||1,value=Number(input.value),direction=view.getComputedStyle(input).direction==='rtl'?-1:1;
  const delta={ArrowLeft:-direction,ArrowRight:direction,ArrowUp:1,ArrowDown:-1,PageUp:10,PageDown:-10}[event.key];
  idle();change(event.key==='Home'?Number(input.min):event.key==='End'?Number(input.max):value+delta*step);
 },true);
 root.addEventListener('keyup',event=>{
  if(!range(event.target))return;
  if([' ','Enter'].includes(event.key)){suppress(event);if(pending?.kind==='keyboard')cancelHold();}
  if(gesture?.pointerId===null){try{finish();}finally{if(unlocked)idle();}}
 },true);
 root.addEventListener('focusout',event=>{if(range(event.target))lock();},true);
 for(const type of ['click','contextmenu'])root.addEventListener(type,event=>{if(range(event.target))suppress(event);},true);
 view.addEventListener('blur',lock);view.addEventListener('pagehide',lock);
 doc.addEventListener('visibilitychange',()=>{if(doc.visibilityState==='hidden')lock();});
 const observer=new MutationObserver(()=>{
  if((unlocked && !editable(unlocked)) || (pending && !editable(pending.input)))lock();
  decorate();
 });
 observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden']});
 decorate();announce(help);
 return {lock,sync,get unlocked(){return unlocked;}};
}
globalThis.installSliderHoldControls=installSliderHoldControls;
