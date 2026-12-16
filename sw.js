const CACHE='memoria-v4';

self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await cache.addAll(['/','/icon.png']);
  await self.skipWaiting();
 })());
});

self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(key=>
   key!==CACHE&&(
    key.startsWith('shizukugikei-')||
    key.startsWith('memoria-')
   )
  ).map(key=>caches.delete(key)));
  await self.clients.claim();
 })());
});

self.addEventListener('fetch',event=>{
 const request=event.request;
 const url=new URL(request.url);

 if(request.method!=='GET')return;
 if(url.origin!==self.location.origin)return;

 event.respondWith((async()=>{
  const cache=await caches.open(CACHE);

  try{
   const response=await fetch(request);

   if(response.ok&&response.type==='basic'){
    await cache.put(request,response.clone())
     .catch(()=>{});
   }

   return response;
  }catch(error){
   const cached=await cache.match(request);
   if(cached)return cached;

   if(request.mode==='navigate'){
    const home=await cache.match('/');
    if(home)return home;
   }

   return Response.error();
  }
 })());
});
