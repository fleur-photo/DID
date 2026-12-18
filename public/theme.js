/*
 このファイルの役割：画面の明るさ（自動 / ライト / ダーク）を切り替える。
 ダークモードの色は、index.html にある CSS の色を読み取り、暗い画面用の色に自動で置き換えて作る。
 そのため CSS を書き足しても、ダークモード用の色を別に書かなくてよい。
 自動変換をしてほしくない style には data-no-dark を付ける（リキッドグラスの style は自分でダーク色を持っている）。
 index.html の </head> の直前（すべての style の後）で読み込む。前に置くと CSS をまだ読めない。
 選んだ明るさは端末ごとに localStorage に置く（「自動」は端末の設定に合わせるため、端末ごとの方が自然）。
*/
(function(){
 'use strict';
 var KEY='memoriaTheme';
 var root=document.documentElement;
 var mq=window.matchMedia?matchMedia('(prefers-color-scheme: dark)'):null;
 var built=false;

 function pref(){
  try{var v=localStorage.getItem(KEY);return v==='light'||v==='dark'?v:'auto'}catch(e){return 'auto'}
 }
 function isDark(p){
  p=p||pref();
  return p==='dark'||(p==='auto'&&!!mq&&mq.matches);
 }

 /* ---- 色の変換 ----
  人の目の明るさに近い OKLab という色の表し方に直してから、明るさだけを入れ替える。
  色み（青っぽさ）は残すので、MEMORIA の青い雰囲気のまま暗くなる。 */
 function toLin(c){c/=255;return c<=.04045?c/12.92:Math.pow((c+.055)/1.055,2.4)}
 function toSrgb(c){c=c<=.0031308?12.92*c:1.055*Math.pow(c,1/2.4)-.055;return Math.round(Math.max(0,Math.min(1,c))*255)}
 function rgbToLab(r,g,b){
  r=toLin(r);g=toLin(g);b=toLin(b);
  var l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  var m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  var s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return [.2104542553*l+.793617785*m-.0040720468*s,1.9779984951*l-2.428592205*m+.4505937099*s,.0259040371*l+.7827717662*m-.808675766*s];
 }
 function labToRgb(L,a,b){
  var l=Math.pow(L+.3963377774*a+.2158037573*b,3);
  var m=Math.pow(L-.1055613458*a-.0638541728*b,3);
  var s=Math.pow(L-.0894841775*a-1.291485548*b,3);
  return [4.0767416621*l-3.3077115913*m+.2309699292*s,-1.2684380046*l+2.6097574011*m-.3413193965*s,-.0041960863*l-.7034186147*m+1.707614701*s];
 }
 function inGamut(v){return v.every(function(x){return x>=-.0005&&x<=1.0005})}
 /* 文字の色：濃い文字は明るく、白い文字（色付きボタンの上の文字）は白いまま */
 function textL(L){return L>=.9?.96:.97-.42*L}
 /* 面の色：白い面はとても暗く、色の付いた面は少し暗く */
 function surfaceL(L){
  if(L>=.9)return .13+(1-L)*1.0;
  if(L>=.6)return .23+(.9-L)/.3*.19;
  return Math.max(.2,.42-(.6-L)*.3);
 }
 /* 線の色：暗い面の上で見えるよう、面より少し明るく */
 function lineL(L){return L>=.85?.27+(1-L)*.6:surfaceL(L)+.06}
 function mapRGB(r,g,b,kind){
  var lab=rgbToLab(r,g,b),L=lab[0],C=Math.hypot(lab[1],lab[2]),h=Math.atan2(lab[2],lab[1]);
  var nL=kind==='text'?textL(L):kind==='line'?lineL(L):surfaceL(L);
  var nC=C*(kind==='text'?.9:.8);
  var out;
  for(var i=0;i<12;i++){
   out=labToRgb(nL,nC*Math.cos(h),nC*Math.sin(h));
   if(inGamut(out))break;
   nC*=.85;
  }
  return out.map(toSrgb);
 }
 var COLOR_RE=/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)|#([0-9a-f]{3,8})\b|\b(white|black)\b/gi;
 function parseAlpha(a){if(a==null||a==='')return 1;return a.slice(-1)==='%'?parseFloat(a)/100:parseFloat(a)}
 function mapValue(value,kind){
  return value.replace(COLOR_RE,function(m,r,g,b,a,hex,name){
   var R,G,B,A=1;
   if(hex){
    var h=hex.toLowerCase();
    if(h.length===3||h.length===4)h=h.split('').map(function(c){return c+c}).join('');
    R=parseInt(h.slice(0,2),16);G=parseInt(h.slice(2,4),16);B=parseInt(h.slice(4,6),16);
    if(h.length===8)A=parseInt(h.slice(6,8),16)/255;
   }else if(name){
    R=G=B=name.toLowerCase()==='white'?255:0;
   }else{R=+r;G=+g;B=+b;A=parseAlpha(a)}
   if(kind==='shadow'){
    /* 影は暗い画面でも暗いまま。少し濃くして奥行きを保つ */
    return 'rgba(0, 0, 0, '+Math.min(.7,A*2.4).toFixed(3)+')';
   }
   var o=mapRGB(R,G,B,kind);
   return A<1?'rgba('+o[0]+', '+o[1]+', '+o[2]+', '+(+A.toFixed(3))+')':'rgb('+o[0]+', '+o[1]+', '+o[2]+')';
  });
 }
 function kindOf(prop,value){
  if(prop==='color'||prop==='fill'||prop==='stroke'||prop==='caret-color'||prop==='-webkit-text-fill-color'||prop==='text-decoration-color'||prop==='accent-color')return 'text';
  if(prop==='box-shadow'||prop==='text-shadow')return 'shadow';
  if(prop.indexOf('border')===0||prop.indexOf('outline')===0||prop==='column-rule-color')return 'line';
  if(prop.indexOf('--')===0){
   /* 変数は名前から使い道を推測する */
   if(/shadow/.test(prop))return 'shadow';
   if(/ink|muted|text|fg|accent-ink|danger/.test(prop))return 'text';
   if(/line|border|edge/.test(prop))return 'line';
   return 'surface';
  }
  return 'surface';
 }
 /* 色を持つ指定だけを対象にする。色の言葉が無い値（none / transparent など）も写す。
    写さないと、明るい画面で後から「none」にした指定より、暗い画面用の色が勝ってしまう */
 var COLOR_PROPS=/^(color|background-color|background-image|border-(top|right|bottom|left|block-start|block-end|inline-start|inline-end)-color|outline-color|box-shadow|text-shadow|fill|stroke|caret-color|text-decoration-color|-webkit-text-fill-color|accent-color|column-rule-color)$|^--/;
 function splitSelectors(sel){
  var out=[],depth=0,cur='';
  for(var i=0;i<sel.length;i++){
   var c=sel[i];
   if(c==='('||c==='[')depth++;
   else if(c===')'||c===']')depth--;
   if(c===','&&depth===0){out.push(cur);cur=''}else cur+=c;
  }
  out.push(cur);
  return out.map(function(s){return s.trim()}).filter(Boolean);
 }
 function scope(sel){
  return splitSelectors(sel).map(function(s){
   if(/^:root\b/.test(s))return 'html.dark'+s.slice(5);
   if(/^html\b/.test(s))return 'html.dark'+s.slice(4);
   return 'html.dark '+s;
  }).join(',');
 }
 function convertRules(rules){
  var css='';
  for(var i=0;i<rules.length;i++){
   var rule=rules[i];
   if(rule.type===1){
    var st=rule.style,decl='';
    for(var j=0;j<st.length;j++){
     var prop=st[j];
     if(!COLOR_PROPS.test(prop))continue;
     var val=st.getPropertyValue(prop);
     if(!val)continue;
     COLOR_RE.lastIndex=0;
     var hasColor=COLOR_RE.test(val);
     COLOR_RE.lastIndex=0;
     if(!hasColor&&prop.indexOf('--')===0)continue;
     var pri=st.getPropertyPriority(prop);
     decl+=prop+':'+(hasColor?mapValue(val,kindOf(prop,val)):val)+(pri?' !important':'')+';';
    }
    if(decl)css+=scope(rule.selectorText)+'{'+decl+'}\n';
   }else if(rule.type===4){
    var inner=convertRules(rule.cssRules);
    if(inner)css+='@media '+rule.media.mediaText+'{'+inner+'}\n';
   }else if(rule.type===12){
    var inner2=convertRules(rule.cssRules);
    if(inner2)css+='@supports '+rule.conditionText+'{'+inner2+'}\n';
   }
  }
  return css;
 }
 function build(){
  if(built)return;
  built=true;
  var css='';
  var sheets=document.styleSheets;
  for(var i=0;i<sheets.length;i++){
   var owner=sheets[i].ownerNode;
   if(owner&&(owner.id==='memoria-dark-auto'||owner.hasAttribute('data-no-dark')))continue;
   var rules;
   try{rules=sheets[i].cssRules}catch(e){continue}
   css+=convertRules(rules);
  }
  var el=document.createElement('style');
  el.id='memoria-dark-auto';
  el.setAttribute('data-no-dark','');
  el.textContent=css;
  /* リキッドグラスなど、自分でダーク色を持つ style より前に置き、そちらが勝つようにする */
  var first=document.querySelector('style[data-no-dark]');
  if(first)first.parentNode.insertBefore(el,first);else document.head.appendChild(el);
 }
 function apply(){
  var dark=isDark();
  if(dark)build();
  root.classList.toggle('dark',dark);
  root.style.colorScheme=dark?'dark':'light';
  var meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute('content',dark?'#0d161d':'#eaf3fa');
  try{window.dispatchEvent(new CustomEvent('memoria-theme',{detail:{pref:pref(),dark:dark}}))}catch(e){}
 }
 window.memoriaTheme={
  get:pref,
  isDark:function(){return isDark()},
  set:function(p){
   try{if(p==='auto')localStorage.removeItem(KEY);else localStorage.setItem(KEY,p)}catch(e){}
   apply();
  }
 };
 if(mq){
  if(mq.addEventListener)mq.addEventListener('change',apply);
  else if(mq.addListener)mq.addListener(apply);
 }
 apply();
})();
