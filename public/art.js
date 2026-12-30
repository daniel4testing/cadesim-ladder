// The ladder's own ships, drawn like a hand-carved print: solid shapes, no outlines, light cut out with a gouge.
// Bow to the right, waterline at y=0. Inks: hull, sail, cut (the colour a gouge leaves in a sail), wood (masts and ropes).
const ART=(()=>{
const rnd=s=>()=>((s=Math.imul(s^s>>>15,2246822519)+0x9e3779b9|0)>>>0)/4294967296;
let uid=0;const n1=n=>n.toFixed(1);
// one stroke of the gouge: thin, fat in the middle, thin again
const cut=(x,y,X,Y,w,b=0)=>{const mx=(x+X)/2,my=(y+Y)/2+b,l=Math.hypot(X-x,Y-y)||1,nx=-(Y-y)/l*w,ny=(X-x)/l*w;return `M${n1(x)} ${n1(y)}Q${n1(mx+nx)} ${n1(my+ny)} ${n1(X)} ${n1(Y)}Q${n1(mx-nx)} ${n1(my-ny)} ${n1(x)} ${n1(y)}Z`};
const inside=(d,body)=>{const id='c'+uid++;return `<clipPath id="${id}"><path d="${d}"/></clipPath><g clip-path="url(#${id})">${body}</g>`};
function pen0(o,seed){const r=rnd(seed),{hull,sail,cutc,wood}=o;
 const torn=(h,x,y,s)=>o.holes&&h?`<path d="M${x-s} ${y}L${x-s*.2} ${y-s*.9}L${x+s*.3} ${y-s*.3}L${x+s} ${y-s*.5}L${x+s*.5} ${y+s*.4}L${x+s*.1} ${y+s}L${x-s*.4} ${y+s*.3}Z" fill="${o.bg}"/>`:'';
 const mast=(x,t,b=-36)=>`<path d="M${x-3.4} ${b}L${x-1.8} ${t}H${x+1.8}L${x+3.4} ${b}Z" fill="${wood}"/>`;
 const yard=(x,y,w)=>`<path d="M${x-w} ${y+1}L${x} ${y-3}L${x+w} ${y}L${x} ${y+3}Z" fill="${wood}"/>`;
 const rope=(...p)=>`<path d="M${p.join('L')}" fill="none" stroke="${wood}" stroke-width="1.5"/>`;
 const flag=(x,y)=>`<path d="M${x} ${y-1}L${x-34} ${y+4}L${x-24} ${y+9}L${x-32} ${y+16}L${x} ${y+13}Z" fill="${o.p}"/>`;
 // square sail, full of wind; the gouge marks run in from the shaded edge
 const sq=(x,t,b,w,h)=>{const l=x-w*.46,R=x+w*.36,B=w*.36,m=(t+b)/2,d=`M${l} ${t}L${R} ${t+1}Q${R+B} ${m} ${R+5} ${b}Q${x+2} ${b-9} ${l-7} ${b+1}Q${l+B*.75} ${m} ${l} ${t}Z`;let c='';
  for(let y=t+5;y<b+2;y+=6.2){const k=(y-t)/(b-t),e=l+B*.38*Math.sin(k*Math.PI)-7*k;c+=cut(e-3,y,e+w*(.24+.34*r()),y+1.5-3*r(),2.1,-1.5)}
  c+=cut(R+B*.18,t+9,R+B*.2,b-6,1.6);
  return `<path d="${d}" fill="${sail}" stroke="${o.bg}" stroke-width="4" paint-order="stroke"/>`+inside(d,`<path d="${c}" fill="${cutc}"/>`)+yard(x-w*.04,t,w*.56)+torn(h,x+w*.12,m+1,Math.min(10,w*.17))};
 // any other sail: its shape, then gouge marks along its lower edge or leech
 const cloth=(d,x,y,X,Y,len,dir,h,body='')=>{let c='';const N=Math.round(Math.hypot(X-x,Y-y)/6.4);for(let i=0;N&&i<=N;i++){const a=x+(X-x)*i/N,b=y+(Y-y)*i/N,L=len*(.55+.45*r());c+=cut(a,b,a+dir[0]*L,b+dir[1]*L,2.1)}
  return `<path d="${d}" fill="${sail}" stroke="${o.bg}" stroke-width="4" paint-order="stroke"/>`+inside(d,body+`<path d="${c}" fill="${cutc}"/>`)+(h||[]).map(z=>torn(1,...z)).join('')};
 // the hull: planks cut out as broken lines that follow the deck
 const body=(d,lines,ports,x0,x1)=>{let c='',g='';for(const [y,sag] of lines){let x=x0+r()*18;while(x<x1){const L=26+r()*48,f=v=>y+sag*(1-((v-(x0+x1)/2)/((x1-x0)/2))**2);c+=cut(x,f(x),x+L,f(x+L),1.7);x+=L+5+r()*9}}
  for(const [y,sag,xs] of ports)for(const x of xs)g+=`<path d="M${x-5} ${y+sag-5}L${x+5} ${y+sag-4.4}L${x+4.6} ${y+sag+5}L${x-4.6} ${y+sag+4.6}Z" fill="${o.port}"/>`;
  return `<path d="${d}" fill="${hull}"/>`+inside(d,`<path d="${c}" fill="${o.plank}"/>`+g)};
 return {mast,yard,rope,flag,sq,cloth,body}}
const SHIPS={
 sloop:{w:150,h:140,draw(k){return k.rope([-54,-40],[4,-124],[80,-50])+k.mast(4,-130)+
  k.cloth('M0 -116Q-34 -84 -48 -44L-1 -47Z',-46,-46,0,-49,26,[.15,-1],[[-18,-72,7]])+k.cloth('M10 -114Q44 -86 72 -50Q38 -44 11 -48Z',12,-48,68,-51,22,[-.3,-1])+k.flag(4,-138)+
  '<path d="M50 -42L82 -52L52 -34Z" fill="#0000"/>'+k.body('M-60 -44Q-2 -32 60 -42L80 -50L58 -36Q52 -10 38 4H-44Q-58 -14 -60 -44Z',[[-33,8],[-15,5]],[],-62,66)}},
 cutter:{w:200,h:165,draw(k){return k.rope([-78,-50],[4,-140],[106,-62])+k.mast(4,-150)+
  k.cloth('M0 -112L-50 -132Q-64 -88 -76 -48L-1 -51Z',-74,-50,0,-53,34,[.18,-1],[[-34,-88,9],[-50,-66,5]])+k.cloth('M10 -136Q34 -102 54 -54Q32 -47 11 -50Z',12,-50,52,-54,26,[-.2,-1])+k.cloth('M26 -128Q72 -98 100 -61Q82 -53 64 -57Q50 -98 26 -128Z',66,-57,98,-61,20,[-.5,-1])+'<path d="M-54 -135L2 -112L1 -107L-55 -130Z" fill="'+k.w+'"/>'+k.flag(4,-158)+
  k.body('M-88 -54L-50 -48Q8 -36 78 -48L108 -62L76 -40Q70 -10 50 4H-62Q-84 -16 -88 -54Z',[[-39,8],[-9,4]],[[-28,5,[-50,-22,6,34,58]]],-90,84)}},
 dhow:{w:190,h:160,draw(k){return k.rope([-80,-62],[8,-124],[86,-58])+k.mast(8,-128)+
  k.cloth('M-64 -62Q-8 -98 68 -146Q88 -92 62 -48Q-2 -42 -64 -62Z',0,0,0,0,0,[0,0],0,'<path d="M-50 -30L-30 -120H-14L-28 -30ZM-8 -30L10 -140H28L16 -30ZM34 -30L46 -150H66L56 -30Z" fill="'+k.st+'"/><path d="'+cut(-30,-56,60,-50,3,4)+cut(72,-130,72,-60,2.4,0)+'" fill="'+k.cc+'"/>')+k.t(-4,-74,8)+k.t(40,-96,10)+'<path d="M-76 -52L78 -156L80 -152L-73 -46Z" fill="'+k.w+'"/>'+k.flag(8,-136)+
  k.body('M-90 -68L-52 -56Q0 -34 82 -52L98 -64L86 -44Q74 -8 46 4H-58Q-86 -18 -90 -68Z',[[-46,12],[-32,8],[-10,4]],[],-90,90)}},
 'war-brig':{w:220,h:185,draw(k){return k.rope([-92,-74],[-38,-156],[34,-168],[122,-72])+k.cloth('M54 -150Q90 -114 116 -72Q88 -62 66 -67Z',68,-67,112,-72,26,[-.4,-1])+k.mast(-38,-162)+k.mast(34,-172)+
  k.sq(-40,-146,-104,54,1)+k.sq(-40,-98,-52,68)+k.sq(32,-156,-110,56)+k.sq(32,-104,-54,70,1)+k.flag(-38,-170)+k.flag(34,-180)+
  k.body('M-102 -82L-64 -76V-54Q0 -42 92 -54L124 -72L92 -46Q82 -10 56 4H-72Q-98 -20 -102 -82Z',[[-66,2],[-42,9],[-10,5]],[[-28,7,[-72,-44,-16,12,40,66]]],-104,98)}},
 'war-frigate':{w:250,h:200,draw(k){return k.rope([-108,-88],[-64,-160],[-6,-184],[52,-170],[142,-80])+k.cloth('M72 -160Q108 -122 134 -79Q104 -66 82 -72Z',84,-72,130,-79,28,[-.4,-1])+k.mast(-64,-166)+k.mast(-6,-188)+k.mast(52,-174)+
  k.sq(-66,-150,-110,46,1)+k.sq(-66,-104,-60,58)+k.sq(-8,-170,-120,50)+k.sq(-8,-114,-58,64,1)+k.sq(50,-156,-112,48)+k.sq(50,-106,-58,62)+k.flag(-64,-174)+k.flag(-6,-196)+k.flag(52,-182)+
  k.body('M-118 -96L-80 -90V-60Q0 -46 108 -60L144 -80L108 -52Q96 -12 68 4H-86Q-114 -22 -118 -96Z',[[-78,2],[-48,10],[-10,5]],[[-32,8,[-90,-62,-34,-6,22,50,76]]],-120,114)}},
 'grand-frigate':{w:275,h:225,draw(k){return k.rope([-122,-108],[-70,-190],[-8,-212],[56,-196],[156,-94])+k.cloth('M78 -186Q120 -142 148 -93Q116 -78 90 -84Z',92,-84,144,-93,32,[-.4,-1])+k.mast(-70,-194)+k.mast(-8,-216)+k.mast(56,-200)+
  k.sq(-72,-178,-148,40)+k.sq(-72,-142,-110,50,1)+k.sq(-72,-104,-70,58)+k.sq(-10,-198,-164,42)+k.sq(-10,-158,-120,54)+k.sq(-10,-114,-68,64,1)+k.sq(54,-184,-152,42)+k.sq(54,-146,-112,52,1)+k.sq(54,-106,-68,62)+k.flag(-70,-202)+k.flag(-8,-224)+k.flag(56,-208)+
  k.body('M-130 -116L-90 -108V-70Q0 -56 120 -72L158 -94L120 -62Q108 -16 76 4H-94Q-126 -24 -130 -116Z',[[-98,2],[-84,2],[-56,11],[-29,8],[-7,4]],[[-43,10,[-102,-74,-46,-18,10,38,66,92]],[-19,6,[-88,-60,-32,-4,24,52,76]]],-132,128)}}
};
const INKS={hull:'#15283b',sail:'#fff',cutc:'#7fb0c9',wood:'#0a1114',plank:'#fff',port:'#fff',bg:'#1f6f9c',stripe:'#d8402c',p:'#f2b632'};
// smoke from a ship on fire, and the puff of a gun going off
const puff=(list,c,cc,seed)=>{const r=rnd(seed);let d='',g='';for(const [x,y,q] of list){d+=`M${x-q} ${y}`;const N=9;for(let j=1;j<=N;j++){const a=Math.PI+j*2*Math.PI/N,b=q*(1+(r()-.5)*.16);d+=`A${q*.42} ${q*.42} 0 0 1 ${n1(x+Math.cos(a)*b*(j==N?q/b:1))} ${n1(y+Math.sin(a)*b*(j==N?q/b:1))}`}d+='Z';for(let j=0;j<3;j++)g+=cut(x-q*.55+j*2,y+q*(.1+.26*j),x+q*(.1+.4*r()),y+q*(.2+.26*j),q*.07,q*.1)}return `<path d="${d}" fill="${c}"/><path d="${g}" fill="${cc}"/>`};
const fume=(w,h)=>puff([[-w*.1,-h*.45,17],[-w*.2,-h*.68,23],[-w*.24,-h*.98,29],[-w*.4,-h*1.22,24]],'#0f1a1f','#3f5660',w);
const shot=()=>`<svg class="shot" viewBox="0 0 130 70" aria-hidden="true"><path d="M2 38L20 30L14 18L34 27L46 12L46 29L70 32L48 40L52 56L34 46L18 56L20 43Z" fill="#e0862f"/>${puff([[52,36,15],[76,30,19],[102,35,14]],'#b9b6a6','#6c7774',5)}</svg>`;
function ship(name,o={}){const s=SHIPS[name],i={...INKS,...o},k=pen0(i,name.length*77+9);k.w=i.wood;k.st=i.stripe;k.cc=i.cutc;k.t=(x,y,z)=>i.holes?`<path d="M${x-z} ${y}L${x-z*.2} ${y-z*.9}L${x+z*.3} ${y-z*.3}L${x+z} ${y-z*.5}L${x+z*.5} ${y+z*.4}L${x+z*.1} ${y+z}L${x-z*.4} ${y+z*.3}Z" fill="${i.bg}"/>`:'';
 let sea='';if(i.sea){const r=rnd(s.w),x0=-s.w/2-20,x1=s.w/2+22;let d=`M${x0} 14L${x0+8} -2`;for(let x=x0+8;x<x1-20;x+=26)d+=`Q${x+13} ${-13-4*r()} ${x+26} -2`;d+=`L${x1+6} 14Z`;let c='';for(let x=x0;x<x1-20;x+=30+r()*14)c+=cut(x,2+r()*3,x+24+r()*18,3+r()*4,2.4,-4);for(let x=x0+26;x<x1-50;x+=54+r()*20)c+=cut(x,11+r()*2,x+30+r()*14,12,2,-3);sea=`<path d="${d}" fill="${i.bg}"/><path d="${c}" fill="${i.foam||'#fff'}"/>`}
 const smoke=i.holes&&i.sea?fume(s.w,s.h):'';
 return `<svg class="ship" viewBox="${-s.w/2-24} ${-s.h-4} ${s.w+52} ${s.h+(i.sea?22:9)}" style="--w:${s.w+52}" aria-hidden="true"><g class="${i.sea?'bob':''}"><g transform="rotate(${i.tilt||0})">${smoke}${s.draw(k)}</g></g>${sea}</svg>`}
// ---- the sea: whirlpools, wind, rocks and a prize flag, as in the game's blockades ----
const swirl=(x,y,s)=>{let d='';const at=(t,q)=>`${(x+Math.cos(t)*q).toFixed(1)} ${(y+Math.sin(t)*q*.52).toFixed(1)}`;
 for(const [n,from,to,w,o] of [[4,8,104,13,0],[4,46,112,5,.62]])for(let a=0;a<n;a++){const up=[],dn=[];for(let i=0;i<=22;i++){const v=i/22,t=o+a*6.2832/n+v*2.5*(n&&from>20?.6:1),q=(from+(to-from)*v)*s,z=w*s*Math.sin(Math.PI*Math.min(1,v*.92+.04))**.8/2;up.push(at(t,q+z));dn.unshift(at(t,q-z))}d+='M'+up.concat(dn).join('L')+'Z'}
 return `<ellipse cx="${x}" cy="${y}" rx="${118*s}" ry="${64*s}" fill="#263d46"/><path d="${d}" fill="#a9b8b6"/>`};
const gust=(x,y,s)=>`<g transform="translate(${x} ${y}) scale(${s})" fill="#6f868c"><path d="M-80 2Q-20 14 22 2C44 -6 40 -32 20 -30C6 -28 8 -12 20 -13C10 -6 -2 -14 0 -24C4 -42 46 -44 50 -16C52 14 -10 24 -80 2Z"/><path d="M-46 24Q10 32 52 18C70 10 84 20 76 32C70 40 58 36 60 28C52 40 66 50 80 42C98 28 82 4 54 12Q10 26 -46 24Z"/><path d="M-100 16Q-76 24 -54 22Q-78 18 -100 16Z"/></g>`;
const rocks=(x,y,s)=>`<g transform="translate(${x} ${y}) scale(${s})"><path d="M-96 6L-78 -30L-66 -22L-48 -74L-34 -60L-12 -118L8 -84L20 -92L40 -36L56 -50L70 -14L88 -20L100 6Z" fill="#0a1114"/><path d="M-12 -118L8 -84L2 -40L-10 -58L-16 -26L-22 -80ZM-48 -74L-38 -62L-44 -20L-54 -36ZM20 -92L40 -36L34 -10L24 -40ZM56 -50L68 -14L58 -6ZM-78 -30L-70 -24L-74 0L-84 -6Z" fill="#a9b8b6"/><path d="${cut(-120,8,-40,10,3,-3)+cut(-50,14,40,15,3,-3)+cut(30,8,124,9,3,-3)}" fill="#a9b8b6"/></g>`;
const prize=(x,y,s)=>`<g transform="translate(${x} ${y}) scale(${s})"><path d="M-3 0L-2 -98H2L3 0Z" fill="#0a1114"/><path d="M2 -97Q24 -106 42 -96T80 -98L70 -89L82 -84L66 -78L76 -70L60 -68L64 -57L48 -64L40 -56L28 -63L2 -57Z" fill="#a9b8b6"/><path d="M-26 2Q0 -14 26 2Q0 20 -26 2Z" fill="#a8281c"/><path d="${cut(-46,8,-10,14,3,3)+cut(4,16,48,8,3,3)}" fill="#a9b8b6"/></g>`;
function water(el,ph,H,bits){const W=ph?704:1440,r=rnd(7);let g='',d='';const a=180,b=a*.5;
 for(let i=-12;i<24;i++)g+=`M${i*a} ${H}l${H/b*a} ${-H}M${i*a} ${H}l${-H/b*a} ${-H}`;
 for(let y=10;y<H;y+=19)for(let x=-40+r()*90;x<W;){const L=16+r()*46;if(r()<.62)d+=cut(x,y+r()*5,x+L,y+r()*5,1.5+r()*.9,-3);x+=L+18+r()*70}
 el.setAttribute('viewBox',`0 0 ${W} ${H}`);el.innerHTML=`<path d="${g}" stroke="#1c2f37" stroke-width="2"/><path d="${d}" fill="#48646e"/>`+bits}
return{ship,cut,rnd,shot,swirl,gust,rocks,prize,water}})();
