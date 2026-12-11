// Shared by the page, generated ONNX workers, and the SAM module worker.
// Keep this factory self-contained: modelWorkerCode serializes it into blob workers.
function createModelCache(name) {
  function notify(state,error,key) {
    const detail={state,name,key,error:error?.name || ''};
    if(typeof document==='undefined') globalThis.postMessage?.({modelStorage:detail});
    else globalThis.dispatchEvent?.(new CustomEvent('agarsito-model-storage',{detail}));
  }
  const keyOf=request=>typeof request==='string' ? request : request.url;
  async function database(action,key,value) {
    if(!globalThis.indexedDB)throw Error('IndexedDB no disponible');
    const db=await new Promise((resolve,reject)=>{
      let blocked=false;
      const request=indexedDB.open('agarsito-model-files',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('files');
      request.onsuccess=()=>{if(blocked)request.result.close();else resolve(request.result);};
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>{blocked=true;reject(Error('Cerrá las otras pestañas para guardar los modelos.'));};
    });
    try {
      return await new Promise((resolve,reject)=>{
        const transaction=db.transaction('files',action==='get'?'readonly':'readwrite');
        const store=transaction.objectStore('files');
        const request=action==='put'?store.put(value,name+'|'+key):store[action](name+'|'+key);
        transaction.oncomplete=()=>resolve(request.result);
        transaction.onabort=()=>reject(transaction.error || Error('No se pudo guardar el modelo.'));
        transaction.onerror=()=>{}; // onabort reports the failed transaction.
      });
    } finally {db.close();}
  }
  return {
    async match(request) {
      const key=keyOf(request);
      try {const saved=await (await caches.open(name)).match(key);if(saved)return saved;}catch{}
      try {
        const saved=await database('get',key);
        if(saved)return new Response(saved.body,{status:saved.status,headers:saved.headers});
      }catch{}
    },
    async put(request,response) {
      const key=keyOf(request);
      notify('saving',undefined,key);
      try {
        try {await (await caches.open(name)).put(key,response.clone());}
        catch {
          // Use a Blob to avoid copying large ArrayBuffers into IndexedDB on iOS.
          const body=await response.blob();
          await database('put',key,{body,status:response.status,headers:Array.from(response.headers)});
        }
        notify('saved',undefined,key);
        return true;
      }catch(error){notify('warning',error,key);return false;}
    },
    async delete(request) {
      const key=keyOf(request);
      try {await (await caches.open(name)).delete(key);}catch{}
      try {await database('delete',key);}catch{}
    }
  };
}
globalThis.createModelCache=createModelCache;
