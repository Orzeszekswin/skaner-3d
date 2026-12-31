/* ===== Aktualizacje w aplikacji Skaner 3D (shell + IndexedDB) =====
   Wzorowane na mechanizmie Muszki. Paczka aktualizacyjna = jeden lekki plik HTML (photo.js, engine.js
   i logika aktualizacji wbudowane w srodek). Ciezkie assety (OpenCV,
   WASM, model AI u2netp) zostaja w APK i paczka laduje je wzglednie
   z /assets/. Biblioteka skanow (IndexedDB skaner3d) przezywa aktualizacje. */
"use strict";
const SKANER_UPDATE_DB="skaner-updates";
const SKANER_MEDIA_DB="skaner-media";
const SKANER_BOOTING_KEY="skaner-update-booting";
const SKANER_NOTE_KEY="skaner-update-note";
const SKANER_FAILED_KEY="skaner-update-failed-version";

function versionNewer(a,b){
 const pa=String(a||"").split(".").map(x=>parseInt(x,10)||0);
 const pb=String(b||"").split(".").map(x=>parseInt(x,10)||0);
 for(let i=0;i<3;i++){if((pa[i]||0)!==(pb[i]||0))return(pa[i]||0)>(pb[i]||0);}
 return false;
}

/* Walidacja paczki PRZED zapisem i przed uruchomieniem. */
function validateUpdatePackage(pkg,expectedVersion){
 if(typeof pkg!=="string"||pkg.length<10000)return{ok:false,reason:"paczka za mala lub pusta"};
 if(pkg.length>5000000)return{ok:false,reason:"paczka podejrzanie duza"};
 const m=pkg.match(/APP_VERSION="([0-9]+\.[0-9]+\.[0-9]+)"/);
 if(!m)return{ok:false,reason:"brak APP_VERSION"};
 if(expectedVersion&&m[1]!==expectedVersion)return{ok:false,reason:"wersja paczki "+m[1]+" != manifest "+expectedVersion};
 if(pkg.indexOf('id="status"')<0||pkg.indexOf("exportSTL")<0||pkg.indexOf("Skaner 3D")<0)return{ok:false,reason:"brak markerow aplikacji"};
 if(pkg.indexOf("document"+".write")>=0)return{ok:false,reason:"paczka wstrzykuje HTML - odrzucona"};
 const scripts=pkg.match(/<script>([\s\S]*?)<\/script>/g)||[];
 if(!scripts.length)return{ok:false,reason:"brak skryptow"};
 for(const s of scripts){
  const code=s.replace(/^<script>/,"").replace(/<\/script>$/,"");
  try{new Function(code);}catch(e){return{ok:false,reason:"blad skladni skryptu: "+e.message};}
 }
 return{ok:true,version:m[1]};
}

/* Decyzja shella przy starcie APK. Czysta funkcja - testowana w Node.
   bootingFlag: wersja, ktora poprzednio zaczela startowac, ale nie
   potwierdzila startu (init aplikacji kasuje flage) => paczka uszkodzona,
   wracamy do wbudowanej. */
function decideBoot(record,bundledVersion,bootingFlag){
 if(!record||!record.pkg||!record.version)return{action:"bundled",reason:"brak paczki"};
 if(bootingFlag&&bootingFlag===record.version)
  return{action:"bundled",reason:"poprzedni start paczki "+record.version+" nie doszedl do init - fallback",dropRecord:true};
 if(!versionNewer(record.version,bundledVersion))
  return{action:"bundled",reason:"paczka "+record.version+" nie nowsza niz wbudowana "+bundledVersion,dropRecord:true};
 const v=validateUpdatePackage(record.pkg,record.version);
 if(!v.ok)return{action:"bundled",reason:"paczka uszkodzona: "+v.reason,dropRecord:true};
 return{action:"package",version:record.version};
}

/* Minimalny wrapper IndexedDB: jedna baza, jeden store, klucze dowolne.
   deps.indexedDB wstrzykiwane w testach. */
function makeIdbStore(dbName,storeName,idb){
 function open(){
  return new Promise((resolve,reject)=>{
   const req=idb.open(dbName,1);
   req.onupgradeneeded=()=>{req.result.createObjectStore(storeName);};
   req.onsuccess=()=>resolve(req.result);
   req.onerror=()=>reject(req.error||new Error("IndexedDB open error"));
  });
 }
 async function tx(mode,fn){
  const db=await open();
  return new Promise((resolve,reject)=>{
   const t=db.transaction(storeName,mode);
   const req=fn(t.objectStore(storeName));
   req.onsuccess=()=>resolve(req.result);
   req.onerror=()=>reject(req.error||new Error("IndexedDB tx error"));
   t.oncomplete=()=>{try{db.close();}catch(e){}};
  });
 }
 return{
  get:key=>tx("readonly",s=>s.get(key)),
  put:(key,val)=>tx("readwrite",s=>s.put(val,key)),
  del:key=>tx("readwrite",s=>s.delete(key))
 };
}
function skanerUpdateStore(idb){
 const s=makeIdbStore(SKANER_UPDATE_DB,"packages",idb);
 return{get:()=>s.get("current"),put:rec=>s.put("current",rec),del:()=>s.del("current")};
}
function skanerMediaStore(idb){
 return makeIdbStore(SKANER_MEDIA_DB,"media",idb);
}

async function sha256Hex(text,subtle){
 if(!subtle||!subtle.digest)return null;
 const buf=await subtle.digest("SHA-256",new TextEncoder().encode(text));
 return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
}

/* Fabryka aktualizatora. deps: {fetch, store, storage, toast, saveState,
   launch(pkg), currentVersion, manifestUrl, subtle} */
function createSkanerUpdater(deps){
 async function checkUpdate(opts){
  const auto=!!(opts&&opts.auto);
  const sayToast=function(m){if(!auto)deps.toast(m);};
  const url=(deps.manifestUrl()||"").trim();
  if(!url){deps.toast("Brak serwera aktualizacji — działa wersja wbudowana "+deps.currentVersion);
   return{status:"no-server",version:deps.currentVersion};}
  let man;
  try{
   sayToast("Sprawdzam aktualizacje…");
   const res=await deps.fetch(url,{cache:"no-store"});
   if(!res.ok)throw new Error("manifest HTTP "+res.status);
   man=await res.json();
  }catch(e){sayToast("Nie udało się sprawdzić aktualizacji (brak sieci?) — działa wersja "+deps.currentVersion);
   return{status:"error",stage:"manifest",error:String(e&&e.message||e)};}
  if(!man||!man.version||!man.url||!versionNewer(man.version,deps.currentVersion)){
   sayToast("Masz najnowszą wersję Skanera "+deps.currentVersion+" ✔");
   return{status:"current",version:deps.currentVersion};}
  /* Paczka, ktora raz nie wystartowala, nie moze wracac w kolko przy
     kazdym wlaczeniu (petla restartow). Czekamy na nastepna wersje. */
  let failedVersion=null;
  try{failedVersion=deps.storage.getItem(SKANER_FAILED_KEY);}catch(e){}
  if(auto&&failedVersion&&failedVersion===man.version)
   return{status:"skipped-failed",version:man.version};
  let pkg;
  try{
   deps.toast("Pobieram aktualizację "+man.version+"…");
   const pkgUrl=new URL(man.url,url).href;
   const res=await deps.fetch(pkgUrl,{cache:"no-store"});
   if(!res.ok)throw new Error("paczka HTTP "+res.status);
   pkg=await res.text();
  }catch(e){deps.toast("Pobieranie aktualizacji nie wyszło — działa wersja "+deps.currentVersion);
   return{status:"error",stage:"download",error:String(e&&e.message||e)};}
  const v=validateUpdatePackage(pkg,man.version);
  if(!v.ok){deps.toast("Aktualizacja uszkodzona ("+v.reason+") — zostaje wersja "+deps.currentVersion);
   return{status:"error",stage:"validate",error:v.reason};}
  if(man.size&&new TextEncoder().encode(pkg).length!==man.size){
   deps.toast("Aktualizacja uszkodzona (rozmiar) — zostaje wersja "+deps.currentVersion);
   return{status:"error",stage:"size"};}
  if(man.sha256){
   const hash=await sha256Hex(pkg,deps.subtle);
   if(hash&&hash!==String(man.sha256).toLowerCase()){
    deps.toast("Aktualizacja uszkodzona (suma kontrolna) — zostaje wersja "+deps.currentVersion);
    return{status:"error",stage:"sha256"};}
  }
  try{
   await deps.store.put({version:man.version,pkg:pkg,sha256:man.sha256||"",savedAt:Date.now()});
  }catch(e){deps.toast("Nie udało się zapisać aktualizacji w telefonie — działa wersja "+deps.currentVersion);
   return{status:"error",stage:"store",error:String(e&&e.message||e)};}
  deps.saveState();
  /* NIE ustawiamy tu flagi booting: ustawia ja dopiero shell tuz przed
     uruchomieniem paczki w iframe, a init aplikacji ja kasuje. Ustawienie
     jej tutaj kazaloby shellowi skasowac swieza paczke jako rzekomo
     uszkodzona (blad Muszki v5.8->5.9.0). Stara flaga ma zniknac. */
  try{deps.storage.removeItem(SKANER_BOOTING_KEY);}catch(e){}
  deps.toast("Aktualizacja gotowa — uruchamiam wersję "+man.version+" 🔄");
  deps.launch(pkg);
  return{status:"updated",version:man.version};
 }
 async function removeUpdate(){
  try{await deps.store.del();}catch(e){}
  try{deps.storage.removeItem(SKANER_BOOTING_KEY);}catch(e){}
  return{status:"removed"};
 }
 return{checkUpdate:checkUpdate,removeUpdate:removeUpdate};
}

if(typeof module!=="undefined"&&module.exports){
 module.exports={versionNewer,validateUpdatePackage,decideBoot,makeIdbStore,
  skanerUpdateStore,skanerMediaStore,createSkanerUpdater,sha256Hex,
  SKANER_BOOTING_KEY,SKANER_NOTE_KEY,SKANER_FAILED_KEY};
}
