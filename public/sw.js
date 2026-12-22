const CACHE='memoria-v6';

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

 // /assets/ のファイルは名前に中身の目印（ハッシュ）が入っていて、中身が変わると名前も変わる。
 // なので一度保存したら、次からはネットに聞かずに端末内から出す（起動を速くするため）。
 if(url.pathname.startsWith('/assets/')){
  event.respondWith((async()=>{
   const cache=await caches.open(CACHE);
   const cached=await cache.match(request);
   if(cached)return cached;
   const response=await fetch(request);
   if(response.ok&&response.type==='basic'){
    await cache.put(request,response.clone()).catch(()=>{});
    // 古い版のファイルがたまり続けないよう、/assets/ は新しい方から40件だけ残す。
    const keys=(await cache.keys()).filter(key=>new URL(key.url).pathname.startsWith('/assets/'));
    await Promise.all(keys.slice(0,Math.max(0,keys.length-40)).map(key=>cache.delete(key)));
   }
   return response;
  })());
  return;
 }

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
