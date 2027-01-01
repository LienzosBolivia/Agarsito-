// Cache only this editor's shell. AI models use model-cache.js, without duplicates.
const assets=['./','./index.html','./model-cache.js','./storage-protection.js',
  './slider-hold.js','./frame-geometry.js','./stage-viewport.js','./brush-gesture.js','./history-store.js','./interpolation-blend.js','./auto-frame.js','./drive-upload.js','./cutout-matting.js','./object-selector.js','./object-selector-worker.js','./selection-mask.js',
  './retouch-pixels.js','./face-restoration.js','./sharpness-hd.js','./manifest.webmanifest','./icons/apple-touch-icon.png',
  './icons/icon-192.png','./icons/icon-512.png'];
const scope=new URL(self.registration.scope);
const optionalAssets=['./resolution-controls.js'];
const shellPrefix='agarsito-shell-'+scope.pathname+'-';
const shellName=shellPrefix+'v15';
const shellPaths=new Set([...assets,...optionalAssets].map(path=>new URL(path,scope).pathname));
self.addEventListener('install',event=>event.waitUntil((async()=>{
  try{
    const cache=await caches.open(shellName);
    await cache.addAll(assets.map(path=>new URL(path,scope).href));
    await Promise.allSettled(optionalAssets.map(path=>cache.add(new URL(path,scope).href)));
  }catch{}
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  try{for(const name of await caches.keys())if(name.startsWith(shellPrefix) && name!==shellName)await caches.delete(name);}catch{}
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET' || url.origin!==scope.origin || !shellPaths.has(url.pathname))return;
  const navigation=event.request.mode==='navigate';
  const key=new URL(url.pathname===scope.pathname?'index.html':url.pathname,scope).href;
  event.respondWith((async()=>{
    let response;
    const cache=await caches.open(shellName).catch(()=>undefined);
    try{
      response=await fetch(event.request);
      if(response.ok && !response.redirected && cache)await cache.put(key,response.clone()).catch(()=>{});
      else if(response.status>=500 && cache)response=await cache.match(key) || response;
    }catch(error){response=await cache?.match(key);if(!response)throw error;}
    if(!navigation || !response.ok || response.redirected || !response.headers.get('content-type')?.includes('text/html'))return response;
    const headers=new Headers(response.headers);
    headers.set('Cross-Origin-Opener-Policy','same-origin');
    headers.set('Cross-Origin-Embedder-Policy','credentialless');
    return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
  })());
});
