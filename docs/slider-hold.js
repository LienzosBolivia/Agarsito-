// The native range never handles a pointer/touch. One owner changes values after
// a deliberate hold; touch streams remain independent of compatibility pointers.
function installSliderHoldControls(root,{onStart=()=>{},onEnd=()=>{},canEdit=()=>true,announce=()=>{},holdMs=2000,idleMs=4000}={}){
 const doc=root.ownerDocument,view=doc.defaultView;
 const shields=new WeakMap(),controls=new WeakMap(),values=new WeakMap();
 let unlocked,pending,gesture,scrolling,holdTimer,idleTimer,idleVersion=0,unlockedByTouch=false;
 const sliders=()=>root.querySelectorAll('input[type="range"]');
 const range=target=>controls.get(target) || (target?.matches?.('input[type="range"]') && root.contains(target)?target:null);
 const editable=input=>input && root.contains(input) && !input.disabled && !input.closest('[hidden]') && canEdit();
 const help='Mantené presionada una barra 2 segundos para ajustarla. Se bloquea tras 4 segundos sin uso.';
 const suppress=event=>{if(event.cancelable!==false)event.preventDefault();event.stopImmediatePropagation();};
 const owns=(state,source,id)=>state?.source===source && state.id===id;
 const touching=()=>pending?.source==='touch' || gesture?.source==='touch' || scrolling?.source==='touch';
 function decorate(){for(const input of sliders()){
  if(!shields.has(input)){
   const wrapper=doc.createElement('div'),shield=doc.createElement('span');
   wrapper.className='slider-hold-track';shield.className='slider-hold-hit';
   wrapper.style.cssText='position:relative;display:block;touch-action:pan-y';
   // Fixed before contact: changing touch-action during a gesture is too late.
   // Vertical swipes on this shield are forwarded to the scroll container below.
   shield.style.cssText='position:absolute;inset:0;z-index:2;display:block;touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none';
   input.style.setProperty('pointer-events','none','important');
   shield.setAttribute('aria-hidden','true');input.before(wrapper);wrapper.append(input,shield);
   shields.set(input,shield);controls.set(shield,input);values.set(input,input.value);
  }
  input.removeAttribute('inert');input.dataset.sliderLocked=String(input!==unlocked);
  input.dataset.sliderHolding=String(input===pending?.input);
  input.setAttribute('aria-readonly',String(input!==unlocked));
  input.setAttribute('aria-description','Mantené pulsado 2 segundos para ajustar. Con teclado, mantené Espacio o Enter; después usá las flechas.');
 }}
 function end(old){
  if(!old)return;
  try{if(old.source==='pointer' && old.shield.hasPointerCapture?.(old.id))old.shield.releasePointerCapture(old.id);}catch{}
  if(old.changed){try{old.input.dispatchEvent(new view.Event('change',{bubbles:true}));}finally{onEnd(old.input);}}
 }
 function finish(){const old=gesture;gesture=undefined;end(old);}
 function cancelHold(){view.clearTimeout(holdTimer);holdTimer=undefined;pending=undefined;decorate();}
 function lock(){
  ++idleVersion;view.clearTimeout(idleTimer);idleTimer=undefined;
  view.clearTimeout(holdTimer);holdTimer=undefined;
  const old=gesture;gesture=undefined;pending=undefined;scrolling=undefined;unlocked=undefined;unlockedByTouch=false;
  // Revoke ownership before autosave or any callbacks can run or fail.
  decorate();announce(help);end(old);
 }
 function idle(){view.clearTimeout(idleTimer);const version=++idleVersion;idleTimer=view.setTimeout(()=>{if(version===idleVersion)lock();},idleMs);}
 function sync(){lock();for(const input of sliders())values.set(input,input.value);}
 function unlock(input,pointerType){unlocked=input;unlockedByTouch=pointerType==='touch';decorate();announce('Barra desbloqueada. Deslizá para ajustar.');idle();}
 function begin(input,source,id,x,pointerType){gesture={input,shield:shields.get(input),source,id,x,pointerType,start:Number(input.value),changed:false};}
 function capture(){if(gesture?.source==='pointer')try{gesture.shield.setPointerCapture(gesture.id);}catch{}}
 function change(value){
  if(!gesture || gesture.input!==unlocked || !editable(gesture.input)){lock();return;}
  const input=gesture.input,min=input.min===''?0:Number(input.min),max=input.max===''?100:Number(input.max),step=Number(input.step)||1;
  const next=Math.max(min,Math.min(max,min+Math.round((value-min)/step)*step));
  if(Math.abs(next-Number(input.value))<step/100)return;
  if(!gesture.changed){onStart(input);gesture.changed=true;}
  input.value=String(Number(next.toFixed(8)));values.set(input,input.value);
  input.dispatchEvent(new view.Event('input',{bubbles:true}));idle();
 }
 for(const type of ['input','change'])root.addEventListener(type,event=>{
  const input=range(event.target);if(!input)return;
  if(event.isTrusted){input.value=values.get(input) ?? input.value;suppress(event);return;}
  values.set(input,input.value);
 },true);
 function hold(input,source,id,x,y,pointerType){
  cancelHold();pending={input,source,id,x,y,lastX:x,lastY:y,pointerType};const start=pending;decorate();
  holdTimer=view.setTimeout(()=>{
   if(pending!==start || !editable(input)){cancelHold();return;}
   pending=undefined;unlock(input,pointerType);
   if(source!=='keyboard'){begin(input,source,id,start.lastX,pointerType);capture();}
  },holdMs);
 }
 function press(input,source,id,x,y,pointerType){
  if(!editable(input))return;
  finish();cancelHold();scrolling=undefined;
  if(unlocked && unlocked!==input)lock();
  // Focusing a native range on touch can hand the gesture back to the browser.
  if(pointerType!=='touch')input.focus({preventScroll:true});
  values.set(input,input.value);
  if(unlocked===input){unlockedByTouch=pointerType==='touch';begin(input,source,id,x,pointerType);capture();idle();}
  else hold(input,source,id,x,y,pointerType);
 }
 function scrollContainer(input){
  for(let node=input.parentElement;node && node!==doc;node=node.parentElement){
   if(/auto|scroll/.test(view.getComputedStyle(node).overflowY) && node.scrollHeight>node.clientHeight)return node;
  }
  return doc.scrollingElement;
 }
 function move(source,id,x,y,event){
  if(owns(scrolling,source,id)){
   suppress(event);if(scrolling.container)scrolling.container.scrollTop+=scrolling.lastY-y;scrolling.lastY=y;return;
  }
  if(owns(pending,source,id)){
   const dx=x-pending.x,dy=y-pending.y,tolerance=pending.pointerType==='touch'?24:10;
   pending.lastX=x;pending.lastY=y;
   if(Math.hypot(dx,dy)>tolerance){
    const old=pending;cancelHold();
    if(old.pointerType==='touch' && Math.abs(dy)>Math.abs(dx)){
     scrolling={source,id,lastY:y,container:scrollContainer(old.input)};
     suppress(event);if(scrolling.container)scrolling.container.scrollTop-=dy;
    }
   }
   return;
  }
  if(!owns(gesture,source,id))return;
  if(gesture.input!==unlocked){lock();return;}
  suppress(event);idle();
  const input=gesture.input,width=Math.max(1,input.getBoundingClientRect().width-27);
  const direction=view.getComputedStyle(input).direction==='rtl'?-1:1;
  change(gesture.start+direction*(x-gesture.x)/width*(Number(input.max)-Number(input.min)));
 }
 function release(source,id){
  if(owns(pending,source,id))cancelHold();
  if(owns(scrolling,source,id))scrolling=undefined;
  if(owns(gesture,source,id)){try{finish();}finally{if(unlocked)idle();}}
 }
 function cancel(source,id){if(owns(pending,source,id) || owns(gesture,source,id) || owns(scrolling,source,id))lock();}
 root.addEventListener('pointerdown',event=>{
  const input=range(event.target);if(!input){lock();return;}
  suppress(event);
  if(event.button!=null && event.button!==0)return;
  if(event.pointerType==='touch' && touching())return;
  press(input,'pointer',event.pointerId,event.clientX,event.clientY,event.pointerType || 'mouse');
 },true);
 view.addEventListener('pointermove',event=>move('pointer',event.pointerId,event.clientX,event.clientY,event),true);
 view.addEventListener('pointerup',event=>release('pointer',event.pointerId),true);
 view.addEventListener('pointercancel',event=>cancel('pointer',event.pointerId),true);
 root.addEventListener('lostpointercapture',event=>{if(owns(gesture,'pointer',event.pointerId)){try{finish();}finally{if(unlocked)idle();}}},true);
 // Use Touch Events on phones. Compatibility pointercancel/focus events must
 // not cancel a finger that is still held on the shield.
 root.addEventListener('touchstart',event=>{
  const input=range(event.target);if(!input){lock();return;}
  const touch=event.changedTouches?.[0];if(!touch)return;
  suppress(event);press(input,'touch',touch.identifier,touch.clientX,touch.clientY,'touch');
 },{capture:true,passive:false});
 view.addEventListener('touchmove',event=>{for(const touch of Array.from(event.changedTouches || []))move('touch',touch.identifier,touch.clientX,touch.clientY,event);},{capture:true,passive:false});
 view.addEventListener('touchend',event=>{for(const touch of Array.from(event.changedTouches || []))release('touch',touch.identifier);},{capture:true,passive:true});
 view.addEventListener('touchcancel',event=>{
  const touches=Array.from(event.changedTouches || []);
  if(!touches.length && touching())lock();
  else for(const touch of touches)cancel('touch',touch.identifier);
 },{capture:true,passive:true});
 root.addEventListener('keydown',event=>{
  const input=range(event.target);if(!input || event.ctrlKey || event.metaKey || event.altKey)return;
  if(event.key==='Escape'){suppress(event);lock();return;}
  if([' ','Enter'].includes(event.key)){
   suppress(event);if(event.repeat || !editable(input))return;
   if(unlocked && unlocked!==input)lock();
   if(unlocked===input){unlockedByTouch=false;idle();}else hold(input,'keyboard',null,0,0,'keyboard');return;
  }
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key))return;
  suppress(event);if(unlocked!==input || !editable(input))return;
  if(!gesture){unlockedByTouch=false;begin(input,'keyboard',null,0,'keyboard');}
  const step=Number(input.step)||1,value=Number(input.value),direction=view.getComputedStyle(input).direction==='rtl'?-1:1;
  const delta={ArrowLeft:-direction,ArrowRight:direction,ArrowUp:1,ArrowDown:-1,PageUp:10,PageDown:-10}[event.key];
  idle();change(event.key==='Home'?Number(input.min):event.key==='End'?Number(input.max):value+delta*step);
 },true);
 root.addEventListener('keyup',event=>{
  if(!range(event.target))return;
  if([' ','Enter'].includes(event.key)){suppress(event);if(pending?.source==='keyboard')cancelHold();}
  if(gesture?.source==='keyboard'){try{finish();}finally{if(unlocked)idle();}}
 },true);
 // Phone focus changes after touchend must not shorten the timed adjustment window.
 root.addEventListener('focusout',event=>{if(range(event.target) && !unlockedByTouch && !touching() && pending?.pointerType!=='touch' && gesture?.pointerType!=='touch')lock();},true);
 for(const type of ['click','contextmenu'])root.addEventListener(type,event=>{if(range(event.target))suppress(event);},true);
 view.addEventListener('blur',lock);view.addEventListener('pagehide',lock);
 doc.addEventListener('visibilitychange',()=>{if(doc.visibilityState==='hidden')lock();});
 const observer=new MutationObserver(()=>{
  if((unlocked && !editable(unlocked)) || (pending && !editable(pending.input)))lock();decorate();
 });
 observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden']});
 decorate();announce(help);
 return {lock,sync,get unlocked(){return unlocked;}};
}
globalThis.installSliderHoldControls=installSliderHoldControls;
