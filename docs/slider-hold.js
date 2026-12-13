// Native ranges own dragging. A hold only grants permission; it never replaces
// native pointer/touch input, captures the pointer, or synthesizes slider values.
function installSliderHoldControls(root,{onStart=()=>{},onEnd=()=>{},canEdit=()=>true,announce=()=>{},holdMs=2000,idleMs=4000}={}){
 const doc=root.ownerDocument,view=doc.defaultView,values=new WeakMap();
 let owner,ownerTouch=false,held,recording,holdTimer,idleTimer,finishTimer,direct=false;
 const now=()=>view.performance?.now?.() ?? Date.now();
 const sliders=()=>root.querySelectorAll('input[type="range"]');
 const range=target=>target?.matches?.('input[type="range"]') && root.contains(target)?target:null;
 const editable=input=>input && root.contains(input) && !input.disabled && !input.closest('[hidden]') && canEdit();
 const help='Mantené una barra 2 segundos. Si la pulsación falla, activá «Usar barras sin bloqueo».';
 const suppress=event=>{if(event.cancelable!==false)event.preventDefault();event.stopImmediatePropagation();};
 function decorate(){for(const input of sliders()){
  // Remove remnants of the old shield when a page reinitializes controls.
  const wrapper=input.parentElement;
  if(wrapper?.classList?.contains('slider-hold-track')){wrapper.before(input);wrapper.remove();}
  input.style.setProperty('pointer-events','auto','important');input.removeAttribute('inert');
  if(!values.has(input))values.set(input,input.value);
  input.dataset.sliderLocked=String(!direct && input!==owner);
  input.dataset.sliderHolding=String(!direct && input===held?.input && input!==owner);
  input.setAttribute('aria-readonly',String(!direct && input!==owner));
  input.setAttribute('aria-description','Mantené 2 segundos para ajustar. También podés activar Usar barras sin bloqueo.');
 }}
 function finish(){
  view.clearTimeout(finishTimer);finishTimer=undefined;
  const input=recording;recording=undefined;if(input)onEnd(input);
 }
 function cancelHeld(){view.clearTimeout(holdTimer);holdTimer=undefined;held=undefined;decorate();}
 function lock(){
  view.clearTimeout(idleTimer);view.clearTimeout(holdTimer);idleTimer=holdTimer=undefined;
  owner=undefined;ownerTouch=false;held=undefined;decorate();
  announce(direct?'Barras sin bloqueo. Podés ajustarlas directamente.':help);finish();
 }
 function idle(){view.clearTimeout(idleTimer);if(!direct)idleTimer=view.setTimeout(lock,idleMs);}
 function unlock(input,isTouch=false){
  if(!editable(input))return;
  owner=input;ownerTouch=isTouch;view.clearTimeout(holdTimer);holdTimer=undefined;decorate();
  announce('Barra habilitada. Deslizá para ajustar; se bloquea tras 4 segundos sin uso.');idle();
 }
 function checkHold(input=held?.input){
  // Also checked on movement, native input and release: a throttled timer on a
  // phone must never leave a completed hold yellow and unusable forever.
  if(!direct && held?.input===input && now()-held.since>=holdMs)unlock(input,held.isTouch);
 }
 function press(input,event,touch){
  if(!editable(input))return;
  if(direct){finish();values.set(input,input.value);return;}
  const isTouch=!!touch || event.pointerType==='touch';
  if(held?.input===input && isTouch && held.isTouch && held.touchId==null && touch){held.touchId=touch.identifier;return;}
  if(held?.input===input && isTouch && held.isTouch && event.pointerType==='touch' && held.pointerId==null){held.pointerId=event.pointerId;return;}
  finish();cancelHeld();
  if(owner && owner!==input){owner=undefined;ownerTouch=false;view.clearTimeout(idleTimer);}
  values.set(input,input.value);
  held={input,since:now(),isTouch,pointerId:touch?undefined:event.pointerId,touchId:touch?.identifier,
    x:touch?.clientX ?? event.clientX,y:touch?.clientY ?? event.clientY};
  if(owner===input){ownerTouch=isTouch;idle();decorate();return;}
  const attempt=held;decorate();
  holdTimer=view.setTimeout(()=>{if(held===attempt)checkHold(input);},holdMs);
 }
 function move(event,touch){
  if(!held)return;
  if(touch ? held.touchId!==touch.identifier : held.pointerId!==event.pointerId)return;
  const x=touch?.clientX ?? event.clientX,y=touch?.clientY ?? event.clientY;
  if(owner!==held.input && held.isTouch && Number.isFinite(y) && Math.abs(y-held.y)>16 && Math.abs(y-held.y)>Math.abs(x-held.x)){
   cancelHeld();return; // Allow normal vertical scrolling; never unlock a scroll.
  }
  checkHold();if(owner===held?.input)idle();
 }
 function release(event,touch){
  if(!held || (touch ? held.touchId!==touch.identifier : held.pointerId!==event.pointerId))return;
  const input=held.input;checkHold(input);cancelHeld();
  if(owner===input)idle();
  view.clearTimeout(finishTimer);finishTimer=view.setTimeout(finish,0);
 }
 function sync(){lock();for(const input of sliders())values.set(input,input.value);}
 function accept(event){
  const input=range(event.target);if(!input)return;
  if(!event.isTrusted){values.set(input,input.value);return;}
  const proposed=input.value;checkHold(input);
  if(!editable(input) || (!direct && owner!==input)){
   input.value=values.get(input) ?? input.value;suppress(event);return;
  }
  if(event.type==='input' && recording!==input){
   finish();const previous=values.get(input) ?? proposed;
   // Native input changes value before dispatching. Snapshot the previous value
   // for undo, then restore the native proposal before other input handlers run.
   input.value=previous;try{onStart(input);recording=input;}finally{input.value=proposed;}
  }
  values.set(input,input.value);idle();
 }
 root.addEventListener('input',accept,true);root.addEventListener('change',accept,true);
 root.addEventListener('change',event=>{
  const input=range(event.target);if(input && (direct || owner===input)){finish();idle();}
 });
 root.addEventListener('pointerdown',event=>{
  const input=range(event.target);if(!input){lock();return;}
  if(event.button!=null && event.button!==0)return;
  press(input,event); // Never preventDefault: the native range must receive it.
 },true);
 root.addEventListener('touchstart',event=>{
  const input=range(event.target);if(!input){lock();return;}
  const touch=event.changedTouches?.[0];if(touch)press(input,event,touch);
 },{capture:true,passive:true});
 view.addEventListener('pointermove',event=>move(event),true);
 view.addEventListener('touchmove',event=>{for(const t of Array.from(event.changedTouches || []))move(event,t);},{capture:true,passive:true});
 view.addEventListener('pointerup',event=>release(event),true);
 view.addEventListener('touchend',event=>{for(const t of Array.from(event.changedTouches || []))release(event,t);},{capture:true,passive:true});
 view.addEventListener('pointercancel',event=>{
  if(held?.pointerId===event.pointerId && held.touchId==null)lock();
 },true);
 view.addEventListener('touchcancel',event=>{
  if(Array.from(event.changedTouches || []).some(t=>held?.touchId===t.identifier))lock();
 },{capture:true,passive:true});
 root.addEventListener('keydown',event=>{
  const input=range(event.target);if(!input || direct || event.ctrlKey || event.metaKey || event.altKey)return;
  if(event.key==='Escape'){suppress(event);lock();return;}
  if([' ','Enter'].includes(event.key)){
   suppress(event);if(!event.repeat)press(input,{pointerId:'keyboard'});return;
  }
  if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)){
   checkHold(input);if(owner!==input)suppress(event);else idle();
  }
 },true);
 root.addEventListener('keyup',event=>{
  if(range(event.target) && [' ','Enter'].includes(event.key)){suppress(event);release({pointerId:'keyboard'});}
 },true);
 root.addEventListener('focusout',event=>{if(range(event.target) && !ownerTouch && !held?.isTouch)lock();},true);
 root.addEventListener('contextmenu',event=>{if(range(event.target) && !direct)suppress(event);},true);
 view.addEventListener('blur',lock);view.addEventListener('pagehide',lock);
 doc.addEventListener('visibilitychange',()=>{if(doc.visibilityState==='hidden')lock();});
 new MutationObserver(()=>{
  if((owner && !editable(owner)) || (held && !editable(held.input)))lock();decorate();
 }).observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden']});
 decorate();announce(help);
 return {lock,sync,setDirectMode(value){try{lock();}finally{direct=!!value;decorate();announce(direct?'Barras sin bloqueo. Podés ajustarlas directamente.':help);}},get unlocked(){return owner;},get directMode(){return direct;}};
}
globalThis.installSliderHoldControls=installSliderHoldControls;
