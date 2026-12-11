// Storage persistence is origin/container-wide: it protects models and drafts together.
function createStorageProtection(nav=globalThis.navigator,view=globalThis) {
  let pending;
  const standalone=()=>!!(nav.standalone || view.matchMedia?.('(display-mode: standalone)').matches);
  async function inspect() {
    let persistent=null,estimate;
    try{if(nav.storage?.persisted)persistent=await nav.storage.persisted();}catch{}
    try{estimate=await nav.storage?.estimate?.();}catch{}
    return {persistent,supported:typeof nav.storage?.persist==='function',standalone:standalone(),
      usage:estimate?.usage,quota:estimate?.quota};
  }
  async function request() {
    if(pending)return pending;
    pending=(async()=>{
      const state=await inspect();
      if(state.persistent!==true && state.supported){
        try{state.persistent=!!(await nav.storage.persist());}catch{state.persistent=null;}
      }
      return state;
    })();
    try{return await pending;}finally{pending=undefined;}
  }
  return {inspect,request};
}
globalThis.createStorageProtection=createStorageProtection;
