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
