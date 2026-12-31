"use strict";
/* Skaner 3D v7 — silnik fotogrametrii (budowanie w tle: Worker albo
   kroki z oddawaniem wątku, postęp, anulowanie, ograniczony koszt) (czysty JS, testowalny w Node).
   Droga: OpenCV.js (ORB/AKAZE + BFMatcher, offline) do cech i dopasowan,
   wlasna geometria: porzadkowanie widokow grafem dopasowan, estymacja
   azymutow na luku (dookola albo sciana), triangulacja punktow cech,
   wycinanie bryly wokselowej sylwetkami AI z oszacowanych pozycji kamer,
   siatka powierzchniowa, pomiar reprojekcji. Fallback bez OpenCV:
   Harris + deskryptory latkowe. Skala: suwmiarka albo przedmiot
   odniesienia (moneta PLN / kartka A4 / karta bankowa). */
var PhotoEngine=(function(){
var COINS={"1gr":15.5,"2gr":17.5,"5gr":19.5,"10gr":16.5,"20gr":18.5,
  "50gr":20.5,"1zl":23.0,"2zl":21.5,"5zl":24.0};
var REFERENCES={a4:{label:"Kartka A4 (dłuższy bok)",mm:297},
  card:{label:"Karta bankowa (dłuższy bok)",mm:85.6}};

function grayOf(view){
  var img=view.img,m=view.mask,cr=m.crop||{x:0,y:0};
  var w=m.w,h=m.h,g=new Uint8Array(w*h),d=img.data;
  for(var y=0;y<h;y++)for(var x=0;x<w;x++){
    var sx=Math.min(img.width-1,x+cr.x),sy=Math.min(img.height-1,y+cr.y);
    var i=(sy*img.width+sx)*4;
    g[y*w+x]=Math.round(0.299*d[i]+0.587*d[i+1]+0.114*d[i+2]);
  }
  return{w:w,h:h,data:g};
}
function maskSig(m){
  var b=m.bbox,bw=Math.max(1,b[2]-b[0]+1),bh=Math.max(1,b[3]-b[1]+1),S=24;
  var sig=new Uint8Array(S*S);
  for(var y=0;y<S;y++)for(var x=0;x<S;x++){
    var px=b[0]+Math.floor((x+0.5)*bw/S),py=b[1]+Math.floor((y+0.5)*bh/S);
    sig[y*S+x]=m.data[py*m.w+px]?1:0;
  }
  return sig;
}
function sigDist(a,b){
  var inter=0,uni=0;
  for(var i=0;i<a.length;i++){if(a[i]&&b[i])inter++;if(a[i]||b[i])uni++;}
  return uni?1-inter/uni:1;
}


/* --- ograniczanie kosztu: mniejsze kadry do analizy --- */
function downscaleView(view,maxDim){
  maxDim=maxDim||320;
  var m=view.mask,scale=Math.min(1,maxDim/Math.max(m.w,m.h));
  if(scale>=0.999)return{view:view,scale:1};
  if(!view.img||!view.img.data){
    // widok tylko z maską (tryb sylwetkowy): skalujemy samą maskę
    var nw0=Math.max(8,Math.round(m.w*scale)),
        nh0=Math.max(8,Math.round(m.h*scale));
    var md0=new Uint8Array(nw0*nh0);
    var minx0=nw0,miny0=nh0,maxx0=-1,maxy0=-1,cnt0=0;
    for(var y0=0;y0<nh0;y0++)for(var x0=0;x0<nw0;x0++){
      var sx0=Math.min(m.w-1,Math.floor((x0+0.5)/scale));
      var sy0=Math.min(m.h-1,Math.floor((y0+0.5)/scale));
      if(m.data[sy0*m.w+sx0]){md0[y0*nw0+x0]=1;cnt0++;
        if(x0<minx0)minx0=x0;if(x0>maxx0)maxx0=x0;
        if(y0<miny0)miny0=y0;if(y0>maxy0)maxy0=y0;}
    }
    if(maxx0<0){minx0=0;miny0=0;maxx0=nw0-1;maxy0=nh0-1;}
    return{scale:scale,view:{img:null,index:view.index,
      mask:{w:nw0,h:nh0,data:md0,bbox:[minx0,miny0,maxx0,maxy0],
        count:cnt0,coverage:cnt0/(nw0*nh0),warnings:m.warnings||[],
        crop:{x:0,y:0},centroid:[(minx0+maxx0)/2,(miny0+maxy0)/2]}}};
  }
  var nw=Math.max(8,Math.round(m.w*scale)),nh=Math.max(8,Math.round(m.h*scale));
  var img=view.img,cr=m.crop||{x:0,y:0};
  var data=new Uint8ClampedArray(nw*nh*4),md=new Uint8Array(nw*nh);
  var minx=nw,miny=nh,maxx=-1,maxy=-1,cnt=0;
  for(var y=0;y<nh;y++)for(var x=0;x<nw;x++){
    var sx=Math.min(m.w-1,Math.floor((x+0.5)/scale));
    var sy=Math.min(m.h-1,Math.floor((y+0.5)/scale));
    var si=((sy+cr.y)*img.width+(sx+cr.x))*4,di=(y*nw+x)*4;
    data[di]=img.data[si];data[di+1]=img.data[si+1];
    data[di+2]=img.data[si+2];data[di+3]=255;
    if(m.data[sy*m.w+sx]){md[y*nw+x]=1;cnt++;
      if(x<minx)minx=x;if(x>maxx)maxx=x;if(y<miny)miny=y;if(y>maxy)maxy=y;}
  }
  if(maxx<0){minx=0;miny=0;maxx=nw-1;maxy=nh-1;}
  return{scale:scale,view:{
    img:{width:nw,height:nh,data:data},
    mask:{w:nw,h:nh,data:md,bbox:[minx,miny,maxx,maxy],count:cnt,
      coverage:cnt/(nw*nh),warnings:m.warnings||[],crop:{x:0,y:0},
      centroid:[(minx+maxx)/2,(miny+maxy)/2]},
    index:view.index}};
}
/* --- automatyczne odrzucanie zlych kadrów przed budowaniem --- */
function viewHash(view){
  // 16x16 probek jasnosci w bbox sylwetki, normalizacja srednia/odchylenie
  if(!view.img||!view.img.data)return new Float32Array(16*16);
  var m=view.mask,b=m.bbox,img=view.img,cr=m.crop||{x:0,y:0};
  var S=16,hash=new Float32Array(S*S),sum=0;
  for(var y=0;y<S;y++)for(var x=0;x<S;x++){
    var px=Math.round(b[0]+(x+0.5)/S*(b[2]-b[0]))+cr.x;
    var py=Math.round(b[1]+(y+0.5)/S*(b[3]-b[1]))+cr.y;
    px=Math.max(0,Math.min(img.width-1,px));
    py=Math.max(0,Math.min(img.height-1,py));
    var i=(py*img.width+px)*4;
    var lum=0.299*img.data[i]+0.587*img.data[i+1]+0.114*img.data[i+2];
    hash[y*S+x]=lum;sum+=lum;
  }
  var mean=sum/(S*S),varSum=0;
  for(var k=0;k<hash.length;k++)varSum+=(hash[k]-mean)*(hash[k]-mean);
  var std=Math.sqrt(varSum/hash.length)||1;
  for(var k2=0;k2<hash.length;k2++)hash[k2]=(hash[k2]-mean)/std;
  return hash;
}
function hashDist(a,b){
  var sum=0;
  for(var i=0;i<a.length;i++)sum+=Math.abs(a[i]-b[i]);
  return sum/a.length;
}
function frameQualityList(views){
  // zwraca liste {index,score,reasons[]} — score 0..1, wyzszy lepszy
  var sigs=views.map(function(v){return maskSig(v.mask);});
  var hashes=views.map(viewHash);
  return views.map(function(v,i){
    var m=v.mask,reasons=[],score=1;
    var cov=m.coverage!==undefined?m.coverage:m.count/(m.w*m.h);
    if(cov<0.015){score-=0.6;reasons.push("przedmiot za mały w kadrze ("+Math.round(cov*100)+"%)");}
    else if(cov>0.82){score-=0.6;reasons.push("maska łapie tło ("+Math.round(cov*100)+"%)");}
    else if(cov<0.04){score-=0.2;reasons.push("przedmiot mały w kadrze");}
    var b=m.bbox;
    if(b[0]<=1||b[1]<=1||b[2]>=m.w-2||b[3]>=m.h-2){
      score-=0.25;reasons.push("przedmiot dotyka krawędzi kadru (może być ucięty)");}
    var bw=b[2]-b[0]+1,bh=b[3]-b[1]+1;
    if(bw<12||bh<12){score-=0.4;reasons.push("sylwetka za mała");}
    // duplikat ujęcia: prawie identyczna sylwetka jak inny kadr
    for(var j=0;j<i;j++){
      var hashOk=(!v.img||!views[j].img)?false:
        hashDist(hashes[i],hashes[j])<0.08;
      if(sigDist(sigs[i],sigs[j])<0.05&&hashOk){
        score-=0.6;reasons.push("duplikat ujęcia kadru "+(j+1));break;}
    }
    if(v.sharp!==undefined&&v.sharp<6){
      score-=0.3;reasons.push("nieostry kadr");}
    return{index:i,score:Math.max(0,score),reasons:reasons};
  });
}
function selectGoodViews(views,minKeep){
  minKeep=minKeep||4;
  var q=frameQualityList(views);
  var keep=q.filter(function(x){return x.score>=0.45;})
            .map(function(x){return x.index;});
  var rejected=q.filter(function(x){return x.score<0.45;});
  if(keep.length<minKeep){
    // za mało dobrych: zostaw najlepsze minKeep, resztę odrzuć
    var sorted=q.slice().sort(function(a,b){return b.score-a.score;});
    keep=sorted.slice(0,Math.min(minKeep,views.length))
               .map(function(x){return x.index;})
               .sort(function(a,b){return a-b;});
    rejected=q.filter(function(x){return keep.indexOf(x.index)<0;});
  }
  return{keep:keep,rejected:rejected,quality:q};
}
/* --- pokrycie ujęć: brakujące kierunki --- */
function coverageGaps(azimuths,orbit){
  var dirs=["przód","przód-prawo","prawy bok","tył-prawo","tył",
            "tył-lewo","lewy bok","przód-lewo"];
  function dirName(az){
    var deg=((az*180/Math.PI)%360+360)%360;
    return dirs[Math.round(deg/45)%8];
  }
  var sorted=azimuths.slice().sort(function(a,b){return a-b;});
  var gaps=[];
  for(var i=0;i<sorted.length;i++){
    var a=sorted[i];
    var b=i+1<sorted.length?sorted[i+1]:(orbit?sorted[0]+Math.PI*2:null);
    if(b===null)break;
    var gap=(b-a)*180/Math.PI;
    if(gap>45)gaps.push({fromDeg:Math.round(a*180/Math.PI),
      toDeg:Math.round(b*180/Math.PI),gapDeg:Math.round(gap),
      direction:dirName((a+b)/2)});
  }
  return gaps;
}
function selectPairs(views){
  // pary do dopasowania: sąsiedzi w czasie + najbardziej podobne sylwetki.
  // Wszystkie pary przy 20 kadrach = 190 dopasowań; tu ok. 60.
  var n=views.length,pairSet={},pairs=[];
  function add(i,j){
    if(i===j)return;
    var a=Math.min(i,j),b=Math.max(i,j),k=a+"_"+b;
    if(!pairSet[k]){pairSet[k]=1;pairs.push([a,b]);}
  }
  if(n<=12){
    for(var i=0;i<n;i++)for(var j=i+1;j<n;j++)add(i,j);
    return pairs;
  }
  var sigs=views.map(function(v){return maskSig(v.mask);});
  for(var a=0;a<n;a++){
    add(a,a+1<n?a+1:0);if(n<=16)add(a,a+2<n?a+2:(a+2)%n);
    var sims=[];
    for(var b=0;b<n;b++)if(b!==a)sims.push([sigDist(sigs[a],sigs[b]),b]);
    sims.sort(function(x,y){return x[0]-y[0];});
    for(var k=0;k<Math.min(4,sims.length);k++)add(a,sims[k][1]);
  }
  return pairs;
}

/* --- cechy: OpenCV ORB/AKAZE, fallback Harris+latki --- */

function featuresCV(view,cv,cap){
  cap=cap||320;
  var gr=grayOf(view),m=view.mask;
  var gray=new cv.Mat(gr.h,gr.w,cv.CV_8UC1);gray.data.set(gr.data);
  var maskMat=new cv.Mat(m.h,m.w,cv.CV_8UC1);
  for(var mi=0;mi<m.data.length;mi++)maskMat.data[mi]=m.data[mi]?255:0;
  var tries=[function(){return new cv.ORB(cap);},
             function(){return new cv.AKAZE();}];
  var best=null;
  for(var t=0;t<tries.length;t++){
    var det=null,kp=null,desc=null;
    try{
      det=tries[t]();kp=new cv.KeyPointVector();desc=new cv.Mat();
      det.detectAndCompute(gray,maskMat,kp,desc);
      var pts=[];
      for(var i=0;i<kp.size()&&i<cap;i++){var k=kp.get(i);pts.push([k.pt.x,k.pt.y]);}
      if(desc.rows>0&&(!best||pts.length>best.pts.length)){
        var rows=Math.min(desc.rows,pts.length);
        best={pts:pts.slice(0,rows),
              desc:new Uint8Array(desc.data.subarray(0,rows*desc.cols)),
              rows:rows,cols:desc.cols,binary:true,
              method:t===0?"ORB":"AKAZE"};
      }
      if(best&&best.pts.length>=40)break;
    }catch(e){}
    finally{
      if(desc)desc.delete();if(kp)kp.delete();if(det)det.delete();
    }
  }
  gray.delete();maskMat.delete();
  if(!best||best.pts.length<8)throw new Error("za mało cech");
  return best;
}

function featuresHarris(view){
  var gr=grayOf(view),w=gr.w,h=gr.h,g=gr.data,m=view.mask;
  var resp=new Float32Array(w*h);
  for(var y=2;y<h-2;y++)for(var x=2;x<w-2;x++){
    if(!m.data[y*w+x])continue;
    var ix=g[y*w+x+1]-g[y*w+x-1],iy=g[(y+1)*w+x]-g[(y-1)*w+x];
    resp[y*w+x]=ix*ix+iy*iy;
  }
  var cand=[];
  for(var yy=8;yy<h-8;yy+=2)for(var xx=8;xx<w-8;xx+=2)
    if(resp[yy*w+xx]>900)cand.push([resp[yy*w+xx],xx,yy]);
  cand.sort(function(a,b){return b[0]-a[0];});
  var pts=[],desc=[];
  for(var c=0;c<cand.length&&pts.length<220;c++){
    var px=cand[c][1],py=cand[c][2],ok=true;
    for(var q=0;q<pts.length;q++)
      if(Math.abs(pts[q][0]-px)<7&&Math.abs(pts[q][1]-py)<7){ok=false;break;}
    if(!ok)continue;
    var patch=[],sum=0;
    for(var dy=-8;dy<8;dy+=2)for(var dx=-8;dx<8;dx+=2){
      var v=g[(py+dy)*w+(px+dx)];patch.push(v);sum+=v;}
    var mean=sum/patch.length,norm=0;
    patch=patch.map(function(v){var d=v-mean;norm+=d*d;return d;});
    norm=Math.sqrt(norm)||1;
    patch.forEach(function(v){desc.push(v/norm);});
    pts.push([px,py]);
  }
  if(pts.length<8)throw new Error("za mało cech");
  return{pts:pts,desc:new Float32Array(desc),rows:pts.length,cols:64,
         binary:false,method:"Harris"};
}
function extractFeatures(view,cv,cap){
  if(cv&&cv.ORB){try{return featuresCV(view,cv,cap);}catch(e){PhotoEngine.lastCvError=String(e&&e.message||e);}}
  return featuresHarris(view);
}

/* --- dopasowywanie par --- */
var POP=new Uint8Array(256);
for(var pi=0;pi<256;pi++){var n=0,v=pi;while(v){n+=v&1;v>>=1;}POP[pi]=n;}
function descDist(a,ai,b,bi){
  var d=0,cols=a.cols;
  if(a.binary){
    for(var k=0;k<cols;k++)d+=POP[a.desc[ai*cols+k]^b.desc[bi*cols+k]];
    return d;
  }
  for(var j=0;j<cols;j++){var df=a.desc[ai*cols+j]-b.desc[bi*cols+j];d+=df*df;}
  return Math.sqrt(d);
}

function descMat(feat,cv){
  if(!feat._mat){
    feat._mat=new cv.Mat(feat.rows,feat.cols,cv.CV_8UC1);
    feat._mat.data.set(feat.desc);
  }
  return feat._mat;
}
function disposeFeatures(feats){
  (feats||[]).forEach(function(f){
    if(f&&f._mat){try{f._mat.delete();}catch(e){}f._mat=null;}});
}
function matchPair(fa,fb,cv){
  var matches=[];
  if(cv&&cv.BFMatcher&&fa.binary&&fb.binary){
    var matcher=null,knn=null;
    try{
      matcher=new cv.BFMatcher(cv.NORM_HAMMING,false);
      knn=new cv.DMatchVectorVector();
      matcher.knnMatch(descMat(fa,cv),descMat(fb,cv),knn,2);
      var used={};
      for(var i=0;i<knn.size();i++){
        var row=knn.get(i);
        if(row.size()>=2){
          var m0=row.get(0),m1=row.get(1);
          if(m0.distance<0.78*m1.distance&&m0.distance<64&&!used[m0.trainIdx]){
            used[m0.trainIdx]=1;
            matches.push({i:m0.queryIdx,j:m0.trainIdx,dist:m0.distance,
              x1:fa.pts[m0.queryIdx][0],y1:fa.pts[m0.queryIdx][1],
              x2:fb.pts[m0.trainIdx][0],y2:fb.pts[m0.trainIdx][1]});
          }
          if(m0.delete)m0.delete();if(m1.delete)m1.delete();
        }
        if(row.delete)row.delete();
      }
      return matches;
    }catch(e){matches=[];}
    finally{
      if(knn)knn.delete();if(matcher)matcher.delete();
    }
  }
  var limitA=Math.min(fa.rows,260),limitB=Math.min(fb.rows,260),usedB={};
  for(var a=0;a<limitA;a++){
    var best=1e18,second=1e18,bj=-1;
    for(var b=0;b<limitB;b++){
      var d=descDist(fa,a,fb,b);
      if(d<best){second=best;best=d;bj=b;}
      else if(d<second)second=d;
    }
    var maxD=fa.binary?64:0.9;
    if(bj>=0&&best<maxD&&best<0.8*second&&!usedB[bj]){
      usedB[bj]=1;
      matches.push({i:a,j:bj,dist:best,x1:fa.pts[a][0],y1:fa.pts[a][1],
                    x2:fb.pts[bj][0],y2:fb.pts[bj][1]});
    }
  }
  return matches;
}

/* --- porzadkowanie widokow i azymuty --- */
function orderViews(views,feats,pairs){
  var n=views.length,sigs=views.map(function(v){return maskSig(v.mask);});
  function sim(i,j){
    var key=i<j?i+"_"+j:j+"_"+i,p=pairs[key];
    var ms=p?p.matches.length:0;
    return ms+40*(1-sigDist(sigs[i],sigs[j]));
  }
  var start=0,bestTot=-1;
  for(var i=0;i<n;i++){var tot=0;
    for(var j=0;j<n;j++)if(i!==j)tot+=sim(i,j);
    if(tot>bestTot){bestTot=tot;start=i;}}
  var chain=[start],used={};used[start]=1;
  while(chain.length<n){
    var last=chain[chain.length-1],bj=-1,bs=-1;
    for(var k=0;k<n;k++){if(used[k])continue;
      var s=sim(last,k);if(s>bs){bs=s;bj=k;}}
    chain.push(bj);used[bj]=1;
  }
  // kroki wizualne miedzy sasiadami lancucha
  var steps=[];
  for(var c=1;c<n;c++){
    var a=chain[c-1],b=chain[c];
    steps.push(Math.max(0.25,1.2-sigDist(sigs[a],sigs[b])));
  }
  return{chain:chain,steps:steps,sigs:sigs,
         endSim:sim(chain[0],chain[n-1]),
         midSim:n>2?sim(chain[0],chain[1]):0};
}
function pairDelta(viewI,viewJ,matches){
  // znak i wielkosc obrotu z mediany przesuniecia dopasowanych cech;
  // kalibracja syntetyczna: medDx/szerokosc_sylwetki ~= -0,26 * delta[rad]
  if(!matches||matches.length<12)return null;
  var best=matches.slice().sort(function(a,b){return a.dist-b.dist;})
    .slice(0,80);
  var dxs=best.map(function(m){return m.x2-m.x1;})
    .sort(function(a,b){return a-b;});
  var med=dxs[Math.floor(dxs.length/2)];
  var bw=((viewI.mask.bbox[2]-viewI.mask.bbox[0])+
          (viewJ.mask.bbox[2]-viewJ.mask.bbox[0]))/2||1;
  var delta=-med/bw/0.29;
  if(delta>2.8)delta=2.8;if(delta<-2.8)delta=-2.8;
  return{delta:delta,weight:best.length/(1+6*Math.abs(delta)),matches:best.length};
}
function assignAzimuths(views,ord,mode,pairs){
  var n=views.length;
  // graf poz: theta_j - theta_i = delta_ij, rozwiazanie iteracyjne
  var edges=[];
  if(pairs)Object.keys(pairs).forEach(function(key){
    var pr=pairs[key],pd=pairDelta(views[pr.i],views[pr.j],pr.matches);
    if(pd&&Math.abs(pd.delta)<=0.85)edges.push({i:pr.i,j:pr.j,delta:pd.delta,w:pd.weight,m:pd.matches});
  });
  // tylko najsilniejsze krawedzie (max 4 na widok): dalekie pary maja
  // nasycone przesuniecie i sciskalyby rozpetosc katow
  edges.sort(function(a,b){return b.m-a.m;});
  var degree=new Array(n).fill(0),kept=[];
  edges.forEach(function(e){
    if(degree[e.i]<4&&degree[e.j]<4){kept.push(e);degree[e.i]++;degree[e.j]++;}});
  edges=kept;
  var theta=new Array(n).fill(0);
  if(edges.length>=n-1){
    for(var iter=0;iter<300;iter++){
      var sum=new Array(n).fill(0),wsum=new Array(n).fill(0);
      edges.forEach(function(e){
        sum[e.j]+=e.w*(theta[e.i]+e.delta);wsum[e.j]+=e.w;
        sum[e.i]+=e.w*(theta[e.j]-e.delta);wsum[e.i]+=e.w;
      });
      var mean=0;
      for(var k=0;k<n;k++){
        if(wsum[k]>0)theta[k]=0.5*theta[k]+0.5*sum[k]/wsum[k];
        mean+=theta[k]/n;
      }
      for(var k2=0;k2<n;k2++)theta[k2]-=mean;
    }
  }else{
    // fallback: lancuch podobienstwa
    var chain=ord.chain,steps=ord.steps;
    var total=steps.reduce(function(a,b){return a+b;},0)||1,acc=0;
    for(var c=0;c<n;c++){theta[chain[c]]=acc/total*Math.PI;if(c<n-1)acc+=steps[c];}
  }
  var mn=Math.min.apply(null,theta),mx=Math.max.apply(null,theta);
  var span=mx-mn;
  var orbit=mode==="orbit"||(mode!=="wall"&&(span>4.2||n>=18));
  if(orbit){
    // osadzenie kolowe grafu poz: srednia kolowa celow theta_i+delta
    var sorted=theta.map(function(t,i){return[t,i];})
      .sort(function(a,b){return a[0]-b[0];});
    var az=new Array(n);
    sorted.forEach(function(pair,idx){az[pair[1]]=idx/n*Math.PI*2;});
    for(var it2=0;it2<300;it2++){
      var sx=new Array(n).fill(0),sy=new Array(n).fill(0);
      edges.forEach(function(e){
        var tj=az[e.i]+e.delta,ti=az[e.j]-e.delta;
        sx[e.j]+=e.w*Math.cos(tj);sy[e.j]+=e.w*Math.sin(tj);
        sx[e.i]+=e.w*Math.cos(ti);sy[e.i]+=e.w*Math.sin(ti);
      });
      for(var kk=0;kk<n;kk++)if(sx[kk]||sy[kk]){
        var target=Math.atan2(sy[kk],sx[kk]);
        var diff=Math.atan2(Math.sin(target-az[kk]),
                            Math.cos(target-az[kk]));
        az[kk]+=0.5*diff;
      }
    }
    return{azimuths:az,orbit:true,spanDeg:360,poseEdges:edges.length};
  }
  // sciana: przod = widok o najwiekszej sylwetce ma azymut 0
  var sortedTheta=theta.slice().sort(function(a,b){return a-b;});
  var shift=sortedTheta[Math.floor(n/2)]; // mediana = przod przy symetrycznym obchodzie
  var az2=theta.map(function(t){return t-shift;});
  var span2=Math.max.apply(null,az2)-Math.min.apply(null,az2);
  var maxSpan=160*Math.PI/180;
  if(span2>maxSpan)az2=az2.map(function(t){return t*maxSpan/span2;});
  return{azimuths:az2,orbit:false,
    spanDeg:Math.round((Math.max.apply(null,az2)-
      Math.min.apply(null,az2))*180/Math.PI),poseEdges:edges.length};
}
/* --- wymiary: proporcje z sylwetek + skala ---
   v7.1: model z elewacją kamery. Pilot leżący płasko fotografowany
   lekko z góry ma sylwetkę, której wysokość w kadrze to nie grubość H,
   tylko H*cos(e) + głębokość_rzutu*sin(e). Stary model (e=0) dawał
   dla pilota ok. 180x45x30 proporcje 60x30x39,7 (bryła jak bochenek).
   Teraz dopasowujemy p=W/H, q=D/H i elewację e do proporcji bboxów:
   r_i = (p|cos a|+q|sin a|) / (cos e + (p|sin a|+q|cos a|) sin e) */
function estimateRatios(views,azimuths,knownDims){
  var data=views.map(function(v,i){
    var b=v.mask.bbox,bw=b[2]-b[0]+1,bh=Math.max(1,b[3]-b[1]+1);
    return{r:bw/bh,ca:Math.abs(Math.cos(azimuths[i])),
           sa:Math.abs(Math.sin(azimuths[i]))};
  });
  function cost(x){ // x=[ln p, ln q, e]; odporny koszt logarytmiczny
    var p=Math.exp(x[0]),q=Math.exp(x[1]),e=x[2];
    if(p<0.04||p>10||q<0.03||q>10||e<0||e>0.7)return 1e9;
    var ce=Math.cos(e),se=Math.sin(e),sum=0;
    for(var i=0;i<data.length;i++){
      var d=data[i];
      var pred=(p*d.ca+q*d.sa)/(ce+(p*d.sa+q*d.ca)*se);
      var err=Math.log(pred/d.r);
      sum+=Math.abs(err)<0.35?err*err:0.35*(2*Math.abs(err)-0.35);
    }
    // kara za elewacje i skrajne proporcje (pilot to nie kartka
    // papieru: p,q powyżej ~7 są zwykle artefaktem złych azymutów).
    // Bez kary dopasowanie ucieka w elewacje 60 stopni przy okraglych
    // przedmiotach (kubek/figurka): wzor bboxa prostopadloscianu
    // przeszacowuje sylwetke elipsoidy po skosie.
    var extreme=Math.max(0,x[0]-Math.log(7))+Math.max(0,x[1]-Math.log(7));
    var prior=0.025*e*e+0.05*extreme*extreme;
    // wymiary z suwmiarki wiaza proporcje: elewacja ma wyjasniac
    // sylwetki przy znanym W/H i D/H, a nie odwrotnie
    var kd=knownDims||[0,0,0];
    if(kd[0]>0&&kd[2]>0){
      var ep=x[0]-Math.log(kd[0]/kd[2]);prior+=2.5*ep*ep;}
    if(kd[1]>0&&kd[2]>0){
      var eq=x[1]-Math.log(kd[1]/kd[2]);prior+=2.5*eq*eq;}
    if(kd[0]>0&&kd[1]>0&&!(kd[2]>0)){
      var er=(x[0]-x[1])-Math.log(kd[0]/kd[1]);prior+=2.5*er*er;}
    return sum+prior;
  }
  // Nelder-Mead z kilku startów (płaski długi / pudełko / wysoki)
  function nelder(start){
    var n=3,pts=[start.slice()];
    var steps=[0.45,0.45,0.18];
    for(var i=0;i<n;i++){var p=start.slice();p[i]+=steps[i];pts.push(p);}
    var vals=pts.map(cost);
    for(var iter=0;iter<260;iter++){
      var order=pts.map(function(p,i){return i;})
        .sort(function(a,b){return vals[a]-vals[b];});
      pts=order.map(function(i){return pts[i];});
      vals=order.map(function(i){return vals[i];});
      var cen=[0,0,0];
      for(var a=0;a<n;a++)for(var b=0;b<n;b++)cen[b]+=pts[a][b]/n;
      var worst=pts[n];
      var refl=cen.map(function(c,i){return c+(c-worst[i]);});
      var fr=cost(refl);
      if(fr<vals[0]){
        var exp=cen.map(function(c,i){return c+2*(c-worst[i]);});
        if(cost(exp)<fr){pts[n]=exp;vals[n]=cost(exp);}
        else{pts[n]=refl;vals[n]=fr;}
      }else if(fr<vals[n-1]){pts[n]=refl;vals[n]=fr;}
      else{
        var con=cen.map(function(c,i){return c+0.5*(worst[i]-c);});
        if(cost(con)<vals[n]){pts[n]=con;vals[n]=cost(con);}
        else{
          for(var k=1;k<=n;k++){
            pts[k]=pts[k].map(function(v,i){
              return pts[0][i]+0.5*(v-pts[0][i]);});
            vals[k]=cost(pts[k]);
          }
        }
      }
    }
    var bi=vals.indexOf(Math.min.apply(null,vals));
    return{x:pts[bi],cost:vals[bi]};
  }
  var starts=[[Math.log(2),Math.log(1.2),0.1],
              [Math.log(5),Math.log(1.5),0.55],
              [Math.log(1),Math.log(1),0.3],
              [Math.log(0.8),Math.log(3.5),0.55],
              [Math.log(1.2),Math.log(0.7),0]];
  var best=null;
  starts.forEach(function(s){
    var r=nelder(s);
    if(!best||r.cost<best.cost)best=r;
  });
  var p=Math.exp(best.x[0]),q=Math.exp(best.x[1]);
  return{wOverH:Math.max(0.05,p),dOverH:Math.max(0.03,q),
         elevation:Math.max(0,Math.min(0.7,best.x[2])),
         fitCost:best.cost};
}
function dimsFromScale(ratios,known,ref){
  // known: [W,D,H] z zerami dla nieznanych; ref: {mm,bboxWpx,diameterPx,azimuth}
  var p=ratios.wOverH,q=ratios.dOverH,W,D,H,source,guessed=false;
  if(known[0]>0&&known[1]>0&&known[2]>0){
    return{dims:known.slice(),source:"suwmiarka (3 wymiary)",guessed:false};
  }
  if(known[0]>0){W=known[0];H=W/p;D=q*H;source="suwmiarka: szerokość, reszta z proporcji zdjęć";}
  else if(known[2]>0){H=known[2];W=p*H;D=q*H;source="suwmiarka: wysokość, reszta z proporcji zdjęć";}
  else if(known[1]>0){D=known[1];H=D/q;W=p*H;source="suwmiarka: głębokość, reszta z proporcji zdjęć";}
  else if(ref&&ref.diameterPx>4&&ref.bboxWpx>4){
    // szerokosc sylwetki w widoku odniesienia w mm:
    var silMm=ref.bboxWpx/ref.diameterPx*ref.mm;
    var denom=Math.abs(Math.cos(ref.azimuth||0))+
      (q/p)*Math.abs(Math.sin(ref.azimuth||0));
    W=silMm/Math.max(0.2,denom);H=W/p;D=q*H;
    source="przedmiot odniesienia "+ref.mm+" mm";
  }else{
    // v7.1: skala zgadywana jest oznaczona wprost — proporcje ze zdjęć,
    // ale bezwzględny rozmiar nieznany (szerokość przyjęta 60 mm)
    W=60;H=W/p;D=q*H;guessed=true;
    source="ZGADYWANA skala — proporcje ze zdjęć, ale rozmiar przyjęty "+
      "(szerokość 60 mm). Wpisz długość suwmiarką albo połóż monetę "+
      "i zbuduj ponownie";
  }
  // jesli uzytkownik podal czesc wymiarow, uszanuj je
  if(known[0]>0)W=known[0];if(known[1]>0)D=known[1];if(known[2]>0)H=known[2];
  W=Math.max(3,W);D=Math.max(3,D);H=Math.max(2,H);
  return{dims:[W,D,H],source:source,guessed:guessed};
}

/* --- wykrywanie przedmiotu odniesienia --- */
function detectCoin(view,tap,cv){
  var gr=grayOf(view),w=gr.w,h=gr.h,g=gr.data;
  // 1) OpenCV HoughCircles w okolicy dotkniecia (albo caly kadr)
  if(cv&&cv.HoughCircles){
    var src=null,blur=null,circles=null;
    try{
      src=cv.matFromArray(h,w,cv.CV_8UC1,Array.from(g));
      blur=new cv.Mat();cv.medianBlur(src,blur,5);
      circles=new cv.Mat();
      cv.HoughCircles(blur,circles,cv.HOUGH_GRADIENT,1,30,100,60,8,
        Math.round(Math.min(w,h)*0.45));
      var bestC=null,bestScore=1e18;
      for(var i=0;i<circles.cols;i++){
        var cx=circles.data32F[i*3],cy=circles.data32F[i*3+1],
            r=circles.data32F[i*3+2];
        var score=tap?Math.hypot(cx-tap[0],cy-tap[1]):0;
        if(score<bestScore){bestScore=score;bestC=[cx,cy,r];}
      }
      if(bestC&&(!tap||bestScore<Math.min(w,h)*0.35))
        return{center:[bestC[0],bestC[1]],diameterPx:bestC[2]*2,
               method:"HoughCircles",confidence:0.85};
    }catch(e){}
    finally{
      if(circles)circles.delete();if(blur)blur.delete();if(src)src.delete();
    }
  }
  if(!tap)return null;
  // 2) promieniowe szukanie krawedzi wokol dotkniecia
  var radii=[];
  var img=view.img,cr=view.mask.crop||{x:0,y:0};
  function rgb(x,y){var i=((y+cr.y)*img.width+(x+cr.x))*4;
    return[img.data[i],img.data[i+1],img.data[i+2]];}
  var centerCol=rgb(Math.round(tap[0]),Math.round(tap[1]));
  for(var a=0;a<36;a++){
    var dx=Math.cos(a/36*Math.PI*2),dy=Math.sin(a/36*Math.PI*2);
    var found=0;
    for(var r=5;r<Math.min(w,h)*0.45;r++){
      var x=Math.round(tap[0]+dx*r),y=Math.round(tap[1]+dy*r);
      if(x<1||y<1||x>=w-1||y>=h-1)break;
      var c=rgb(x,y);
      var dist=Math.hypot(c[0]-centerCol[0],c[1]-centerCol[1],c[2]-centerCol[2]);
      if(dist>55){found=r;break;}
    }
    if(found)radii.push(found);
  }
  if(radii.length<12)return null;
  radii.sort(function(x,y){return x-y;});
  var med=radii[Math.floor(radii.length/2)];
  var spread=radii[Math.floor(radii.length*0.75)]-
             radii[Math.floor(radii.length*0.25)];
  return{center:tap.slice(),diameterPx:med*2,method:"krawędź promieniowa",
         confidence:Math.max(0.3,1-spread/Math.max(1,med))};
}
function detectRect(view,tap,cv){
  // kartka A4 / karta: kontur czworokata wokol dotkniecia (OpenCV),
  // fallback: bbox obszaru jasnego/ciemnego od dotkniecia
  var gr=grayOf(view),w=gr.w,h=gr.h;
  if(cv&&cv.findContours){
    var src=null,edges=null,contours=null,hier=null;
    try{
      src=cv.matFromArray(h,w,cv.CV_8UC1,Array.from(gr.data));
      edges=new cv.Mat();cv.Canny(src,edges,50,150);
      contours=new cv.MatVector();hier=new cv.Mat();
      cv.findContours(edges,contours,hier,cv.RETR_EXTERNAL,
        cv.CHAIN_APPROX_SIMPLE);
      var best=null,bestArea=0;
      for(var i=0;i<contours.size();i++){
        var c=contours.get(i),area=cv.contourArea(c);
        var rect=cv.boundingRect(c);
        var inside=!tap||(tap[0]>=rect.x&&tap[0]<=rect.x+rect.width&&
                          tap[1]>=rect.y&&tap[1]<=rect.y+rect.height);
        if(inside&&area>bestArea&&rect.width>30&&rect.height>20){
          bestArea=area;best=rect;
        }
        c.delete();
      }
      if(best)return{center:[best.x+best.width/2,best.y+best.height/2],
        diameterPx:Math.max(best.width,best.height),
        method:"kontur prostokąta",confidence:0.7};
    }catch(e){}
    finally{
      if(hier)hier.delete();if(contours)contours.delete();
      if(edges)edges.delete();if(src)src.delete();
    }
  }
  return null;
}
function detectReference(view,type,tap,cv){
  if(COINS[type]!==undefined){
    var c=detectCoin(view,tap,cv);
    if(c){c.mm=COINS[type];c.type=type;}
    return c;
  }
  if(REFERENCES[type]){
    var r=detectRect(view,tap,cv);
    if(r){r.mm=REFERENCES[type].mm;r.type=type;}
    return r;
  }
  return null;
}

/* --- triangulacja punktow cech --- */
function cameraBasis(az,elev){
  var dir=[Math.sin(az)*Math.cos(elev),-Math.cos(az)*Math.cos(elev),
           Math.sin(elev)]; // od srodka obiektu do kamery
  var right=[Math.cos(az),Math.sin(az),0];
  var fwd=[-dir[0],-dir[1],-dir[2]];
  var up=[right[1]*fwd[2]-right[2]*fwd[1],
          right[2]*fwd[0]-right[0]*fwd[2],
          right[0]*fwd[1]-right[1]*fwd[0]];
  return{dir:dir,right:right,up:up,fwd:fwd};
}
function triangulate(views,azimuths,pairs,dims){
  var W=dims[0],D=dims[1],H=dims[2],R=3*Math.max(W,D,H),elev=0.18;
  var points=[];
  Object.keys(pairs).forEach(function(key){
    var pr=pairs[key],i=pr.i,j=pr.j;
    var da=Math.abs(azimuths[i]-azimuths[j]);
    if(da<0.1||da>1.2)return;
    var ci=cameraBasis(azimuths[i],elev),cj=cameraBasis(azimuths[j],elev);
    var Ci=[W/2+ci.dir[0]*R,D/2+ci.dir[1]*R,H/2+ci.dir[2]*R];
    var Cj=[W/2+cj.dir[0]*R,D/2+cj.dir[1]*R,H/2+cj.dir[2]*R];
    function ray(view,cam,C,px,py){
      var b=view.mask.bbox,bw=b[2]-b[0]+1,bh=b[3]-b[1]+1;
      var silW=Math.abs(W*Math.cos(Math.atan2(cam.dir[0],-cam.dir[1])))+
               Math.abs(D*Math.sin(Math.atan2(cam.dir[0],-cam.dir[1])));
      var u=(px-(b[0]+b[2])/2)/bw*silW;
      var v=((b[1]+b[3])/2-py)/bh*H;
      var P=[W/2+cam.right[0]*u+cam.up[0]*v,
             D/2+cam.right[1]*u+cam.up[1]*v,
             H/2+cam.right[2]*u+cam.up[2]*v];
      var d=[P[0]-C[0],P[1]-C[1],P[2]-C[2]];
      var l=Math.hypot(d[0],d[1],d[2])||1;
      return{C:C,d:[d[0]/l,d[1]/l,d[2]/l]};
    }
    pr.matches.slice().sort(function(a,b){return a.dist-b.dist;}).slice(0,120).forEach(function(mt){
      var r1=ray(views[i],ci,Ci,mt.x1,mt.y1);
      var r2=ray(views[j],cj,Cj,mt.x2,mt.y2);
      // najblizsze punkty dwoch promieni
      var w0=[r1.C[0]-r2.C[0],r1.C[1]-r2.C[1],r1.C[2]-r2.C[2]];
      var a=1,b=r1.d[0]*r2.d[0]+r1.d[1]*r2.d[1]+r1.d[2]*r2.d[2],c=1;
      var d=r1.d[0]*w0[0]+r1.d[1]*w0[1]+r1.d[2]*w0[2];
      var e=r2.d[0]*w0[0]+r2.d[1]*w0[1]+r2.d[2]*w0[2];
      var den=a*c-b*b;if(Math.abs(den)<1e-6)return;
      var s=(b*e-c*d)/den,t=(a*e-b*d)/den;
      if(s<0||t<0)return;
      var P=[(r1.C[0]+r1.d[0]*s+r2.C[0]+r2.d[0]*t)/2,
             (r1.C[1]+r1.d[1]*s+r2.C[1]+r2.d[1]*t)/2,
             (r1.C[2]+r1.d[2]*s+r2.C[2]+r2.d[2]*t)/2];
      var gap=Math.hypot(r1.C[0]+r1.d[0]*s-(r2.C[0]+r2.d[0]*t),
                         r1.C[1]+r1.d[1]*s-(r2.C[1]+r2.d[1]*t),
                         r1.C[2]+r1.d[2]*s-(r2.C[2]+r2.d[2]*t));
      if(gap>0.08*Math.max(W,D,H))return;
      if(P[0]<-0.1*W||P[0]>1.1*W||P[1]<-0.1*D||P[1]>1.1*D||
         P[2]<-0.05*H||P[2]>1.05*H)return;
      points.push(P);
    });
  });
  return points;
}

/* --- bryla wokselowa z sylwetek + chmura punktow --- */

function carveVoxels(views,azimuths,dims,points,orbit,voteFracOpt,hooks){
  hooks=hooks||{};
  var W=dims[0],D=dims[1],H=dims[2];
  // v7.3: drobniejsza bryła (96 zamiast 72) — przy butelce 160 mm
  // komórka spada z 2,2 do 1,7 mm, mniej pikselowych schodków
  var grid=hooks.grid||96;
  var cell=Math.max(W,D,H)/grid;
  var nx=Math.max(4,Math.round(W/cell)),ny=Math.max(4,Math.round(D/cell)),
      nz=Math.max(4,Math.round(H/cell));
  while(nx*ny*nz>650000){nx=Math.round(nx*0.92);ny=Math.round(ny*0.92);
    nz=Math.round(nz*0.92);}
  var vox=new Uint8Array(nx*ny*nz);
  function idx(x,y,z){return(z*ny+y)*nx+x;}
  var voteFrac=voteFracOpt||(orbit?0.88:0.86);
  var need=Math.max(1,Math.ceil(views.length*voteFrac));
  var density=new Uint16Array(nx*ny*nz);
  (points||[]).forEach(function(P){
    var x=Math.floor(P[0]/W*nx),y=Math.floor(P[1]/D*ny),
        z=Math.floor(P[2]/H*nz);
    if(x>=0&&y>=0&&z>=0&&x<nx&&y<ny&&z<nz)density[idx(x,y,z)]++;
  });
  // v7.1: projekcja z elewacją kamery — wysokość sylwetki w kadrze
  // zawiera rzut głębokości przedmiotu, nie tylko jego grubość
  var elev=hooks.elevation||0,ce=Math.cos(elev),se=Math.sin(elev);
  var vw=views.map(function(view,f){
    var a=azimuths[f];
    return{m:view.mask,b:view.mask.bbox,ca:Math.cos(a),sa:Math.sin(a),
      silW:Math.abs(W*Math.cos(a))+Math.abs(D*Math.sin(a)),
      silH:H*ce+(Math.abs(W*Math.sin(a))+Math.abs(D*Math.cos(a)))*se};
  });
  function carveSlice(z){
    var zc=(z+0.5)/nz*H-H/2;
    for(var y=0;y<ny;y++){
      var ym=(y+0.5)/ny*D-D/2;
      for(var x=0;x<nx;x++){
        var xm=(x+0.5)/nx*W-W/2,votes=0;
        for(var f=0;f<vw.length;f++){
          if(votes>=need)break;
          if(votes+(vw.length-f)<need-1)break;
          var view=vw[f];
          var u=(xm*view.ca+ym*view.sa)/view.silW+0.5;
          if(u<0||u>1)continue;
          var depth=-xm*view.sa+ym*view.ca;
          var v=0.5+(zc*ce+depth*se)/view.silH;
          if(v<0||v>1)continue;
          var b=view.b;
          var px=Math.round(b[0]+u*(b[2]-b[0])),
              py=Math.round(b[3]-v*(b[3]-b[1]));
          if(px>=0&&py>=0&&px<view.m.w&&py<view.m.h&&
             view.m.data[py*view.m.w+px])votes++;
        }
        var filled=votes>=need;
        if(!filled&&votes>=need-1&&density[idx(x,y,z)]>=2)filled=true;
        vox[idx(x,y,z)]=filled?1:0;
      }
    }
  }
  function finish(){
    var plane=nx*ny;
    if(hooks.noFilter){ /* szybka ocena: bez erozji filtra */ }
    else {
    // separowalny filtr większościowy 3x3x3
    var a1=new Uint8Array(vox.length),b1=new Uint8Array(vox.length);
    for(var z=0;z<nz;z++)for(var y=0;y<ny;y++)for(var x=0;x<nx;x++){
      var i=(z*ny+y)*nx+x,n=vox[i];
      if(x>0)n+=vox[i-1];if(x<nx-1)n+=vox[i+1];a1[i]=n;}
    for(var z2=0;z2<nz;z2++)for(var y2=0;y2<ny;y2++)for(var x2=0;x2<nx;x2++){
      var i2=(z2*ny+y2)*nx+x2,n2=a1[i2];
      if(y2>0)n2+=a1[i2-nx];if(y2<ny-1)n2+=a1[i2+nx];b1[i2]=n2;}
    var filt=new Uint8Array(vox.length);
    for(var z3=0;z3<nz;z3++)for(var y3=0;y3<ny;y3++)for(var x3=0;x3<nx;x3++){
      var i3=(z3*ny+y3)*nx+x3,n3=b1[i3];
      if(z3>0)n3+=b1[i3-plane];if(z3<nz-1)n3+=b1[i3+plane];
      filt[i3]=n3>=14?1:0;}
    vox=filt;
    if(hooks.lightFilter){ /* szybka ocena kandydatow: jeden przebieg */ }
    else {
    // drugi przebieg: usuwa diagonalne styki (krawedzie niemanifoldowe)
    var a2=new Uint8Array(vox.length),b2=new Uint8Array(vox.length);
    for(var zz=0;zz<nz;zz++)for(var yy=0;yy<ny;yy++)for(var xx=0;xx<nx;xx++){
      var ii=(zz*ny+yy)*nx+xx,nn=vox[ii];
      if(xx>0)nn+=vox[ii-1];if(xx<nx-1)nn+=vox[ii+1];a2[ii]=nn;}
    for(var zz2=0;zz2<nz;zz2++)for(var yy2=0;yy2<ny;yy2++)for(var xx2=0;xx2<nx;xx2++){
      var ii2=(zz2*ny+yy2)*nx+xx2,nn2=a2[ii2];
      if(yy2>0)nn2+=a2[ii2-nx];if(yy2<ny-1)nn2+=a2[ii2+nx];b2[ii2]=nn2;}
    var filt2=new Uint8Array(vox.length);
    for(var zz3=0;zz3<nz;zz3++)for(var yy3=0;yy3<ny;yy3++)for(var xx3=0;xx3<nx;xx3++){
      var ii3=(zz3*ny+yy3)*nx+xx3,nn3=b2[ii3];
      if(zz3>0)nn3+=b2[ii3-plane];if(zz3<nz-1)nn3+=b2[ii3+plane];
      filt2[ii3]=nn3>=14?1:0;}
    vox=filt2;
    }
    }
    var seen=new Uint8Array(vox.length),best=null,bestN=0;
    var stack=new Int32Array(vox.length);
    for(var s=0;s<vox.length;s++){
      if(!vox[s]||seen[s])continue;
      var sp=0;stack[sp++]=s;seen[s]=1;var comp=[];
      while(sp>0){var c=stack[--sp];comp.push(c);
        var cz=Math.floor(c/plane),rem=c-cz*plane,
            cy=Math.floor(rem/nx),cx=rem-cy*nx;
        if(cx>0&&vox[c-1]&&!seen[c-1]){seen[c-1]=1;stack[sp++]=c-1;}
        if(cx<nx-1&&vox[c+1]&&!seen[c+1]){seen[c+1]=1;stack[sp++]=c+1;}
        if(cy>0&&vox[c-nx]&&!seen[c-nx]){seen[c-nx]=1;stack[sp++]=c-nx;}
        if(cy<ny-1&&vox[c+nx]&&!seen[c+nx]){seen[c+nx]=1;stack[sp++]=c+nx;}
        if(cz>0&&vox[c-plane]&&!seen[c-plane]){seen[c-plane]=1;stack[sp++]=c-plane;}
        if(cz<nz-1&&vox[c+plane]&&!seen[c+plane]){seen[c+plane]=1;stack[sp++]=c+plane;}
      }
      if(comp.length>bestN){bestN=comp.length;best=comp;}
    }
    if(!best||bestN<10)throw new Error("Bryła wyszła pusta — sprawdź maski AI i kąty zdjęć.");
    var clean=new Uint8Array(vox.length);
    for(var i4=0;i4<best.length;i4++)clean[best[i4]]=1;
    return{vox:clean,nx:nx,ny:ny,nz:nz,W:W,D:D,H:H,count:bestN};
  }
  if(hooks.async){
    return (async function(){
      for(var z=0;z<nz;z++){
        carveSlice(z);
        if(z%4===3||z===nz-1){
          if(hooks.onSlice)hooks.onSlice(z+1,nz);
          if(hooks.yieldFn)await hooks.yieldFn();
          if(hooks.isCancelled&&hooks.isCancelled())
            throw new Error("Anulowano budowanie.");
        }
      }
      return finish();
    })();
  }
  for(var z0=0;z0<nz;z0++)carveSlice(z0);
  return finish();
}


/* v7.1: siatka surface-nets na wygładzonym polu zajętości.
   Ścianki wokselowe dawały poszarpaną bryłę z widoczną siatką;
   surface nets + rozmycie pola + wygładzanie Taubina daje gładki
   kształt przy zachowanej sylwetce i szczelności. */
function surfaceNetsTris(m){
  var nx=m.nx,ny=m.ny,nz=m.nz;
  var dx=m.W/nx,dy=m.D/ny,dz=m.H/nz;
  // pole próbek w środkach wokseli + zerowa ramka dookoła
  var sx=nx+2,sy=ny+2,sz=nz+2;
  var field=new Float32Array(sx*sy*sz);
  function fidx(x,y,z){return(z*sy+y)*sx+x;}
  for(var z=0;z<nz;z++)for(var y=0;y<ny;y++)for(var x=0;x<nx;x++)
    if(m.vox[(z*ny+y)*nx+x])field[fidx(x+1,y+1,z+1)]=1;
  // rozmycie separowalne [1,2,1]/4, 2 przebiegi (usuwa schodki wokselowe)
  for(var pass=0;pass<2;pass++){
    var tmp=new Float32Array(field.length);
    for(var zz=0;zz<sz;zz++)for(var yy=0;yy<sy;yy++)for(var xx=0;xx<sx;xx++){
      var i=fidx(xx,yy,zz);
      var a=xx>0?field[i-1]:0,b=xx<sx-1?field[i+1]:0;
      tmp[i]=(a+2*field[i]+b)/4;}
    field=tmp;tmp=new Float32Array(field.length);
    for(var zz2=0;zz2<sz;zz2++)for(var yy2=0;yy2<sy;yy2++)for(var xx2=0;xx2<sx;xx2++){
      var i2=fidx(xx2,yy2,zz2);
      var a2=yy2>0?field[i2-sx]:0,b2=yy2<sy-1?field[i2+sx]:0;
      tmp[i2]=(a2+2*field[i2]+b2)/4;}
    field=tmp;tmp=new Float32Array(field.length);
    var plane=sx*sy;
    for(var zz3=0;zz3<sz;zz3++)for(var yy3=0;yy3<sy;yy3++)for(var xx3=0;xx3<sx;xx3++){
      var i3=fidx(xx3,yy3,zz3);
      var a3=zz3>0?field[i3-plane]:0,b3=zz3<sz-1?field[i3+plane]:0;
      tmp[i3]=(a3+2*field[i3]+b3)/4;}
    field=tmp;
  }
  var ISO=0.5;
  function samplePos(x,y,z){ // próbka (x,y,z) -> współrzędne modelu
    return[(x-0.5)*dx,(y-0.5)*dy,(z-0.5)*dz];
  }
  // wierzchołek na komórkę przeciętą powierzchnią: średnia przecięć krawędzi
  var cx=sx-1,cy=sy-1,cz=sz-1;
  var cellVert=new Int32Array(cx*cy*cz).fill(-1);
  var verts=[];
  var CORNERS=[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
  var EDGES=[[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],
             [0,4],[1,5],[2,6],[3,7]];
  for(var gz=0;gz<cz;gz++)for(var gy=0;gy<cy;gy++)for(var gx=0;gx<cx;gx++){
    var vals=[],inside=0;
    for(var c=0;c<8;c++){
      var v=field[fidx(gx+CORNERS[c][0],gy+CORNERS[c][1],gz+CORNERS[c][2])];
      vals.push(v);if(v>=ISO)inside++;
    }
    if(!inside||inside===8)continue;
    var sum=[0,0,0],cnt=0;
    for(var e=0;e<12;e++){
      var c0=EDGES[e][0],c1=EDGES[e][1],v0=vals[c0],v1=vals[c1];
      if((v0>=ISO)===(v1>=ISO))continue;
      var t=(ISO-v0)/((v1-v0)||1e-9);
      var p0=samplePos(gx+CORNERS[c0][0],gy+CORNERS[c0][1],gz+CORNERS[c0][2]);
      var p1=samplePos(gx+CORNERS[c1][0],gy+CORNERS[c1][1],gz+CORNERS[c1][2]);
      sum[0]+=p0[0]+(p1[0]-p0[0])*t;
      sum[1]+=p0[1]+(p1[1]-p0[1])*t;
      sum[2]+=p0[2]+(p1[2]-p0[2])*t;
      cnt++;
    }
    if(!cnt)continue;
    cellVert[(gz*cy+gy)*cx+gx]=verts.length;
    verts.push([sum[0]/cnt,sum[1]/cnt,sum[2]/cnt]);
  }
  // czworokąty wokół krawędzi siatki ze zmianą znaku
  var faces=[];
  function quad(a,b,c,d,flip){
    if(a<0||b<0||c<0||d<0)return;
    if(flip)faces.push(a,c,b,a,d,c);
    else faces.push(a,b,c,a,c,d);
  }
  function cv(x,y,z){
    if(x<0||y<0||z<0||x>=cx||y>=cy||z>=cz)return -1;
    return cellVert[(z*cy+y)*cx+x];
  }
  // krawędzie wzdłuż X: komórki (y-1,z-1),(y,z-1),(y,z),(y-1,z)
  for(var ez=1;ez<sz-1;ez++)for(var ey=1;ey<sy-1;ey++)for(var ex=0;ex<sx-1;ex++){
    var va=field[fidx(ex,ey,ez)],vb=field[fidx(ex+1,ey,ez)];
    if((va>=ISO)===(vb>=ISO))continue;
    quad(cv(ex,ey-1,ez-1),cv(ex,ey,ez-1),cv(ex,ey,ez),cv(ex,ey-1,ez),
         va>=ISO);
  }
  // krawędzie wzdłuż Y
  for(var ez2=1;ez2<sz-1;ez2++)for(var ey2=0;ey2<sy-1;ey2++)for(var ex2=1;ex2<sx-1;ex2++){
    var va2=field[fidx(ex2,ey2,ez2)],vb2=field[fidx(ex2,ey2+1,ez2)];
    if((va2>=ISO)===(vb2>=ISO))continue;
    quad(cv(ex2-1,ey2,ez2-1),cv(ex2-1,ey2,ez2),cv(ex2,ey2,ez2),
         cv(ex2,ey2,ez2-1),va2>=ISO);
  }
  // krawędzie wzdłuż Z
  for(var ez3=0;ez3<sz-1;ez3++)for(var ey3=1;ey3<sy-1;ey3++)for(var ex3=1;ex3<sx-1;ex3++){
    var va3=field[fidx(ex3,ey3,ez3)],vb3=field[fidx(ex3,ey3,ez3+1)];
    if((va3>=ISO)===(vb3>=ISO))continue;
    quad(cv(ex3-1,ey3-1,ez3),cv(ex3,ey3-1,ez3),cv(ex3,ey3,ez3),
         cv(ex3-1,ey3,ez3),va3>=ISO);
  }
  if(!verts.length||!faces.length)
    throw new Error("Siatka wyszła pusta — sprawdź maski AI.");
  // wygładzanie Taubina (bez skurczu objętości), podstawa trzymana na z~0
  var V=verts.length,edgeSet=new Set(),edges=[];
  for(var fi=0;fi<faces.length;fi+=3){
    for(var e2=0;e2<3;e2++){
      var a4=faces[fi+e2],b4=faces[fi+(e2+1)%3];
      var k=a4<b4?a4*1000003+b4:b4*1000003+a4;
      if(!edgeSet.has(k)){edgeSet.add(k);edges.push(a4,b4);}
    }
  }
  var deg=new Float64Array(V);
  for(var ei=0;ei<edges.length;ei+=2){deg[edges[ei]]++;deg[edges[ei+1]]++;}
  function step(lambda){
    var sum=new Float64Array(V*3);
    for(var i=0;i<edges.length;i+=2){
      var a=edges[i],b=edges[i+1];
      sum[a*3]+=verts[b][0];sum[a*3+1]+=verts[b][1];sum[a*3+2]+=verts[b][2];
      sum[b*3]+=verts[a][0];sum[b*3+1]+=verts[a][1];sum[b*3+2]+=verts[a][2];
    }
    for(var j=0;j<V;j++){
      var p=verts[j];
      if(!deg[j])continue;
      p[0]+=lambda*(sum[j*3]/deg[j]-p[0]);
      p[1]+=lambda*(sum[j*3+1]/deg[j]-p[1]);
      if(p[2]>0.01)p[2]+=lambda*(sum[j*3+2]/deg[j]-p[2]);
      if(p[2]<0)p[2]=0;
    }
  }
  for(var it=0;it<10;it++){step(0.5);step(-0.53);}
  // dopasowanie gabarytów do wymiarów modelu (powierzchnia cofa się
  // o ok. pół komórki; skala z suwmiarki/monety ma się zgadzać)
  var mn=[1e9,1e9,1e9],mx=[-1e9,-1e9,-1e9];
  verts.forEach(function(p){for(var a=0;a<3;a++){
    if(p[a]<mn[a])mn[a]=p[a];if(p[a]>mx[a])mx[a]=p[a];}});
  var target=[m.W,m.D,m.H];
  verts.forEach(function(p){for(var a=0;a<3;a++){
    var span=mx[a]-mn[a];
    if(span>target[a]*0.6&&span>0)p[a]=(p[a]-mn[a])*target[a]/span;
    else p[a]-=mn[a];
  }});
  var tris=[];
  for(var t2=0;t2<faces.length;t2+=3)
    tris.push([verts[faces[t2]],verts[faces[t2+1]],verts[faces[t2+2]]]);
  return tris;
}
function meshFromVoxels(m){return surfaceNetsTris(m);}


function reprojection(model,views,azimuths,elevation){
  var W=model.W,D=model.D,H=model.H,S=64,ious=[];
  var elev=elevation||0,ce=Math.cos(elev),se=Math.sin(elev);
  var filled=[];
  for(var z=0;z<model.nz;z++)for(var y=0;y<model.ny;y++)
  for(var x=0;x<model.nx;x++)
    if(model.vox[(z*model.ny+y)*model.nx+x])filled.push(x,y,z);
  views.forEach(function(view,f){
    var a=azimuths[f],ca=Math.cos(a),sa=Math.sin(a);
    var silW=Math.abs(W*ca)+Math.abs(D*sa);
    var silH=H*ce+(Math.abs(W*sa)+Math.abs(D*ca))*se;
    var proj=new Uint8Array(S*S);
    for(var i=0;i<filled.length;i+=3){
      var xm=(filled[i]+0.5)/model.nx*W-W/2;
      var ym=(filled[i+1]+0.5)/model.ny*D-D/2;
      var zc=(filled[i+2]+0.5)/model.nz*H-H/2;
      var depth=-xm*sa+ym*ca;
      var u=(xm*ca+ym*sa)/silW+0.5;
      var v=0.5+(zc*ce+depth*se)/silH;
      var px=Math.floor(u*S),py=Math.floor((1-v)*S);
      var wy=Math.max(1,Math.ceil(S/model.nz));
      for(var dy=0;dy<wy;dy++){
        var yy2=py-dy;
        if(px>=0&&px<S&&yy2>=0&&yy2<S)proj[yy2*S+px]=1;
      }
    }
    var m=view.mask,b=m.bbox,inter=0,uni=0;
    for(var yy=0;yy<S;yy++)for(var xx=0;xx<S;xx++){
      var mx=Math.round(b[0]+(xx+0.5)/S*(b[2]-b[0])),
          my=Math.round(b[1]+(yy+0.5)/S*(b[3]-b[1]));
      var mv=m.data[my*m.w+mx]?1:0,pv=proj[yy*S+xx];
      if(mv&&pv)inter++;if(mv||pv)uni++;
    }
    ious.push(uni?inter/uni:0);
  });
  var mean=ious.reduce(function(a,b){return a+b;},0)/Math.max(1,ious.length);
  var sorted=ious.map(function(v,i){return[v,i];})
    .sort(function(a,b){return a[0]-b[0];});
  return{meanIoU:mean,minIoU:Math.min.apply(null,ious),frames:ious.length,
    perFrame:ious,
    worstIndex:sorted.length?sorted[0][1]:0,
    overlayIndex:sorted.length?sorted[Math.floor(sorted.length/2)][1]:0};
}

/* --- v7.1: rzut z góry dla płaskich przedmiotów obracanych na stole ---
   Pilot LG był obracany na obrusie przy telefonie z góry: sylwetki są
   rzutem footprintu obróconym w płaszczyźnie kadru, a azymuty z cech
   wychodzą pomieszane. Ten kandydat wyrównuje maski osią główną (PCA),
   głosuje footprint 2D i wytłacza grubość. Oceniany zgodnością
   sylwetek jak pozostali kandydaci — wygrywa tylko, gdy naprawdę
   lepiej wyjaśnia zdjęcia. */
function maskPCA(m){
  var n=0,sx=0,sy=0;
  for(var y=0;y<m.h;y++)for(var x=0;x<m.w;x++)
    if(m.data[y*m.w+x]){n++;sx+=x;sy+=y;}
  if(n<30)return null;
  var cx=sx/n,cy=sy/n,sxx=0,syy=0,sxy=0;
  for(var y2=0;y2<m.h;y2++)for(var x2=0;x2<m.w;x2++)
    if(m.data[y2*m.w+x2]){
      var dx=x2-cx,dy=y2-cy;sxx+=dx*dx;syy+=dy*dy;sxy+=dx*dy;}
  var ang=0.5*Math.atan2(2*sxy,sxx-syy);
  var tr=sxx+syy,disc=Math.sqrt(Math.max(0,(sxx-syy)*(sxx-syy)+4*sxy*sxy));
  var l1=(tr+disc)/2,l2=Math.max(1,(tr-disc)/2);
  // skośność wzdłuż osi głównej: orientacja głowy/ogona
  var ca=Math.cos(ang),sa=Math.sin(ang),skew=0;
  for(var y3=0;y3<m.h;y3++)for(var x3=0;x3<m.w;x3++)
    if(m.data[y3*m.w+x3]){
      var t=(x3-cx)*ca+(y3-cy)*sa;skew+=t*t*t;}
  return{cx:cx,cy:cy,angle:ang,elong:Math.sqrt(l1/l2),
    len:4*Math.sqrt(l1/n),wid:4*Math.sqrt(l2/n),skew:skew};
}
function footprintModel(views,knownDims,refInfo){
  var pcas=views.map(function(v){return maskPCA(v.mask);});
  if(pcas.some(function(p){return !p;}))return null;
  var elongs=pcas.map(function(p){return p.elong;})
    .sort(function(a,b){return a-b;});
  var medElong=elongs[Math.floor(elongs.length/2)];
  if(medElong<2.3)return null; // tylko wyraźnie wydłużone przedmioty
  var lens=pcas.map(function(p){return p.len;}).sort(function(a,b){return a-b;});
  var wids=pcas.map(function(p){return p.wid;}).sort(function(a,b){return a-b;});
  var medLen=lens[Math.floor(lens.length/2)],
      medWid=wids[Math.floor(wids.length/2)];
  var ratio=Math.max(1.2,medLen/Math.max(1,medWid));
  var W,D,H,source,guessed=false;
  if(knownDims[0]>0&&knownDims[1]>0&&knownDims[2]>0){
    W=knownDims[0];D=knownDims[1];H=knownDims[2];
    source="suwmiarka (3 wymiary), rzut z góry";
  }else if(knownDims[0]>0){
    W=knownDims[0];D=W/ratio;H=knownDims[2]>0?knownDims[2]:D*0.6;
    source="suwmiarka: długość, reszta z rzutu z góry";
  }else if(refInfo&&refInfo.diameterPx>4){
    W=medLen/refInfo.diameterPx*refInfo.mm;D=W/ratio;H=D*0.6;
    source="przedmiot odniesienia "+refInfo.mm+" mm, rzut z góry";
  }else{
    W=60;D=W/ratio;H=D*0.6;guessed=true;
    source="ZGADYWANA skala — proporcje z rzutu z góry, ale rozmiar "+
      "przyjęty (długość 60 mm). Wpisz długość suwmiarką albo połóż "+
      "monetę i zbuduj ponownie";
  }
  if(knownDims[1]>0)D=knownDims[1];
  if(knownDims[2]>0)H=knownDims[2];
  // rozrzut kątów osi głównej: przedmiot obracany na stole ma kąty
  // we wszystkich kierunkach (resultant exp(2i*ang) bliski 0), a długi
  // przedmiot fotografowany z boku (orbita) ma kąty skupione (~1)
  var rsx=0,rsy=0;
  pcas.forEach(function(p){
    rsx+=Math.cos(2*p.angle);rsy+=Math.sin(2*p.angle);});
  var angleSpread=Math.hypot(rsx,rsy)/pcas.length;
  // jedna skala px/mm dla wszystkich kadrów (mediana długości PCA):
  // ocena zgodności i nakładka używają TEJ SAMEJ skali, nie długości
  // każdego kadru z osobna (to zawyżało zgodność i rozciągało nakładkę)
  var scalePxPerMm=medLen/W;
  // siatka footprintu: głosowanie masek wyrównanych osią główną
  var grid=96,cell=Math.max(W,D,H)/grid;
  var nx=Math.max(4,Math.round(W/cell)),ny=Math.max(4,Math.round(D/cell)),
      nz=Math.max(3,Math.round(H/cell));
  var votes=new Uint16Array(nx*ny);
  // znak skośności odniesienia: większość kadrów
  var skewSign=pcas.reduce(function(s,p){return s+(p.skew>=0?1:-1);},0)>=0?1:-1;
  views.forEach(function(view,f){
    var p=pcas[f],m=view.mask;
    var flip=(p.skew>=0?1:-1)!==skewSign?-1:1;
    var ca=Math.cos(p.angle),sa=Math.sin(p.angle);
    for(var gy=0;gy<ny;gy++)for(var gx=0;gx<nx;gx++){
      var u=(gx+0.5)/nx-0.5,v=(gy+0.5)/ny-0.5;
      var ix=p.cx+flip*u*p.len*ca-v*p.wid*sa;
      var iy=p.cy+flip*u*p.len*sa+v*p.wid*ca;
      var px=Math.round(ix),py=Math.round(iy);
      if(px>=0&&py>=0&&px<m.w&&py<m.h&&m.data[py*m.w+px])
        votes[gy*nx+gx]++;
    }
  });
  // próg 45%: przy jitterze wyrównania końce pilota głosują słabiej
  // i próg 55% ucinał je, skracając model
  var need=Math.max(2,Math.ceil(views.length*0.45));
  var vox=new Uint8Array(nx*ny*nz),count=0;
  for(var z=0;z<nz;z++){
    // lekkie zwężenie ku górze (zaokrąglony wierzch pilota)
    var taper=1-0.12*Math.pow(z/Math.max(1,nz-1),2);
    for(var gy2=0;gy2<ny;gy2++)for(var gx2=0;gx2<nx;gx2++){
      var cx2=Math.round(nx/2+(gx2-nx/2)/taper);
      var cy2=Math.round(ny/2+(gy2-ny/2)/taper);
      if(cx2<0||cy2<0||cx2>=nx||cy2>=ny)continue;
      if(votes[cy2*nx+cx2]>=need){vox[(z*ny+gy2)*nx+gx2]=1;count++;}
    }
  }
  if(count<30)return null;
  var model={vox:vox,nx:nx,ny:ny,nz:nz,W:W,D:D,H:H,count:count};
  // zgodność: rzut footprintu obrócony osią kadru vs maska
  var ious=views.map(function(view,f){
    var p=pcas[f],m=view.mask;
    var flip=(p.skew>=0?1:-1)!==skewSign?-1:1;
    var ca=Math.cos(p.angle),sa=Math.sin(p.angle);
    var S=96,proj=new Uint8Array(S*S),ref=new Uint8Array(S*S);
    var b=m.bbox;
    for(var yy=0;yy<S;yy++)for(var xx=0;xx<S;xx++){
      var mx=Math.round(b[0]+(xx+0.5)/S*(b[2]-b[0]));
      var my=Math.round(b[1]+(yy+0.5)/S*(b[3]-b[1]));
      ref[yy*S+xx]=m.data[my*m.w+mx]?1:0;
      // punkt kadru -> footprint, JEDNA skala px/mm dla wszystkich
      // kadrów (ta sama projekcja co nakładka w UI)
      var dx=mx-p.cx,dy=my-p.cy;
      var u=(dx*ca+dy*sa)*flip/(W*scalePxPerMm)+0.5;
      var v=(-dx*sa+dy*ca)/(D*scalePxPerMm)+0.5;
      var gx3=Math.floor(u*nx),gy3=Math.floor(v*ny);
      if(gx3>=0&&gx3<nx&&gy3>=0&&gy3<ny&&votes[gy3*nx+gx3]>=need)
        proj[yy*S+xx]=1;
    }
    var inter=0,uni=0;
    for(var k=0;k<S*S;k++){
      if(proj[k]&&ref[k])inter++;
      if(proj[k]||ref[k])uni++;
    }
    return uni?inter/uni:0;
  });
  var mean=ious.reduce(function(a,b){return a+b;},0)/ious.length;
  var sorted=ious.map(function(v,i){return[v,i];})
    .sort(function(a,b){return a[0]-b[0];});
  return{model:model,dims:[W,D,H],dimSource:source,guessed:guessed,
    score:mean,angleSpread:angleSpread,scalePxPerMm:scalePxPerMm,
    thicknessGuessed:!(knownDims[2]>0),
    fidelity:{meanIoU:mean,minIoU:Math.min.apply(null,ious),
      frames:ious.length,perFrame:ious,
      worstIndex:sorted[0][1],
      overlayIndex:sorted[Math.floor(sorted.length/2)][1]},
    azimuths:pcas.map(function(p){return -p.angle;}),
    elevation:1.15,ratios:{wOverH:W/H,dOverH:D/H},
    frameAlign:pcas.map(function(p){
      return{cx:p.cx,cy:p.cy,angle:p.angle,len:p.len,wid:p.wid,
        W:W,D:D,scale:scalePxPerMm,
        flip:(p.skew>=0?1:-1)!==skewSign?-1:1};})};
}

/* --- v7.3: bryła obrotowa (butelka, walec, słoik) ---
   Test Łukasza: górna część butelki 1,5 l (65x65x160, 12 kadrów)
   wyszła z przecięcia sylwetek jako kwadratowy romb z góry, bo
   azymuty dla przedmiotu obrotowo symetrycznego są zgadywane,
   a przecięcie pasków sylwetek daje wielokąt, nie koło.
   Tu: profil szerokości sylwetki względem wysokości (mediana
   z kadrów bocznych) + siatka obrotowa (lathe) o okrągłym /
   eliptycznym przekroju, płaski dół i góra, wyraźna szyjka. */
function maskProfile(m,bins){
  var b=m.bbox,bw=Math.max(1,b[2]-b[0]+1),bh=Math.max(1,b[3]-b[1]+1);
  var prof=new Float32Array(bins),offs=new Float32Array(bins);
  for(var i=0;i<bins;i++){
    // v=0 dół, v=1 góra; 3 wiersze na przedział, mediana szerokości
    var widths=[],centers=[];
    for(var s=0;s<3;s++){
      var v=(i+(s+0.5)/3)/bins;
      var y=Math.round(b[3]-v*(bh-1));
      var minx=-1,maxx=-1;
      for(var x=b[0];x<=b[2];x++)if(m.data[y*m.w+x]){
        if(minx<0)minx=x;maxx=x;}
      if(maxx>=0){widths.push((maxx-minx+1)/bw);
        centers.push(((minx+maxx)/2-(b[0]+b[2])/2)/bw);}
    }
    widths.sort(function(a,c){return a-c;});
    centers.sort(function(a,c){return a-c;});
    prof[i]=widths.length?widths[Math.floor(widths.length/2)]:0;
    offs[i]=centers.length?centers[Math.floor(centers.length/2)]:0;
  }
  return{prof:prof,offs:offs,aspect:bh/bw,bboxW:bw,bboxH:bh};
}
function smoothProfile(prof){
  var n=prof.length,out=Float32Array.from(prof);
  // mediana 3 (kolce maski), potem wygładzanie z ochroną krawędzi:
  // duży skok (szyjka/korek) nie jest rozmywany przez granicę
  for(var i=0;i<n;i++){
    var a=prof[Math.max(0,i-1)],b=prof[i],c=prof[Math.min(n-1,i+1)];
    out[i]=[a,b,c].sort(function(x,y){return x-y;})[1];
  }
  for(var pass=0;pass<3;pass++){
    var src=Float32Array.from(out);
    for(var j=0;j<n;j++){
      var l=src[Math.max(0,j-1)],cc=src[j],r=src[Math.min(n-1,j+1)];
      var wl=Math.abs(cc-l)>0.16?0:1,wr=Math.abs(cc-r)>0.16?0:1;
      out[j]=(wl*l+2*cc+wr*r)/(2+wl+wr);
    }
  }
  return out;
}
function revolutionModel(views,knownDims,refInfo){
  knownDims=knownDims||[0,0,0];
  if(!views||views.length<6)return null;
  var bins=96;
  // kadry boczne: aspekt sylwetki bliski H/srednica (krotki walec/galk
  // ma aspekt <1,25 i tez jest bryla obrotowa); bez wymiarow prog 0,62,
  // a kadry z gory odsiewa potem zgodnosc profilu
  var kd=knownDims||[0,0,0];
  var expAspect=(kd[2]>0&&(kd[0]>0||kd[1]>0))?
    kd[2]/Math.max(kd[0],kd[1]):0;
  var rawInfos=views.map(function(v,i){
    var p=maskProfile(v.mask,bins);
    return{index:i,prof:p.prof,offs:p.offs,aspect:p.aspect,
      bboxW:p.bboxW};
  });
  var aspMedAll=rawInfos.map(function(x){return x.aspect;})
    .sort(function(a,b){return a-b;})[Math.floor(rawInfos.length/2)];
  var sideMin=expAspect?Math.min(1.25,Math.max(0.5,expAspect*0.62)):
    Math.max(0.62,aspMedAll*0.55);
  var infos=rawInfos.map(function(x){
    x.side=x.aspect>=sideMin;return x;});
  var side=infos.filter(function(x){return x.side;});
  if(side.length<6||side.length<views.length*0.55)return null;
  var aspects=side.map(function(x){return x.aspect;})
    .sort(function(a,b){return a-b;});
  var medAspect=aspects[Math.floor(aspects.length/2)];
  // wymiary: szerokość i głębokość zbliżone (przekrój okrągły)
  var W=knownDims[0]>0?knownDims[0]:0,
      D=knownDims[1]>0?knownDims[1]:0,
      H=knownDims[2]>0?knownDims[2]:0;
  if(W>0&&D>0&&(W/D<0.72||W/D>1.38))return null;
  var source,guessed=false;
  if(W>0||D>0){
    if(!W)W=D;if(!D)D=W;
    source=H>0?"suwmiarka (3 wymiary), bryła obrotowa":
      "suwmiarka: średnica, wysokość z proporcji zdjęć, bryła obrotowa";
    if(!H)H=W*medAspect;
  }else if(H>0){
    W=D=H/medAspect;
    source="suwmiarka: wysokość, średnica z proporcji zdjęć, bryła obrotowa";
  }else if(refInfo&&refInfo.diameterPx>4&&refInfo.bboxWpx>4){
    W=D=refInfo.bboxWpx/refInfo.diameterPx*refInfo.mm;
    H=W*medAspect;
    source="przedmiot odniesienia "+refInfo.mm+" mm, bryła obrotowa";
  }else{
    W=D=60;H=W*medAspect;guessed=true;
    source="ZGADYWANA skala — proporcje ze zdjęć, ale rozmiar "+
      "przyjęty (średnica 60 mm). Wpisz wymiary suwmiarką albo "+
      "połóż monetę i zbuduj ponownie";
  }
  if(H<Math.max(W,D)*0.7)return null; // za plaska na bryle obrotowa
  // profil medianowy z kadrów bocznych
  var prof=new Float32Array(bins);
  for(var i=0;i<bins;i++){
    var vals=side.map(function(x){return x.prof[i];})
      .sort(function(a,b){return a-b;});
    prof[i]=vals[Math.floor(vals.length/2)];
  }
  // zgodność profili między kadrami: bryła obrotowa ma ten sam
  // profil z każdej strony; pudełko/nieregularny kształt — nie
  var devs=side.map(function(x){
    var sum=0,cnt=0;
    for(var j=0;j<bins;j++)if(prof[j]>0.05){
      sum+=Math.abs(x.prof[j]-prof[j]);cnt++;}
    return cnt?sum/cnt:1;
  }).sort(function(a,b){return a-b;});
  var medDev=devs[Math.floor(devs.length/2)];
  var p75Dev=devs[Math.min(devs.length-1,Math.floor(devs.length*0.75))];
  if(medDev>0.10||p75Dev>0.15)return null;
  // aspekt sylwetki bryly obrotowej jest staly z kazdej strony;
  // duza zmiennosc = przedmiot nieobrotowy (figurka, kostka).
  // Liczymy PRZED odsiewaniem kadrów odstajacych, inaczej kostka
  // po odrzuceniu kadrów diagonalnych wyglada jak walec.
  var aspAll=side.map(function(x){return x.aspect;})
    .sort(function(a,b){return a-b;});
  var aspP25a=aspAll[Math.floor(aspAll.length*0.25)];
  var aspP75a=aspAll[Math.min(aspAll.length-1,
    Math.floor(aspAll.length*0.75))];
  var aspectSpread=aspP25a>0?aspP75a/aspP25a:9;
  if(aspectSpread>1.12)return null;
  // kadry odstajace (np. z gory przy butelce) odsiewamy i liczymy
  // profil jeszcze raz, jesli zostaje min. 6 kadrów bocznych
  var devByIndex={};
  side.forEach(function(x,xi){
    var sum=0,cnt=0;
    for(var j=0;j<bins;j++)if(prof[j]>0.05){
      sum+=Math.abs(x.prof[j]-prof[j]);cnt++;}
    devByIndex[x.index]=cnt?sum/cnt:1;
  });
  var devLimit=Math.max(0.085,medDev*2.6);
  var sideKept=side.filter(function(x){
    return devByIndex[x.index]<=devLimit;});
  if(sideKept.length>=6&&sideKept.length<side.length){
    side=sideKept;
    for(var i2=0;i2<bins;i2++){
      var vals2=side.map(function(x){return x.prof[i2];})
        .sort(function(a,b){return a-b;});
      prof[i2]=vals2[Math.floor(vals2.length/2)];
    }
  }
  // oś prosta: środek sylwetki nie wędruje
  var offDev=[];
  side.forEach(function(x){
    for(var j=0;j<bins;j++)if(prof[j]>0.2)offDev.push(Math.abs(x.offs[j]));
  });
  offDev.sort(function(a,b){return a-b;});
  var offMed=offDev.length?offDev[Math.floor(offDev.length/2)]:0;
  var offP90=offDev.length?
    offDev[Math.min(offDev.length-1,Math.floor(offDev.length*0.9))]:0;
  // figurka z dziobem/uchwytem: srodek sylwetki wedruje z boku
  if(offMed>0.05||offP90>0.075)return null;
  prof=smoothProfile(prof);
  var maxP=0;
  for(var k=0;k<bins;k++)if(prof[k]>maxP)maxP=prof[k];
  if(maxP<0.5)return null;
  for(var k2=0;k2<bins;k2++)prof[k2]=Math.min(1.02,prof[k2]/maxP);
  // płaski dół na wysokości skanu: promień dołu z dolnych przedziałów
  var bottomVals=[prof[1],prof[2],prof[3],prof[4],prof[5]]
    .sort(function(a,b){return a-b;});
  var bottomP=bottomVals[2];
  prof[0]=bottomP;prof[1]=bottomP;
  // góra: korek ma płaski wierzch — ostatnie przedziały bez zapadania
  var topVals=[prof[bins-6],prof[bins-5],prof[bins-4],prof[bins-3]]
    .sort(function(a,b){return a-b;});
  var topP=Math.max(prof[bins-1],topVals[1]*0.92);
  prof[bins-1]=topP;
  function radiusAt(v){ // v 0..1 -> promień jako ułamek połowy średnicy
    var x=Math.max(0,Math.min(1,v))*(bins-1);
    var i0=Math.floor(x),i1=Math.min(bins-1,i0+1),t=x-i0;
    // interpolacja gładka (smoothstep) między przedziałami profilu
    t=t*t*(3-2*t);
    return Math.max(0.015,prof[i0]*(1-t)+prof[i1]*t);
  }
  // siatka obrotowa: pierścienie x segmenty, wspólne wierzchołki
  var rings=128,segs=128,verts=[],faces=[];
  for(var r=0;r<=rings;r++){
    var v=r/rings,z=v*H,rad=radiusAt(v);
    for(var sgm=0;sgm<segs;sgm++){
      var a=sgm/segs*Math.PI*2;
      verts.push([W/2+Math.cos(a)*rad*W/2,
                  D/2+Math.sin(a)*rad*D/2,z]);
    }
  }
  for(var r2=0;r2<rings;r2++)for(var s2=0;s2<segs;s2++){
    var a0=r2*segs+s2,b0=r2*segs+(s2+1)%segs,
        c0=(r2+1)*segs+(s2+1)%segs,d0=(r2+1)*segs+s2;
    faces.push([a0,b0,c0],[a0,c0,d0]);
  }
  var botC=verts.length;verts.push([W/2,D/2,0]);
  var topC=verts.length;verts.push([W/2,D/2,H]);
  for(var s3=0;s3<segs;s3++){
    faces.push([botC,(s3+1)%segs,s3]);
    faces.push([topC,rings*segs+s3,rings*segs+(s3+1)%segs]);
  }
  var tris=faces.map(function(f){
    return[verts[f[0]],verts[f[1]],verts[f[2]]];});
  // bryła wokselowa do nakładki/pomiaru zgodności (okrągły przekrój)
  var nx=64,ny=64;
  var nz=Math.max(32,Math.min(144,Math.round(64*H/Math.max(W,D))));
  var vox=new Uint8Array(nx*ny*nz),count=0;
  for(var zz=0;zz<nz;zz++){
    var rad2=radiusAt((zz+0.5)/nz);
    for(var yy=0;yy<ny;yy++)for(var xx=0;xx<nx;xx++){
      var ex=(xx+0.5)/nx*2-1,ey=(yy+0.5)/ny*2-1;
      if(ex*ex+ey*ey<=rad2*rad2){
        vox[(zz*ny+yy)*nx+xx]=1;count++;}
    }
  }
  var model={vox:vox,nx:nx,ny:ny,nz:nz,W:W,D:D,H:H,count:count};
  // zgodność sylwetek wprost z profilu: rzut wokselowy normalizuje
  // szerokość sylwetki jak dla pudełka (|W cos|+|D sin|), więc dla
  // walca przy azymucie 45° dawał fałszywe ~72% przy dobrym modelu.
  // Azymut bryły obrotowej jest obojętny dla kształtu: 0 dla nakładki
  // i próbkowania koloru (każdy kadr pokazuje swoją stronę z przodu).
  var azimuths=side.map(function(){return 0;});
  var ious=side.map(function(x){
    var inter=0,uni=0;
    for(var j=0;j<bins;j++){
      var mw=prof[j],fw=x.prof[j];
      inter+=Math.min(mw,fw);uni+=Math.max(mw,fw);
    }
    return uni?inter/uni:0;
  });
  var sortedIou=ious.map(function(v,i){return[v,i];})
    .sort(function(a,b){return a[0]-b[0];});
  var fid={meanIoU:ious.reduce(function(a,b){return a+b;},0)/ious.length,
    minIoU:Math.min.apply(null,ious),frames:ious.length,perFrame:ious,
    worstIndex:sortedIou[0][1],
    overlayIndex:sortedIou[Math.floor(sortedIou.length/2)][1]};
  return{tris:tris,model:model,dims:[W,D,H],dimSource:source,
    guessed:guessed,profile:prof,profileDev:medDev,
    sideIndices:side.map(function(x){return x.index;}),
    aspectSpread:aspectSpread,offMed:offMed,offP90:offP90,
    azimuths:azimuths,fidelity:fid,score:fid.meanIoU,
    elevation:0,ratios:{wOverH:W/H,dOverH:D/H}};
}
function tryRevolution(views,opts){
  opts=opts||{};
  if(!views||views.length<6||opts.mode==="wall")return null;
  var scaled=views.map(function(v){return downscaleView(v,480);});
  var scales=scaled.map(function(x){return x.scale;});
  var small=scaled.map(function(x){return x.view;});
  var refInfo=null,refBase=opts.reference||null;
  if(refBase&&refBase.viewIndex!==undefined&&small[refBase.viewIndex]){
    var rb=small[refBase.viewIndex].mask.bbox;
    refInfo={mm:refBase.mm,
      diameterPx:refBase.diameterPx*scales[refBase.viewIndex],
      bboxWpx:rb[2]-rb[0]+1};
  }
  var rev=revolutionModel(small,opts.knownDims||[0,0,0],refInfo);
  if(!rev)return null;
  var keptSet={};
  rev.sideIndices.forEach(function(i){keptSet[i]=1;});
  var rejected=[];
  views.forEach(function(v,i){
    if(!keptSet[i])rejected.push({index:i,score:0.3,
      reasons:["ujęcie nieboczne (np. z góry) — profil bryły "+
        "obrotowej liczony z kadrów bocznych"]});
  });
  var tips=[];
  if(rejected.length)tips.push("odrzucono "+rejected.length+
    " kadrów niebocznych ("+rejected.map(function(r){
      return "kadr "+(r.index+1);}).join(", ")+
    ") — profil liczony z "+rev.sideIndices.length+" kadrów bocznych");
  if(rev.guessed)tips.push("skala ZGADYWANA: proporcje ze zdjęć, rozmiar "+
    "przyjęty — wpisz wymiary suwmiarką w punkcie 3 albo połóż "+
    "monetę przy obiekcie i zbuduj ponownie");
  tips.push("bryła obrotowa (butelka/walec): okrągły przekrój i profil "+
    "z sylwetek, płaski dół na wysokości skanu; gwint/klipsy uproszczone");
  return{tris:rev.tris,model:rev.model,dims:rev.dims,
    dimSource:rev.dimSource,scaleGuessed:!!rev.guessed,
    elevation:0,ratios:rev.ratios,keptIndices:rev.sideIndices.slice(),
    azimuthMethod:"bryła obrotowa (profil sylwetek)",
    footprintAlign:null,azimuthScore:rev.score,
    azimuths:rev.azimuths,orbit:true,spanDeg:360,
    order:rev.sideIndices.slice(),poseEdges:0,totalMatches:0,
    points:0,pairsUsed:0,rejectedFrames:rejected,coverageGaps:[],
    stageMs:{},totalMs:0,featureMethod:"bryła obrotowa (bez ORB)",
    featureMethods:[],featuresPerView:[],fidelity:rev.fidelity,
    profileDev:rev.profileDev,aspectSpread:rev.aspectSpread,
    offMed:rev.offMed,offP90:rev.offP90,tips:tips};
}

/* --- v7.2: szybka ścieżka rzutu z góry ---
   Płaski wydłużony przedmiot obracany na stole (pilot) nie potrzebuje
   ORB ani OpenCV: footprint z masek buduje się w ułamku sekundy.
   Na telefonie pełna fotogrametria potrafiła przekroczyć watchdog
   110 s i wpadała w fallback sylwetkowy, który dla pilota dawał
   płaski „spodek”. Warunki: wydłużenie, kąty osi we wszystkich
   kierunkach (obracanie na stole, nie orbita z boku) i zgodność
   sylwetek liczona jedną skalą. Zwraca null, gdy się nie nadaje. */
function tryFootprint(views,opts){
  opts=opts||{};
  if(!views||views.length<6||opts.mode==="wall")return null;
  var sel=selectGoodViews(views,4);
  var keptIndices=views.map(function(v,i){return i;});
  var rejected=[];
  var work=views,refBase=opts.reference||null;
  if(sel.keep.length<views.length&&sel.keep.length>=6){
    keptIndices=sel.keep.slice();rejected=sel.rejected;
    work=sel.keep.map(function(i){return views[i];});
    if(refBase){
      var ni=sel.keep.indexOf(refBase.viewIndex);
      refBase=ni>=0?Object.assign({},refBase,{viewIndex:ni}):null;
    }
  }
  var scaled=work.map(function(v){return downscaleView(v,384);});
  var scales=scaled.map(function(x){return x.scale;});
  var small=scaled.map(function(x){return x.view;});
  var refInfo=null;
  if(refBase&&refBase.viewIndex!==undefined)
    refInfo={mm:refBase.mm,
      diameterPx:refBase.diameterPx*scales[refBase.viewIndex]};
  var fp=footprintModel(small,opts.knownDims||[0,0,0],refInfo);
  if(!fp)return null;
  if(fp.angleSpread>0.55)return null; // kąty skupione = nie stół
  if(fp.score<0.72)return null;       // za słaba zgodność sylwetek
  var tris=meshFromVoxels(fp.model);
  var tips=[];
  if(rejected.length)tips.push("odrzucono "+rejected.length+
    " słabych kadrów ("+rejected.map(function(r){
      return "kadr "+(r.index+1)+": "+r.reasons.join(", ");}).join("; ")+")");
  if(fp.guessed)tips.push("skala ZGADYWANA: proporcje ze zdjęć, rozmiar "+
    "przyjęty — wpisz długość przedmiotu suwmiarką w punkcie 3 albo "+
    "połóż monetę przy obiekcie i zbuduj ponownie");
  if(fp.thicknessGuessed)tips.push("grubość modelu szacowana z proporcji "+
    "— zmierz suwmiarką i wpisz wysokość w punkcie 3, jeśli część ma pasować");
  tips.push("model z rzutu z góry (przedmiot płaski obracany na stole): "+
    "spód jest płaski, wklęsłości i klipsy uproszczone");
  return{tris:tris,model:fp.model,dims:fp.dims,dimSource:fp.dimSource,
    scaleGuessed:!!fp.guessed,elevation:fp.elevation,
    ratios:fp.ratios,keptIndices:keptIndices,
    azimuthMethod:"rzut z góry (przedmiot płaski)",
    footprintAlign:fp.frameAlign.map(function(a,i){
      var k=1/(scales[i]||1);
      return{cx:a.cx*k,cy:a.cy*k,angle:a.angle,len:a.len*k,wid:a.wid*k,
        W:a.W,D:a.D,scale:a.scale*k,flip:a.flip};}),
    azimuthScore:fp.score,azimuths:fp.azimuths,orbit:true,spanDeg:360,
    order:small.map(function(v,i){return i;}),poseEdges:0,
    totalMatches:0,points:0,pairsUsed:0,rejectedFrames:rejected,
    coverageGaps:[],stageMs:{},totalMs:0,
    featureMethod:"rzut z góry (bez ORB)",
    featureMethods:[],featuresPerView:[],
    fidelity:fp.fidelity,tips:tips};
}

/* --- glowna rekonstrukcja --- */

async function reconstruct(views,opts){
  opts=opts||{};
  if(!views||views.length<4)
    throw new Error("Fotogrametria potrzebuje min. 4 zdjęć (zalecane 12–36).");
  var cv=opts.cv||null;
  var progress=opts.onProgress||function(){};
  var yieldFn=opts.yieldFn||function(){return Promise.resolve();};
  function checkCancel(){
    if(opts.isCancelled&&opts.isCancelled())
      throw new Error("Anulowano budowanie.");
  }
  var t0=Date.now(),stageMs={};
  function mark(name,from){stageMs[name]=Date.now()-from;return Date.now();}
  // v7.2: płaski wydłużony przedmiot obracany na stole budujemy od razu
  // z rzutu z góry — bez ORB/OpenCV, w ułamku sekundy także na telefonie
  if(!opts.noRevolutionFirst){
    progress("rzut",0.04,"Sprawdzam, czy przedmiot jest bryłą obrotową (butelka/walec)…");
    var revFirst=null;
    try{revFirst=tryRevolution(views,opts);}catch(e){revFirst=null;}
    if(revFirst){
      checkCancel();
      revFirst.totalMs=Date.now()-t0;
      revFirst.stageMs={brylaObrotowa:revFirst.totalMs};
      progress("gotowe",1,"Model gotowy ✔ (bryła obrotowa)");
      return revFirst;
    }
  }
  if(!opts.noFootprintFirst){
    progress("rzut",0.05,"Sprawdzam, czy przedmiot jest płaski (rzut z góry)…");
    var fpFirst=null;
    try{fpFirst=tryFootprint(views,opts);}catch(e){fpFirst=null;}
    if(fpFirst){
      checkCancel();
      fpFirst.totalMs=Date.now()-t0;
      fpFirst.stageMs={rzut:fpFirst.totalMs};
      progress("gotowe",1,"Model gotowy ✔ (rzut z góry)");
      return fpFirst;
    }
  }
  // 0) odrzuc złe kadry (duplikaty, ucięte, maska na tle)
  progress("jakosc",0.02,"Sprawdzam jakość kadrów…");
  var sel=selectGoodViews(views,4);
  var rejected=sel.rejected;
  var keptIndices=views.map(function(v,i){return i;});
  if(sel.keep.length<views.length&&sel.keep.length>=4){
    keptIndices=sel.keep.slice();
    var refIdx=opts.reference?opts.reference.viewIndex:-1;
    views=sel.keep.map(function(i){return views[i];});
    if(opts.reference){
      var ni=sel.keep.indexOf(refIdx);
      opts=Object.assign({},opts,{reference:ni>=0?
        Object.assign({},opts.reference,{viewIndex:ni}):null});
    }
  }else rejected=[];
  // 1) mniejsze kadry do analizy (koszt cech i dopasowań)
  var hiQ=views.length<=14;
  var scaled=views.map(function(v){
    return downscaleView(v,opts.maxDim||(hiQ?480:320));});
  var scales=scaled.map(function(x){return x.scale;});
  views=scaled.map(function(x){return x.view;});
  var ts=mark("jakosc",t0);
  // 2) cechy
  var feats=[];
  for(var vi=0;vi<views.length;vi++){
    checkCancel();
    feats.push(extractFeatures(views[vi],cv,hiQ?500:240));
    progress("cechy",0.05+0.25*(vi+1)/views.length,
      "Wykrywam cechy zdjęć "+(vi+1)+"/"+views.length+"…");
    await yieldFn();
  }
  ts=mark("cechy",ts);
  // 3) dopasowanie wybranych par (nie wszystkich)
  var pairList=selectPairs(views);
  var pairs={},totalMatches=0;
  for(var pi=0;pi<pairList.length;pi++){
    checkCancel();
    var i=pairList[pi][0],j=pairList[pi][1];
    var ms=matchPair(feats[i],feats[j],cv);
    pairs[i+"_"+j]={i:i,j:j,matches:ms};
    totalMatches+=ms.length;
    if(pi%3===2||pi===pairList.length-1){
      progress("dopasowanie",0.30+0.30*(pi+1)/pairList.length,
        "Dopasowuję zdjęcia "+(pi+1)+"/"+pairList.length+" par…");
      await yieldFn();
    }
  }
  disposeFeatures(feats);
  ts=mark("dopasowanie",ts);
  // 4) pozycje kamer, wymiary, skala
  progress("pozycje",0.62,"Ustalam pozycje kamer i wymiary…");
  await yieldFn();checkCancel();
  var ord=orderViews(views,feats,pairs);
  var azPose=assignAzimuths(views,ord,opts.mode||"auto",pairs);
  /* v7.1: azymuty z grafu cech bywają pomieszane (pilot wyszedł jak
     bochenek przy zgodności 36%). Kandydaci: graf cech, kolejność
     zapisu kadrów co równy kąt (auto-skan/film), łańcuch podobieństwa
     co równy kąt (galeria) — każdy oceniany szybką bryłą i zgodnością
     sylwetek z maskami. Wygrywa ten, który najlepiej wyjaśnia zdjęcia. */
  var nViews=views.length;
  function orbitAz(order,dir){
    var a=new Array(nViews);
    order.forEach(function(viewIdx,k){a[viewIdx]=dir*k/nViews*Math.PI*2;});
    return a;
  }
  function wallAz(order,dir,spanDeg){
    var a=new Array(nViews),span=(spanDeg||140)*Math.PI/180;
    order.forEach(function(viewIdx,k){
      a[viewIdx]=dir*(nViews>1?(k/(nViews-1)-0.5)*span:0);});
    return a;
  }
  var identity=views.map(function(v,i){return i;});
  var candidates=[{name:"graf cech",azimuths:azPose.azimuths,
    orbit:azPose.orbit,spanDeg:azPose.spanDeg,
    poseEdges:azPose.poseEdges}];
  // v7.3: graf poz potrafi scisnac rozpetosc orbity ponizej progu
  // i oglosic sciane przy pelnym obchodzie (pudelko 16 kadrów).
  // W trybie auto oceniamy wiec kandydatow orbity i sciany zawsze;
  // wybiera zgodnosc sylwetek szybkiej bryly, nie sam graf.
  var autoMode=(opts.mode||"auto")==="auto";
  if(azPose.orbit||autoMode){
    candidates.push({name:"kolejność kadrów",azimuths:orbitAz(identity,1),
      orbit:true,spanDeg:360,poseEdges:azPose.poseEdges});
    candidates.push({name:"kolejność kadrów odwrotnie",
      azimuths:orbitAz(identity,-1),orbit:true,spanDeg:360,
      poseEdges:azPose.poseEdges});
    candidates.push({name:"łańcuch podobieństwa",
      azimuths:orbitAz(ord.chain,1),orbit:true,spanDeg:360,
      poseEdges:azPose.poseEdges});
    candidates.push({name:"łańcuch podobieństwa odwrotnie",
      azimuths:orbitAz(ord.chain,-1),orbit:true,spanDeg:360,
      poseEdges:azPose.poseEdges});
  }
  if(!azPose.orbit||autoMode){
    candidates.push({name:"łańcuch podobieństwa (ściana)",
      azimuths:wallAz(ord.chain,1,azPose.spanDeg),orbit:false,
      spanDeg:azPose.spanDeg,poseEdges:azPose.poseEdges});
    candidates.push({name:"łańcuch podobieństwa odwrotnie (ściana)",
      azimuths:wallAz(ord.chain,-1,azPose.spanDeg),orbit:false,
      spanDeg:azPose.spanDeg,poseEdges:azPose.poseEdges});
    candidates.push({name:"kolejność kadrów (ściana)",
      azimuths:wallAz(identity,1,azPose.spanDeg),orbit:false,
      spanDeg:azPose.spanDeg,poseEdges:azPose.poseEdges});
  }
  var refBase=opts.reference||null;
  var bestCand=null;
  for(var ci=0;ci<candidates.length;ci++){
    checkCancel();
    var cand=candidates[ci];
    var candRatios=estimateRatios(views,cand.azimuths,opts.knownDims);
    var candRef=null;
    if(refBase&&refBase.viewIndex!==undefined){
      candRef=Object.assign({},refBase,{
        azimuth:cand.azimuths[refBase.viewIndex],
        diameterPx:refBase.diameterPx*scales[refBase.viewIndex],
        bboxWpx:views[refBase.viewIndex].mask.bbox[2]-
                views[refBase.viewIndex].mask.bbox[0]+1});
    }
    var candDim=dimsFromScale(candRatios,opts.knownDims||[0,0,0],candRef);
    var score=-1;
    try{
      var quick=carveVoxels(views,cand.azimuths,candDim.dims,[],
        cand.orbit,opts.voteFrac,
        {grid:56,noFilter:true,
         elevation:candRatios.elevation||0});
      score=reprojection(quick,views,cand.azimuths,
        candRatios.elevation||0).meanIoU;
    }catch(e){score=-1;}
    cand.score=score;cand.ratios=candRatios;cand.dimInfo=candDim;
    cand.ref=candRef;
    if(!bestCand||score>bestCand.score+0.005||
       (Math.abs(score-bestCand.score)<=0.005&&
        candRatios.fitCost<bestCand.ratios.fitCost))
      bestCand=cand;
    progress("pozycje",0.62+0.04*(ci+1)/candidates.length,
      "Sprawdzam układ zdjęć ("+cand.name+"): zgodność sylwetek "+
      Math.round(Math.max(0,score)*100)+"%…");
    await yieldFn();
  }
  // v7.3: elewacja z dopasowania bboxow bywa zawyzona przy okraglych
  // przedmiotach (wzór prostopadloscianu). Dla 4 najlepszych ukladow
  // probujemy kilka elewacji szybka bryla i zostaje najlepsza.
  // kandydat sciany kompresuje azymuty do polsfery, wiec bryla
  // latwiej "wyjasnia" sylwetki (mniej sprzecznosci) — premia
  // selekcyjna orbity wyrownuje ten bias; przy prawdziwej scianie
  // w trybie auto roznica wynikow jest duzo wieksza niz premia
  function selScore(c){return c.score+(c.orbit?0.05:0);}
  var topCands=candidates.slice().sort(function(a,b){
    return selScore(b)-selScore(a);}).slice(0,4);
  for(var ti=0;ti<topCands.length;ti++){
    checkCancel();
    var tc=topCands[ti];
    var elevs=[0.08,0.2,0.32,0.45,0.6];
    for(var ei=0;ei<elevs.length;ei++){
      if(Math.abs(elevs[ei]-(tc.ratios.elevation||0))<0.05)continue;
      try{
        var q2=carveVoxels(views,tc.azimuths,tc.dimInfo.dims,[],
          tc.orbit,opts.voteFrac,
          {grid:48,noFilter:true,elevation:elevs[ei]});
        var s2=reprojection(q2,views,tc.azimuths,elevs[ei]).meanIoU;
        if(s2>tc.score+0.004){
          tc.score=s2;tc.ratios.elevation=elevs[ei];}
      }catch(e){}
    }
    await yieldFn();
  }
  bestCand=topCands.slice().sort(function(a,b){
    return selScore(b)-selScore(a);})[0]||bestCand;
  if(opts.forceCandidate){
    var forced=candidates.filter(function(c){
      return c.name===opts.forceCandidate;})[0];
    if(forced)bestCand=forced;
  }
  var az=bestCand,ratios=bestCand.ratios,dimInfo=bestCand.dimInfo;
  var dims=dimInfo.dims;
  // kandydat rzutu z góry (płaski przedmiot obracany na stole)
  var footprint=null;
  if(bestCand.orbit){
    checkCancel();
    var refInfo=null;
    if(refBase&&refBase.viewIndex!==undefined)
      refInfo={mm:refBase.mm,
        diameterPx:refBase.diameterPx*scales[refBase.viewIndex]};
    footprint=footprintModel(views,opts.knownDims||[0,0,0],refInfo);
    // te same bramki co szybka sciezka: katy osi rozproszone (stol)
    // i sensowna zgodnosc; inaczej klamka z orbity wpada w rzut
    // z gory i wychodzi bochenek
    if(footprint&&(footprint.angleSpread>0.55||
       footprint.score<0.72))footprint=null;
    if(footprint){
      progress("pozycje",0.66,
        "Sprawdzam układ zdjęć (rzut z góry): zgodność sylwetek "+
        Math.round(footprint.score*100)+"%…");
      await yieldFn();
      if(footprint.score>bestCand.score+0.05){
        az={name:"rzut z góry (przedmiot płaski)",
          azimuths:footprint.azimuths,orbit:true,spanDeg:360,
          poseEdges:azPose.poseEdges,score:footprint.score,
          footprintAlign:footprint.frameAlign.map(function(a,i){
            var k=1/(scales[i]||1);
            return{cx:a.cx*k,cy:a.cy*k,angle:a.angle,
              len:a.len*k,wid:a.wid*k,W:a.W,D:a.D,scale:a.scale*k,
              flip:a.flip};})};
        ratios={wOverH:footprint.ratios.wOverH,
          dOverH:footprint.ratios.dOverH,elevation:footprint.elevation};
        dimInfo={dims:footprint.dims,source:footprint.dimSource,
          guessed:footprint.guessed};
        dims=footprint.dims;
      }else footprint=null;
    }
  }
  progress("pozycje",0.66,"Wymiary: "+dims.map(function(v){
    return v.toFixed(1);}).join("×")+" mm — buduję bryłę…",{dims:dims});
  ts=mark("pozycje",ts);
  // 5) triangulacja + bryła wokselowa (krokami, z postępem)
  var points=footprint?[]:triangulate(views,az.azimuths,pairs,dims);
  checkCancel();
  var model=footprint?footprint.model:
    await carveVoxels(views,az.azimuths,dims,points,az.orbit,
    opts.voteFrac,{async:true,yieldFn:yieldFn,
      isCancelled:opts.isCancelled,grid:opts.grid,
      elevation:ratios.elevation||0,
      onSlice:function(done,total){
        progress("bryla",0.66+0.20*done/total,
          "Buduję bryłę 3D… "+Math.round(done/total*100)+"%");}});
  ts=mark("bryla",ts);
  // 6) siatka + pomiar odwzorowania
  progress("siatka",0.88,"Buduję siatkę modelu…");
  await yieldFn();checkCancel();
  var tris=meshFromVoxels(model);
  progress("pomiar",0.94,"Mierzę odwzorowanie sylwetek…");
  await yieldFn();checkCancel();
  var fid=footprint?footprint.fidelity:
    reprojection(model,views,az.azimuths,ratios.elevation||0);
  ts=mark("siatka",ts);
  var gaps=coverageGaps(az.azimuths,az.orbit);
  var tips=[];
  if(rejected.length)tips.push("odrzucono "+rejected.length+
    " słabych kadrów ("+rejected.map(function(r){
      return "kadr "+(r.index+1)+": "+r.reasons.join(", ");}).join("; ")+")");
  gaps.forEach(function(g){
    tips.push("brakuje ujęć: "+g.direction+" (luka ok. "+g.gapDeg+
      "°) — dorób zdjęcia z tej strony");});
  if(views.length<12)tips.push("dodaj więcej zdjęć (12–36), co ok. 10–15°");
  if(totalMatches<views.length*15)
    tips.push("mało dopasowanych cech — przedmiot może być gładki/błyszczący; dodaj światło i zdjęcia z bliższa");
  if(!az.orbit)tips.push("tryb ściany: tył obiektu domknięty automatycznie płaszczyzną — głębokość sprawdź suwmiarką albo monetą z boku");
  if(fid.meanIoU<0.85)tips.push("słabe odwzorowanie sylwetek ("+
    Math.round(fid.meanIoU*100)+"%) — dorób ujęcia z boków, postaw przedmiot na białej kartce, doświetl równo i trzymaj go całego w ramce");
  if(dimInfo.guessed)tips.push("skala ZGADYWANA: proporcje ze zdjęć, rozmiar przyjęty — wpisz długość przedmiotu suwmiarką w punkcie 3 albo połóż monetę przy obiekcie i zbuduj ponownie");
  progress("gotowe",1,"Model gotowy ✔");
  return{tris:tris,model:model,dims:dims,dimSource:dimInfo.source,
    scaleGuessed:!!dimInfo.guessed,elevation:ratios.elevation||0,
    ratios:{wOverH:ratios.wOverH,dOverH:ratios.dOverH},
    keptIndices:keptIndices,azimuthMethod:az.name,
    footprintAlign:az.footprintAlign||null,
    azimuthScore:az.score,
    azimuths:az.azimuths,orbit:az.orbit,spanDeg:az.spanDeg,
    order:ord.chain,poseEdges:az.poseEdges,totalMatches:totalMatches,
    points:points.length,pairsUsed:pairList.length,
    rejectedFrames:rejected,coverageGaps:gaps,stageMs:stageMs,
    totalMs:Date.now()-t0,
    featureMethod:feats[0].method,featureMethods:feats.map(function(f){return f.method;}),
    featuresPerView:feats.map(function(f){return f.pts.length;}),
    fidelity:fid,tips:tips,
    candidateScores:candidates.map(function(c){
      return{name:c.name,orbit:c.orbit,
        score:+(c.score||0).toFixed(3)};})};
}

return{COINS:COINS,REFERENCES:REFERENCES,extractFeatures:extractFeatures,
  matchPair:matchPair,orderViews:orderViews,assignAzimuths:assignAzimuths,
  estimateRatios:estimateRatios,dimsFromScale:dimsFromScale,
  carveVoxels:carveVoxels,reprojection:reprojection,
  detectReference:detectReference,detectCoin:detectCoin,
  triangulate:triangulate,carveVoxels:carveVoxels,
  meshFromVoxels:meshFromVoxels,surfaceNetsTris:surfaceNetsTris,reprojection:reprojection,
  reconstruct:reconstruct,tryFootprint:tryFootprint,footprintModel:footprintModel,tryRevolution:tryRevolution,revolutionModel:revolutionModel,maskProfile:maskProfile,maskPCA:maskPCA,grayOf:grayOf,downscaleView:downscaleView,frameQualityList:frameQualityList,selectGoodViews:selectGoodViews,coverageGaps:coverageGaps,selectPairs:selectPairs,viewHash:viewHash,hashDist:hashDist,disposeFeatures:disposeFeatures};
})();
if(typeof module!=="undefined"&&module.exports)module.exports=PhotoEngine;
