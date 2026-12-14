// Touch/pointer gestures own hold-to-unlock and dragging directly on the range
// input so mobile browsers never hijack long presses or jump values on contact.
function installSliderHoldControls(root,{onStart=()=>{},onEnd=()=>{},canEdit=()=>true,announce=()=>{},holdMs=650,idleMs=5000}={}){
 const doc=root.ownerDocument,view=doc.defaultView,values=new WeakMap(),progressActive=new WeakSet(),activeLabels=new Set(),described=new WeakSet();
 let owner,ownerTouch=false,session,keyboardDrag,holdTimer,holdRaf,idleTimer;
 const now=()=>view.performance?.now?.() ?? Date.now();
 const sliders=()=>root.querySelectorAll('input[type="range"]');
 const range=target=>target?.matches?.('input[type="range"]') && root.contains(target)?target:null;
 const editable=input=>!!(input && root.contains(input) && !input.disabled && !input.closest?.('[hidden]') && canEdit());
 const help='Mantené una barra presionada para desbloquearla.';
 const suppress=event=>{if(event.cancelable!==false)event.preventDefault();event.stopImmediatePropagation?.();};
 const cssEscape=id=>view.CSS?.escape?view.CSS.escape(id):String(id).replace(/["\\]/g,'\\$&');
 function findLabel(input){
  if(!input)return null;
  if(input.labels?.[0])return input.labels[0];
  if(input.id && root.querySelector){
   const byFor=root.querySelector('label[for="'+cssEscape(input.id)+'"]');
   if(byFor)return byFor;
  }
  return input.closest?.('label') || null;
 }
 function isOwnerLabelTarget(target){
  if(!owner || !target)return false;
  const label=findLabel(owner);
  return !!(label && (target===label || label.contains?.(target)));
 }
 function scrollContainer(input){
  for(let node=input?.parentElement;node && node!==doc;node=node.parentElement){
   const overflowY=view.getComputedStyle?.(node)?.overflowY;
   if((overflowY?/auto|scroll/.test(overflowY):true) && node.scrollHeight>node.clientHeight)return node;
  }
  return doc.scrollingElement || doc.documentElement || null;
 }
 function clearHoldTimers(){
  view.clearTimeout(holdTimer);holdTimer=undefined;
  if(holdRaf!=null){view.cancelAnimationFrame?.(holdRaf);holdRaf=undefined;}
 }
 function decorate(){
  const holdingInput=session?.mode==='hold'?session.input:undefined;
  const nextLabels=new Map();
  for(const input of sliders()){
   const wrapper=input.parentElement;
   if(wrapper?.classList?.contains?.('slider-hold-track')){wrapper.before(input);wrapper.remove();}
   if(input.style){
    const currentPe=input.style.values?input.style.values['pointer-events']:input.style.pointerEvents;
    if(currentPe!=='auto')input.style.setProperty?.('pointer-events','auto','important');
    if(input!==holdingInput && progressActive.has(input)){
     input.style.removeProperty?.('--hold-progress');
     progressActive.delete(input);
    }
   }
   if(input.getAttribute?.('inert')!=null)input.removeAttribute?.('inert');
   if(!values.has(input))values.set(input,input.value);
   const lockedStr=String(input!==owner);
   const holdingStr=String(input===holdingInput);
   if(input.dataset){
    if(input.dataset.sliderLocked!==lockedStr)input.dataset.sliderLocked=lockedStr;
    if(input.dataset.sliderHolding!==holdingStr)input.dataset.sliderHolding=holdingStr;
   }
   if(input.getAttribute?.('aria-readonly')!==lockedStr)input.setAttribute?.('aria-readonly',lockedStr);
   if(!described.has(input)){
    input.setAttribute?.('aria-description','Mantené presionada la barra un momento para desbloquearla y deslizar.');
    described.add(input);
   }
   const label=findLabel(input);
   if(label){
    if(input===holdingInput)nextLabels.set(label,{state:'holding',badge:label.contains?.(input)?'':'holding'});
    else if(input===owner)nextLabels.set(label,{state:'unlocked',badge:label.contains?.(input)?'':'unlocked'});
   }
  }
  for(const label of activeLabels){
   if(!nextLabels.has(label)){
    if(label.dataset){delete label.dataset.sliderLabelState;delete label.dataset.sliderLabelBadge;}
    activeLabels.delete(label);
   }
  }
  for(const [label,info] of nextLabels){
   if(label.dataset){
    if(label.dataset.sliderLabelState!==info.state)label.dataset.sliderLabelState=info.state;
    if(info.badge){
     if(label.dataset.sliderLabelBadge!==info.badge)label.dataset.sliderLabelBadge=info.badge;
    }else if(label.dataset.sliderLabelBadge!==undefined){
     delete label.dataset.sliderLabelBadge;
    }
   }
   activeLabels.add(label);
  }
 }
 function updateHoldProgress(){
  if(session?.mode!=='hold')return;
  const ratio=Math.max(0,Math.min(1,(now()-session.since)/Math.max(1,holdMs)));
  if(session.input.style?.setProperty){
   session.input.style.setProperty('--hold-progress',ratio.toFixed(3));
   progressActive.add(session.input);
  }
 }
 function endDrag(drag){
  if(!drag)return;
  if(!drag.isTouch && drag.pointerId!=null){
   try{if(drag.input.hasPointerCapture?.(drag.pointerId))drag.input.releasePointerCapture(drag.pointerId);}catch{}
  }
  if(drag.changed){
   try{drag.input.dispatchEvent(new view.Event('change',{bubbles:true}));}
   finally{onEnd(drag.input);}
  }
 }
 function idle(){
  view.clearTimeout(idleTimer);
  idleTimer=view.setTimeout(lock,idleMs);
 }
 function lock(){
  clearHoldTimers();
  view.clearTimeout(idleTimer);idleTimer=undefined;
  const activeDrag=session?.mode==='drag'?session:keyboardDrag;
  session=undefined;keyboardDrag=undefined;owner=undefined;ownerTouch=false;
  // Revoke ownership before callbacks so errors in onEnd never leave a bar unlocked.
  decorate();announce(help);endDrag(activeDrag);
 }
 function unlock(input,isTouch=false){
  if(!editable(input))return false;
  clearHoldTimers();
  owner=input;ownerTouch=!!isTouch;
  if(session?.input===input && session.mode==='hold'){
   session.mode='drag';
   session.dragStartX=session.lastX;
   session.dragStartValue=Number(input.value);
   session.changed=false;
   if(!session.isTouch && session.pointerId!=null){
    try{input.setPointerCapture?.(session.pointerId);}catch{}
   }
  }
  decorate();
  try{view.navigator?.vibrate?.(18);}catch{}
  announce('Barra desbloqueada. Deslizá para ajustar.');
  idle();
  return true;
 }
 function checkHold(){
  if(session?.mode!=='hold')return false;
  if(now()-session.since>=holdMs)return unlock(session.input,session.isTouch);
  updateHoldProgress();
  return false;
 }
 function scheduleHold(){
  clearHoldTimers();
  const attempt=session;
  updateHoldProgress();
  holdTimer=view.setTimeout(()=>{if(session===attempt)checkHold();},holdMs);
  if(typeof view.requestAnimationFrame==='function'){
   const tick=()=>{
    if(session!==attempt || session?.mode!=='hold'){holdRaf=undefined;return;}
    if(!checkHold())holdRaf=view.requestAnimationFrame(tick);
   };
   holdRaf=view.requestAnimationFrame(tick);
  }
 }
 function cancelHold(message){
  clearHoldTimers();
  if(session?.mode==='hold')session=undefined;
  decorate();
  if(message)announce(message);
 }
 function applyValue(input,rawValue,state){
  if(!editable(input) || owner!==input){lock();return;}
  const min=input.min==='' || input.min==null?0:Number(input.min);
  const max=input.max==='' || input.max==null?100:Number(input.max);
  const step=input.step==='any'?0:(Number(input.step)>0?Number(input.step):1);
  let next=Math.max(min,Math.min(max,rawValue));
  if(step>0)next=Math.max(min,Math.min(max,min+Math.round((next-min)/step)*step));
  const clean=Number(next.toFixed(8)) || 0;
  const formatted=String(clean);
  if(formatted===input.value)return;
  if(!state.changed){onStart(input);state.changed=true;}
  input.value=formatted;
  values.set(input,formatted);
  input.dispatchEvent(new view.Event('input',{bubbles:true}));
 }
 function startPress(input,{isTouch,pointerId=null,touchId=null,x=0,y=0}){
  if(!editable(input))return;
  if(keyboardDrag){const oldKb=keyboardDrag;keyboardDrag=undefined;endDrag(oldKb);}
  if(session?.mode==='drag'){const oldDrag=session;session=undefined;endDrag(oldDrag);}
  clearHoldTimers();
  if(owner && owner!==input){
   owner=undefined;ownerTouch=false;view.clearTimeout(idleTimer);idleTimer=undefined;
  }
  values.set(input,input.value);
  if(owner===input){
   ownerTouch=!!isTouch;
   session={input,mode:'drag',isTouch:!!isTouch,pointerId,touchId,x,y,lastX:x,lastY:y,dragStartX:x,dragStartValue:Number(input.value),changed:false};
   if(!isTouch && pointerId!=null){try{input.setPointerCapture?.(pointerId);}catch{}}
   idle();decorate();return;
  }
  session={input,mode:'hold',isTouch:!!isTouch,pointerId,touchId,x,y,lastX:x,lastY:y,since:now(),changed:false};
  decorate();scheduleHold();
 }
 function handleMove(x,y,event){
  if(!session)return;
  if(session.mode==='scroll'){
   suppress(event);
   if(session.container)session.container.scrollTop+=session.lastY-y;
   session.lastY=y;
   return;
  }
  if(session.mode==='hold'){
   if(session.isTouch)suppress(event);
   if(checkHold()){
    // Transitioned directly into drag at lastX; fall through to apply this move.
    if(!session || session.mode!=='drag')return;
   }else{
    const dx=x-session.x,dy=y-session.y;
    if(session.isTouch && Number.isFinite(dy) && Math.abs(dy)>16 && Math.abs(dy)>Math.abs(dx)*1.25){
     const container=scrollContainer(session.input),touchId=session.touchId,pointerId=session.pointerId;
     clearHoldTimers();
     session={mode:'scroll',isTouch:true,touchId,pointerId,lastY:y,container};
     decorate();
     suppress(event);
     if(container)container.scrollTop-=dy;
     return;
    }
    const maxHoriz=session.isTouch?28:12;
    if(Number.isFinite(dx) && Math.abs(dx)>maxHoriz){cancelHold();return;}
    session.lastX=x;session.lastY=y;
    return;
   }
  }
  if(session.mode==='drag'){
   if(session.isTouch)suppress(event);
   if(owner!==session.input || !editable(session.input)){lock();return;}
   idle();
   const input=session.input;
   const min=input.min==='' || input.min==null?0:Number(input.min);
   const max=input.max==='' || input.max==null?100:Number(input.max);
   const width=Math.max(1,(input.getBoundingClientRect?.().width || 200)-27);
   const direction=view.getComputedStyle?.(input)?.direction==='rtl'?-1:1;
   session.lastX=x;session.lastY=y;
   applyValue(input,session.dragStartValue+direction*(x-session.dragStartX)/width*(max-min),session);
  }
 }
 function handleEnd(){
  if(!session)return;
  const active=session;
  if(active.mode==='scroll'){session=undefined;return;}
  if(active.mode==='hold'){
   if(checkHold()){
    session=undefined;
    idle();
    return;
   }
   cancelHold('Mantené presionada la barra un instante para desbloquearla.');
   return;
  }
  if(active.mode==='drag'){
   session=undefined;
   try{endDrag(active);}finally{if(owner===active.input)idle();}
  }
 }
 function handleCancel(){
  if(!session)return;
  const active=session;
  session=undefined;
  clearHoldTimers();
  if(active.mode==='drag'){try{endDrag(active);}finally{if(owner===active.input)idle();}}
  else decorate();
 }
 function sync(){lock();for(const input of sliders())values.set(input,input.value);}
 function accept(event){
  const input=range(event.target);if(!input)return;
  if(!event.isTrusted){values.set(input,input.value);return;}
  // Reject any native browser range mutation so only controlled drag edits apply.
  input.value=values.get(input) ?? input.value;
  suppress(event);
 }
 root.addEventListener('input',accept,true);
 root.addEventListener('change',accept,true);
 root.addEventListener('mousedown',event=>{if(range(event.target))suppress(event);},true);
 root.addEventListener('touchstart',event=>{
  const input=range(event.target);
  if(!input){
   if(session?.isTouch)return;
   if(!isOwnerLabelTarget(event.target))lock();
   return;
  }
  if(!editable(input)){if(!session?.isTouch)lock();return;}
  suppress(event);
  const touch=event.changedTouches?.[0];if(!touch)return;
  if(session && session.input===input){
   if(session.isTouch && session.touchId==null){session.touchId=touch.identifier;return;}
   if(session.touchId!=null && session.touchId!==touch.identifier)return;
  }
  startPress(input,{isTouch:true,touchId:touch.identifier,x:touch.clientX,y:touch.clientY});
 },{capture:true,passive:false});
 root.addEventListener('pointerdown',event=>{
  const input=range(event.target);
  if(!input){
   if(session?.isTouch)return;
   if(!isOwnerLabelTarget(event.target))lock();
   return;
  }
  if(event.button!=null && event.button!==0)return;
  if(!editable(input)){if(!session?.isTouch)lock();return;}
  suppress(event);
  const isTouch=event.pointerType==='touch';
  if(isTouch && session && session.input===input && session.isTouch){
   if(session.pointerId==null && session.touchId!=null)session.pointerId=event.pointerId;
   return;
  }
  if(!isTouch && input.focus)try{input.focus({preventScroll:true});}catch{}
  startPress(input,{isTouch,pointerId:event.pointerId,touchId:null,x:event.clientX,y:event.clientY});
 },true);
 view.addEventListener('touchmove',event=>{
  if(!session || session.touchId==null)return;
  const touch=Array.from(event.changedTouches || []).find(t=>t.identifier===session.touchId);
  if(touch)handleMove(touch.clientX,touch.clientY,event);
 },{capture:true,passive:false});
 view.addEventListener('pointermove',event=>{
  if(!session || session.touchId!=null || session.pointerId!==event.pointerId)return;
  handleMove(event.clientX,event.clientY,event);
 },true);
 view.addEventListener('touchend',event=>{
  if(!session || session.touchId==null)return;
  if(Array.from(event.changedTouches || []).some(t=>t.identifier===session.touchId))handleEnd();
 },{capture:true,passive:true});
 view.addEventListener('pointerup',event=>{
  if(!session || session.touchId!=null || session.pointerId!==event.pointerId)return;
  handleEnd();
 },true);
 view.addEventListener('touchcancel',event=>{
  if(!session || session.touchId==null)return;
  const touches=Array.from(event.changedTouches || []);
  if(!touches.length || touches.some(t=>t.identifier===session.touchId))handleCancel();
 },{capture:true,passive:true});
 view.addEventListener('pointercancel',event=>{
  if(!session || session.touchId!=null || session.pointerId!==event.pointerId)return;
  handleCancel();
 },true);
 root.addEventListener('lostpointercapture',event=>{
  if(session?.mode==='drag' && !session.isTouch && session.pointerId===event.pointerId){
   const active=session;session=undefined;
   try{endDrag(active);}finally{if(owner===active.input)idle();}
  }
 },true);
 root.addEventListener('keydown',event=>{
  const input=range(event.target);if(!input || event.ctrlKey || event.metaKey || event.altKey)return;
  if(event.key==='Escape'){suppress(event);lock();return;}
  if([' ','Enter'].includes(event.key)){
   suppress(event);if(event.repeat || !editable(input))return;
   if(owner && owner!==input)lock();
   if(owner===input){ownerTouch=false;idle();return;}
   startPress(input,{isTouch:false,pointerId:'keyboard',touchId:null,x:0,y:0});
   return;
  }
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key))return;
  suppress(event);if(owner!==input || !editable(input))return;
  ownerTouch=false;
  if(!keyboardDrag || keyboardDrag.input!==input)keyboardDrag={input,isTouch:false,changed:false};
  const min=input.min==='' || input.min==null?0:Number(input.min);
  const max=input.max==='' || input.max==null?100:Number(input.max);
  const step=input.step==='any'?((max-min)/100 || 1):(Number(input.step)>0?Number(input.step):1);
  const direction=view.getComputedStyle?.(input)?.direction==='rtl'?-1:1;
  const delta={ArrowLeft:-direction,ArrowRight:direction,ArrowUp:1,ArrowDown:-1,PageUp:10,PageDown:-10}[event.key];
  const raw=event.key==='Home'?min:event.key==='End'?max:Number(input.value)+delta*step;
  idle();applyValue(input,raw,keyboardDrag);
 },true);
 root.addEventListener('keyup',event=>{
  const input=range(event.target);if(!input)return;
  if([' ','Enter'].includes(event.key)){
   suppress(event);
   if(session?.input===input && session.pointerId==='keyboard')handleEnd();
  }
  if(keyboardDrag && keyboardDrag.input===input){
   const oldKb=keyboardDrag;keyboardDrag=undefined;
   try{endDrag(oldKb);}finally{if(owner===input)idle();}
  }
 },true);
 root.addEventListener('focusout',event=>{if(range(event.target) && !ownerTouch && !session?.isTouch)lock();},true);
 root.addEventListener('contextmenu',event=>{if(range(event.target))suppress(event);},true);
 view.addEventListener('blur',lock);view.addEventListener('pagehide',lock);
 doc.addEventListener('visibilitychange',()=>{if(doc.visibilityState==='hidden')lock();});
 new MutationObserver(()=>{
  if((owner && !editable(owner)) || (session && session.mode!=='scroll' && !editable(session.input)))lock();
  decorate();
 }).observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden']});
 decorate();announce(help);
 return {lock,sync,get unlocked(){return owner;}};
}
globalThis.installSliderHoldControls=installSliderHoldControls;
