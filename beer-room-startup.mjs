// Sample only during startup, before the browser clears the WebGL buffer.
export function createFrameCheck(canvas){
 const sample=document.createElement('canvas');
 sample.width=sample.height=16;
 const ctx=sample.getContext('2d',{willReadFrequently:true});
 let next=0;
 return ()=>{
  if(!ctx)return true;
  const now=performance.now();
  if(now<next)return false;
  next=now+250;
  ctx.drawImage(canvas,0,0,16,16);
  const pixels=ctx.getImageData(0,0,16,16).data;
  let min=255,max=0;
  for(let i=0;i<pixels.length;i+=4){
   const value=Math.max(pixels[i],pixels[i+1],pixels[i+2]);
   min=Math.min(min,value);max=Math.max(max,value);
  }
  return max>16 && max-min>5;
 };
}

// A single, monotonic reveal. Resources may finish in any order, but none of
// their individual callbacks can hide/reopen the loading screen.
export function createSceneStartup({app,loader,ready,onReveal}){
 const state={revealed:false};
 // Called after render: the visible scene has already compiled its shaders.
 function update(){
  if(state.revealed || !ready())return;
  state.revealed=true;
  app.classList.add('is-ready','is-active');
  loader.classList.add('is-done');
  performance.mark('beer-room-ready');
  onReveal();
 }
 return{state,update};
}
export function trackSceneLoads(manager){let pending=0,revision=0;const start=manager.itemStart.bind(manager),end=manager.itemEnd.bind(manager);manager.itemStart=url=>{pending++;revision++;start(url);};manager.itemEnd=url=>{pending=Math.max(0,pending-1);end(url);};return{get pending(){return pending;},get revision(){return revision;}};}
