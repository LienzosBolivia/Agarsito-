// Enable shared memory for the editor document on static hosting (GitHub Pages).
// No offline caching, no interception of model downloads, and no forced reload.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url),scope=new URL(self.registration.scope);
  if(event.request.mode!=='navigate'||url.origin!==scope.origin||
     (url.pathname!==scope.pathname && url.pathname!==scope.pathname+'index.html'))return;
  event.respondWith((async()=>{
    const response=await fetch(event.request);
    if(!response.ok || response.redirected || !response.headers.get('content-type')?.includes('text/html'))return response;
    const headers=new Headers(response.headers);
    headers.set('Cross-Origin-Opener-Policy','same-origin');
    headers.set('Cross-Origin-Embedder-Policy','credentialless');
    return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
  })());
});
