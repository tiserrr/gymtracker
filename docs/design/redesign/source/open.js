// Stage 2, leftovers: a workout left open for 12 hours (Today), and "Sign out other devices" (Settings).
{ // a block, as in agents.js
const {withAgents,sheetA,dialogA}=window;
const LO={
 sets:['You left this open on Monday at 18:05. Finishing it keeps your 7 sets, up to the last one at 18:42.',1],
 none:['You left this open on Monday at 18:05. No set was logged in it.',0],
 fail:['You left this open on Monday at 18:05. Finishing it keeps your 7 sets, up to the last one at 18:42.',1,'Could not finish it. Check your connection and try again.']};
const err=t=>t?`<p class="d" role="alert" style="color:#AF2B20;margin-top:8px">${t}</p>`:'';
const loM=k=>{const [t,fin,e]=LO[k];return tM(V.today).replace(btn('Other day','sm','height:40px'),'').replace(/Day A done\. Day C is Friday\.<\/p>/,`<p class="b" style="margin:14px 0 12px">${t}</p><div style="display:flex;gap:10px">${fin?btn('Resume','sm','height:44px;flex:1'):''}${btn('Discard','sm','height:44px;'+(fin?'flex:1':'padding:0 28px'))}</div>${err(e)}`).replace('Start workout',fin?'Finish it':'Resume')};
const loD=k=>{const [t,fin,e]=LO[k];return withAgents(tD(V.today)).replace(btn('Other day','sm')+btn('Start workout','sm p'),btn('Discard','sm')+(fin?btn('Resume','sm'):'')+btn(fin?'Finish it':'Resume','sm p')).replace('margin-bottom:18px">Back','margin-bottom:8px">Back').replace(/<p class="d i2">Day A done\. Day C is Friday\.<\/p>/,'').replace('<table class="tt">',`<div style="margin-bottom:16px"><p class="b">${t}</p>${err(e)}</div>$&`)};
SC.loM=()=>loM('sets');SC.lonM=()=>loM('none');SC.lofM=()=>loM('fail');SC.loD=()=>loD('sets');SC.lonD=()=>loD('none');SC.lofD=()=>loD('fail');
const askM=(under,h,q,act)=>sheetA(under,h,`<h2 class="t1">${q[0]}</h2><p class="d i2" style="margin:8px 0 22px">${q[1]}</p>${btn(act,'dg','width:100%')}`,'<span class="d m">Cancel</span><span></span><span></span>');
const askD=(under,q,act)=>dialogA(under,`<h2 class="t1">${q[0]}</h2><p class="d i2" style="margin:8px 0 22px">${q[1]}</p><div style="display:flex;gap:10px">${btn('Cancel','','flex:1')}${btn(act,'dg','flex:1')}</div>`);
const DQ=['Discard this workout?','The 7 sets you logged in Day B are deleted. This cannot be undone.'];
SC.lodM=()=>askM(SC.loM(),250,DQ,'Discard workout');SC.lodD=()=>askD(SC.loD(),DQ,'Discard workout');
// Settings
const soRow=(note,bad)=>row(`<div class="g" style="${note?'padding:12px 0':''}"><p class="b m">Sign out other devices</p>${note?`<p class="s ${bad?'':'i2'}" role="${bad?'alert':'status'}" style="${bad?'color:#AF2B20':''}">${note}</p>`:''}</div>`);
const SO={ask:'',done:'Signed out on 2 other devices.',none:"You're not signed in anywhere else.",fail:'Could not sign them out. Check your connection and try again.'};
const so=(html,k)=>html.replace(row('<p class="b m">Sign out</p>'),soRow(SO[k],k==='fail')+'$&');
Object.entries({ask:'so',done:'sod',none:'son',fail:'sof'}).forEach(([k,n])=>{SC[n+'M']=()=>so(SC.sbM(),k);SC[n+'D']=()=>so(SC.sbD(),k)});
const SQ=['Sign out other devices?','You stay signed in here. Other phones, computers and browsers have to sign in again. Agents stay connected.'];
SC.soqM=()=>askM(SC.soM(),290,SQ,'Sign out other devices');SC.soqD=()=>askD(SC.soD(),SQ,'Sign out others');
}
