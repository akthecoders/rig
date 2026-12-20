const icons={home:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',list:'M10 6h11M10 12h11M10 18h11M3 5l1.5 1.5L7 4M3 11l1.5 1.5L7 10M3 17l1.5 1.5L7 16',test:'M9 3h6M10 3v7l-6 9q-.6 2 2 2h12q2.6 0 2-2l-6-9V3M8 14h8',lab:'M3 4h18v13H3zM8 21h8M12 17v4M3 8h18',arch:'M9 2h6v6H9zM2 16h6v6H2zM16 16h6v6h-6zM12 8v4m-7 4v-4h14v4',book:'M12 6c-3-2-6-2-10-2v15c4 0 7 0 10 2 3-2 6-2 10-2V4c-4 0-7 0-10 2v15',search:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0',down:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',up:'M12 16V3M7 8l5-5 5 5M4 16v4h16v-4',right:'m9 6 6 6-6 6',next:'M4 12h16m-6-6 6 6-6 6',go:'M6 18 18 6M6 6h12v12',term:'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',web:'M3 4h18v16H3zM3 9h18m-14-2.5h.1m3 0h.1',folder:'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z',data:'M4 6v12a8 3 0 0 0 16 0V6M20 6a8 3 0 1 0-16 0 8 3 0 1 0 16 0M20 12a8 3 0 0 1-16 0',sync:'M20 6v5h-5M4 18v-5h5M20 11a8 8 0 0 0-14-5M4 13a8 8 0 0 0 14 5',close:'M6 6l12 12M18 6 6 18',menu:'M4 6h16M4 12h16M4 18h16',tick:'m5 12 4 4L19 6',alert:'M12 3l10 17H2zM12 9v4m0 3v.1',check:'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M7 12l3 3 7-7',doc:'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4',clock:'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M12 6v6l4 2',pause:'M8 5v14m8-14v14',play:'M6 4v16l14-8z',lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',review:'M4 4h16v16H4zM8 2v4m8-4v4M8 13l3 3 5-6',box:'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a8 6 0 0 1 16 0v2',branch:'M6 6v12M6 15c0-6 12 0 12-9M8 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0M8 20a2 2 0 1 1-4 0 2 2 0 1 1 4 0M20 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0',back:'M20 12H4m6-6-6 6 6 6',cal:'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4'}
const ic=(k,w=17)=>`<svg width="${w}" height="${w}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="${icons[k]}"/></svg>`
Object.assign(icons,{
 build:'m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',page:'M2 12h5l3-9 4 18 3-9h5',plus:'M12 4v16M4 12h16',
 more:'M5 12h.1M12 12h.1M19 12h.1',minus:'M5 12h14',swap:'M3 7h18l-4-4M21 17H3l4 4',
 moon:'M21 14a9 9 0 0 1-11-11 9.25 9.25 0 1 0 11 11Z',sun:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
 focus:'M3 10V4h6m6 0h6v6m0 4v6h-6m-6 0H3v-6',fold:'m6 9 6 6 6-6',collapse:'M3 9h6V3m6 0v6h6m0 6h-6v6M9 21v-6H3',
 code:'M8 8l-4 4 4 4m8-8 4 4-4 4m-3-11-2 14',sliders:'M3 7h3m4 0h11M3 17h10m4 0h4M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
 pen:'m4 16 13-13 4 4-13 13-5 1zM14 6l4 4',send:'M12 20V4m-7 7 7-7 7 7',
 spark:'M11 4Q10 12 3 13q7 1 8 9 1-8 8-9-7-1-8-9ZM19 2v6m-3-3h6',
 handover:'M16 3h5v5m0-5L11 13m1-9H4v16h16v-8',eye:'M2 12q10-15 20 0-10 15-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',hist:'M4 11a8 8 0 1 1 2 7M1 7l3 4 4-4m4 1v5l3 2',
 stack:'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',ref:'M10 14l4-4m-7 2-2 2a4 4 0 0 0 6 6l2-2M11 6l2-2a4 4 0 0 1 6 6l-2 2',
 activity:'M4 20V9m5 11V4m6 16V13m5 7V8',pin:'m14 3 7 7-3 1-5 5v4l-9-9h4l5-5zM8 16l-5 5',copy:'M9 8h11v13H9zM5 16H3V3h11v2',circle:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0'
})
const rmark=`<svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path fill="currentColor" d="m16 1 15 8-15 8L1 9zm-11 12 11 6 11-6 4 2.3-15 8-15-8zm0 6.5 11 6 11-6 4 2.3-15 8-15-8z"/></svg>`
Object.assign(icons,{mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-4 0h8',wave:'M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4',orbit:'M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M6 6Q0 6 2 10c3 6 22 13 20 6l-3-4',brief:'M3 4h18v16H3zM7 9h4m-4 4h10M7 16h7'})
Object.assign(icons,{comment:'M21 15a3 3 0 0 1-3 3H9l-6 4V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3zM8 8h8m-8 5h5'})
const tau=2*Math.PI,{sin,cos,sqrt}=Math;
let seed=11267;
function random(){
  seed=(1664525*seed+1013904223)>>>0;
  return seed/4294967296;
}
const dust=Array.from({length:1180},()=>[random(),random(),random()**4,random()]);
const sparks=Array.from({length:2350},()=>[random()*tau,random()*2-1,random(),random()]);

function dimensions(canvas){
  const {width:w,height:h}=canvas.getBoundingClientRect();
  const ratio=Math.min(2,devicePixelRatio||1);
  canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
  const ctx=canvas.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,0,0);
  return {ctx,w,h};
}

function drawOrb({ctx:c,w,h},t,speak){
 if(!w)return;
 const r=w/3.16*(1.01+sin(t*1.1)*.017+(speak?.04*sin(t*7):0));
 c.clearRect(0,0,w,h);c.save();c.translate(w/2,h/2);c.scale(r,r);
 const aura=c.createRadialGradient(0,.03,.24,0,0,1.53)
 ;['#2450b86e','#1b58b460','#3976ef42','#4689ea0a','#4689ea00'].forEach((col,i)=>aura.addColorStop(i/4,col))
 c.fillStyle=aura;c.fillRect(-1.6,-1.6,3.2,3.2)
 const body=c.createRadialGradient(-.19,-.28,.025,0,0,1)
 body.addColorStop(0,'#15306f');body.addColorStop(.5,'#132451');body.addColorStop(.82,'#1a327d');body.addColorStop(1,'#4f7fea44')
 c.fillStyle=body;c.beginPath();c.arc(0,0,.974,0,tau);c.fill()
 const grad=c.createLinearGradient(-.85,-.38,.81,.47)
 const palette=speak?['#84ffeb','#15f4ee','#6fbcff','#6b8dff','#b19cff']:['#5bfff5','#27c3ff','#5079ff','#9673ff','#ffa7fa']
 palette.forEach((v,i)=>grad.addColorStop(i/4,v))
 c.globalCompositeOperation='lighter';c.lineWidth=.004;c.strokeStyle=grad;c.fillStyle=grad
 // Curved filaments on a deformed sphere, with a second family of crossing waves.
 for(let k=0;k<2;k++){
  c.save();c.rotate((k?-.35:.22)+.16*sin(.28*t))
  const n=k?64:98
  for(let i=0;i<=n;i++){
   const phi=(i/n-.5)*Math.PI, lat=sin(phi),ring=cos(phi)
   c.beginPath()
   for(let j=0;j<=164;j++){
    const q=tau*j/164,z=cos(q)*ring,x=sin(q)*ring
    const v=phi*3.5+2.5*x+.62*sin(.4*t)+k*1.88
    const f=.96+.064*sin(4*x+3.4*lat+.57*t)*cos(z*3.7-.5*t)+.027*cos(6*z+2*x+t*.4)
    const X=x*f,Y=(lat+.16*z*sin(v)+.14*ring*sin(v+.45*t)*cos(2.4*z)+.095*x*z)*f
    if(!j)c.moveTo(X,Y);else c.lineTo(X,Y)
   }
   c.globalAlpha=(k?.09:.151)+.072*(1+cos(phi*6+.6*t+k*2))
   c.stroke()
  }
  c.restore()
 }
 // The brighter current curves around the front, leaving the center transparent.
 for(let band=0;band<2;band++){
  for(let j=0;j<34;j++){
   const v=j/33-.5,phase=t*.48+band*2.5
   c.beginPath()
   for(let i=0;i<=132;i++){
    const u=i/132*Math.PI,x=-cos(u),amp=sin(u)
    const y=amp*(.34*sin(4.5*x+phase)+.14*cos(2*x-phase)+v*(.36+.32*sin(4*x+phase+band)))+(band?.16:-.16)*x
    const X=x*.963,Y=y*.94
    if(!i)c.moveTo(X,Y);else c.lineTo(X,Y)
   }
   c.lineWidth=.0054;c.globalAlpha=(.205-.16*Math.abs(v))*(band?.68:1);c.stroke()
  }
 }
 for(const [a,y,br,s] of sparks){
  const q=a+t*(.044+s*.06),wobble=sin(5*q+4*y+t*.44)
  const rad=(s>.9?1+(s-.9)*4:.977+.052*wobble)*sqrt(1-y*y)
  const x=cos(q)*rad,Y=y+.07*sin(q*2+t*.4)*rad
  const d=.003+br**4*.0065
  c.globalAlpha=.2+br*.66
  c.fillRect(x,Y,d,d)
 }
 c.restore()
}

function drawRings({ctx,w,h},orbits,t){
  ctx.clearRect(0,0,w,h);ctx.save();ctx.translate(w/2,h/2);
  orbits.forEach(({a,b,tilt},i)=>{
    if(a<=0||b<=0)return;
    ctx.save();ctx.rotate(tilt);
    const gradient=ctx.createLinearGradient(-a,0,a,0);
    gradient.addColorStop(0,'#78baf744');
    gradient.addColorStop(.4,'#5486d02e');
    gradient.addColorStop(1,'#9e87f249');
    ctx.strokeStyle=gradient;ctx.lineWidth=.8;
    if(i===2)ctx.setLineDash([1,5]);
    ctx.beginPath();ctx.ellipse(0,0,a,b,0,0,tau);ctx.stroke();
    for(let k=0;k<4;k++){
      const angle=t*(i%2?-.076:.062)+i*2.43+k*1.67;
      ctx.fillStyle=k%2?'#b3cfff99':'#a0dafe';ctx.shadowBlur=8;ctx.shadowColor='#70bcff';
      ctx.beginPath();ctx.arc(a*cos(angle),b*sin(angle),k%2?1.1:1.8,0,tau);ctx.fill();
    }
    ctx.restore();
  });
  ctx.restore();
}

let unmount=()=>{};
export function mountOrb(visual){
  unmount();
  const canvas=document.getElementById('aOrb');
  if(!canvas)return;
  const sky=document.getElementById('aStars'),rings=document.getElementById('aRings');
  const nodes=[...document.querySelectorAll('.aNode')];
  let orbSize,ringSize,orbits=[],frame,last=0;
  function render(){
    if(ringSize)drawRings(ringSize,orbits,visual.phase??1.65);
    drawOrb(orbSize,visual.phase??1.65,visual.voice);
  }
  function resize(){
    if(sky){
      const {ctx,w,h}=dimensions(sky);
      for(const [x,y,a,b] of dust){
        ctx.fillStyle='rgba(160,196,251,'+(.045+a*.4)+')';
        ctx.beginPath();ctx.arc(x*w,y*h,.26+b*.66,0,tau);ctx.fill();
      }
    }
    orbSize=dimensions(canvas);
    if(rings){
      ringSize=dimensions(rings);
      const {w,h}=ringSize,small=w<=640;
      const slim=small||rings.closest('[data-layout=command]');
      const a=Math.min(w*(slim?.418:.332),h*.98),b=Math.min(h*.348,a*(small?.9:.55));
      orbits=[-.06,.073,-.324].map((tilt,i)=>({a:a*(1-i*.107),b:b*(1-i*.09),tilt}));
      nodes.forEach((node,i)=>{
        const ring=orbits[i<2?0:1];
        const side=node.classList.contains('east')?1:-1;
        const y=(i<2?-1:1)*.7*ring.b;
        const x=ring.a*sqrt(1-.7**2)*side;
        const xo=x*cos(ring.tilt)-y*sin(ring.tilt),yo=x*sin(ring.tilt)+y*cos(ring.tilt);
        node.style.setProperty('--x',Math.max(0,Math.min(Math.abs(xo),w/2-(slim?29:180)))+'px');
        node.style.setProperty('--y',yo+'px');
      });
    }
    render();
  }
  function animate(now){
    if(!canvas.isConnected){unmount();return}
    if(visual.paused){frame=undefined;return}
    if(now-last>42&&!document.hidden&&!document.querySelector('dialog[open]')){
      visual.phase=(visual.phase??1.65)+Math.min(.08,(now-last)/1000);
      last=now;render();
    }
    frame=requestAnimationFrame(animate);
  }
  const observer=new ResizeObserver(resize);
  observer.observe(canvas);
  if(sky)observer.observe(sky);
  if(rings)observer.observe(rings);
  resize();
  if(!visual.paused)frame=requestAnimationFrame(animate);
  unmount=()=>{observer.disconnect();if(frame!==undefined)cancelAnimationFrame(frame)};
}


export {ic,rmark}
