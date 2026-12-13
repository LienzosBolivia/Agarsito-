// Default-locked ranges. Pointer changes are applied only after a deliberate hold.
function installSliderHoldControls(root,{onStart=()=>{},onEnd=()=>{},canEdit=()=>true,announce=()=>{},holdMs=2000,idleMs=4000}={}){
 const view=root.ownerDocument.defaultView;
 let unlocked,pending,gesture,holdTimer,idleTimer;
 const sliders=()=>root.querySelectorAll('input[type="range"]');
 const range=target=>target?.matches?.('input[type="range"]') && root.contains(target)?target:null;
 const editable=input=>input && root.contains(input) && !input.disabled && !input.closest('[hidden]') && canEdit();
 const help='Mantené presionada una barra 2 segundos para ajustarla. Se bloquea tras 4 segundos sin uso.';
 function decorate(){for(const input of sliders()){
  input.removeAttribute('inert');
  input.dataset.sliderLocked=String(input!==unlocked);
  input.setAttribute('aria-readonly',String(input!==unlocked));
  input.setAttribute('aria-description','Mantené pulsado 2 segundos para ajustar. Con teclado, mantené Espacio o Enter; después usá las flechas.');
 }}
 function suppress(event){event.preventDefault();event.stopImmediatePropagation();}
 function finish(){
  if(!gesture)return;
  const old=gesture;gesture=undefined;
  try{if(old.pointerId!=null && old.input.hasPointerCapture?.(old.pointerId))old.input.releasePointerCapture(old.pointerId);}catch{}
  if(old.changed){old.input.dispatchEvent(new Event('change',{bubbles:true}));onEnd(old.input);}
 }
 function cancelHold(){clearTimeout(holdTimer);pending=undefined;}
 function lock(){clearTimeout(idleTimer);cancelHold();finish();unlocked=undefined;decorate();announce(help);}
 function idle(){clearTimeout(idleTimer);idleTimer=view.setTimeout(lock,idleMs);}
 function unlock(input){unlocked=input;decorate();announce('Barra desbloqueada. Deslizá para ajustar.');idle();}
 function begin(input,pointerId,x){gesture={input,pointerId,x,start:Number(input.value),changed:false};}
 function change(value){
  if(!gesture || !editable(gesture.input)){lock();return;}
  const input=gesture.input,min=Number(input.min)||0,max=Number(input.max)||100,step=Number(input.step)||1;
  const next=Math.max(min,Math.min(max,min+Math.round((value-min)/step)*step));
  if(Math.abs(next-Number(input.value))<step/100)return;
  if(!gesture.changed){onStart(input);gesture.changed=true;}
  input.value=String(Number(next.toFixed(8)));
  input.dispatchEvent(new Event('input',{bubbles:true}));idle();
 }
 function hold(input,kind,event){
  cancelHold();pending={input,kind,pointerId:event.pointerId,x:event.clientX,y:event.clientY};
  const start=pending;
  holdTimer=view.setTimeout(()=>{
   if(pending!==start || !editable(input)){cancelHold();return;}
   pending=undefined;unlock(input);
   if(kind==='pointer'){
    begin(input,start.pointerId,start.x);
    try{input.setPointerCapture(start.pointerId);}catch{}
   }
  },holdMs);
 }
 root.addEventListener('pointerdown',event=>{
  const input=range(event.target);if(!input)return;
  suppress(event);
  if((event.button!=null && event.button!==0) || !editable(input))return;
  finish();cancelHold();
  if(unlocked && unlocked!==input)lock();
  input.focus({preventScroll:true});
  if(unlocked===input){begin(input,event.pointerId,event.clientX);try{input.setPointerCapture(event.pointerId);}catch{}idle();}
  else hold(input,'pointer',event);
 },true);
 root.addEventListener('pointermove',event=>{
  if(pending?.kind==='pointer' && event.pointerId===pending.pointerId){
   if(Math.hypot(event.clientX-pending.x,event.clientY-pending.y)>10)cancelHold();
   return; // A normal swipe may scroll, but never edits a locked range.
  }
  if(!gesture || event.pointerId!==gesture.pointerId)return;
  suppress(event);
  const input=gesture.input,width=Math.max(1,input.getBoundingClientRect().width-27);
  const direction=view.getComputedStyle(input).direction==='rtl'?-1:1;
  idle();change(gesture.start+direction*(event.clientX-gesture.x)/width*(Number(input.max)-Number(input.min)));
 },true);
 function release(event){
  if(pending?.kind==='pointer' && event.pointerId===pending.pointerId)cancelHold();
  if(gesture && event.pointerId===gesture.pointerId){finish();idle();}
 }
 view.addEventListener('pointerup',release,true);
 view.addEventListener('pointercancel',event=>{
  if(event.pointerId===pending?.pointerId || event.pointerId===gesture?.pointerId)lock();
 },true);
 root.addEventListener('lostpointercapture',event=>{if(gesture?.pointerId===event.pointerId){finish();idle();}},true);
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
  suppress(event);
  if(unlocked!==input || !editable(input))return;
  if(!gesture)begin(input,null,0);
  const step=Number(input.step)||1;
  const value=Number(input.value),direction=view.getComputedStyle(input).direction==='rtl'?-1:1;
  const delta={ArrowLeft:-direction,ArrowRight:direction,ArrowUp:1,ArrowDown:-1,PageUp:10,PageDown:-10}[event.key];
  idle();change(event.key==='Home'?Number(input.min):event.key==='End'?Number(input.max):value+delta*step);
 },true);
 root.addEventListener('keyup',event=>{
  if(!range(event.target))return;
  if([' ','Enter'].includes(event.key)){suppress(event);if(pending?.kind==='keyboard')cancelHold();}
  if(gesture?.pointerId===null){finish();idle();}
 },true);
 root.addEventListener('focusout',event=>{if(range(event.target))lock();},true);
 root.addEventListener('pointerdown',event=>{if(!range(event.target))lock();},true);
 // Prevent the synthesized click (including label activation) from moving a thumb.
 root.addEventListener('click',event=>{if(range(event.target))suppress(event);},true);
 root.addEventListener('contextmenu',event=>{if(range(event.target))suppress(event);},true);
 view.addEventListener('blur',lock);
 view.addEventListener('pagehide',lock);
 root.ownerDocument.addEventListener('visibilitychange',()=>{if(root.ownerDocument.visibilityState==='hidden')lock();});
 const observer=new MutationObserver(()=>{
  if((unlocked && !editable(unlocked)) || (pending && !editable(pending.input)))lock();
  decorate();
 });
 observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden']});
 decorate();announce(help);
 return {lock,get unlocked(){return unlocked;}};
}
globalThis.installSliderHoldControls=installSliderHoldControls;
