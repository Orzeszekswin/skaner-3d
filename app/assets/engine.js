/* Skaner 3D — silnik czysty (maski, bryla sylwetkowa, siatka, jakosc).
   Ladowany w stronie i w build-worker.js (importScripts), testowalny w Node. */
"use strict";
/* ===== Silnik (czysty, testowalny) =====
   v2: przyciecie do ramki celowniczej, flood-fill tla od krawedzi,
   wybor najwiekszego centralnego obiektu, czyszczenie maski,
   glosowanie kadrów w visual hull, wyzsza siatka, wygladzanie bryly. */
var CROP=0.76; // ramka celownicza: srodkowe 76% kadru
function cropRect(w,h){
  var cw=Math.round(w*CROP),ch=Math.round(h*CROP);
  return{x:Math.round((w-cw)/2),y:Math.round((h-ch)/2),w:cw,h:ch};
}
function segmentMask(img,thr,invert){
  var cr=cropRect(img.width,img.height),w=cr.w,h=cr.h,d=img.data,ox=cr.x,oy=cr.y;
  // probka koloru z przycietego kadru
  function col(x,y){var i=((y+oy)*img.width+(x+ox))*4;return[d[i],d[i+1],d[i+2]];}
  // flood-fill tla od krawedzi: przechodzimy przez piksele podobne do sasiada.
  // Krawedz przedmiotu (duzy skok koloru) zatrzymuje zalewanie.
  var step=10+thr*0.30; // czulosc suwaka -> dopuszczalny skok koloru
  var bg=new Uint8Array(w*h),queue=[];
  function tryPush(x,y,from){
    if(x<0||y<0||x>=w||y>=h||bg[y*w+x])return;
    var c=col(x,y),dr=c[0]-from[0],dg=c[1]-from[1],db=c[2]-from[2];
    if(dr*dr+dg*dg+db*db<=step*step){bg[y*w+x]=1;queue.push(x,y,c);}
  }
  for(var x=0;x<w;x++){bg[x]=1;queue.push(x,0,col(x,0));bg[(h-1)*w+x]=1;queue.push(x,h-1,col(x,h-1));}
  for(var y=0;y<h;y++){bg[y*w]=1;queue.push(0,y,col(0,y));bg[y*w+w-1]=1;queue.push(w-1,y,col(w-1,y));}
  while(queue.length){
    var c=queue.pop(),qy=queue.pop(),qx=queue.pop();
    tryPush(qx+1,qy,c);tryPush(qx-1,qy,c);tryPush(qx,qy+1,c);tryPush(qx,qy-1,c);
  }
  var fg=new Uint8Array(w*h);
  for(var i=0;i<w*h;i++)fg[i]=bg[i]?0:1;
  if(invert)for(var i2=0;i2<w*h;i2++)fg[i2]=fg[i2]?0:1;
  // skladowe spojne; wybieramy najwiekszy obiekt blisko centrum
  var seen=new Uint8Array(w*h),best=null,bestScore=-1;
  for(var s=0;s<w*h;s++){
    if(!fg[s]||seen[s])continue;
    var stack=[s],comp=[];seen[s]=1;var sx=0,sy=0;
    while(stack.length){var p=stack.pop();comp.push(p);sx+=p%w;sy+=Math.floor(p/w);
      var px=p%w,py=Math.floor(p/w);
      var nb=[[px+1,py],[px-1,py],[px,py+1],[px,py-1]];
      for(var k=0;k<4;k++){var nx=nb[k][0],ny=nb[k][1];
        if(nx<0||ny<0||nx>=w||ny>=h)continue;var ni=ny*w+nx;
        if(fg[ni]&&!seen[ni]){seen[ni]=1;stack.push(ni);}}}
    if(comp.length<30)continue;
    var cx=sx/comp.length/w-0.5,cy=sy/comp.length/h-0.5;
    var distC=Math.sqrt(cx*cx+cy*cy);
    var score=comp.length/(1+6*distC*distC);
    if(score>bestScore){bestScore=score;best=comp;}
  }
  if(!best)throw new Error("Nie widzę przedmiotu w ramce — postaw go na białej kartce, w jasnym świetle, na środku ramki.");
  var mask=new Uint8Array(w*h);
  best.forEach(function(p){mask[p]=1;});
  return finalizeMask(mask,w,h,cr);
}
function finalizeMask(mask,w,h,cr){
  mask=cleanMask(mask,w,h);
  // bbox, centroid, pokrycie, ostrzezenia
  var minx=w,miny=h,maxx=-1,maxy=-1,cnt=0,sumx=0,sumy=0;
  for(var yy=0;yy<h;yy++)for(var xx=0;xx<w;xx++)if(mask[yy*w+xx]){
    cnt++;sumx+=xx;sumy+=yy;
    if(xx<minx)minx=xx;if(xx>maxx)maxx=xx;if(yy<miny)miny=yy;if(yy>maxy)maxy=yy;}
  if(cnt<30||maxx<0)throw new Error("Nie widzę przedmiotu w ramce — postaw go na białej kartce, w jasnym świetle, na środku ramki.");
  var coverage=cnt/(w*h),warnings=[];
  if(coverage>0.55)warnings.push("maska zajmuje "+Math.round(coverage*100)+"% ramki — za blisko albo tło łapie się jako przedmiot; odsuń telefon i daj jednolite tło (biała kartka)");
  if(coverage<0.02)warnings.push("przedmiot zajmuje tylko "+Math.max(1,Math.round(coverage*100))+"% ramki — podejdź bliżej, ma wypełniać ramkę");
  if(minx<=1||miny<=1||maxx>=w-2||maxy>=h-2)warnings.push("przedmiot dotyka krawędzi ramki — wycentruj go i odsuń trochę telefon");
  var ccx=sumx/cnt/w-0.5,ccy=sumy/cnt/h-0.5;
  if(Math.sqrt(ccx*ccx+ccy*ccy)>0.22)warnings.push("przedmiot nie jest na środku ramki — wycentruj go");
  return{w:w,h:h,data:mask,bbox:[minx,miny,maxx,maxy],count:cnt,coverage:coverage,
         centroid:[sumx/cnt,sumy/cnt],warnings:warnings,crop:cr};
}

function maskFromRaw(raw,w,h,cr){
  // raw: 0/1 w przycietym kadrze (np. z AI) -> najwiekszy centralny obiekt + czyszczenie
  var seen=new Uint8Array(w*h),best=null,bestScore=-1;
  for(var s=0;s<w*h;s++){
    if(!raw[s]||seen[s])continue;
    var stack=[s],comp=[];seen[s]=1;var sx=0,sy=0;
    while(stack.length){var p=stack.pop();comp.push(p);sx+=p%w;sy+=Math.floor(p/w);
      var px=p%w,py=Math.floor(p/w);
      var nb=[[px+1,py],[px-1,py],[px,py+1],[px,py-1]];
      for(var k=0;k<4;k++){var nx=nb[k][0],ny=nb[k][1];
        if(nx<0||ny<0||nx>=w||ny>=h)continue;var ni=ny*w+nx;
        if(raw[ni]&&!seen[ni]){seen[ni]=1;stack.push(ni);}}}
    if(comp.length<30)continue;
    var cx=sx/comp.length/w-0.5,cy=sy/comp.length/h-0.5;
    var score=comp.length/(1+6*(cx*cx+cy*cy));
    if(score>bestScore){bestScore=score;best=comp;}
  }
  if(!best)throw new Error("AI nie widzi przedmiotu w ramce — postaw go na środku ramki, w jasnym świetle, na jednolitym tle.");
  var mask=new Uint8Array(w*h);
  best.forEach(function(p){mask[p]=1;});
  return finalizeMask(mask,w,h,cr);
}
/* --- AI U2Netp: przygotowanie wejscia i obrobka wyjscia (czyste funkcje) --- */
var AI_SIZE=320;
function aiPreprocess(img){ // img: ImageData przycietego kadru -> Float32Array NCHW 320x320
  // resize najblizszy sasiad + normalizacja jak w rembg/U2Net
  var mean=[0.485,0.456,0.406],std=[0.229,0.224,0.225];
  var maxv=1,d=img.data;
  for(var i=0;i<d.length;i+=4){if(d[i]>maxv)maxv=d[i];if(d[i+1]>maxv)maxv=d[i+1];if(d[i+2]>maxv)maxv=d[i+2];}
  var out=new Float32Array(3*AI_SIZE*AI_SIZE);
  for(var y=0;y<AI_SIZE;y++){
    var sy=Math.min(img.height-1,Math.floor(y*img.height/AI_SIZE));
    for(var x=0;x<AI_SIZE;x++){
      var sx=Math.min(img.width-1,Math.floor(x*img.width/AI_SIZE));
      var si=(sy*img.width+sx)*4,di=y*AI_SIZE+x;
      for(var c=0;c<3;c++)out[c*AI_SIZE*AI_SIZE+di]=((d[si+c]/maxv)-mean[c])/std[c];
    }
  }
  return out;
}
function aiPostprocess(pred,w,h,thr){ // pred: Float32Array 320x320 -> raw maska w x h
  var mn=1e9,mx=-1e9,i;
  for(i=0;i<pred.length;i++){if(pred[i]<mn)mn=pred[i];if(pred[i]>mx)mx=pred[i];}
  var range=(mx-mn)||1,t=(thr===undefined?0.5:thr);
  var raw=new Uint8Array(w*h);
  for(var y=0;y<h;y++){
    var sy=Math.min(AI_SIZE-1,Math.floor(y*AI_SIZE/h));
    for(var x=0;x<w;x++){
      var sx=Math.min(AI_SIZE-1,Math.floor(x*AI_SIZE/w));
      raw[y*w+x]=((pred[sy*AI_SIZE+sx]-mn)/range)>t?1:0;
    }
  }
  return raw;
}
/* --- Deskryptor sylwetki + logika auto-kadrow --- */
function maskDescriptor(m){
  var b=m.bbox,bw=Math.max(1,b[2]-b[0]+1),bh=Math.max(1,b[3]-b[1]+1);
  var S=32,sig=new Uint8Array(S*S);
  for(var y=0;y<S;y++)for(var x=0;x<S;x++){
    var px=b[0]+Math.floor((x+0.5)*bw/S),py=b[1]+Math.floor((y+0.5)*bh/S);
    sig[y*S+x]=m.data[py*m.w+px]?1:0;
  }
  return{sig:sig,aspect:bw/bh,coverage:m.coverage,
    cx:m.centroid[0]/m.w,cy:m.centroid[1]/m.h,
    edge:(b[0]<=1||b[1]<=1||b[2]>=m.w-2||b[3]>=m.h-2)};
}
function sigDistance(a,b){ // 0 = identyczna sylwetka, 1 = calkiem inna
  var inter=0,uni=0;
  for(var i=0;i<a.sig.length;i++){
    if(a.sig[i]&&b.sig[i])inter++;
    if(a.sig[i]||b.sig[i])uni++;
  }
  var iou=uni?inter/uni:1;
  var asp=Math.abs(Math.log(a.aspect/b.aspect));
  return Math.min(1,(1-iou)+0.35*asp);
}
function sharpness(img){ // wariancja laplasjanu jasnosci w ramce; wieksza = ostrzej
  var cr=cropRect(img.width,img.height),d=img.data;
  var w=cr.w,h=cr.h,sum=0,sum2=0,n=0;
  function lum(x,y){var i=((y+cr.y)*img.width+(x+cr.x))*4;
    return 0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];}
  for(var y=2;y<h-2;y+=2)for(var x=2;x<w-2;x+=2){
    var lap=4*lum(x,y)-lum(x-2,y)-lum(x+2,y)-lum(x,y-2)-lum(x,y+2);
    sum+=lap;sum2+=lap*lap;n++;
  }
  if(!n)return 0;
  var mean=sum/n;return sum2/n-mean*mean;
}
function createAutoState(target,simple){
  return{target:target||12,simple:!!simple,saved:[],prev:null,lastSavedAt:0,
         maxSharp:0,done:false,waits:0,startedAt:0};
}
// Zwraca {action:'capture'|'wait'|'done'|'reject', reason, dist}
// v5: progi dobrane pod prawdziwe kadry (przedmiot na talerzu/kartce
// wypelniajacy ramke MUSI byc zapisany; odrzucamy tylko skrajnosci).
function autoDecide(st,desc,sharp,now){
  if(st.done||st.saved.length>=st.target)return{action:'done',reason:'komplet'};
  if(!st.startedAt)st.startedAt=now;
  var covPct=Math.round(desc.coverage*100);
  if(desc.coverage<0.015)return{action:'reject',reason:'przedmiot zajmuje tylko '+covPct+'% ramki — podejdź bliżej, ma wypełniać żółtą ramkę'};
  if(desc.coverage>0.82)return{action:'reject',reason:'maska zajmuje '+covPct+'% ramki — tło łapie się jako przedmiot; odsuń telefon i daj jednolite tło (biała kartka)'};
  if(Math.abs(desc.cx-0.5)>0.36||Math.abs(desc.cy-0.5)>0.36)
    return{action:'reject',reason:'przedmiot nie na środku ramki — wycentruj go w żółtej ramce'};
  if(sharp>st.maxSharp)st.maxSharp=sharp;
  var dist=st.saved.length?sigDistance(desc,st.saved[st.saved.length-1]):1;
  var need=st.simple?0.05:0.09;
  var turned=!st.saved.length||dist>=need;
  // fallback czasowy: dlugo bez kadru + widoczna zmiana sylwetki = zapisuj
  var sinceLast=st.saved.length?(now-st.lastSavedAt):(now-st.startedAt);
  if(!turned&&sinceLast>2500&&dist>0.025)turned=true;
  if(st.saved.length&&now-st.lastSavedAt<1500){
    return{action:'wait',reason:'kadrów '+st.saved.length+'/'+st.target+' — obracaj dalej powoli',dist:dist};}
  if(!turned){
    st.waits=0;
    return{action:'wait',reason:'kadrów '+st.saved.length+'/'+st.target+' — obracaj przedmiot dalej (ok. '+(st.simple?30:15)+'° od ostatniego kadru)',dist:dist};
  }
  var blurry=sharp<6||(st.maxSharp>40&&sharp<0.15*st.maxSharp);
  var stable=!st.prev||sigDistance(desc,st.prev)<0.16;
  st.prev=desc;
  if((blurry||!stable)&&st.waits<2){
    st.waits++;
    return{action:'wait',reason:blurry?'nieostro — przytrzymaj telefon nieruchomo chwilę':'trzymaj nieruchomo…',dist:dist};
  }
  st.waits=0;
  return{action:'capture',reason:st.saved.length?'obrót wykryty':'pierwszy kadr',dist:dist};
}
function autoNoteSaved(st,desc,now){
  st.saved.push(desc);st.lastSavedAt=now;st.prev=desc;st.waits=0;
  if(st.saved.length>=st.target)st.done=true;
}
function cleanMask(mask,w,h){
  // filtr wiekszosciowy 3x3 (usuwa kolce i dziury) + wypelnienie dziur
  var out=new Uint8Array(w*h);
  for(var y=0;y<h;y++)for(var x=0;x<w;x++){
    var n=0;
    for(var dy=-1;dy<=1;dy++)for(var dx=-1;dx<=1;dx++){
      var nx=x+dx,ny=y+dy;
      if(nx>=0&&ny>=0&&nx<w&&ny<h&&mask[ny*w+nx])n++;}
    out[y*w+x]=n>=4?1:0;
  }
  // dziury: flood od brzegu przez zera; zera nieosiagniete = dziury -> wypelnij
  var reach=new Uint8Array(w*h),q=[];
  for(var x2=0;x2<w;x2++){if(!out[x2]){reach[x2]=1;q.push(x2);}if(!out[(h-1)*w+x2]){reach[(h-1)*w+x2]=1;q.push((h-1)*w+x2);}}
  for(var y2=0;y2<h;y2++){if(!out[y2*w]){reach[y2*w]=1;q.push(y2*w);}if(!out[y2*w+w-1]){reach[y2*w+w-1]=1;q.push(y2*w+w-1);}}
  while(q.length){var p=q.pop(),px=p%w,py=Math.floor(p/w);
    var nb=[[px+1,py],[px-1,py],[px,py+1],[px,py-1]];
    for(var k=0;k<4;k++){var nx2=nb[k][0],ny2=nb[k][1];
      if(nx2<0||ny2<0||nx2>=w||ny2>=h)continue;var ni=ny2*w+nx2;
      if(!out[ni]&&!reach[ni]){reach[ni]=1;q.push(ni);}}}
  // wypelniaj tylko MALE dziury (odblask/bledy maski); duza dziura to
  // prawdziwy otwor przedmiotu (ucho kubka, uchwyt) i ma zostac
  var holeSeen=new Uint8Array(w*h),holeMax=Math.max(40,0.004*w*h);
  for(var hi=0;hi<w*h;hi++){
    if(out[hi]||reach[hi]||holeSeen[hi])continue;
    var hstack=[hi],hcomp=[];holeSeen[hi]=1;
    while(hstack.length){var hp=hstack.pop();hcomp.push(hp);
      var hx=hp%w,hy=Math.floor(hp/w);
      var hnb=[[hx+1,hy],[hx-1,hy],[hx,hy+1],[hx,hy-1]];
      for(var hk=0;hk<4;hk++){var hnx=hnb[hk][0],hny=hnb[hk][1];
        if(hnx<0||hny<0||hnx>=w||hny>=h)continue;var hni=hny*w+hnx;
        if(!out[hni]&&!reach[hni]&&!holeSeen[hni]){holeSeen[hni]=1;hstack.push(hni);}}}
    if(hcomp.length<=holeMax)hcomp.forEach(function(p2){out[p2]=1;});
  }
  // po czyszczeniu zostaw najwieksza skladowa
  var seen=new Uint8Array(w*h),best=null,bestN=0;
  for(var s=0;s<w*h;s++){
    if(!out[s]||seen[s])continue;
    var stack=[s],comp=[];seen[s]=1;
    while(stack.length){var pp=stack.pop();comp.push(pp);
      var qx=pp%w,qy=Math.floor(pp/w);
      var nb2=[[qx+1,qy],[qx-1,qy],[qx,qy+1],[qx,qy-1]];
      for(var k2=0;k2<4;k2++){var ax=nb2[k2][0],ay=nb2[k2][1];
        if(ax<0||ay<0||ax>=w||ay>=h)continue;var ai=ay*w+ax;
        if(out[ai]&&!seen[ai]){seen[ai]=1;stack.push(ai);}}}
    if(comp.length>bestN){bestN=comp.length;best=comp;}
  }
  var fin=new Uint8Array(w*h);
  if(best)best.forEach(function(p){fin[p]=1;});
  return fin;
}
/* --- reczna poprawka maski palcem ---
   UWAGA: poprawki NIE wolno przepuszczac przez finalizeMask/cleanMask:
   filtr wiekszosciowy zjada cienkie kreski, wypelnianie dziur kasuje
   wymazany otwor, a wybor najwiekszej skladowej kasuje domalowana
   czesc odlaczona od bryly (uchwyt, antenka). Tu tylko statystyki. */
function maskStats(m){
  var w=m.w,h=m.h,minx=w,miny=h,maxx=-1,maxy=-1,cnt=0,sumx=0,sumy=0;
  for(var y=0;y<h;y++)for(var x=0;x<w;x++)if(m.data[y*w+x]){
    cnt++;sumx+=x;sumy+=y;
    if(x<minx)minx=x;if(x>maxx)maxx=x;if(y<miny)miny=y;if(y>maxy)maxy=y;}
  if(!cnt){m.bbox=[0,0,w-1,h-1];m.count=0;m.coverage=0;
    m.centroid=[w/2,h/2];m.warnings=["maska pusta — domaluj przedmiot palcem"];
    return m;}
  m.bbox=[minx,miny,maxx,maxy];m.count=cnt;m.coverage=cnt/(w*h);
  m.centroid=[sumx/cnt,sumy/cnt];
  var warnings=[];
  if(m.coverage>0.82)warnings.push("maska zajmuje "+
    Math.round(m.coverage*100)+"% ramki — wymaz tlo gumka");
  if(minx<=0||miny<=0||maxx>=w-1||maxy>=h-1)
    warnings.push("maska dotyka krawedzi ramki");
  m.warnings=warnings;
  return m;
}
function applyBrush(m,points,radius,value){
  // points: [{x,y}] w px maski; stemple co radius/2 wzdluz odcinkow,
  // zeby szybki ruch palca nie zostawial dziur
  var r=Math.max(1,radius||4),changed=0;
  function stamp(cx,cy){
    var x0=Math.max(0,Math.floor(cx-r)),x1=Math.min(m.w-1,Math.ceil(cx+r));
    var y0=Math.max(0,Math.floor(cy-r)),y1=Math.min(m.h-1,Math.ceil(cy+r));
    for(var y=y0;y<=y1;y++)for(var x=x0;x<=x1;x++){
      var dx=x-cx,dy=y-cy;
      if(dx*dx+dy*dy<=r*r&&m.data[y*m.w+x]!==value){
        m.data[y*m.w+x]=value;changed++;}
    }
  }
  for(var i=0;i<points.length;i++){
    if(i===0){stamp(points[0].x,points[0].y);continue;}
    var a=points[i-1],b=points[i];
    var dist=Math.hypot(b.x-a.x,b.y-a.y);
    var steps=Math.max(1,Math.ceil(dist/(r/2)));
    for(var s=1;s<=steps;s++)
      stamp(a.x+(b.x-a.x)*s/steps,a.y+(b.y-a.y)*s/steps);
  }
  if(changed){m.manual=true;maskStats(m);}
  return changed;
}
function removeComponentAt(m,px,py){
  // dotkniecie plamy tla (cien, krawedz stolu) usuwa cala skladowa
  var w=m.w,h=m.h,sx=Math.round(px),sy=Math.round(py);
  if(sx<0||sy<0||sx>=w||sy>=h||!m.data[sy*w+sx])return 0;
  var stack=[sy*w+sx],comp=[],seen=new Uint8Array(w*h);
  seen[sy*w+sx]=1;
  while(stack.length){
    var p=stack.pop();comp.push(p);
    var x=p%w,y=(p/w)|0;
    if(x>0&&m.data[p-1]&&!seen[p-1]){seen[p-1]=1;stack.push(p-1);}
    if(x<w-1&&m.data[p+1]&&!seen[p+1]){seen[p+1]=1;stack.push(p+1);}
    if(y>0&&m.data[p-w]&&!seen[p-w]){seen[p-w]=1;stack.push(p-w);}
    if(y<h-1&&m.data[p+w]&&!seen[p+w]){seen[p+w]=1;stack.push(p+w);}
  }
  comp.forEach(function(p){m.data[p]=0;});
  m.manual=true;maskStats(m);
  return comp.length;
}
function maskAt(m,u,v){ // u,v 0..1 w obrebie bbox (wyrownanie: centrowanie+skala), v od dolu
  var b=m.bbox,x=Math.round(b[0]+u*(b[2]-b[0])),y=Math.round(b[3]-v*(b[3]-b[1]));
  if(x<0||y<0||x>=m.w||y>=m.h)return 0;
  return m.data[y*m.w+x];
}
function majority3d(vox,nx,ny,nz){
  // separowalny filtr 3x3x3 (3 przebiegi po 3 zamiast 27 sasiadow)
  var a=new Uint8Array(vox.length),b=new Uint8Array(vox.length);
  for(var z=0;z<nz;z++)for(var y=0;y<ny;y++)for(var x=0;x<nx;x++){
    var i=(z*ny+y)*nx+x,n=vox[i];
    if(x>0)n+=vox[i-1];if(x<nx-1)n+=vox[i+1];a[i]=n;}
  for(var z2=0;z2<nz;z2++)for(var y2=0;y2<ny;y2++)for(var x2=0;x2<nx;x2++){
    var i2=(z2*ny+y2)*nx+x2,n2=a[i2];
    if(y2>0)n2+=a[i2-nx];if(y2<ny-1)n2+=a[i2+nx];b[i2]=n2;}
  var out=new Uint8Array(vox.length),plane=nx*ny;
  for(var z3=0;z3<nz;z3++)for(var y3=0;y3<ny;y3++)for(var x3=0;x3<nx;x3++){
    var i3=(z3*ny+y3)*nx+x3,n3=b[i3];
    if(z3>0)n3+=b[i3-plane];if(z3<nz-1)n3+=b[i3+plane];
    out[i3]=n3>=11?1:0;}
  return out;
}
function largestComponent(vox,nx,ny,nz){
  var seen=new Uint8Array(vox.length),best=null,bestN=0;
  var stack=new Int32Array(vox.length);
  for(var s=0;s<vox.length;s++){
    if(!vox[s]||seen[s])continue;
    var sp=0;stack[sp++]=s;seen[s]=1;var comp=[];
    while(sp>0){var c=stack[--sp];comp.push(c);
      var cz=Math.floor(c/(nx*ny)),rem=c-cz*nx*ny,cy=Math.floor(rem/nx),cx=rem-cy*nx;
      if(cx>0&&vox[c-1]&&!seen[c-1]){seen[c-1]=1;stack[sp++]=c-1;}
      if(cx<nx-1&&vox[c+1]&&!seen[c+1]){seen[c+1]=1;stack[sp++]=c+1;}
      if(cy>0&&vox[c-nx]&&!seen[c-nx]){seen[c-nx]=1;stack[sp++]=c-nx;}
      if(cy<ny-1&&vox[c+nx]&&!seen[c+nx]){seen[c+nx]=1;stack[sp++]=c+nx;}
      if(cz>0&&vox[c-nx*ny]&&!seen[c-nx*ny]){seen[c-nx*ny]=1;stack[sp++]=c-nx*ny;}
      if(cz<nz-1&&vox[c+nx*ny]&&!seen[c+nx*ny]){seen[c+nx*ny]=1;stack[sp++]=c+nx*ny;}
    }
    if(comp.length>bestN){bestN=comp.length;best=comp;}
  }
  var clean=new Uint8Array(vox.length);
  if(best)for(var i=0;i<best.length;i++)clean[best[i]]=1;
  return{vox:clean,count:bestN};
}

function buildHull(masks,W,D,H,opts){ opts=opts||{};
  if(!masks.length)throw new Error("Brak kadrów.");
  var cell=Math.max(W,D,H)/(opts.grid||144);
  var nx=Math.max(4,Math.round(W/cell)),ny=Math.max(4,Math.round(D/cell)),
      nz=Math.max(4,Math.round(H/cell));
  while(nx*ny*nz>(opts.maxVox||1300000)){nx=Math.round(nx*0.92);ny=Math.round(ny*0.92);
    nz=Math.round(nz*0.92);}
  var vox=new Uint8Array(nx*ny*nz);
  var weights=opts.weights||masks.map(function(){return 1;});
  var wSum=weights.reduce(function(a,b){return a+b;},0);
  var need=masks.length<3?wSum:wSum*(opts.vote===undefined?0.90:opts.vote);
  // prekomputacja kątów i bboxów (bez trygonometrii w pętli wokselowej)
  var views=masks.map(function(m,f){
    var a=masks.length<3?0:f/masks.length*Math.PI*2;
    var al=opts.align&&opts.align[f]?opts.align[f]:null;
    return{m:m,ca:Math.cos(a),sa:Math.sin(a),
      silW:Math.abs(W*Math.cos(a))+Math.abs(D*Math.sin(a)),
      b:m.bbox,w:weights[f],
      scale:al?al.scale:1,du:al?al.du:0};
  });
  var suffix=new Float64Array(views.length+1);
  for(var si=views.length-1;si>=0;si--)suffix[si]=suffix[si+1]+views[si].w;
  for(var z=0;z<nz;z++){
    var v=(z+0.5)/nz;
    for(var y=0;y<ny;y++){
      var ym=(y+0.5)/ny*D-D/2;
      for(var x=0;x<nx;x++){
        var xm=(x+0.5)/nx*W-W/2,votes=0;
        for(var f=0;f<views.length;f++){
          if(votes>=need)break;
          if(votes+suffix[f]<need)break;
          var vw=views[f],u;
          if(masks.length<3)u=(xm+W/2)/W;
          else{u=(xm*vw.ca+ym*vw.sa)/vw.silW+0.5;
            u=(u-0.5)*vw.scale+0.5+vw.du;}
          if(u<0||u>1)continue;
          var b=vw.b;
          var px=Math.round(b[0]+u*(b[2]-b[0])),
              py=Math.round(b[3]-v*(b[3]-b[1]));
          if(px>=0&&py>=0&&px<vw.m.w&&py<vw.m.h&&vw.m.data[py*vw.m.w+px])
            votes+=vw.w;
        }
        vox[(z*ny+y)*nx+x]=votes>=need?1:0;
      }
    }
    if(opts.onSlice)opts.onSlice(z,nz);
  }
  vox=majority3d(vox,nx,ny,nz);
  var lc=opts.keepParts?{vox:vox,count:vox.reduce(function(a,b){return a+b;},0)}:largestComponent(vox,nx,ny,nz);
  if(lc.count<10)throw new Error("Bryła wyszła pusta — sprawdź podgląd maski: zielony ma być tylko przedmiot. Popraw tło (biała kartka), światło i czułość.");
  return{vox:lc.vox,nx:nx,ny:ny,nz:nz,W:W,D:D,H:H,count:lc.count};
}


function surfaceTris(m){
  // v7.1: gładka siatka surface-nets (photo.js) zamiast ścianek
  // wokselowych; zapasowo stara droga, gdy photo.js niedostępny
  if(typeof PhotoEngine!=="undefined"&&PhotoEngine.surfaceNetsTris)
    return PhotoEngine.surfaceNetsTris(m);
  // ścianki wokselowe na wspólnych wierzchołkach (siatka id, bez kluczy
  // tekstowych) + wygładzanie Taubina po unikalnych krawędziach
  var dx=m.W/m.nx,dy=m.D/m.ny,dz=m.H/m.nz;
  function filled(x,y,z){return x>=0&&y>=0&&z>=0&&x<m.nx&&y<m.ny&&z<m.nz&&
    m.vox[(z*m.ny+y)*m.nx+x];}
  var gx=m.nx+1,gy=m.ny+1;
  var vgrid=new Int32Array(gx*gy*(m.nz+1)).fill(-1);
  var verts=[],faces=[];
  function vid(x,y,z){
    var gi=(z*gy+y)*gx+x,id=vgrid[gi];
    if(id<0){id=verts.length;vgrid[gi]=id;verts.push([x*dx,y*dy,z*dz]);}
    return id;
  }
  function quad(a,b,c,d){faces.push(a,b,c,a,c,d);}
  for(var z=0;z<m.nz;z++)for(var y=0;y<m.ny;y++)for(var x=0;x<m.nx;x++){
    if(!filled(x,y,z))continue;
    if(!filled(x,y,z+1))quad(vid(x,y,z+1),vid(x+1,y,z+1),vid(x+1,y+1,z+1),vid(x,y+1,z+1));
    if(!filled(x,y,z-1))quad(vid(x,y+1,z),vid(x+1,y+1,z),vid(x+1,y,z),vid(x,y,z));
    if(!filled(x+1,y,z))quad(vid(x+1,y,z),vid(x+1,y+1,z),vid(x+1,y+1,z+1),vid(x+1,y,z+1));
    if(!filled(x-1,y,z))quad(vid(x,y+1,z),vid(x,y,z),vid(x,y,z+1),vid(x,y+1,z+1));
    if(!filled(x,y+1,z))quad(vid(x+1,y+1,z),vid(x,y+1,z),vid(x,y+1,z+1),vid(x+1,y+1,z+1));
    if(!filled(x,y-1,z))quad(vid(x,y,z),vid(x+1,y,z),vid(x+1,y,z+1),vid(x,y,z+1));
  }
  var V=verts.length,edgeSet=new Set(),edges=[];
  for(var fi=0;fi<faces.length;fi+=3){
    for(var e=0;e<3;e++){
      var a=faces[fi+e],b=faces[fi+(e+1)%3];
      var k=a<b?a*1000003+b:b*1000003+a;
      if(!edgeSet.has(k)){edgeSet.add(k);edges.push(a,b);}
    }
  }
  var deg=new Float64Array(V);
  for(var ei=0;ei<edges.length;ei+=2){deg[edges[ei]]++;deg[edges[ei+1]]++;}
  function smoothStep(lambda){
    var sum=new Float64Array(V*3);
    for(var i=0;i<edges.length;i+=2){
      var a=edges[i],b=edges[i+1];
      sum[a*3]+=verts[b][0];sum[a*3+1]+=verts[b][1];sum[a*3+2]+=verts[b][2];
      sum[b*3]+=verts[a][0];sum[b*3+1]+=verts[a][1];sum[b*3+2]+=verts[a][2];
    }
    for(var j=0;j<V;j++){
      var p=verts[j];
      if(p[2]<=0.001||!deg[j])continue;
      p[0]+=lambda*(sum[j*3]/deg[j]-p[0]);
      p[1]+=lambda*(sum[j*3+1]/deg[j]-p[1]);
      p[2]+=lambda*(sum[j*3+2]/deg[j]-p[2]);
    }
  }
  for(var it=0;it<3;it++){smoothStep(0.35);smoothStep(-0.38);}
  var mn=[1e9,1e9,1e9],mx=[-1e9,-1e9,-1e9];
  verts.forEach(function(p){for(var a=0;a<3;a++){
    if(p[a]<mn[a])mn[a]=p[a];if(p[a]>mx[a])mx[a]=p[a];}});
  var target=[m.W,m.D,m.H];
  verts.forEach(function(p){for(var a=0;a<3;a++){
    var span=mx[a]-mn[a];
    if(span>target[a]*0.7&&span>0)p[a]=mn[a]+(p[a]-mn[a])*target[a]/span;
  }});
  var tris=[];
  for(var t=0;t<faces.length;t+=3)
    tris.push([verts[faces[t]],verts[faces[t+1]],verts[faces[t+2]]]);
  return tris;
}

function stlBinary(tris){
  var buf=new ArrayBuffer(84+tris.length*50),dv=new DataView(buf);
  dv.setUint32(80,tris.length,true);
  tris.forEach(function(t,i){
    var o=84+i*50,a=t[0],b=t[1],c=t[2];
    var ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    var nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx,l=Math.sqrt(nx*nx+ny*ny+nz*nz)||1;
    dv.setFloat32(o,nx/l,true);dv.setFloat32(o+4,ny/l,true);dv.setFloat32(o+8,nz/l,true);
    [a,b,c].forEach(function(p,j){
      dv.setFloat32(o+12+j*12,p[0],true);dv.setFloat32(o+16+j*12,p[1],true);dv.setFloat32(o+20+j*12,p[2],true);});
  });
  return new Uint8Array(buf);
}
function objText(tris){
  var out="# Skaner 3D MaD3D\n",n=1;
  tris.forEach(function(t){t.forEach(function(p){out+="v "+p[0].toFixed(3)+" "+p[1].toFixed(3)+" "+p[2].toFixed(3)+"\n";});
    out+="f "+n+" "+(n+1)+" "+(n+2)+"\n";n+=3;});
  return out;
}
/* ===== v4: jakosc, odwzorowanie, kolory, narzedzia, ZIP/3MF ===== */
function triNormal(t){var a=t[0],b=t[1],c=t[2];
  var ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
  var nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx,l=Math.sqrt(nx*nx+ny*ny+nz*nz)||1;
  return[nx/l,ny/l,nz/l,l/2];}

function meshStats(tris){
  var mn=[1e18,1e18,1e18],mx=[-1e18,-1e18,-1e18],vol=0,area=0,over=0,base=0;
  var vmap=new Map(),edges=new Map();
  function vid(p){
    var k=Math.round(p[0]*1000)+","+Math.round(p[1]*1000)+","+Math.round(p[2]*1000);
    var id=vmap.get(k);
    if(id===undefined){id=vmap.size;vmap.set(k,id);}
    return id;
  }
  for(var ti=0;ti<tris.length;ti++){
    var t=tris[ti],a=t[0],b=t[1],c=t[2];
    var ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    var nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
    var l=Math.sqrt(nx*nx+ny*ny+nz*nz)||1,ar=l/2;
    area+=ar;
    if(nz/l<-0.707&&a[2]>0.6&&b[2]>0.6&&c[2]>0.6)over+=ar;
    if(nz/l<-0.9&&Math.max(a[2],b[2],c[2])<0.6)base+=ar;
    vol+=(a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+
          a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
    for(var j=0;j<3;j++){var p=t[j];
      for(var i=0;i<3;i++){if(p[i]<mn[i])mn[i]=p[i];if(p[i]>mx[i])mx[i]=p[i];}}
    var ids=[vid(a),vid(b),vid(c)],V=1000003;
    for(var e=0;e<3;e++){
      var i1=ids[e],i2=ids[(e+1)%3];
      var k=i1<i2?i1*V+i2:i2*V+i1;
      edges.set(k,(edges.get(k)||0)+1);
    }
  }
  var open=0;edges.forEach(function(v){if(v!==2)open++;});
  return{bbox:[mx[0]-mn[0],mx[1]-mn[1],mx[2]-mn[2]],min:mn,max:mx,
    volumeCm3:Math.abs(vol)/1000,areaCm2:area/100,overhangPct:area?100*over/area:0,
    baseCm2:base/100,openEdges:open,watertight:open===0,triangles:tris.length};
}

function printEstimate(stats,material){
  var density=material==="PETG"?1.27:1.24;
  // bryla skanu drukowana zwykle 2 scianki + 15% wypelnienia: ok. 32% objetosci litej
  var mass=stats.volumeCm3*density*0.32;
  var hours=mass/9+stats.bbox[2]/0.2*0.004; // ~9 g/h + warstwy; szacunek P2S 0.2mm
  return{massG:mass,hours:hours,material:material||"PLA"};
}
function qualityReport(tris,dims,fidelity){
  var s=meshStats(tris),score=100,tips=[];
  if(!s.watertight){score-=Math.min(35,5+s.openEdges/20);
    tips.push("model nie jest szczelny ("+s.openEdges+" otwartych krawędzi) — użyj Naprawy w narzędziach");}
  if(s.overhangPct>18){score-=Math.min(20,(s.overhangPct-18)*0.6);
    tips.push("dużo przewisów ("+s.overhangPct.toFixed(0)+"% powierzchni) — włącz podpory albo obróć model przyciskiem ustawienia na płycie");}
  else if(s.overhangPct>8){score-=5;tips.push("przewisy "+s.overhangPct.toFixed(0)+"% — podpory zalecane");}
  if(s.baseCm2<0.5){score-=10;tips.push("mała płaska podstawa — dodaj brim/raft w Bambu Studio");}
  if(dims){for(var i=0;i<3;i++){var err=Math.abs(s.bbox[i]-dims[i]);
    if(err>1){score-=Math.min(10,err);tips.push("wymiar "+["szerokość","głębokość","wysokość"][i]+
      " różni się od suwmiarki o "+err.toFixed(1)+" mm — użyj skalowania do wymiaru");}}}
  if(s.bbox[0]>256||s.bbox[1]>256){score-=20;tips.push("model większy niż płyta P2S 256×256 mm");}
  if(fidelity){
    if(fidelity.meanIoU<0.98)tips.push("odwzorowanie sylwetek "+(fidelity.meanIoU*100).toFixed(1)+
      "% — poniżej wymogu 98%: więcej kadrów (16–24), biała kartka, równe światło, telefon na wysokości przedmiotu, pełne 360°");
    score-=Math.max(0,(0.98-fidelity.meanIoU))*60;
  }
  if(!tips.length)tips.push("wygląda dobrze — wydrukuj prototyp i przymierz");
  return{score:Math.max(0,Math.round(score)),stats:s,tips:tips,
    pla:printEstimate(s,"PLA"),petg:printEstimate(s,"PETG")};
}
/* Reprojekcja: rzut modelu (woksele) na kadry vs maski AI -> IoU sylwetek.
   To miara odwzorowania sylwetek, NIE pelnego ksztaltu 3D (wklęsłości niewidoczne). */

function reprojectionIoU(model,masks){
  if(!model||!masks||!masks.length)return null;
  // tylko wypełnione woksele, trygonometria raz na kadr
  var filled=[];
  for(var z=0;z<model.nz;z++)for(var y=0;y<model.ny;y++)
  for(var x=0;x<model.nx;x++)
    if(model.vox[(z*model.ny+y)*model.nx+x])filled.push(x,y,z);
  var per=[],S=64;
  for(var f=0;f<masks.length;f++){
    var m=masks[f],b=m.bbox,bw=b[2]-b[0]+1,bh=b[3]-b[1]+1;
    var proj=new Uint8Array(S*S),ref=new Uint8Array(S*S);
    for(var yy=0;yy<S;yy++)for(var xx=0;xx<S;xx++){
      var px=b[0]+Math.floor((xx+0.5)*bw/S),py=b[1]+Math.floor((yy+0.5)*bh/S);
      ref[yy*S+xx]=m.data[py*m.w+px]?1:0;}
    var a=masks.length<3?0:f/masks.length*Math.PI*2;
    var ca=Math.cos(a),sa=Math.sin(a);
    var uMin=1e18,uMax=-1e18;
    for(var i0=0;i0<filled.length;i0+=3){
      var xr=(filled[i0]+0.5)/model.nx*model.W-model.W/2;
      var yr=(filled[i0+1]+0.5)/model.ny*model.D-model.D/2;
      var ur=masks.length<3?xr:xr*ca+yr*sa;
      if(ur<uMin)uMin=ur;if(ur>uMax)uMax=ur;
    }
    var uSpan=Math.max(1e-9,uMax-uMin);
    for(var i=0;i<filled.length;i+=3){
      var xm=(filled[i]+0.5)/model.nx*model.W-model.W/2;
      var ym=(filled[i+1]+0.5)/model.ny*model.D-model.D/2;
      var u=((masks.length<3?xm:xm*ca+ym*sa)-uMin)/uSpan;
      // v7.2: v musi być znormalizowane 0..1 (wcześniej indeks warstwy
      // woksela -> projekcja poza siatką -> zgodność zawsze 0%)
      var v=(filled[i+2]+0.5)/model.nz;
      var gx=Math.floor(u*S),gy=Math.floor((1-v)*S);
      // splat 2x2: rzut punktowy wokseli zostawiał dziury w sylwetce
      for(var dy=0;dy<2;dy++)for(var dx=0;dx<2;dx++){
        var px=gx+dx,py=gy+dy;
        if(px>=0&&px<S&&py>=0&&py<S)proj[py*S+px]=1;
      }
    }
    var filledMask=cleanMask(proj,S,S);
    var inter=0,uni=0;
    for(var k=0;k<S*S;k++){
      if(filledMask[k]&&ref[k])inter++;
      if(filledMask[k]||ref[k])uni++;}
    per.push(uni?inter/uni:0);
  }
  var mean=per.reduce(function(s,x){return s+x;},0)/per.length;
  var sorted=per.map(function(v,i){return[v,i];})
    .sort(function(a,b){return a[0]-b[0];});
  return{meanIoU:mean,minIoU:Math.min.apply(null,per),perFrame:per,
    frames:per.length,worstIndex:sorted[0][1],
    overlayIndex:sorted[Math.floor(sorted.length/2)][1]};
}

function transformTris(tris,fn,flip){
  return tris.map(function(t){var r=t.map(fn);return flip?[r[0],r[2],r[1]]:r;});
}
function placeOnPlate(tris){
  var s=meshStats(tris);
  var dx=128-(s.min[0]+s.max[0])/2,dy=128-(s.min[1]+s.max[1])/2,dz=-s.min[2];
  return transformTris(tris,function(p){return[p[0]+dx,p[1]+dy,p[2]+dz];});
}
function orientForPrint(tris){
  // 6 orientacji osi; kara: przewisy, wysokosc, mala podstawa
  var perms=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
  var best=null;
  perms.forEach(function(pm){
    [1,-1].forEach(function(sign){
      var cand=transformTris(tris,function(p){
        var q=[p[pm[0]],p[pm[1]],sign*p[pm[2]]];return q;},sign<0);
      var placed=placeOnPlate(cand),s=meshStats(placed);
      if(s.bbox[0]>256||s.bbox[1]>256)return;
      var cost=s.overhangPct*2+s.bbox[2]*0.15-Math.min(30,s.baseCm2)*1.5;
      if(!best||cost<best.cost)best={tris:placed,stats:s,cost:cost,perm:pm,sign:sign};
    });
  });
  return best||{tris:placeOnPlate(tris),stats:meshStats(placeOnPlate(tris)),cost:0};
}

function weld(tris){
  var map=new Map(),verts=[],faces=[];
  tris.forEach(function(t){
    var f=t.map(function(p){
      var k=Math.round(p[0]*1000)+","+Math.round(p[1]*1000)+","+Math.round(p[2]*1000);
      var id=map.get(k);
      if(id===undefined){id=verts.length;map.set(k,id);verts.push(p.slice());}
      return id;});
    if(f[0]!==f[1]&&f[1]!==f[2]&&f[0]!==f[2])faces.push(f);});
  return{verts:verts,faces:faces};
}

function unweld(m){return m.faces.map(function(f){
  return[m.verts[f[0]],m.verts[f[1]],m.verts[f[2]]];});}

function smoothTris(tris,iters){
  var m=weld(tris),verts=m.verts,faces=m.faces,V=verts.length;
  var edgeSet=new Set(),edges=[];
  faces.forEach(function(f){
    for(var e=0;e<3;e++){
      var a=f[e],b=f[(e+1)%3];
      var k=a<b?a*1000003+b:b*1000003+a;
      if(!edgeSet.has(k)){edgeSet.add(k);edges.push(a,b);}
    }});
  var deg=new Float64Array(V);
  for(var i=0;i<edges.length;i+=2){deg[edges[i]]++;deg[edges[i+1]]++;}
  function step(lam){
    var sum=new Float64Array(V*3);
    for(var j=0;j<edges.length;j+=2){
      var a=edges[j],b=edges[j+1];
      sum[a*3]+=verts[b][0];sum[a*3+1]+=verts[b][1];sum[a*3+2]+=verts[b][2];
      sum[b*3]+=verts[a][0];sum[b*3+1]+=verts[a][1];sum[b*3+2]+=verts[a][2];
    }
    for(var v=0;v<V;v++){
      var p=verts[v];
      if(p[2]<=0.001||!deg[v])continue;
      p[0]+=lam*(sum[v*3]/deg[v]-p[0]);
      p[1]+=lam*(sum[v*3+1]/deg[v]-p[1]);
      p[2]+=lam*(sum[v*3+2]/deg[v]-p[2]);
    }
  }
  for(var it=0;it<(iters||2);it++){step(0.35);step(-0.38);}
  return unweld({verts:verts,faces:faces});
}

function decimateTris(tris,target){
  if(tris.length<=target)return tris;
  var s=meshStats(tris);
  // v7.2: drobna siatka kwantyzacji — /40 dawało pikselowe krawędzie
  // podglądu (komórka 4,5 mm dla pilota 180 mm)
  var cell=Math.max(s.bbox[0],s.bbox[1],s.bbox[2])/150;
  var out=tris;
  for(var iter=0;iter<18&&out.length>target;iter++){
    // v7.3: wierzchołek komórki = średnia oryginalnych punktów,
    // nie środek siatki kwantyzacji (schodki pikselowe podglądu)
    var map={},verts=[],sums=[];
    function vid(p){
      var gx=Math.round((p[0]-s.min[0])/cell),gy=Math.round((p[1]-s.min[1])/cell),
          gz=Math.round((p[2]-s.min[2])/cell),k=gx+","+gy+","+gz;
      if(map[k]===undefined){map[k]=verts.length;
        verts.push([0,0,0]);sums.push(0);}
      var id=map[k];
      verts[id][0]+=p[0];verts[id][1]+=p[1];verts[id][2]+=p[2];
      sums[id]++;
      return id;
    }
    var seenF={},faces=[];
    tris.forEach(function(t){var f=t.map(vid);
      if(f[0]===f[1]||f[1]===f[2]||f[0]===f[2])return;
      var k=f.slice().sort(function(a,b){return a-b;}).join(",");
      if(seenF[k])return;seenF[k]=1;faces.push(f);});
    verts.forEach(function(p,i){
      if(sums[i]){p[0]/=sums[i];p[1]/=sums[i];p[2]/=sums[i];}});
    out=unweld({verts:verts,faces:faces});
    cell*=1.35;
  }
  return out;
}
function repairTris(tris){
  var m=weld(tris),verts=m.verts,faces=m.faces;
  // usun luźne fragmenty: zostaw najwieksza skladowa scian
  var vFaces=verts.map(function(){return[];});
  faces.forEach(function(f,i){f.forEach(function(v){vFaces[v].push(i);});});
  var seen=new Uint8Array(faces.length),best=null,bestN=0;
  for(var s0=0;s0<faces.length;s0++){
    if(seen[s0])continue;
    var stack=[s0],comp=[];seen[s0]=1;
    while(stack.length){var fi=stack.pop();comp.push(fi);
      faces[fi].forEach(function(v){vFaces[v].forEach(function(g){
        if(!seen[g]){seen[g]=1;stack.push(g);}});});}
    if(comp.length>bestN){bestN=comp.length;best=comp;}
  }
  var keep={};(best||[]).forEach(function(i){keep[i]=1;});
  faces=faces.filter(function(f,i){return keep[i];});
  // zamknij proste dziury: krawedzie graniczne -> wachlarz do centroidu petli
  for(var pass=0;pass<3;pass++){
    var edgeCount={},edgeDir={};
    faces.forEach(function(f){for(var e=0;e<3;e++){
      var a=f[e],b=f[(e+1)%3],k=a<b?a+"_"+b:b+"_"+a;
      edgeCount[k]=(edgeCount[k]||0)+1;edgeDir[k]=[a,b];}});
    var boundary=Object.keys(edgeCount).filter(function(k){return edgeCount[k]===1;})
      .map(function(k){return edgeDir[k];});
    if(!boundary.length)break;
    // grupuj w petle po wspolnych wierzcholkach
    var used=new Uint8Array(boundary.length),added=0;
    for(var bi=0;bi<boundary.length;bi++){
      if(used[bi])continue;
      var loop=[boundary[bi][0],boundary[bi][1]];used[bi]=1;
      var grew=true;
      while(grew){grew=false;
        for(var bj=0;bj<boundary.length;bj++){
          if(used[bj])continue;
          var e2=boundary[bj];
          if(e2[0]===loop[loop.length-1]){loop.push(e2[1]);used[bj]=1;grew=true;}
          else if(e2[1]===loop[loop.length-1]){loop.push(e2[0]);used[bj]=1;grew=true;}
        }}
      if(loop.length>=3&&loop[0]===loop[loop.length-1])loop.pop();
      if(loop.length<3)continue;
      var c=[0,0,0];loop.forEach(function(v){for(var k=0;k<3;k++)c[k]+=verts[v][k];});
      c=c.map(function(v){return v/loop.length;});
      var ci=verts.length;verts.push(c);
      for(var li=0;li<loop.length;li++)
        faces.push([loop[li],loop[(li+1)%loop.length],ci]);
      added++;
    }
    if(!added)break;
  }
  return unweld({verts:verts,faces:faces});
}
function kmeansColors(samples,k){
  if(!samples.length)return[];
  k=Math.max(1,Math.min(k,samples.length));
  var centers=[samples[0].slice()];
  while(centers.length<k){ // k-means++
    var best=null,bestD=-1;
    samples.forEach(function(s){
      var d=Math.min.apply(null,centers.map(function(c){
        return (s[0]-c[0])*(s[0]-c[0])+(s[1]-c[1])*(s[1]-c[1])+(s[2]-c[2])*(s[2]-c[2]);}));
      if(d>bestD){bestD=d;best=s;}});
    centers.push(best.slice());
  }
  var assign=new Array(samples.length).fill(0);
  for(var it=0;it<25;it++){
    var sums=centers.map(function(){return[0,0,0,0];});
    samples.forEach(function(s,i){
      var bi=0,bd=1e18;
      centers.forEach(function(c,ci){
        var d=(s[0]-c[0])*(s[0]-c[0])+(s[1]-c[1])*(s[1]-c[1])+(s[2]-c[2])*(s[2]-c[2]);
        if(d<bd){bd=d;bi=ci;}});
      assign[i]=bi;sums[bi][0]+=s[0];sums[bi][1]+=s[1];sums[bi][2]+=s[2];sums[bi][3]++;
    });
    centers=sums.map(function(s,i){return s[3]?[s[0]/s[3],s[1]/s[3],s[2]/s[3]]:centers[i];});
  }
  return{centers:centers,assign:assign};
}
var CRC_TABLE=null;
function crc32(bytes){
  if(!CRC_TABLE){CRC_TABLE=[];for(var n=0;n<256;n++){var c=n;
    for(var k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;CRC_TABLE[n]=c;}}
  var crc=0xFFFFFFFF;
  for(var i=0;i<bytes.length;i++)crc=CRC_TABLE[(crc^bytes[i])&0xFF]^(crc>>>8);
  return (crc^0xFFFFFFFF)>>>0;
}
function zipStore(files){ // files: [{name, data:Uint8Array}] bez kompresji
  var enc=new TextEncoder(),chunks=[],central=[],offset=0;
  files.forEach(function(f){
    var name=enc.encode(f.name),crc=crc32(f.data),size=f.data.length;
    var head=new DataView(new ArrayBuffer(30));
    head.setUint32(0,0x04034b50,true);head.setUint16(4,20,true);
    head.setUint16(8,0,true);head.setUint32(14,crc,true);
    head.setUint32(18,size,true);head.setUint32(22,size,true);
    head.setUint16(26,name.length,true);
    chunks.push(new Uint8Array(head.buffer),name,f.data);
    var cen=new DataView(new ArrayBuffer(46));
    cen.setUint32(0,0x02014b50,true);cen.setUint16(4,20,true);cen.setUint16(6,20,true);
    cen.setUint32(16,crc,true);cen.setUint32(20,size,true);cen.setUint32(24,size,true);
    cen.setUint16(28,name.length,true);cen.setUint32(42,offset,true);
    central.push(new Uint8Array(cen.buffer),name);
    offset+=30+name.length+size;
  });
  var cenSize=central.reduce(function(s,c){return s+c.length;},0);
  var end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);
  end.setUint32(12,cenSize,true);end.setUint32(16,offset,true);
  chunks=chunks.concat(central);chunks.push(new Uint8Array(end.buffer));
  var total=chunks.reduce(function(s,c){return s+c.length;},0),out=new Uint8Array(total),pos=0;
  chunks.forEach(function(c){out.set(c,pos);pos+=c.length;});
  return out;
}
function hexColor(c){return "#"+c.map(function(v){
  return Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,"0");
}).join("").toUpperCase();}
function threeMF(colorTris,centers){ // colorTris: tablica list trojkatow per kolor
  var enc=new TextEncoder();
  var objects="",items="";
  colorTris.forEach(function(tris,ci){
    if(!tris.length)return;
    var m=weld(tris),id=ci+2;
    objects+='<object id="'+id+'" type="model"><mesh><vertices>';
    m.verts.forEach(function(p){objects+='<vertex x="'+p[0].toFixed(3)+'" y="'+p[1].toFixed(3)+'" z="'+p[2].toFixed(3)+'"/>';});
    objects+='</vertices><triangles>';
    m.faces.forEach(function(f){objects+='<triangle v1="'+f[0]+'" v2="'+f[1]+'" v3="'+f[2]+'" pid="1" p1="'+ci+'"/>';});
    objects+='</triangles></mesh></object>';
    items+='<item objectid="'+id+'"/>';
  });
  var mats=centers.map(function(c,i){
    return '<base name="Kolor '+(i+1)+'" displaycolor="'+hexColor(c)+'"/>';}).join("");
  var model='<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<model unit="millimeter" xml:lang="pl-PL" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'+
    '<resources><basematerials id="1">'+mats+'</basematerials>'+objects+
    '</resources><build>'+items+'</build></model>';
  var ct='<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
  var rels='<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  return zipStore([
    {name:"[Content_Types].xml",data:enc.encode(ct)},
    {name:"_rels/.rels",data:enc.encode(rels)},
    {name:"3D/3dmodel.model",data:enc.encode(model)}]);
}
function lightAdvice(img){
  var cr=cropRect(img.width,img.height),d=img.data,sum=0,sum2=0,n=0,dark=0,bright=0;
  for(var y=cr.y;y<cr.y+cr.h;y+=3)for(var x=cr.x;x<cr.x+cr.w;x+=3){
    var i=(y*img.width+x)*4,l=0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];
    sum+=l;sum2+=l*l;n++;if(l<45)dark++;if(l>235)bright++;}
  var mean=sum/n,sd=Math.sqrt(Math.max(0,sum2/n-mean*mean));
  var tips=[];
  if(mean<75)tips.push("za ciemno — zapal mocniejsze, równe światło");
  if(mean>215)tips.push("prześwietlone — odsłoń od ostrego światła");
  if(sd<28)tips.push("mały kontrast — biała kartka pod przedmiotem pomoże AI");
  if(dark/n>0.35)tips.push("dużo cienia — doświetl z drugiej strony, cień dokleja się do sylwetki");
  if(bright/n>0.25)tips.push("dużo bieli/przepaleń — unikaj lampy prosto w kadr");
  return{mean:mean,contrast:sd,darkPct:100*dark/n,tips:tips,
    ok:tips.length===0};
}
function frameQuality(mask,sharp,light){
  var score=100,tips=[];
  if(mask.coverage<0.03||mask.coverage>0.55){score-=35;tips.push("przedmiot źle wypełnia ramkę");}
  if(mask.warnings.length){score-=10*mask.warnings.length;tips=tips.concat(mask.warnings);}
  if(sharp<25){score-=20;tips.push("kadr nieostry — przytrzymaj telefon");}
  if(light&&!light.ok){score-=10;tips=tips.concat(light.tips);}
  return{score:Math.max(0,score),tips:tips};
}
function parseSTL(bytes){
  var dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  var n=dv.getUint32(80,true),tris=[];
  for(var i=0;i<n;i++){var o=84+i*50,t=[];
    for(var j=0;j<3;j++)t.push([dv.getFloat32(o+12+j*12,true),
      dv.getFloat32(o+16+j*12,true),dv.getFloat32(o+20+j*12,true)]);
    tris.push(t);}
  return tris;
}
/* Iteracyjne dopracowanie: wyrownanie kadru (przesuniecie/skala) pod reprojekcje */

function projectMask(model,f,nFrames,du,scale){
  var S=64,proj=new Uint8Array(S*S);
  var a=nFrames<3?0:f/nFrames*Math.PI*2,ca=Math.cos(a),sa=Math.sin(a);
  var silW=Math.abs(model.W*ca)+Math.abs(model.D*sa);
  if(!model._filledXYZ){
    var fl=[];
    for(var z=0;z<model.nz;z++)for(var y=0;y<model.ny;y++)
    for(var x=0;x<model.nx;x++)
      if(model.vox[(z*model.ny+y)*model.nx+x])
        fl.push((x+0.5)/model.nx*model.W-model.W/2,
                (y+0.5)/model.ny*model.D-model.D/2,(z+0.5)/model.nz);
    if(fl.length>60000){
      var stride=Math.ceil(fl.length/60000),sampled=[];
      for(var q=0;q<fl.length;q+=3*stride)
        sampled.push(fl[q],fl[q+1],fl[q+2]);
      fl=sampled;
    }
    model._filledXYZ=fl;
  }
  var filled=model._filledXYZ;
  for(var i=0;i<filled.length;i+=3){
    var xm=filled[i],ym=filled[i+1];
    var u=nFrames<3?(xm+model.W/2)/model.W:(xm*ca+ym*sa)/silW+0.5;
    u=(u-0.5)*(scale||1)+0.5+(du||0);
    // v7.2: _filledXYZ trzyma z już znormalizowane (z+0.5)/nz —
    // drugie dzielenie spychało projekcję na dół kadru
    var v=filled[i+2];
    var gx=Math.floor(u*S),gy=Math.floor((1-v)*S);
    if(gx>=0&&gx<S&&gy>=0&&gy<S)proj[gy*S+gx]=1;
  }
  return cleanMask(proj,S,S);
}

function refMask64(m){
  var b=m.bbox,bw=b[2]-b[0]+1,bh=b[3]-b[1]+1,S=64,ref=new Uint8Array(S*S);
  for(var y=0;y<S;y++)for(var x=0;x<S;x++){
    var px=b[0]+Math.floor((x+0.5)*bw/S),py=b[1]+Math.floor((y+0.5)*bh/S);
    ref[y*S+x]=m.data[py*m.w+px]?1:0;}
  return ref;
}
function iou64(a,b){var i=0,u=0;for(var k=0;k<a.length;k++){
  if(a[k]&&b[k])i++;if(a[k]||b[k])u++;}return u?i/u:0;}
function alignFrames(model,masks){
  // dla kazdego kadru szukaj przesuniecia i skali sylwetki max IoU reprojekcji
  return masks.map(function(m,f){
    var ref=refMask64(m),best={du:0,scale:1,iou:iou64(projectMask(model,f,masks.length,0,1),ref)};
    [-0.03,0.03].forEach(function(du){
      [0.97,1.03].forEach(function(sc){
        var v=iou64(projectMask(model,f,masks.length,du,sc),ref);
        if(v>best.iou)best={du:du,scale:sc,iou:v};
      });});
    return best;
  });
}

function carveHull(model,masks,align,tolerance){
  var tol=tolerance===undefined?0.25:tolerance,removed=0;
  var views=masks.map(function(m,f){
    var a=masks.length<3?0:f/masks.length*Math.PI*2;
    var al=align&&align[f]?align[f]:{du:0,scale:1};
    return{m:m,ca:Math.cos(a),sa:Math.sin(a),
      silW:Math.abs(model.W*Math.cos(a))+Math.abs(model.D*Math.sin(a)),
      scale:al.scale,du:al.du};
  });
  for(var pass=0;pass<2;pass++){
    var kill=[];
    for(var z=0;z<model.nz;z++){
      var v=(z+0.5)/model.nz;
      for(var y=0;y<model.ny;y++){
        var ym=(y+0.5)/model.ny*model.D-model.D/2;
        for(var x=0;x<model.nx;x++){
          var idx=(z*model.ny+y)*model.nx+x;
          if(!model.vox[idx])continue;
          var xm=(x+0.5)/model.nx*model.W-model.W/2;
          var outside=0,seen=0;
          for(var f=0;f<views.length;f++){
            var vw=views[f],u=masks.length<3?(xm+model.W/2)/model.W:
              (xm*vw.ca+ym*vw.sa)/vw.silW+0.5;
            u=(u-0.5)*vw.scale+0.5+vw.du;
            seen++;
            if(u<0||u>1||!maskAt(vw.m,u,v))outside++;
            if(outside/seen>tol&&outside>tol*masks.length)break;
          }
          if(seen&&outside/seen>tol)kill.push(idx);
        }
      }
    }
    kill.forEach(function(i){model.vox[i]=0;removed++;});
    delete model._filledXYZ;
    if(!kill.length)break;
  }
  var lc=largestComponent(model.vox,model.nx,model.ny,model.nz);
  model.vox=lc.vox;model.count=lc.count;
  return{model:model,removed:removed};
}


/* --- v7: tolerancja prototypu, pomiar, kolory, 3MF Bambu, projekt --- */
function applyTolerance(tris,tolMm){
  // powieksza gabaryty o tolMm w kazdej osi (pasowanie prototypu czesci
  // do auta: +0,3..0,5 mm), podstawa zostaje na stole (z=0)
  var s=meshStats(tris);
  var cx=(s.min[0]+s.max[0])/2,cy=(s.min[1]+s.max[1])/2;
  var sx=s.bbox[0]>0?(s.bbox[0]+tolMm)/s.bbox[0]:1;
  var sy=s.bbox[1]>0?(s.bbox[1]+tolMm)/s.bbox[1]:1;
  var sz=s.bbox[2]>0?(s.bbox[2]+tolMm)/s.bbox[2]:1;
  return transformTris(tris,function(p){
    return[cx+(p[0]-cx)*sx,cy+(p[1]-cy)*sy,s.min[2]+(p[2]-s.min[2])*sz];});
}
function measureDistance(a,b){
  return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
}
function sampleTriColorsPure(tris,frames,masks,model,azimuths,elevation){
  var samples=[],W=model.W,D=model.D,H=model.H;
  // v7.3: model jest zwykle ustawiony na płycie (środek 128,128, z=0),
  // a projekcja kolorów działa w układzie bryły 0..W,0..D,0..H.
  // Stary kod odejmował 128-środek (≈0 dla modelu na płycie), więc
  // punkty wypadały poza kadry i kolor spadał do szarego domyślnego
  // (butelka zielona -> szara/czerwonawa). Cofamy środek gabarytów
  // do środka bryły niezależnie od ustawienia.
  var stats=meshStats(tris);
  var ox=(stats.min[0]+stats.max[0])/2-W/2;
  var oy=(stats.min[1]+stats.max[1])/2-D/2;
  var oz=stats.min[2];
  tris.forEach(function(t){
    var c=[(t[0][0]+t[1][0]+t[2][0])/3,(t[0][1]+t[1][1]+t[2][1])/3,
           (t[0][2]+t[1][2]+t[2][2])/3];
    c[0]-=ox;c[1]-=oy;c[2]-=oz;
    var cols=[];
    for(var f=0;f<frames.length;f++){
      var m=masks[f];if(!m)continue;
      var a=azimuths&&azimuths[f]!==undefined?azimuths[f]:
        (frames.length<3?0:f/frames.length*Math.PI*2);
      var ca=Math.cos(a),sa=Math.sin(a);
      var xm=c[0]-W/2,ym=c[1]-D/2,silW=Math.abs(W*ca)+Math.abs(D*sa);
      var elev=elevation||0,ce=Math.cos(elev),se=Math.sin(elev);
      var silH=H*ce+(Math.abs(W*sa)+Math.abs(D*ca))*se;
      var u=frames.length<3?c[0]/W:(xm*ca+ym*sa)/silW+0.5;
      var v=frames.length<3?c[2]/H:
        0.5+((c[2]-H/2)*ce+(-xm*sa+ym*ca)*se)/silH;
      if(u<0.05||u>0.95||v<0||v>1)continue;
      // v7.3: próbka tylko z wnętrza maski — krawędź sylwetki łapie
      // tło, cień i obrus, które szarzyły kolor przedmiotu
      if(!maskAt(m,u,v)||!maskAt(m,u-0.025,v)||!maskAt(m,u+0.025,v)||
         !maskAt(m,u,Math.max(0,v-0.015))||
         !maskAt(m,u,Math.min(1,v+0.015)))continue;
      var b=m.bbox,px=Math.round(b[0]+u*(b[2]-b[0])),
          py=Math.round(b[3]-v*(b[3]-b[1]));
      var fr=frames[f],cr=m.crop||{x:0,y:0};
      var ix=px+cr.x,iy=py+cr.y;
      if(ix<0||iy<0||ix>=fr.width||iy>=fr.height)continue;
      var i=(iy*fr.width+ix)*4;
      cols.push([fr.data[i],fr.data[i+1],fr.data[i+2]]);
      if(cols.length>=4)break;
    }
    if(cols.length){
      // v7.3: odrzuć szare/czarne próbki (tło, cień, przepalenie),
      // gdy przedmiot ma wyraźny kolor (zielony plastik butelki)
      function sat(col){
        var mx=Math.max(col[0],col[1],col[2]),
            mn=Math.min(col[0],col[1],col[2]);
        return mx>0?(mx-mn)/mx:0;
      }
      var maxSat=Math.max.apply(null,cols.map(sat));
      if(maxSat>0.25){
        var vivid=cols.filter(function(col){return sat(col)>=0.10;});
        if(vivid.length)cols=vivid;
      }
      var bright=cols.filter(function(col){
        return col[0]+col[1]+col[2]>90;});
      if(bright.length)cols=bright;
      // v7.1: mediana zamiast średniej (cień/obrus nie ciągnie koloru)
      // i odrzucenie najciemniejszej próbki, gdy są jaśniejsze
      cols.sort(function(a,b){
        return (a[0]+a[1]+a[2])-(b[0]+b[1]+b[2]);});
      var use=cols.length>=3?cols.slice(1):cols;
      var med=[0,1,2].map(function(k){
        var vs=use.map(function(col){return col[k];})
          .sort(function(a,b){return a-b;});
        return vs[Math.floor(vs.length/2)];
      });
      samples.push(med);
    }else samples.push(null);
  });
  // v7.3: trójkąty bez próbki (krawędź sylwetki, tył przedmiotu)
  // dostają medianę kolorów przedmiotu, nie szary domyślny —
  // inaczej na podglądzie wychodził szary pas wzdłuż modelu
  var good=samples.filter(function(s){return s;});
  var fill=[170,175,185];
  if(good.length){
    fill=[0,1,2].map(function(k){
      var vs=good.map(function(s){return s[k];})
        .sort(function(a,b){return a-b;});
      return vs[Math.floor(vs.length/2)];
    });
  }
  return samples.map(function(s){return s||fill.slice();});
}
function bambu3MF(tris,name){
  // 3MF z modelem ustawionym na srodku plyty P2S 256x256 (z=0),
  // metadane projektu Bambu Studio (obiekt + plyta, ekstruder 1)
  var placed=placeOnPlate(tris);
  var m=weld(placed),enc=new TextEncoder();
  var verts=m.verts.map(function(p){
    return '<vertex x="'+p[0].toFixed(3)+'" y="'+p[1].toFixed(3)+
      '" z="'+p[2].toFixed(3)+'"/>';}).join("");
  var faces=m.faces.map(function(f){
    return '<triangle v1="'+f[0]+'" v2="'+f[1]+'" v3="'+f[2]+'"/>';}).join("");
  var safeName=String(name||"Skan 3D MaD3D").replace(/[<>&"]/g,"");
  var model='<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<model unit="millimeter" xml:lang="pl-PL" '+
    'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'+
    '<metadata name="Application">Skaner 3D MaD3D</metadata>'+
    '<metadata name="Title">'+safeName+'</metadata>'+
    '<resources><object id="2" type="model" name="'+safeName+'"><mesh>'+
    '<vertices>'+verts+'</vertices><triangles>'+faces+'</triangles>'+
    '</mesh></object></resources>'+
    '<build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>'+
    '</build></model>';
  var settings='<?xml version="1.0" encoding="UTF-8"?>\n<config>'+
    '<object id="2"><metadata key="name" value="'+safeName+'"/>'+
    '<metadata key="extruder" value="1"/></object>'+
    '<plate><metadata key="plater_id" value="1"/>'+
    '<metadata key="plater_name" value=""/>'+
    '<model_instance><metadata key="object_id" value="2"/>'+
    '<metadata key="instance_id" value="0"/></model_instance></plate>'+
    '</config>';
  var ct='<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'+
    '<Default Extension="config" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
  var rels='<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" '+
    'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  return zipStore([
    {name:"[Content_Types].xml",data:enc.encode(ct)},
    {name:"_rels/.rels",data:enc.encode(rels)},
    {name:"3D/3dmodel.model",data:enc.encode(model)},
    {name:"Metadata/model_settings.config",data:enc.encode(settings)}]);
}
function makeProjectRecord(data){
  // rekord projektu skanu do wznowienia: kadry jako dataURL JPEG,
  // wymiary, tryb, odniesienie skali; maski liczone od nowa po wczytaniu
  if(!data||!data.frames||!data.frames.length)
    throw new Error("Projekt potrzebuje co najmniej jednego kadru.");
  return{
    id:data.id||Date.now(),kind:"project",
    date:data.date||new Date().toISOString(),
    name:data.name||"Projekt skanu",
    frames:data.frames,dims:data.dims||[0,0,0],
    mode:data.mode||"auto",refMark:data.refMark||null,
    carMode:!!data.carMode,
    thumb:data.thumb||data.frames[0]
  };
}
function validateProjectRecord(rec){
  if(!rec||rec.kind!=="project"||!Array.isArray(rec.frames)||!rec.frames.length)
    return false;
  return rec.frames.every(function(f){
    return typeof f==="string"&&f.indexOf("data:image/")===0;});
}



/* 7.15/7.16: bryla z wybranego ksztaltu (okragly / pudelkowy / wg zdjecia
   z gory) z mediany profilu szerokosci sylwetek. Wybor ksztaltu przed
   budowaniem: tryb zapasowy nie zrobi ze sloika placka, a zdjecie z gory
   daje prawdziwy przekroj (owal, szesciokat). Mediana profilu odrzuca
   pojedyncze zle kadry (palec w kadrze). */
function shapeHint(masks){
  /* v7.17: rozpoznanie walca/kubka z masek: staly profil szerokosci
     + pojedyncze szersze kadry = uszko. Sluzy do automatycznego
     ratunku, gdy fotogrametria czarnego/blyszczacego kubka zrobi
     placek (test 7.16: 140x140x110, 73%). */
  var asp=[],cols=[],N=48;
  for(var i=0;i<N;i++)cols.push([]);
  (masks||[]).forEach(function(m){
    var b=m.bbox,h=b[3]-b[1]+1,w=b[2]-b[0]+1;
    if(h<8||w<8)return;
    asp.push(w/h);
    for(var i=0;i<N;i++){
      var y=b[3]-Math.floor((i+0.5)/N*h),a=-1,z=-1;
      for(var x=b[0];x<=b[2];x++)if(m.data[y*m.w+x]){if(a<0)a=x;z=x;}
      cols[i].push(a<0?0:(z-a+1)/w);
    }
  });
  if(asp.length<6)return null;
  function med(v){v=v.slice().sort(function(a,b){return a-b;});return v[v.length>>1];}
  var medAsp=med(asp),maxAsp=Math.max.apply(null,asp);
  var prof=cols.map(med),mx=Math.max.apply(null,prof)||1;
  var cyl=0,rows=0;
  for(var i=Math.floor(N*0.12);i<N*0.92;i++){rows++;if(prof[i]/mx>0.68)cyl++;}
  if(medAsp<0.6||medAsp>1.55||cyl/rows<0.72)return null;
  var sortedAsp=asp.slice().sort(function(a,b){return a-b;});
  var baseAsp=sortedAsp[Math.floor(sortedAsp.length*0.1)];
  var wide=asp.filter(function(a){return a>baseAsp*1.12;}).length;
  var iw=asp.indexOf(maxAsp);
  if(maxAsp>baseAsp*1.18&&wide>=2)
    return{shape:"mug",medAsp:medAsp,maxAsp:maxAsp,wide:wide,
      handleFrac:iw/asp.length};
  return{shape:"round",medAsp:medAsp,maxAsp:maxAsp,wide:wide};
}
function flatBottleHint(dims){
  /* poprawka Łukasza 2026-12-31: płaska butelka 145x48x320 — szeroka
     z przodu, wąska z boku, wysoka. Przekrój owalny, nie okrągły
     ani pudełkowy; buduje się z profilu sylwetek bez OpenCV. */
  if(!dims||!(dims[0]>0&&dims[1]>0&&dims[2]>0))return null;
  var W=dims[0],D=dims[1],H=dims[2];
  if(W/D>=1.8&&H/W>=1.4&&H/D>=3)return{shape:"bottle",ratio:W/D};
  return null;
}

function smoothProfile(p,passes){
  var a=p.slice();
  for(var t=0;t<(passes||2);t++){
    var b=a.slice();
    for(var i=0;i<a.length;i++){
      var l=a[Math.max(0,i-1)],c=a[i],r=a[Math.min(a.length-1,i+1)];
      b[i]=(l+2*c+r)/4;
    }
    a=b;
  }
  return a;
}
function profileFromMasks(masks,N){
  var cols=[],asp=[];
  for(var i=0;i<N;i++)cols.push([]);
  (masks||[]).forEach(function(m){
    var b=m.bbox,h=b[3]-b[1]+1,w=b[2]-b[0]+1;
    if(h<8||w<8)return;
    asp.push(w/h);
    for(var i=0;i<N;i++){
      var y=b[3]-Math.floor((i+0.5)/N*h),a=-1,z=-1;
      for(var x=b[0];x<=b[2];x++)if(m.data[y*m.w+x]){if(a<0)a=x;z=x;}
      cols[i].push(a<0?0:(z-a+1)/w);
    }
  });
  function med(v){if(!v.length)return 0;v=v.slice().sort(function(a,b){return a-b;});return v[v.length>>1];}
  var p=cols.map(med),mx=Math.max.apply(null,p.concat([0]))||1;
  return {p:smoothProfile(p.map(function(v){return v/mx;}),2),asp:asp,r:med(asp)};
}
function splitDimsForPlate(dims,plate){
  plate=plate||256;
  if(!dims||dims[2]<=plate)return [{dims:dims.slice(),z0:0}];
  var parts=Math.ceil(dims[2]/(plate-20)),out=[],z=0;
  for(var i=0;i<parts;i++){
    var h=Math.min(plate-20,dims[2]-z);
    out.push({dims:[dims[0],dims[1],h],z0:z,tenon:i<parts-1,socket:i>0});
    z+=h;
  }
  return out;
}
function buildShape(masks,dims,shape,top,opts){
  if(shape==="top"&&!top)throw new Error("Dodaj najpierw zdjęcie z góry.");
  var N=96,cols=[],asp=[];
  for(var i=0;i<N;i++)cols.push([]);
  masks.forEach(function(m){
    var b=m.bbox,h=b[3]-b[1]+1,w=b[2]-b[0]+1;
    if(h<8||w<8)return;
    asp.push(w/h);
    for(var i=0;i<N;i++){
      var y=b[3]-Math.floor((i+0.5)/N*h),a=-1,z=-1;
      for(var x=b[0];x<=b[2];x++)if(m.data[y*m.w+x]){if(a<0)a=x;z=x;}
      cols[i].push(a<0?0:(z-a+1)/w);
    }
  });
  if(!asp.length)throw new Error("Brak czytelnych masek przedmiotu.");
  function med(v){v=v.slice().sort(function(a,b){return a-b;});return v[v.length>>1];}
  var p=cols.map(med),mx=Math.max.apply(null,p)||1,r=med(asp);
  p=smoothProfile(p.map(function(v){return v/mx;}),2);mx=1;
  var pSide=null;
  if(shape==="bottle"&&masks.length>=6){
    var sorted=masks.slice().sort(function(a,b){
      var aa=(a.bbox[2]-a.bbox[0]+1)/(a.bbox[3]-a.bbox[1]+1);
      var bb=(b.bbox[2]-b.bbox[0]+1)/(b.bbox[3]-b.bbox[1]+1);
      return aa-bb;});
    var side=sorted.slice(0,Math.max(2,Math.floor(sorted.length/3)));
    var front=sorted.slice(-Math.max(2,Math.floor(sorted.length/3)));
    p=profileFromMasks(front,N).p;
    pSide=profileFromMasks(side,N).p;
  }
  var W=dims[0]||dims[1],H=dims[2];
  var guessed=!(W&&H);
  if(!W)W=H?H*r:60;
  if(!H)H=W/r;
  var tb=top&&top.bbox,D=(shape==="round"||shape==="mug")?W:(dims[1]||(shape==="top"?W*(tb[3]-tb[1]+1)/(tb[2]-tb[0]+1):(shape==="bottle"?W*0.35:W)));
  if(shape==="mug"){
    /* v7.17 kubek: okragly korpus z profilu sylwetek (mediana odrzuca
       kadry z uszkiem), pusty srodek, uszko jako petla z boku.
       W = srednica korpusu (bez uszka), H = wysokosc. */
    var R=W/2,protr=W*0.38,S=W+protr;
    var wall=Math.max(3,Math.min(6,W*0.06));
    var bottom=Math.max(4,Math.min(8,H*0.07));
    var ang=(opts&&opts.handleAngle)||0;
    var dirx=Math.cos(ang),diry=Math.sin(ang);
    var cx=-protr/2*dirx,cy=-protr/2*diry;
    var cell2=Math.max(S,H)/128;
    var mx2=Math.max(8,Math.round(S/cell2)),mz2=Math.max(8,Math.round(H/cell2));
    var vox2=new Uint8Array(mx2*mx2*mz2),count2=0;
    var tube=Math.max(4,W*0.055),ecx=R+protr*0.35,erx=protr*0.65;
    var ecz=H*0.55,erz=H*0.27;
    for(var k2=0;k2<mz2;k2++){
      var zmm=(k2+0.5)/mz2*H;
      var f2=p[Math.min(N-1,Math.floor((k2+0.5)/mz2*N))]/mx;
      if(f2<0.15)continue;
      var rOut=Math.max(R*f2,wall+2);
      for(var y2=0;y2<mx2;y2++)for(var x2=0;x2<mx2;x2++){
        var xm=(x2+0.5)/mx2*S-S/2,ym=(y2+0.5)/mx2*S-S/2;
        var dx=xm-cx,dy=ym-cy,rr=Math.sqrt(dx*dx+dy*dy);
        var body=rr<=rOut&&!(zmm>bottom&&rr<rOut-wall);
        var sAlong=dx*dirx+dy*diry,tAlong=-dx*diry+dy*dirx;
        var q=Math.sqrt(Math.pow((sAlong-ecx)/erx,2)+
                        Math.pow((zmm-ecz)/erz,2));
        var dPlane=Math.abs(q-1)*Math.min(erx,erz);
        var handle=sAlong>rOut-wall&&
          Math.sqrt(dPlane*dPlane+tAlong*tAlong)<=tube;
        if(body||handle){vox2[(k2*mx2+y2)*mx2+x2]=1;count2++;}
      }
    }
    return{model:{vox:vox2,nx:mx2,ny:mx2,nz:mz2,W:S,D:S,H:H,count:count2},
      dims:[S,S,H],guessed:guessed,bodyDims:[W,W,H]};
  }
  var cell=Math.max(W,D,H)/128;
  var nx=Math.max(8,Math.round(W/cell)),ny=Math.max(8,Math.round(D/cell)),nz=Math.max(8,Math.round(H/cell));
  var vox=new Uint8Array(nx*ny*nz),count=0;
  for(var k=0;k<nz;k++){
    var pi=Math.min(N-1,Math.floor((k+0.5)/nz*N));
    var f=p[pi]/mx;
    var fSide=pSide?pSide[pi]:f;
    if(f<=0||fSide<=0)continue;
    for(var y=0;y<ny;y++)for(var x=0;x<nx;x++){
      var u=((x+0.5)/nx*2-1)/f,v=((y+0.5)/ny*2-1)/fSide;
      if(shape==="top"?Math.abs(u)<=1&&Math.abs(v)<=1&&top.data[Math.round(tb[1]+(v+1)/2*(tb[3]-tb[1]))*top.w+Math.round(tb[0]+(u+1)/2*(tb[2]-tb[0]))]:(shape==="round"||shape==="bottle")?u*u+v*v<=1:Math.abs(u)<=1&&Math.abs(v)<=1){vox[(k*ny+y)*nx+x]=1;count++;}
    }
  }
  return{model:{vox:vox,nx:nx,ny:ny,nz:nz,W:W,D:D,H:H,count:count},dims:[W,D,H],guessed:guessed};
}

/* =====================================================================
   PROPOZYCJA A (kanał testowy, NIEPODŁĄCZONA) — ulepszenia buildShape
   z engine.js: profil przód+bok, taliowanie, wygładzanie, czop/gniazdo
   dla modeli >256 mm. Nie edytuje głównych plików; do wklejenia do
   engine.js przed module.exports (patrz PATCH.md w tym folderze).
   Styl celowo jak engine.js (ES5, czyste funkcje, testowalne w Node).

   UWAGA: w trakcie pisania tej propozycji (2026-12-31 12:33 UTC)
   główny engine.js dostał smoothProfile, profil boku dla "bottle"
   (tercyle proporcji bbox, >=6 masek) i splitDimsForPlate (sam plan
   wymiarów części). Ta propozycja jest deltą ponad ten stan:
   1. Klasyfikacja przód/bok po OCZEKIWANEJ proporcji z suwmiarki
      (W/H vs D/H, tolerancja 1,20, kadry diagonalne odrzucane)
      zamiast tercyli: tercyl przy kadrach głównie z przodu
      (11 przód + 1 bok) wkłada kadry z przodu do "boku" i głębokość
      korka wraca do profilu przodu; przy samych kadrach z przodu
      tercyl po cichu robi bok z przodu, tu jest ostrzeżenie w notes.
      Działa też dla box/round/top, nie tylko bottle, i przyjmuje
      jawne opts.frontMasks/sideMasks (2 zdjęcia z UI).
   2. Przesunięcie środka profilu cx(z), cy(z): szyjka/korek nie muszą
      być na środku (obecny kod zawsze centruje przekrój).
   3. Wygładzanie krawędziowe (bilateralne) zamiast [1,2,1]x2:
      szum masek znika, ale ramię butelki i taliowanie (wąska talia
      między szerszymi strefami) nie są rozmywane; wykryta talia jest
      dodatkowo przywracana i raportowana w notes. Dziury w profilu
      (wiersz 0) są interpolowane — obecny kod pomija taką warstwę
      (f<=0: continue) i rozcina model. Interpolacja Catmull-Rom
      między wierszami profilu zamiast najbliższego wiersza.
   4. Przekrój: płaska butelka = stadium (płaski przód/tył, półokrągłe
      boki) zamiast elipsy (elipsa gubi ~15% pola przekroju 145x48),
      pudełko = superelipsa (zaokrąglone narożniki zamiast ostrych).
   5. Siatka anizotropowa ~1,2 mm w poziomie (obecnie komórka
      max(W,D,H)/128: dla butelki 320 mm głębokość 48 mm ma tylko
      19 wokseli po 2,5 mm), z limitem łącznej liczby wokseli.
   6. splitForPlate(): prawdziwe dzielenie geometrii wokseli
      (splitDimsForPlate zwraca tylko plan wymiarów, tylko oś Z,
      cięcie co 236 mm bez względu na kształt, czop/gniazdo jako
      flagi). Tu: dowolna oś >256 mm (P2S to 256x256x256, obecny
      orientForPrint sprawdza tylko rzut XY), czop (zaokrąglony
      prostokąt, fazowana końcówka) i gniazdo (luz 0,7 mm na
      średnicy, lejek na wejściu, walidacja ścianki wokół gniazda).
      Cięcie wybierane przy talii/najwęższym stabilnym przekroju,
      nie na ramieniu ani szyjce.
   ===================================================================== */
"use strict";

/* ---------- pomocnicze ---------- */
function bsMedian(v){
  if(!v.length)return 0;
  var s=v.slice().sort(function(a,b){return a-b;}),m=s.length>>1;
  return s.length%2?s[m]:(s[m-1]+s[m])/2;
}
function bsClamp(v,a,b){return v<a?a:(v>b?b:v);}

/* Profil z masek: f[i] = szerokość wiersza / szerokość bbox (i=0 dół),
   c[i] = przesunięcie środka wiersza względem środka bbox, w ułamku
   szerokości bbox. Mediana po kadrach odrzuca palec/uszko w kadrze. */
function bsProfileFromMasks(masks,N){
  var cols=[],cents=[],asp=[];
  for(var i=0;i<N;i++){cols.push([]);cents.push([]);}
  (masks||[]).forEach(function(m){
    if(!m||!m.bbox||!m.data)return;
    var b=m.bbox,h=b[3]-b[1]+1,w=b[2]-b[0]+1;
    if(h<8||w<8)return;
    asp.push(w/h);
    for(var i=0;i<N;i++){
      var y=b[3]-Math.floor((i+0.5)/N*h),a=-1,z=-1;
      for(var x=b[0];x<=b[2];x++)if(m.data[y*m.w+x]){if(a<0)a=x;z=x;}
      if(a<0){cols[i].push(0);}
      else{
        cols[i].push((z-a+1)/w);
        cents[i].push(((a+z)/2-(b[0]+b[2])/2)/w);
      }
    }
  });
  if(!asp.length)return null;
  var f=cols.map(bsMedian),c=cents.map(bsMedian);
  /* przeskalowanie: najszerszy wiersz profilu ma być 1 (= wymiar z
     suwmiarki); mediana potrafi dać 0,96, gdy maksima kadrów wypadają
     na różnych wysokościach */
  var mx=Math.max.apply(null,f);
  if(mx>0.7&&mx<1.05)for(var j=0;j<N;j++)f[j]=Math.min(1.02,f[j]/mx);
  return{f:f,c:c,count:asp.length,aspMed:bsMedian(asp)};
}

/* Dziury wewnątrz profilu (wiersz 0 między wypełnionymi — np. błysk na
   szyjce) interpolujemy zamiast zostawiać pustą warstwę, która rozcina
   model na dwie bryły. */
function bsFillGaps(f){
  var n=f.length,first=-1,last=-1,i;
  for(i=0;i<n;i++)if(f[i]>0.01){if(first<0)first=i;last=i;}
  if(first<0)return f.slice();
  var out=f.slice();
  for(i=first;i<=last;i++){
    if(out[i]>0.01)continue;
    var a=i-1;while(a>first&&out[a]<=0.01)a--;
    var b=i+1;while(b<last&&f[b]<=0.01)b++;
    out[i]=f[a]+(f[b]-f[a])*(i-a)/Math.max(1,b-a);
  }
  return out;
}

/* Wykrywanie talii: lokalne minimum z prominencją > 0,045 między
   szerszymi strefami po obu stronach (uchwyt butelki, przewężenie). */
function bsFindWaists(f){
  var n=f.length,win=Math.round(n*0.25),out=[],i,j;
  for(i=Math.round(n*0.08);i<=Math.round(n*0.92);i++){
    if(f[i]>f[i-1]||f[i]>f[i+1])continue;
    var lMax=0,rMax=0;
    for(j=Math.max(0,i-win);j<i;j++)lMax=Math.max(lMax,f[j]);
    for(j=i+1;j<=Math.min(n-1,i+win);j++)rMax=Math.max(rMax,f[j]);
    var prom=Math.min(lMax,rMax)-f[i];
    if(prom>0.045)out.push({i:i,z:i/(n-1),depth:f[i],prominence:prom});
  }
  /* sąsiednie minima zlewamy w najgłębsze */
  var merged=[];
  out.forEach(function(w){
    var last=merged[merged.length-1];
    if(last&&w.i-last.i<=3){if(w.depth<last.depth)merged[merged.length-1]=w;}
    else merged.push(w);
  });
  return merged;
}

/* Wygładzanie profilu: mediana-3 (kolce), potem bilateralne
   [1,2,3,2,1] z wagą zależną od różnicy wartości — szum ~0,01
   wygładza, skok ramienia >0,08 zostawia. Na koniec przywrócenie
   głębokości wykrytych talii (wygładzanie ich spłyca). */
function bsSmoothProfile(raw,opts){
  opts=opts||{};
  var f=bsFillGaps(raw),n=f.length,i,j;
  var med=f.map(function(v,i){
    return bsMedian([f[Math.max(0,i-1)],v,f[Math.min(n-1,i+1)]]);});
  var light=med.slice(); /* lekko wygładzony = odniesienie dla talii */
  var cur=med;
  var passes=opts.passes===undefined?2:opts.passes;
  for(var pass=0;pass<passes;pass++){
    var next=cur.slice();
    for(i=0;i<n;i++){
      var sum=0,wsum=0;
      for(j=-2;j<=2;j++){
        var k=bsClamp(i+j,0,n-1);
        var base=(j===0?3:(Math.abs(j)===1?2:1));
        var d=(cur[k]-cur[i])/0.03;
        var w=base*Math.exp(-d*d);
        sum+=w*cur[k];wsum+=w;
      }
      next[i]=sum/wsum;
    }
    cur=next;
  }
  var waists=bsFindWaists(light);
  waists.forEach(function(w){
    /* odniesienie = surowy profil (mediana-3 sama spłyca ostrą talię),
       ale nie głębiej niż 0,04 pod light — ochrona przed szumem;
       pojedyncza szpilka w dół nie przejdzie wykrywania na light */
    for(j=-2;j<=2;j++){
      var k=w.i+j;
      if(k<0||k>=n)continue;
      var ref=Math.max(light[k]-0.04,f[k]+0.008+0.008*Math.abs(j));
      cur[k]=Math.min(cur[k],ref);
    }
    w.depth=cur[w.i];
  });
  /* płaska podstawa / płaski wierzch (korek): tylko gdy profil przy
     krawędzi jest już szeroki (>0,5) — kuli/sfery nie spłaszczamy */
  var edge=Math.max(2,Math.round(n*0.02));
  if(opts.flatBase!==false&&cur[0]>0.5){
    var baseV=bsMedian(cur.slice(edge,edge*3));
    for(i=0;i<edge;i++)cur[i]=Math.max(cur[i],baseV);
  }
  if(opts.flatTop!==false&&cur[n-1]>0.5){
    var topV=bsMedian(cur.slice(n-edge*3,n-edge));
    for(i=n-edge;i<n;i++)cur[i]=Math.max(cur[i],topV);
  }
  for(i=0;i<n;i++)cur[i]=bsClamp(cur[i],0,1.02);
  return{f:cur,waists:waists,light:light};
}

/* Środek profilu wygładzamy mocniej (zwykły gauss) i ograniczamy tak,
   by przekrój nie wyszedł poza zadeklarowany wymiar: |c|+f/2 <= 0,5. */
function bsSmoothCenter(c,f){
  var n=c.length,cur=c.slice(),i,j;
  for(var pass=0;pass<3;pass++){
    var next=cur.slice();
    for(i=0;i<n;i++){
      var sum=0,wsum=0;
      for(j=-2;j<=2;j++){
        var k=bsClamp(i+j,0,n-1),w=(j===0?3:(Math.abs(j)===1?2:1));
        sum+=w*cur[k];wsum+=w;
      }
      next[i]=sum/wsum;
    }
    cur=next;
  }
  for(i=0;i<n;i++){
    var lim=Math.max(0,(1-f[i])/2)*0.98;
    cur[i]=bsClamp(cur[i],-lim,lim);
  }
  return cur;
}

/* Próbkowanie profilu na wysokości t (0..1): Catmull-Rom, przycięte do
   zakresu sąsiadów, żeby przy ramieniu nie było przeregulowania. */
function bsSample(p,t){
  var n=p.length,x=bsClamp(t,0,1)*(n-1),i=Math.floor(x),u=x-i;
  if(i>=n-1)return p[n-1];
  var p0=p[Math.max(0,i-1)],p1=p[i],p2=p[i+1],p3=p[Math.min(n-1,i+2)];
  var v=0.5*((2*p1)+(-p0+p2)*u+(2*p0-5*p1+4*p2-p3)*u*u+
             (-p0+3*p1-3*p2+p3)*u*u*u);
  return bsClamp(v,Math.min(p1,p2)-0.01,Math.max(p1,p2)+0.01);
}

/* Klasyfikacja kadrów na przód/bok po proporcji bbox.
   Oczekiwana proporcja przodu W/H, boku D/H; kadr diagonalny ma
   proporcję pośrednią i jest odrzucany (zanieczyszczałby oba profile).
   opts.frontMasks / opts.sideMasks = jawne wskazanie (np. 2 zdjęcia
   z UI: przód i bok) — wtedy klasyfikacja nie jest potrzebna. */
function bsClassify(masks,W,D,H,opts){
  opts=opts||{};
  var valid=(masks||[]).filter(function(m){
    return m&&m.bbox&&(m.bbox[2]-m.bbox[0]+1)>=8&&(m.bbox[3]-m.bbox[1]+1)>=8;});
  if(opts.frontMasks&&opts.frontMasks.length)
    return{front:opts.frontMasks,side:(opts.sideMasks&&opts.sideMasks.length)?
      opts.sideMasks:opts.frontMasks,diag:0,mode:"explicit"};
  var ratio=Math.max(W,D)/Math.max(1,Math.min(W,D));
  if(ratio<=1.25||!(H>0))
    return{front:valid,side:valid,diag:0,mode:"single"};
  var aspF=W/H,aspS=D/H,tol=Math.log(opts.classTol||1.20);
  var front=[],side=[],diag=0,scored=[];
  valid.forEach(function(m){
    var b=m.bbox,asp=(b[2]-b[0]+1)/(b[3]-b[1]+1);
    var dF=Math.abs(Math.log(asp/aspF)),dS=Math.abs(Math.log(asp/aspS));
    scored.push({m:m,dF:dF,dS:dS});
    if(Math.min(dF,dS)>tol){diag++;return;}
    (dF<=dS?front:side).push(m);
  });
  var mode="aspect";
  /* awaryjnie: brak którejś grupy (np. tylko kadry diagonalne albo
     zgadywane wymiary) — bierzemy kadry najbliższe oczekiwanej
     proporcji, żeby bok nie zniknął całkiem */
  function fallback(list,key){
    if(list.length)return list;
    var k=Math.max(1,Math.round(valid.length/6));
    mode="aspect-fallback";
    return scored.slice().sort(function(a,b){return a[key]-b[key];})
      .slice(0,k).map(function(s){return s.m;});
  }
  front=fallback(front,"dF");side=fallback(side,"dS");
  return{front:front,side:side,diag:diag,mode:mode};
}

/* ---------- budowanie bryły ---------- */
/* buildShape2(masks,dims,shape,top,opts) — jak buildShape, plus:
   opts.frontMasks/sideMasks, opts.cell (mm, dom. 1,2),
   opts.minNeckMm (dom. 3,5), opts.exponent (superelipsa).
   Zwraca dodatkowo profiles{} i notes[] (po polsku, do UI). */
function buildShape2(masks,dims,shape,top,opts){
  opts=opts||{};
  if(shape==="top"&&!top)throw new Error("Dodaj najpierw zdjęcie z góry.");
  if(shape==="mug"&&typeof buildShape==="function")
    return buildShape(masks,dims,shape,top,opts); /* kubek bez zmian */
  var N=128,notes=[];
  var all=bsProfileFromMasks(masks,N);
  if(!all)throw new Error("Brak czytelnych masek przedmiotu.");
  var r=all.aspMed;
  var W=dims[0]||dims[1],H=dims[2];
  var guessed=!(W&&H);
  if(!W)W=H?H*r:60;
  if(!H)H=W/r;
  var tb=top&&top.bbox;
  var D=(shape==="round"&&!dims[1])?W:
    (dims[1]||(shape==="top"?W*(tb[3]-tb[1]+1)/(tb[2]-tb[0]+1):
      (shape==="bottle"?W*0.35:W)));
  var cls=bsClassify(masks,W,D,H,opts);
  var pFraw=bsProfileFromMasks(cls.front,N)||all;
  var pSraw=(cls.mode==="single")?pFraw:(bsProfileFromMasks(cls.side,N)||pFraw);
  var smF=bsSmoothProfile(pFraw.f,opts),smS=bsSmoothProfile(pSraw.f,opts);
  var pF=smF.f,pS=smS.f;
  var cF=bsSmoothCenter(pFraw.c,pF),cS=bsSmoothCenter(pSraw.c,pS);
  if(cls.diag)notes.push("pominięto "+cls.diag+
    " kadrów diagonalnych przy profilu przód/bok");
  if(cls.mode==="aspect-fallback")notes.push(
    "nie udało się pewnie rozdzielić kadrów przód/bok — sprawdź wymiary suwmiarką");
  smF.waists.forEach(function(w){
    notes.push("taliowanie z przodu na ok. "+Math.round(w.z*H)+
      " mm wysokości, szerokość "+Math.round(w.depth*W)+" mm");});

  /* siatka: ~1,2 mm w poziomie, limit łączny wokseli jak buildHull */
  var cell=opts.cell||1.2;
  var nx=bsClamp(Math.round(W/cell),16,192),
      ny=bsClamp(Math.round(D/cell),12,192),
      nz=bsClamp(Math.round(H/cell),16,224);
  while(nx*ny*nz>1300000){
    nx=Math.max(8,Math.round(nx*0.92));ny=Math.max(8,Math.round(ny*0.92));
    nz=Math.max(8,Math.round(nz*0.92));}
  var dx=W/nx,dy=D/ny,dz=H/nz;
  var vox=new Uint8Array(nx*ny*nz),count=0;
  var minHalf=(opts.minNeckMm||3.5)/2,minNeckUsed=false;
  var aspect=Math.max(W,D)/Math.max(1,Math.min(W,D));
  var stadium=(shape==="bottle"&&aspect>=1.7&&!opts.exponent);
  var expo=opts.exponent||(shape==="box"?4:(shape==="bottle"?2.8:2));
  for(var k=0;k<nz;k++){
    var t=(k+0.5)/nz;
    var fx=bsSample(pF,t),fy=bsSample(pS,t);
    if(fx<=0.02||fy<=0.02)continue;
    var a=fx*W/2,b=fy*D/2;
    if(a<minHalf||b<minHalf)minNeckUsed=true;
    a=Math.max(a,minHalf);b=Math.max(b,minHalf);
    var cx=W/2+bsSample(cF,t)*W,cy=D/2+bsSample(cS,t)*D;
    var y0=Math.max(0,Math.floor((cy-b)/dy)),y1=Math.min(ny-1,Math.ceil((cy+b)/dy));
    for(var y=y0;y<=y1;y++){
      var ymm=(y+0.5)*dy,ddy=ymm-cy;
      if(Math.abs(ddy)>b)continue;
      var xmax;
      if(shape==="top"){
        /* przekrój ze zdjęcia z góry, skalowany osobno fx i fy */
        var v=ddy/b;
        for(var x=0;x<nx;x++){
          var u=((x+0.5)*dx-cx)/a;
          if(Math.abs(u)>1)continue;
          var tx=Math.round(tb[0]+(u+1)/2*(tb[2]-tb[0])),
              ty=Math.round(tb[1]+(v+1)/2*(tb[3]-tb[1]));
          if(tx>=0&&ty>=0&&tx<top.w&&ty<top.h&&top.data[ty*top.w+tx]){
            vox[(k*ny+y)*nx+x]=1;count++;}
        }
        continue;
      }else if(stadium){
        if(a>=b)xmax=(a-b)+Math.sqrt(Math.max(0,b*b-ddy*ddy));
        else{
          /* stadium obrócone: boki półokrągłe w osi Y */
          if(Math.abs(ddy)<=b-a)xmax=a;
          else{
            var e=Math.abs(ddy)-(b-a);
            xmax=Math.sqrt(Math.max(0,a*a-e*e));}
        }
      }else{
        var vv=Math.pow(Math.abs(ddy/b),expo);
        if(vv>=1)continue;
        xmax=a*Math.pow(1-vv,1/expo);
      }
      var x0=Math.max(0,Math.ceil((cx-xmax)/dx-0.5)),
          x1=Math.min(nx-1,Math.floor((cx+xmax)/dx-0.5));
      for(var xx=x0;xx<=x1;xx++){vox[(k*ny+y)*nx+xx]=1;count++;}
    }
  }
  if(minNeckUsed)notes.push("najwęższe miejsce pogrubione do "+
    (opts.minNeckMm||3.5)+" mm, żeby nie zniknęło w druku");
  if(!count)throw new Error("Bryła wyszła pusta — sprawdź maski przedmiotu.");
  return{model:{vox:vox,nx:nx,ny:ny,nz:nz,W:W,D:D,H:H,count:count},
    dims:[W,D,H],guessed:guessed,notes:notes,
    profiles:{front:pF,side:pS,frontCenter:cF,sideCenter:cS,
      frontCount:cls.front.length,sideCount:cls.side.length,
      diagCount:cls.diag,mode:cls.mode,
      waistsFront:smF.waists,waistsSide:smS.waists}};
}

/* ---------- dzielenie na części z czopem/gniazdem ---------- */
function bsRoundedRect(x,y,a,b){
  /* punkt w zaokrąglonym prostokącie o półbokach a,b (czop nie obraca
     się w gnieździe, w odróżnieniu od walca) */
  var r=Math.min(a,b)*0.5;
  var qx=Math.max(Math.abs(x)-(a-r),0),qy=Math.max(Math.abs(y)-(b-r),0);
  return Math.abs(x)<=a&&Math.abs(y)<=b&&qx*qx+qy*qy<=r*r;
}

/* splitForPlate(model,opts): model {vox,nx,ny,nz,W,D,H}.
   opts: plate (256), limit (250 — zapas na brim), tenonLength (18),
   clearance (0,7 na średnicy = 0,35 na stronę, PETG/PLA 0,4 dysza),
   wall (2,4 — min. ścianka wokół gniazda).
   Zwraca {split,axis,cuts[],joints[],parts[{model,dims,origin,
   printHint}],notes[]}. Część z gniazdem drukować gniazdem do góry
   (printHint), inaczej sufit gniazda mostkuje. */
function splitForPlate(model,opts){
  opts=opts||{};
  var plate=opts.plate||256,limit=opts.limit||(plate-6);
  var dims=[model.W,model.D,model.H],ns=[model.nx,model.ny,model.nz];
  var cells=[model.W/model.nx,model.D/model.ny,model.H/model.nz];
  var axis=0;
  for(var i=1;i<3;i++)if(dims[i]>dims[axis])axis=i;
  if(dims[axis]<=limit)
    return{split:false,axis:axis,cuts:[],joints:[],notes:[],
      parts:[{model:model,dims:dims.slice(),origin:[0,0,0],
              printHint:"w całości na płycie"}]};
  var tenonL=opts.tenonLength||18,clearance=opts.clearance||0.7;
  var wall=opts.wall||2.4,notes=[];
  var L=dims[axis],cellA=cells[axis],nA=ns[axis];
  var others=[0,1,2].filter(function(a){return a!==axis;});
  function idx(p){return (p[2]*ns[1]+p[1])*ns[0]+p[0];}
  function filledAt(s,u,v){ /* s warstwa w osi cięcia, u/v pozostałe */
    var p=[0,0,0];p[axis]=s;p[others[0]]=u;p[others[1]]=v;
    if(p[0]<0||p[1]<0||p[2]<0||p[0]>=ns[0]||p[1]>=ns[1]||p[2]>=ns[2])return 0;
    return model.vox[idx(p)];
  }
  /* statystyki przekrojów wzdłuż osi cięcia */
  var secs=[];
  for(var s=0;s<nA;s++){
    var cnt=0,su=0,sv=0,uMin=1e9,uMax=-1,vMin=1e9,vMax=-1;
    for(var v=0;v<ns[others[1]];v++)for(var u=0;u<ns[others[0]];u++)
      if(filledAt(s,u,v)){cnt++;su+=u;sv+=v;
        if(u<uMin)uMin=u;if(u>uMax)uMax=u;
        if(v<vMin)vMin=v;if(v>vMax)vMax=v;}
    secs.push({count:cnt,
      cu:cnt?(su/cnt+0.5)*cells[others[0]]:dims[others[0]]/2,
      cv:cnt?(sv/cnt+0.5)*cells[others[1]]:dims[others[1]]/2,
      wu:cnt?(uMax-uMin+1)*cells[others[0]]:0,
      wv:cnt?(vMax-vMin+1)*cells[others[1]]:0});
  }
  var aMax=Math.max.apply(null,secs.map(function(x){return x.count;}))||1;
  /* liczba segmentów: każdy poza ostatnim mieści się z czopem */
  var nSeg=1;
  while((nSeg-1)*(limit-tenonL)+limit<L)nSeg++;
  var cuts=[],prevCutMm=0;
  for(var seg=1;seg<nSeg;seg++){
    var ideal=L*seg/nSeg;
    var loMm=Math.max(prevCutMm+40,L-(nSeg-seg)*limit+ (nSeg-seg>1?tenonL:0));
    var hiMm=Math.min(prevCutMm+limit-tenonL,
                      L-40-(nSeg-seg-1)*(limit-tenonL));
    if(hiMm<loMm){loMm=hiMm=bsClamp(ideal,prevCutMm+10,L-10);}
    var win=Math.min(45,(hiMm-loMm)/2);
    var from=Math.max(loMm,ideal-win),to=Math.min(hiMm,ideal+win);
    var dSlope=Math.max(1,Math.round(10/cellA)),best=null;
    for(var mm=from;mm<=to;mm+=cellA){
      var layer=bsClamp(Math.round(mm/cellA),1,nA-1),sec=secs[layer];
      if(!sec.count)continue;
      var areaRatio=sec.count/aMax;
      var slope=Math.abs(secs[Math.min(nA-1,layer+dSlope)].count-
                         secs[Math.max(0,layer-dSlope)].count)/aMax;
      /* talia/najwęższy stabilny przekrój wygrywa; ramię (duży slope)
         i przekrój <30% maks. (słabe połączenie) są karane */
      var score=areaRatio+2.2*slope+
        0.25*Math.abs(mm-ideal)/Math.max(1,win)+
        (areaRatio<0.30?1.5:0)+
        (Math.min(sec.wu,sec.wv)<16?1.5:0);
      if(!best||score<best.score)best={layer:layer,mm:layer*cellA,score:score};
    }
    if(!best)best={layer:Math.round(ideal/cellA),mm:ideal};
    cuts.push(best.layer);prevCutMm=best.mm;
  }
  /* czop/gniazdo dla każdego cięcia + walidacja ścianki */
  var joints=cuts.map(function(layer){
    var sec=secs[Math.max(0,layer-1)];
    var a=Math.min(sec.wu*0.32,35,sec.wu/2-wall-clearance/2);
    var b=Math.min(sec.wv*0.32,35,sec.wv/2-wall-clearance/2);
    a=Math.max(4,a);b=Math.max(4,b);
    var depthL=tenonL+1.2,ok=false,scale=1;
    for(var trial=0;trial<4&&!ok;trial++){
      scale=[1,0.85,0.7,0.55][trial];
      var ta=a*scale,tb2=b*scale,good=0,total=0;
      /* podstawa czopa musi stać na materiale przekroju cięcia */
      for(var gy=-4;gy<=4;gy++)for(var gx=-4;gx<=4;gx++){
        var px=sec.cu+gx/4*ta,py=sec.cv+gy/4*tb2;
        if(!bsRoundedRect(px-sec.cu,py-sec.cv,ta,tb2))continue;
        total++;
        if(filledAt(layer-1,Math.floor(px/cells[others[0]]),
                    Math.floor(py/cells[others[1]])))good++;
      }
      ok=total>0&&good/total>=0.8;
      /* pierścień ścianki wokół gniazda musi być w materiale przez
         całą głębokość gniazda (inaczej przebije ramię/szyjkę) */
      if(ok){
        var layers=Math.ceil(depthL/cellA);
        for(var dl=0;dl<layers&&ok;dl+=2){
          for(var ang=0;ang<24&&ok;ang++){
            var th=ang/24*Math.PI*2;
            var rx=sec.cu+Math.cos(th)*(ta+clearance/2+wall);
            var ry=sec.cv+Math.sin(th)*(tb2+clearance/2+wall);
            if(!filledAt(layer+dl,Math.floor(rx/cells[others[0]]),
                         Math.floor(ry/cells[others[1]])))ok=false;
          }
        }
      }
    }
    if(!ok)notes.push("cięcie na "+Math.round(layer*cellA)+
      " mm: gniazdo może przebić ściankę — sprawdź podgląd części");
    return{layer:layer,mm:layer*cellA,a:a*scale,b:b*scale,
           cu:sec.cu,cv:sec.cv,section:[sec.wu,sec.wv]};
  });
  /* budowa części */
  var bounds=[0].concat(cuts,[nA]),parts=[];
  for(var pi=0;pi<nSeg;pi++){
    var s0=bounds[pi],s1=bounds[pi+1];
    var tenonLayers=(pi<nSeg-1)?Math.ceil(tenonL/cellA):0;
    var pns=ns.slice();pns[axis]=(s1-s0)+tenonLayers;
    var vox=new Uint8Array(pns[0]*pns[1]*pns[2]),count=0;
    function pidx(p){return (p[2]*pns[1]+p[1])*pns[0]+p[0];}
    var p=[0,0,0];
    for(var ss=s0;ss<s1;ss++)
      for(var vv=0;vv<ns[others[1]];vv++)
        for(var uu=0;uu<ns[others[0]];uu++)
          if(filledAt(ss,uu,vv)){
            p[axis]=ss-s0;p[others[0]]=uu;p[others[1]]=vv;
            vox[pidx(p)]=1;count++;}
    /* czop na końcu części (fazowana końcówka = łatwiejsze włożenie) */
    if(pi<nSeg-1){
      var jt=joints[pi];
      for(var tl=0;tl<tenonLayers;tl++){
        var zOff=(tl+0.5)*cellA;
        var taper=zOff>tenonL-3.5?1-0.2*(zOff-(tenonL-3.5))/3.5:1;
        for(var tv=0;tv<ns[others[1]];tv++)
          for(var tu=0;tu<ns[others[0]];tu++){
            var mx=(tu+0.5)*cells[others[0]]-jt.cu,
                my=(tv+0.5)*cells[others[1]]-jt.cv;
            if(bsRoundedRect(mx,my,jt.a*taper,jt.b*taper)){
              p[axis]=(s1-s0)+tl;p[others[0]]=tu;p[others[1]]=tv;
              if(!vox[pidx(p)]){vox[pidx(p)]=1;count++;}}
          }
      }
    }
    /* gniazdo na początku części (lejek na wejściu, luz na dnie) */
    if(pi>0){
      var js=joints[pi-1];
      var sockLayers=Math.ceil((tenonL+1.2)/cellA);
      for(var sl=0;sl<sockLayers&&sl<s1-s0;sl++){
        var funnel=Math.max(0,(2-(sl+0.5)*cellA))*0.4;
        var sa=js.a+clearance/2+funnel,sb=js.b+clearance/2+funnel;
        for(var sv2=0;sv2<ns[others[1]];sv2++)
          for(var su2=0;su2<ns[others[0]];su2++){
            var nx2=(su2+0.5)*cells[others[0]]-js.cu,
                ny2=(sv2+0.5)*cells[others[1]]-js.cv;
            if(bsRoundedRect(nx2,ny2,sa,sb)){
              p[axis]=sl;p[others[0]]=su2;p[others[1]]=sv2;
              if(vox[pidx(p)]){vox[pidx(p)]=0;count--;}}
          }
      }
    }
    var pdims=dims.slice();pdims[axis]=pns[axis]*cellA;
    var origin=[0,0,0];origin[axis]=s0*cellA;
    var partModel={vox:vox,nx:pns[0],ny:pns[1],nz:pns[2],
      W:pdims[0],D:pdims[1],H:pdims[2],count:count};
    /* druga oś też >limit: dzielimy rekurencyjnie (uwaga: cięcia
       dwóch osi mogą przeciąć czop — sprawdzić podgląd) */
    if(Math.max.apply(null,pdims)>limit&&(opts._depth||0)<2){
      var sub=splitForPlate(partModel,Object.assign({},opts,
        {_depth:(opts._depth||0)+1}));
      sub.parts.forEach(function(sp){
        sp.origin=sp.origin.map(function(o,ai){return o+origin[ai];});
        parts.push(sp);});
      notes.push("model przekracza płytę w dwóch osiach — "+
        "sprawdź, czy cięcia nie przecinają czopów");
    }else{
      parts.push({model:partModel,dims:pdims,origin:origin,
        printHint:pi===0?"czopem do góry":
          (pi<nSeg-1?"gniazdem do góry (czop na drugim końcu)":
                     "gniazdem do góry, brim jeśli podstawa mała")});
    }
  }
  notes.push("model "+Math.round(L)+" mm > płyta "+plate+
    " mm: podzielony na "+parts.length+" części z czopem "+
    tenonL+" mm i luzem "+clearance+" mm — sklej czop, sam luz nie trzyma");
  return{split:true,axis:axis,cuts:joints.map(function(j){return j.mm;}),
    joints:joints,parts:parts,notes:notes,
    tenon:{length:tenonL,clearance:clearance,wall:wall}};
}

if(typeof module!=="undefined")module.exports={
  buildShape2:buildShape2,splitForPlate:splitForPlate,
  bsProfileFromMasks:bsProfileFromMasks,bsSmoothProfile:bsSmoothProfile,
  bsFindWaists:bsFindWaists,bsClassify:bsClassify,bsSample:bsSample,
  bsRoundedRect:bsRoundedRect};

if(typeof module!=="undefined")module.exports={meshStats:meshStats,qualityReport:qualityReport,reprojectionIoU:reprojectionIoU,orientForPrint:orientForPrint,placeOnPlate:placeOnPlate,smoothTris:smoothTris,decimateTris:decimateTris,repairTris:repairTris,kmeansColors:kmeansColors,zipStore:zipStore,threeMF:threeMF,lightAdvice:lightAdvice,frameQuality:frameQuality,parseSTL:parseSTL,alignFrames:alignFrames,carveHull:carveHull,transformTris:transformTris,printEstimate:printEstimate,segmentMask:segmentMask,maskStats:maskStats,applyBrush:applyBrush,removeComponentAt:removeComponentAt,buildHull:buildHull,surfaceTris:surfaceTris,stlBinary:stlBinary,objText:objText,cropRect:cropRect,maskFromRaw:maskFromRaw,aiPreprocess:aiPreprocess,aiPostprocess:aiPostprocess,maskDescriptor:maskDescriptor,sigDistance:sigDistance,sharpness:sharpness,createAutoState:createAutoState,autoDecide:autoDecide,autoNoteSaved:autoNoteSaved,AI_SIZE:AI_SIZE,majority3d:majority3d,largestComponent:largestComponent,applyTolerance:applyTolerance,measureDistance:measureDistance,sampleTriColorsPure:sampleTriColorsPure,bambu3MF:bambu3MF,makeProjectRecord:makeProjectRecord,validateProjectRecord:validateProjectRecord,weld:weld,unweld:unweld,buildShape:buildShape,shapeHint:shapeHint,flatBottleHint:flatBottleHint,smoothProfile:smoothProfile,profileFromMasks:profileFromMasks,splitDimsForPlate:splitDimsForPlate,buildShape2:buildShape2,splitForPlate:splitForPlate};
