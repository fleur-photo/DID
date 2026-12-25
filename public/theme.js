/*
 このファイルの役割：画面の明るさ（自動 / ライト / ダーク）を切り替える。
 ダークモードの色は、index.html にある CSS の色を読み取り、暗い画面用の色に自動で置き換えて作る。
 そのため CSS を書き足しても、ダークモード用の色を別に書かなくてよい。
 自動変換をしてほしくない style には data-no-dark を付ける（リキッドグラスの style は自分でダーク色を持っている）。
 index.html の </head> の直前（すべての style の後）で読み込む。前に置くと CSS をまだ読めない。
 選んだ明るさは端末ごとに localStorage に置く（「自動」は端末の設定に合わせるため、端末ごとの方が自然）。

 テーマカラー（ブルー・ピンク・ラベンダー・ミント・グレー・モノクロ）も、ここで切り替える。
 しくみはダークモードと同じで、すべての style の色を読み取り、青系の色だけをテーマの色に塗り替えた style を作る。
 赤・緑・黄などの意味のある色（警告・削除・服薬の状態・心身の状態）は青系ではないので、そのまま残る。
 人格ごとの色は style ではなく、それぞれの要素に直接書いているので、これも変わらない。
 色を足したり直したりする時は、下の TINTS の表を1行変えるだけでよい。
 テーマカラーはアカウントの設定（data.settings.themeColor）としてクラウドに保存し、
 開いた直後の色のちらつきを防ぐため、この端末で最後に使った色を localStorage にも置いておく。
*/
(function(){
 'use strict';
 var KEY='memoriaTheme';
 var root=document.documentElement;
 var mq=window.matchMedia?matchMedia('(prefers-color-scheme: dark)'):null;
 var built=false;
 var TINT_KEY='memoriaTint';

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
 /* ---- テーマカラー ----
  hue：OKLab の色相（度）。元の青（およそ238度）をこの色相へ回す。
  chroma：色の濃さの倍率。グレーは薄く、モノクロは 0（色なし）。 */
 var TINTS={
  blue:{name:'ブルー',hue:238,chroma:1},
  pink:{name:'ピンク',hue:355,chroma:1},
  lavender:{name:'ラベンダー',hue:295,chroma:1.05},
  mint:{name:'ミント',hue:172,chroma:.95},
  gray:{name:'グレー',hue:238,chroma:.35},
  mono:{name:'モノクロ',hue:238,chroma:0}
 };
 var SHORTHANDS={};
 ['top','right','bottom','left'].forEach(function(e){SHORTHANDS['border-'+e+'-color']=['border-'+e,'border-color','border']});
 SHORTHANDS['background-color']=SHORTHANDS['background-image']=['background'];
 SHORTHANDS['outline-color']=['outline'];
 var SRC_HUE=238,BLUE_FROM=190,BLUE_TO=285;
 var tintNow='blue',tintBuiltFor='',tintDarkBuilt=false;
 function validTint(t){return Object.prototype.hasOwnProperty.call(TINTS,t)?t:'blue'}
 function tintRGB(r,g,b,t){
  var th=TINTS[t];
  if(!th||t==='blue')return [r,g,b];
  var lab=rgbToLab(r,g,b),L=lab[0],C=Math.hypot(lab[1],lab[2]);
  var H=(Math.atan2(lab[2],lab[1])*180/Math.PI+360)%360;
  if(C<.004||H<BLUE_FROM||H>BLUE_TO)return [r,g,b];
  var nh=(H+th.hue-SRC_HUE)*Math.PI/180,nC=C*th.chroma,out;
  for(var i=0;i<14;i++){
   out=labToRgb(L,nC*Math.cos(nh),nC*Math.sin(nh));
   if(inGamut(out))break;
   nC*=.85;
  }
  return out.map(toSrgb);
 }
 function parseColor(m,r,g,b,a,hex,name){
  var R,G,B,A=1;
  if(hex){
   var h=hex.toLowerCase();
   if(h.length===3||h.length===4)h=h.split('').map(function(c){return c+c}).join('');
   if(h.length!==6&&h.length!==8)return null;
   R=parseInt(h.slice(0,2),16);G=parseInt(h.slice(2,4),16);B=parseInt(h.slice(4,6),16);
   if(h.length===8)A=parseInt(h.slice(6,8),16)/255;
  }else if(name){
   R=G=B=name.toLowerCase()==='white'?255:0;
  }else{R=+r;G=+g;B=+b;A=parseAlpha(a)}
  return [R,G,B,A];
 }
 function tintValue(value,t){
  return value.replace(COLOR_RE,function(m,r,g,b,a,hex,name){
   var c=parseColor(m,r,g,b,a,hex,name);
   if(!c)return m;
   var o=tintRGB(c[0],c[1],c[2],t);
   if(o[0]===c[0]&&o[1]===c[1]&&o[2]===c[2])return m;
   return c[3]<1?'rgba('+o[0]+', '+o[1]+', '+o[2]+', '+(+c[3].toFixed(3))+')':'rgb('+o[0]+', '+o[1]+', '+o[2]+')';
  });
 }
 function tintScope(sel,t){
  /* :where(…) は強さ（詳細度）が0なので、写した指定は元とまったく同じ強さになる。
     写した style はいちばん後ろに置くので、同じ強さなら写した側が勝ち、元でもっと強かった指定は写した後も勝つ */
  var w=':where(.tint-'+t+')';
  return splitSelectors(sel).map(function(s){
   if(/^:root\b/.test(s))return ':root'+w+s.slice(5);
   var m=/^html((?:[.#:\[][^\s>+~]*)?)/.exec(s);
   if(m)return 'html'+m[1]+w+s.slice(m[0].length);
   return ':where(html.tint-'+t+') '+s;
  }).join(',');
 }
 /* すべての色の指定を、1段強い（html.tint-◯◯ を前に付けた）同じ並びで写す。
    元の重なり方（どの指定が勝つか）は、写した側でもそのまま保たれる */
 function tintRules(rules,t){
  var css='';
  for(var i=0;i<rules.length;i++){
   var rule=rules[i];
   if(rule.type===1){
    var st=rule.style,decl='',seen={};
    for(var j=0;j<st.length;j++){
     var prop=st[j];
     if(!COLOR_PROPS.test(prop))continue;
     var val=st.getPropertyValue(prop);
     if(!val){
      /* 「border-top:1px solid var(--x)」のように変数を使った省略形は、色だけを取り出せない。省略形のまま写す */
      var shorts=SHORTHANDS[prop]||[];
      for(var k=0;k<shorts.length;k++){
       var sv=st.getPropertyValue(shorts[k]);
       if(sv&&sv.indexOf('var(')>=0){
        if(!seen[shorts[k]]){seen[shorts[k]]=1;var sp=st.getPropertyPriority(shorts[k]);decl+=shorts[k]+':'+tintValue(sv,t)+(sp?' !important':'')+';'}
        break;
       }
      }
      continue;
     }
     COLOR_RE.lastIndex=0;
     var hasColor=COLOR_RE.test(val);
     COLOR_RE.lastIndex=0;
     if(!hasColor&&prop.indexOf('--')===0)continue;
     var nv=hasColor?tintValue(val,t):val;
     var pri=st.getPropertyPriority(prop);
     decl+=prop+':'+nv+(pri?' !important':'')+';';
    }
    /* 色が変わらない指定も写す。写さないと、元は勝っていた指定に、写した側が勝ってしまうことがある */
    if(decl)css+=tintScope(rule.selectorText,t)+'{'+decl+'}\n';
   }else if(rule.type===4){
    var inner=tintRules(rule.cssRules,t);
    if(inner)css+='@media '+rule.media.mediaText+'{'+inner+'}\n';
   }else if(rule.type===12){
    var inner2=tintRules(rule.cssRules,t);
    if(inner2)css+='@supports '+rule.conditionText+'{'+inner2+'}\n';
   }
  }
  return css;
 }
 function buildTint(t){
  var el=document.getElementById('memoria-tint-auto');
  if(t==='blue'){if(el)el.textContent='';tintBuiltFor='';return}
  if(tintBuiltFor===t&&tintDarkBuilt===built&&el)return;
  var css='';
  var sheets=document.styleSheets;
  for(var i=0;i<sheets.length;i++){
   var owner=sheets[i].ownerNode;
   if(owner&&owner.id==='memoria-tint-auto')continue;
   var rules;
   try{rules=sheets[i].cssRules}catch(e){continue}
   css+=tintRules(rules,t);
  }
  /* アプリの中のロゴ（月と花びら）も、同じ色のものに替える */
  /* 公開時にロゴの名前は assets/icon-（ハッシュ）.png に変わるので、その形にも当てる */
  css+=':where(html.tint-'+t+') :is(img[src="icon.png"],img[src="/icon.png"],img[src="./icon.png"],img[src*="assets/icon-"]){content:url("/icon-'+t+'.png")}\n';
  if(!el){
   el=document.createElement('style');
   el.id='memoria-tint-auto';
   el.setAttribute('data-no-dark','');
   document.head.appendChild(el);
  }else document.head.appendChild(el);
  el.textContent=css;
  tintBuiltFor=t;tintDarkBuilt=built;
 }
 function setLink(rel,href){
  var l=document.querySelector('link[rel="'+rel+'"]');
  if(l&&l.getAttribute('href')!==href)l.setAttribute('href',href);
 }
 function applyTint(t){
  t=validTint(t);
  Object.keys(TINTS).forEach(function(k){root.classList.toggle('tint-'+k,k===t&&k!=='blue')});
  buildTint(t);
  tintNow=t;
  /* 次に「ホーム画面に追加」した時のアイコン。すでに置いたアイコンは iOS が保存しているので変わらない */
  var sfx=t==='blue'?'':'-'+t;
  setLink('icon','/icon'+sfx+'.png');
  setLink('apple-touch-icon','/apple-touch-icon'+sfx+'.png');
  setLink('manifest','manifest'+sfx+'.json');
 }
 function savedTint(){try{return validTint(localStorage.getItem(TINT_KEY)||'blue')}catch(e){return 'blue'}}
 function hexOf(rgb){return '#'+rgb.map(function(x){return ('0'+x.toString(16)).slice(-2)}).join('')}
 /* 見本の色を作る：今の明るさ（ライト/ダーク）に合わせてから、テーマの色に塗る */
 function previewColor(hex,t,kind){
  var c=parseColor(hex,null,null,null,null,hex.replace('#',''),null);
  var rgb=[c[0],c[1],c[2]];
  if(isDark())rgb=mapRGB(rgb[0],rgb[1],rgb[2],kind||'surface');
  return hexOf(tintRGB(rgb[0],rgb[1],rgb[2],validTint(t)));
 }

 function apply(){
  var dark=isDark();
  if(dark)build();
  root.classList.toggle('dark',dark);
  root.style.colorScheme=dark?'dark':'light';
  applyTint(tintNow);
  var meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute('content',previewColor(dark?'#0d161d':'#eaf3fa',tintNow));
  try{window.dispatchEvent(new CustomEvent('memoria-theme',{detail:{pref:pref(),dark:dark}}))}catch(e){}
 }
 window.memoriaTheme={
  get:pref,
  isDark:function(){return isDark()},
  set:function(p){
   try{if(p==='auto')localStorage.removeItem(KEY);else localStorage.setItem(KEY,p)}catch(e){}
   apply();
  },
  tints:function(){return Object.keys(TINTS).map(function(k){return {id:k,name:TINTS[k].name}})},
  tint:function(){return tintNow},
  validTint:validTint,
  /* テーマカラーを切り替える。この端末にも覚えておく（次に開いた時のちらつき防止） */
  setTint:function(t){
   t=validTint(t);
   try{if(t==='blue')localStorage.removeItem(TINT_KEY);else localStorage.setItem(TINT_KEY,t)}catch(e){}
   tintNow=t;
   apply();
  },
  color:function(hex,t,kind){return previewColor(hex,t==null?tintNow:t,kind)},
  rawTint:function(hex,t){var c=parseColor(hex,null,null,null,null,hex.replace('#',''),null);return hexOf(tintRGB(c[0],c[1],c[2],validTint(t==null?tintNow:t)))}
 };
 if(mq){
  if(mq.addEventListener)mq.addEventListener('change',apply);
  else if(mq.addListener)mq.addListener(apply);
 }
 tintNow=savedTint();
 apply();
})();
