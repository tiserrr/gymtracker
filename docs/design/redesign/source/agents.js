// Stage 2: connecting an agent, the Agents page, and what an agent changed or logged. Invented data.
{ // a block, so its short names cannot clash with the other files
P.agents=['<path d="M9 3v5M15 3v5M12 17v4M6.500 8h11v3.500a5.500 5.500 0 0 1-11 0Z"/>','<path d="M9 3v5M15 3v5M12 17v4"/><path fill="currentColor" d="M6.500 8h11v3.500a5.500 5.500 0 0 1-11 0Z"/>'];
// Agents sits after Exercises in the computer's menu. The phone reaches it from Settings.
const withAgents=(html,on)=>html.replace('<a class="e ',`<a class="${on?'on':''}">${ic('agents',20,on)}Agents</a><a class="e `);
const deskA=(on,tools,body)=>withAgents(desk(on,tools,body),on==='Agents');
const quote=t=>`“${t}”`;

// Claude logged Day C on 11 December: the 8 sets its sheet lists. Only the new pictures show it like this.
const S11=FULL.S.find(s=>s.w===10&&s.d===2),DAY=S11.sets,SAID=[...DAY.slice(0,6),...DAY.slice(-2)];
const dictated=f=>{S11.sets=SAID;const h=f();S11.sets=DAY;return h.replace(/710 sets/g,'701 sets')};
const todayM=()=>dictated(SC.tM),todayD=()=>dictated(SC.tD);

// ---- Connect ----
// "and pain scores" only when the person keeps them (Settings); otherwise "See your plans, workouts and progress."
const PERM=[['Read history','See your plans, workouts, progress and pain scores.'],['Edit plans','Change your plans and add exercises. You can undo plan changes.'],['Log workouts','Save a workout you tell it about.']];
const perms=(on=[1,1,1])=>`<div class="gr">${PERM.map(([a,b],i)=>row(`<div class="g"><p class="b">${a}</p><p class="s i2">${b}</p></div>${sw(!!on[i],a)}`,'r72')).join('')}</div>`;
const NEVER='Agents can never delete your account, export your data or change how you sign in.';
const verified=`<p class="b" style="display:flex;gap:8px;align-items:center;margin:8px 0 0 -3px">${ic('check',20)}Verified address: claude.ai</p>`;
const warn=[['This app did not verify its web address.','Any app can use this name.'],['Continue only if you started this yourself.','The answer goes to an app on this device.']].map(([a,b])=>`<p class="b x" style="margin-top:14px">${a}</p><p class="d i2" style="margin-top:2px">${b}</p>`).join('');
// With a warning neither button is the dark one, so nothing pushes towards Allow.
const conn=(m,name,who,careful)=>auth(`<div style="margin-bottom:${m?26:36}px">${m?brand(38,44):logoBig(84)}</div><h1 class="lt" style="letter-spacing:-.025em">Connect ${name}?</h1>${who}<p class="d i2" style="margin:${careful?20:6}px 0 20px">Choose what it may do in the account name@example.com.</p>${perms()}<p class="d i2" style="margin:-4px 0 22px">${NEVER}</p>${btn('Allow',careful?'':'p','width:100%')}${btn("Don't allow",'','width:100%;margin-top:10px')}`,m,heroP(440));
SC.coM=()=>conn(1,'Claude',verified);SC.coD=()=>conn(0,'Claude',verified);
// Nobody vouches for this name, so it stands between quotation marks (owner's decision, 2026-12-28).
SC.cwM=()=>conn(1,'"Training helper"',warn,1);SC.cwD=()=>conn(0,'"Training helper"',warn,1);

// ---- Couldn't connect: one page, its words depend on the reason ----
const stop=(m,h,b,a)=>auth(`<div style="margin-bottom:${m?22:40}px">${m?brand(38,44):logoBig(84)}</div>${m?`<div class="pc" style="margin-bottom:22px">${heroP(200)}</div>`:''}<h1 class="lt">${h}</h1><p style="margin:8px 0 26px;font-size:17px;line-height:24px">${b}</p>${btn(a,'p','width:100%')}`,m,heroP(440));
const X1=["Couldn't connect",'This request has expired or is no longer there. Go back to your agent and connect again.','Go to Today'],X2=['Go back to the first browser','You are signed in here, but your agent is waiting in the browser where you started. Go back there and ask for a new sign-in link. Copy the link from the email and open it in that browser.','Go to Today'];
SC.xeM=()=>stop(1,...X1);SC.xeD=()=>stop(0,...X1);SC.xbM=()=>stop(1,...X2);SC.xbD=()=>stop(0,...X2);

// ---- What Claude changed ----
const CH=[{day:'Friday',w:'Day C',at:'Today, 14:10',why:'You said the leg press is always taken on Friday evenings. Squats train the same muscles. I shortened a rest and took out one set of planks, so Friday still fits in 45 minutes.',
 rows:[['Barbell_Squat','Barbell squat','Instead of leg press'],['Wide-Grip_Lat_Pulldown','Lat pulldown','Rest 1:30, was 2:00'],['Plank','Plank','1 set, was 2']]},
{day:'Monday',w:'Day A',at:'Yesterday, 19:32',why:'You wanted to save time on Mondays.',rows:[['Triceps_Pushdown','Triceps pushdown','Now a superset with dumbbell row']]},
{day:'Wednesday',w:'Day B',at:'13 December, 10:05',why:'You asked for shorter breaks when you row.',rows:[['Rowing_Stationary','Rowing','Rest 1:00, was 1:30']]}];
const chRows=c=>`<div style="--in:62px">${c.rows.map(([p,n,d])=>row(`${pic(p,48)}<div class="g"><p class="b m">${n}</p><p class="d i2">${d}</p></div>`,'r64')).join('')}</div>`;
const one=(c)=>`<p style="font-size:17px;line-height:24px;margin:14px 0 22px">${quote(c.why)}</p><h3 class="t3" style="margin-bottom:4px">${c.w}</h3>${chRows(c)}`;
const many=CH.map((c,i)=>`<div style="margin-top:${i?30:20}px"><div style="display:flex;align-items:center;justify-content:space-between"><div><h3 class="t3">${c.day}</h3><p class="d i2">${c.w}. ${c.at}</p></div>${btn('Undo','sm','',`Undo the change to ${c.day}`)}</div><p class="b" style="margin:10px 0 6px">${quote(c.why)}</p>${chRows(c)}</div>`).join('');
const pair=`<div style="display:flex;gap:10px">${btn('Undo','','flex:1')}${btn('Keep','p','flex:1')}</div>`;
// The line on Today and Plan: one sentence and one way in.
const notice=(t,st='')=>`<div role="status" style="display:flex;align-items:center;gap:16px;min-height:44px;${st}"><p class="b m">${t}</p>${btn('Review','sm','',t+'. Review')}</div>`;
const SAY=['Claude changed Friday','Claude made 3 changes'];
SC.tcM=()=>todayM().replace('Day C is Friday.</p>',`$&${notice(SAY[0],'justify-content:space-between;margin-top:10px')}`);
SC.tcD=()=>withAgents(todayD()).replace('margin-bottom:18px">Back',`margin-bottom:6px">Back`).replace('<table class="tt">',`${notice(SAY[0],'margin-bottom:14px;justify-content:space-between')}$&`);
// The week with Friday as Claude left it.
const DC0=DAYS[2],DC1=['Day C','Friday','Squat and pulldown',['Barbell_Squat','Wide-Grip_Lat_Pulldown','Plank'],['Barbell squat','Lat pulldown','Plank'],['3 × 6–8, 90 kg','3 × 6–8, 50 kg','1 × 50 s'],41];
const changed=f=>{DAYS[2]=DC1;const h=f();DAYS[2]=DC0;return h};
SC.wcD=()=>withAgents(changed(SC.weekD)).replace('<p class="hs i2">Week 12. 14 to 20 December</p>',`<p class="hs i2" style="margin-bottom:6px">Week 12. 14 to 20 December</p>${notice(SAY[0],'margin-bottom:18px')}`);
// On the phone the review is a sheet over Today. On the computer it stands beside the week, which marks what changed.
const sheetA=(under,h,body,head='<span></span><span></span><a class="b m r">Close</a>')=>`<div class="under">${under}</div><div class="G over"><div class="scrim"></div><div class="sheet" style="height:${h}px"><div class="shh">${head}</div>${body}</div></div>`;
SC.rvM=()=>sheetA(SC.tcM(),620,`<h2 class="t1">${SAY[0]}</h2><p class="d i2">${CH[0].at}</p>${one(CH[0])}<div style="margin-top:22px">${pair}</div>`);
SC.rsM=()=>`<div class="G" style="height:1026px;background:#939394"><div class="sheet" style="height:966px"><div class="shh"><span></span><span></span><a class="b m r">Close</a></div><h2 class="t1">${SAY[1]}</h2><p class="d i2">Newest first</p>${many}<div style="margin-top:24px">${btn('Keep all','p','width:100%')}</div></div></div>`;
const edge=(m,i)=>m.includes(i)?`border-radius:${m.includes(i-1)?'0 0':'10px 10px'} ${m.includes(i+1)?'0 0':'10px 10px'}`:'';
const headD=(t,d)=>`<div class="sh"><h2 class="t2">${t}</h2><a class="b m">Close</a></div><p class="d i2">${d}</p>`;
const weekRv=(marks,head,body)=>'<style>.mark:before{display:none}</style>'+changed(()=>deskA('Plan',btn('All plans','sm')+btn('Start Day B','sm'),`<h1 class="lt">Three-day strength</h1><p class="hs i2">Week 12. 14 to 20 December</p><div class="wk" style="grid-template-columns:repeat(3,1fr) 440px">${DAYS.map((d,k)=>`<div><h2 class="t3">${d[0]}</h2><p class="d i2">${d[1]}${k===0?', done':k===1?', today':''}. ${d[6]} min</p><div style="--in:0px;margin-top:12px">${d[3].map((p,i)=>`<div class="row ${marks[k].includes(i)?'sel mark':''}" style="min-height:${marks[k].includes(4)&&i>3?76:64}px;--in:${marks[k].includes(i)?68:58}px;${edge(marks[k],i)}">${pic(p,44)}<div class="g"><p class="m">${d[4][i]}</p><p class="n i2">${d[5][i]}${marks[k].includes(4)&&i>3?'<br>Superset':''}</p></div></div>`).join('')}</div></div>`).join('')}<div style="padding-left:28px">${head}${body}</div></div>`));
SC.rvD=()=>weekRv([[],[],[0,1,2]],headD(SAY[0],CH[0].at),`${one(CH[0])}<div style="margin-top:22px">${pair}</div>`);
SC.rsD=()=>weekRv([[4,5],[5],[0,1,2]],headD(SAY[1],'Newest first'),`${many}<div style="margin-top:24px">${btn('Keep all','p','width:100%')}</div>`);
const toast=(t,a,st)=>`<div role="status" style="position:fixed;z-index:9;display:flex;align-items:center;justify-content:space-between;min-height:52px;padding:4px 20px 4px 16px;border-radius:14px;background:var(--ink);color:var(--on);box-shadow:0 8px 24px rgb(0 0 0/.18);${st}"><span class="d">${t}</span><b class="b x">${a}</b></div>`;
SC.unM=()=>todayM()+toast('Undone. Friday is as it was.','Put it back','left:20px;width:350px;bottom:161px');
SC.unD=()=>withAgents(SC.weekD())+toast('Undone. Friday is as it was.','Put it back','left:590px;width:480px;bottom:32px');

// ---- Agents ----
const chart=(w,h)=>{const p=FULL.L.find(l=>l.n==='Bench press').pts,X=i=>6+i/(p.length-1)*(w-12),Y=k=>h-8-(k-45)/10*(h-16);return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Bench press from 45 to 55 kg"><path d="${p.map((q,i)=>(i?'L':'M')+X(i).toFixed(1)+' '+Y(q.k).toFixed(1)).join('')}" fill="none" stroke="var(--ink)" stroke-width="2.500" stroke-linejoin="round" stroke-linecap="round"/>${p.map((q,i)=>q.pb?`<circle cx="${X(i)}" cy="${Y(q.k)}" r="4" fill="#E0BE52" stroke="#1A1C1E" stroke-width="1.600"/>`:'').join('')}</svg>`};
const stack=s=>`<div class="bl" role="img" aria-label="${SAID.length} sets" style="gap:2px;width:${4*(s+2)-2}px;flex:none">${SAID.map(b=>blk(b,s)).join('')}</div>`;
const pics=(a,s=40)=>`<div style="display:flex;gap:4px;flex:none">${a.map(p=>pic(p,s)).join('')}</div>`;
const act=(t,d,r,go=1)=>row(`<div class="g"><p class="b ${go?'m':''}">${t}</p><p class="s i2">${d}</p></div>${r}${go?ic('right',16):''}`,'r72');
const log=[[['Changed Friday','Squats instead of leg press, and 2 more','14:10',CH[0].rows.map(r=>r[0])],['Read your plan and workouts','','14:08']],[['Changed Monday','Triceps pushdown and dumbbell row in a superset','19:32',['Triceps_Pushdown','One-Arm_Dumbbell_Row']]],[['Changed Wednesday','Shorter rest when rowing','10:05',['Rowing_Stationary']]],[['Logged Day C',SAID.length+' sets','20:14','stack']],[['Read your progress','','18:40']]],LD=['Today','Yesterday','Sunday, 13 December','Friday, 11 December','Wednesday, 9 December'];
// who: also say which agent it was, for the page of all agents
const acts=(m,n,who)=>log.slice(0,n).map((g,i)=>{const G=who&&i===4?[...g,['Read your progress','','09:12',0,'Training helper']]:g;return `<h3 class="d i2" style="margin:${i?18:0}px 0 2px">${LD[i]}</h3>${G.map(([t,d,at,r,w])=>act(who?`${w||'Claude'} ${t[0].toLowerCase()+t.slice(1)}`:t,`${d?d+'. ':''}${at}`,r==='stack'?stack(16):r?pics(r.slice(0,m?2:3)):'',!!r)).join('')}`}).join('');
const ADDR='https://gym.example.com/mcp',addr=`<div class="in" style="padding-right:4px"><span>${ADDR}</span>${btn('Copy','sm','height:40px','Copy the address')}</div>`;
const list=`<div>${[['Claude','claude.ai','Read history, edit plans, log workouts','Last used today, 14:10'],['Training helper','Address not verified','Read history','Last used 9 December']].map(a=>`<div class="row" style="padding:12px 0"><div class="g"><p class="t3">${a[0]}</p><p class="d i2">${a[1]}</p><p class="d" style="margin-top:6px">${a[2]}</p><p class="d i2">${a[3]}</p></div>${ic('right',16)}</div>`).join('')}</div>`;
const more=sec('Connect another agent',`${addr}<a class="d m lk" style="min-height:44px">See the steps${ic('right',14)}</a>`,"Copy this address into the agent's settings.");
SC.agM=()=>phone('Settings',btn(ic('back',22),'ic k l','','Back to Settings'),`<h1 class="lt" style="margin-bottom:4px">Agents</h1>${list}${sec('What they did',acts(1,3,1),'','See all')}${more}`);
SC.agD=()=>deskA('Agents','',`<h1 class="lt" style="margin-bottom:18px">Agents</h1><div style="display:grid;grid-template-columns:440px 1fr;gap:80px"><div><h2 class="vh">Connected</h2>${list}${more}</div><div><div class="sh" style="margin:12px 0 14px"><h2 class="t3">What they did</h2><a class="d m lk">See all${ic('right',14)}</a></div>${acts(0,5,1)}</div></div>`);
const steps=a=>`<ol style="margin:0;padding-left:22px;display:grid;gap:8px;font-size:15px;line-height:22px">${a.map(x=>`<li>${x}</li>`).join('')}</ol>`;
const howTo=`${sec('Claude',steps(['On claude.ai in a browser, open <b class="x">Customize</b>, then <b class="x">Connectors</b>.','Choose <b class="x">Add</b>, then <b class="x">Add custom connector</b>.','Paste the address and choose <b class="x">Continue</b>. Leave the rest as it is and choose <b class="x">Add</b>.','Choose <b class="x">Connect</b>. You come back here and choose what Claude may do.'])+'<p class="d i2" style="margin-top:12px">In a team or company account, its owner has to add it first.</p>')}${sec('Any other agent',steps(['In its settings, find where to add a connector. Some call it an MCP server.','Paste the address.','You come back here and choose what it may do.']))}`;
const EXS=m=>[['The leg press is always taken on Fridays.','It changes the plan. You see what changed, and can undo it.',`<div style="display:flex;align-items:center;gap:6px">${pic('Leg_Press',m?36:60)}${ic('right',14)}${pic('Barbell_Squat',m?36:60)}</div>`],['I did Day C, all as planned.','It logs the workout for you.',stack(m?18:26)],['Is my bench press going up?','It looks at your history and answers.',chart(m?92:146,m?52:72)]];
const says=m=>EXS(m).map(([a,b,v])=>`<div class="row" style="gap:${m?16:28}px;padding:${m?14:20}px 0"><div style="width:${m?92:146}px;flex:none">${v}</div><div class="g"><p class="b m" style="line-height:23px">${quote(a)}</p><p class="d i2" style="margin-top:4px">${b}</p></div></div>`).join('');
const intro='Plan and log your training by talking to your own AI agent.';
SC.aeM=()=>phone('Settings',btn(ic('back',22),'ic k l','','Back to Settings'),`<h1 class="lt">Agents</h1><p class="d i2" style="margin:2px 0 10px">${intro}</p>${says(1)}${sec('How to connect',addr,'Copy this address. Your agent asks for it.')}${howTo.replace('margin-top:40px','')}`);
SC.aeD=()=>deskA('Agents','',`<h1 class="lt">Agents</h1><p class="hs i2">${intro}</p><div style="display:grid;grid-template-columns:560px 1fr;gap:100px"><div><h2 class="t3">What you can say</h2>${says(0)}</div><div><h2 class="t3">How to connect</h2><p class="d i2">Copy this address. Your agent asks for it.</p><div class="sb">${addr}</div>${howTo}</div></div>`);
// One connection
const may=`<div>${PERM.map(([a,b])=>row(`${ic('check',20)}<div class="g" style="padding:10px 0"><p class="b">${a}</p><p class="s i2">${b}</p></div>`,'r64')).join('')}</div>`;
const maySec=sec('What it may do',`${may}${btn('Change permissions','sm','margin:12px 0 16px;height:44px')}<p class="d i2">${NEVER}</p>`),off=btn('Disconnect','dg','width:100%;margin-top:32px');
const sinceA='claude.ai. Connected 28 November',lastA='Last used today, 14:10';
SC.acM=()=>phone('Settings',btn(ic('back',22),'ic k l','','All agents'),`<h1 class="lt">Claude</h1><p class="d i2">${sinceA}</p><p class="d i2">${lastA}</p>${maySec.replace('<section>','<section style="margin-top:26px">')}${sec('What it did',acts(1,4),'','See all')}${off}`);
SC.acD=()=>deskA('Agents',btn('All agents','sm'),`<h1 class="lt">Claude</h1><p class="hs i2">${sinceA}. ${lastA}</p><div style="display:grid;grid-template-columns:620px 1fr;gap:80px"><div><div class="sh" style="margin-bottom:14px"><h2 class="t3">What it did</h2><a class="d m lk">See all${ic('right',14)}</a></div>${acts(0,5)}</div><div>${maySec.replace('<section>','<section style="margin-top:0">')}${off}</div></div>`);
SC.apM=()=>sheetA(SC.acM(),520,`<h2 class="t1" style="margin-bottom:6px">What Claude may do</h2>${PERM.map(([a,b],i)=>row(`<div class="g" style="padding:4px 0"><p class="b">${a}</p><p class="s i2">${b}</p></div>${sw(i<2,a)}`,'r72')).join('')}<p class="d i2" style="margin:14px 0 20px">Claude loses it as soon as you save. To give it back, connect Claude again.</p>${btn('Save','p','width:100%')}`,'<span class="d m">Cancel</span><span></span><span></span>');
const bye=['Disconnect Claude?','Claude loses access at once. What it changed and logged stays, and you can still undo its changes in the plan history.'];
SC.adM=()=>sheetA(SC.acM(),268,`<h2 class="t1">${bye[0]}</h2><p class="d i2" style="margin:8px 0 22px">${bye[1]}</p>${btn('Disconnect','dg','width:100%')}`,'<span class="d m">Cancel</span><span></span><span></span>');
const dialogA=(under,body,st='')=>`<div style="height:900px;overflow:hidden">${under}</div><div class="scrim" style="position:fixed;z-index:8"></div><div role="dialog" aria-label="Dialog" style="position:fixed;z-index:9;left:480px;width:480px;top:50%;transform:translateY(-50%);background:var(--raised);border-radius:28px;padding:24px 20px;${st}">${body}</div>`;
SC.adD=()=>dialogA(SC.acD(),`<h2 class="t1">${bye[0]}</h2><p class="d i2" style="margin:8px 0 22px">${bye[1]}</p><div style="display:flex;gap:10px">${btn('Cancel','','flex:1')}${btn('Disconnect','dg','flex:1')}</div>`);
SC.saM=()=>SC.seM().replace('Settings</h1>',`$&<div class="gr">${go('Agents','2 connected')}</div>`);

// ---- Plan history and a past workout ----
const HA=[['Claude changed Day C','Barbell squat instead of leg press. Lat pulldown rest 1:30, was 2:00. Plank 1 set, was 2.',CH[0].why,'Today, 14:10'],['You changed Romanian deadlift in Day B','Weight 75 kg, was 72.5.','','Today, 12:20'],['Claude changed Day A','Triceps pushdown and dumbbell row are now a superset.',CH[1].why,'Yesterday, 19:32'],['Claude changed Day B','Rowing rest 1:00, was 1:30.',CH[2].why,'13 Dec'],["You changed the plan's settings",'','','9 Dec'],['You undid a change','','','2 Dec'],['You created the plan','','','28 Sep']];
const histA=HA.map((h,i)=>row(`<div class="g" style="padding:12px 0"><p class="b m">${h[0]}</p>${h[1]?`<p class="d">${h[1]}</p>`:''}${h[2]?`<p class="d i2" style="margin-top:4px">${quote(h[2])}</p>`:''}<p class="s i2" ${h[2]?'style="margin-top:4px"':''}>${h[3]}</p></div>${i<6?btn('Undo','sm'):''}`,'r72')).join('');
SC.haM=()=>phone('Plan',btn(ic('back',22),'ic k l','','Back to plan'),`<h1 class="lt">Plan history</h1><p class="d i2" style="margin-bottom:14px">Three-day strength</p>${histA}`);
SC.haD=()=>deskA('Plan',btn('Back to plan','sm'),`<h1 class="lt">Plan history</h1><p class="hs i2">Three-day strength</p><div style="width:760px">${histA}</div>`);
const at=(n,w)=>FULL.L.find(l=>l.n===n).pts.find(p=>p.w===w).sets;
const pastBody=`<p class="d i2">${SAID.length} sets, ${S11.ton.toFixed(1)} tonnes</p><p class="d m" style="margin-bottom:14px">Logged by Claude</p>${['Leg press','Lat pulldown'].map((n,k)=>`<h2 class="b x" style="margin:${k?24:4}px 0 4px">${n}</h2>${at(n,10).map((s,i)=>setRow([s.join(' × '),at(n,9)[i].join(' × '),2],i)).join('')}`).join('')}<h2 class="b x" style="margin:24px 0 4px">Plank</h2>${['50 s','50 s'].map((s,i)=>setRow([s,'45 s',2],i)).join('')}${tail([['Delete this workout',1]])}`;
SC.paM=()=>sheetA(dictated(SC.pM_Wall),730,pastBody,'<span></span><b class="c">Day C, 11 December</b><a class="b m r">Close</a>').replace('shh"','shh" style="grid-template-columns:50px 1fr 50px"');
SC.paD=()=>dialogA(withAgents(dictated(SC.pD_Wall)),`<div class="shh" style="margin-top:-8px"><span></span><b class="c">Day C, 11 December</b><a class="b m r">Close</a></div>${pastBody}`);

// ---- About you (coach design, 2026-12-29) ----
const AB=[['Goal','Get stronger, and do ten pull-ups by summer.','Claude, today'],['Experience','Two years in the gym, on and off. Squats about 90 kg for 6.','Claude, today'],['Days and time','Three days a week, 45 minutes at most.','You, 9 December'],['Where you train','A full gym. The leg press is always taken on Friday evenings.','Claude, today'],['Likes and dislikes','Likes rowing. No burpees.','Claude, 28 November']];
const LIM=['Pain and limits','The right wrist gets sore in long planks.','Claude, today'];
const introB='What your agents know about you, so you never have to say it twice. Change or clear anything.';
const ask={Goal:'What do you want from training?',Experience:'How long have you trained, and what do you lift?','Days and time':'Which days, and for how long?','Where you train':'A gym, or at home? What is there?','Likes and dislikes':'What do you enjoy? What will you never do?'};
// "New" stands before the writer until the person has opened the page.
const byline=(by,fresh)=>`<p class="s i2" style="margin-top:4px">${fresh&&by==='Claude, today'?'<b class="x" style="color:var(--ink);margin-right:8px">New</b>':''}${by}</p>`;
const ans=(m,[h,t,by],empty,fresh)=>`<div class="row" style="align-items:${m?'center':'baseline'};padding:${m?14:18}px 0"><div class="g" ${m?'':'style="display:grid;grid-template-columns:200px 1fr;gap:20px"'}><h2 class="d i2">${h}</h2><div>${empty?`<p class="b i2" style="margin-top:${m?2:0}px">${ask[h]}</p>`:`<p class="b" style="line-height:24px;margin-top:${m?2:0}px">${t}</p>${byline(by,fresh)}`}</div></div>${m?ic('right',16):btn(empty?'Write':'Change','sm','',`${empty?'Write':'Change'}: ${h}`)}</div>`;
const answers=(m,empty,fresh)=>`<div>${AB.map(a=>ans(m,a,empty,fresh)).join('')}</div>`;
const askLimits='Does anything hurt? Is there something you should avoid?';
// on: false, true or 'empty' (switched on, nothing written yet)
const limits=(m,on,fresh)=>`<section style="margin-top:${m?30:0}px"><h2 class="t3" style="margin-bottom:10px">Pain and limits</h2><div class="gr" style="margin-bottom:12px">${row(`<div class="g"><p class="b">Keep pain and limits</p><p class="s i2">Health data, such as an injury. Agents you connect can read it, so the company behind them receives it. Turning this off deletes it here, not what they already received.</p></div>${sw(!!on,'Keep pain and limits')}`,'r72')}${on?row(`<div class="g">${on==='empty'?`<p class="b i2" style="line-height:24px">${askLimits}</p>`:`<p class="b" style="line-height:24px">${LIM[1]}</p>${byline(LIM[2],fresh)}`}</div>${ic('right',16)}`,'r72'):''}</div></section>`;
const start=`<p class="d i2" style="margin-top:4px">Ask your agent to create a program. It asks you about these and saves what you agree to. You can also write them yourself.</p>`;
const abM=(on,empty,fresh)=>phone('Settings',btn(ic('back',22),'ic k l','','Back to Settings'),`<h1 class="lt">About you</h1>${empty?start:`<p class="d i2" style="margin-top:4px">${introB}</p>`}<div style="margin-top:10px">${answers(1,empty,fresh)}</div>${limits(1,on,fresh)}`);
const abD=(on,empty,fresh)=>deskA('Settings',btn('Back to Settings','sm'),`<h1 class="lt">About you</h1><div style="max-width:640px;margin-bottom:14px">${empty?start:`<p class="d i2" style="margin-top:4px">${introB}</p>`}</div><div style="display:grid;grid-template-columns:680px 1fr;gap:80px"><div>${answers(0,empty,fresh)}</div><div style="padding-top:14px">${limits(0,on,fresh)}</div></div>`);
SC.abM=()=>abM(true);SC.abD=()=>abD(true);SC.abeM=()=>abM(false,1);SC.abeD=()=>abD(false,1);
SC.ablM=()=>abM('empty');SC.ablD=()=>abD('empty');SC.abnM=()=>abM(true,0,1);SC.abnD=()=>abD(true,0,1);
const box=t=>`<div role="textbox" aria-label="Goal" aria-multiline="true" tabindex="0" style="min-height:112px;border-radius:12px;background:var(--raised);box-shadow:inset 0 0 0 1px var(--mark2);padding:12px 14px;font-size:17px;line-height:24px">${t}</div>`;
const before=`<div style="display:flex;align-items:center;gap:16px;margin:18px 0 22px"><div class="g" style="flex:1"><p class="s i2">Before Claude changed it today</p><p class="d" style="margin-top:2px">Get stronger.</p></div>${btn('Put back','sm')}</div>`;
SC.abcM=()=>sheetA(SC.abM(),400,`<h2 class="t1" style="margin-bottom:12px">Goal</h2>${box(AB[0][1])}${before}<div style="display:flex;gap:10px">${btn('Clear','','flex:1')}${btn('Save','p','flex:1')}</div>`,'<span class="d m">Cancel</span><span></span><span></span>');
SC.abcD=()=>dialogA(SC.abD(),`<h2 class="t1" style="margin-bottom:12px">Goal</h2>${box(AB[0][1])}${before}<div style="display:flex;gap:10px">${btn('Cancel','','flex:1')}${btn('Clear','','flex:1')}${btn('Save','p','flex:1')}</div>`);
SC.aboM=()=>sheetA(SC.abM(),268,`<h2 class="t1">Delete pain and limits?</h2><p class="d i2" style="margin:8px 0 22px">What is written there is deleted, and your agents can no longer read it. This cannot be undone.</p>${btn('Turn off and delete','dg','width:100%')}`,'<span class="d m">Cancel</span><span></span><span></span>');
// Saving failed: what was typed stays in the field.
const typed='Get stronger, and do twelve pull-ups by June.';
const failed='<p role="alert" class="d" style="margin-top:12px;color:var(--dg)">This could not be saved. Check your connection and try again. What you typed is still here.</p>';
SC.abfM=()=>sheetA(SC.abM(),452,`<h2 class="t1" style="margin-bottom:12px">Goal</h2>${box(typed)}${failed}${before}<div style="display:flex;gap:10px">${btn('Clear','','flex:1')}${btn('Save','p','flex:1')}</div>`,'<span class="d m">Cancel</span><span></span><span></span>');
SC.abfD=()=>dialogA(SC.abD(),`<h2 class="t1" style="margin-bottom:12px">Goal</h2>${box(typed)}${failed}${before}<div style="display:flex;gap:10px">${btn('Cancel','','flex:1')}${btn('Clear','','flex:1')}${btn('Save','p','flex:1')}</div>`);
// A clash: Claude saved the goal while the person had the older one open, which is what the page behind still shows.
const older=f=>{const now=AB[0];AB[0]=['Goal','Get stronger.','You, 9 December'];const h=f();AB[0]=now;return h};
const clash=`<h2 class="t1">Goal</h2><p role="alert" class="d" style="margin:8px 0 20px">Claude changed this while you were writing. Which one do you want to keep?</p><h3 class="d i2">Saved now</h3><p class="b" style="line-height:24px;margin-top:2px">${AB[0][1]}</p><p class="s i2" style="margin-top:4px">${AB[0][2]}</p><h3 class="d i2" style="margin:20px 0 6px">Yours, not saved</h3>${box('Get stronger, and squat 100 kg.')}<div style="display:flex;gap:10px;margin-top:22px">${btn('Keep saved text','','flex:1;padding:0')}${btn('Save mine','','flex:1;padding:0')}</div>`;
SC.abxM=()=>sheetA(older(SC.abM),512,clash,'<span></span><span></span><span></span>');
SC.abxD=()=>dialogA(older(SC.abD),clash);
// No connection: nothing of the page is kept on the device, so there is nothing to show.
const gone=`<h2 class="t1">Could not reach GymTracker</h2><p class="i2" style="line-height:22px;margin:8px 0 24px">Check your connection and try again. About you is not kept on this device.</p>${btn('Try again','p')}`;
SC.aboffM=()=>phone('Settings',btn(ic('back',22),'ic k l','','Back to Settings'),`<h1 class="lt">About you</h1><div style="height:470px;display:grid;align-content:center">${`<div>${gone}</div>`}</div>`);
SC.aboffD=()=>deskA('Settings',btn('Back to Settings','sm'),`<h1 class="lt">About you</h1><div style="max-width:640px;margin-top:40px">${gone}</div>`);
// The ways in
const UP='Updated by Claude';
const two=(up='')=>`<div class="gr">${go('About you',up)}${go('Agents','2 connected')}</div>`;
const sbM=up=>SC.seM().replace('Settings</h1>',`$&${two(up)}`);
const sbD=up=>withAgents(SC.seD()).replace('<div><h2',`<div><div class="gr">${go('About you',up)}</div><h2`);
SC.sbM=()=>sbM('');SC.sbD=()=>sbD('');SC.sbuM=()=>sbM(UP);SC.sbuD=()=>sbD(UP);
const know=(up='')=>sec('About you',`<div style="display:flex;align-items:center;justify-content:space-between"><a class="d m lk" style="min-height:44px">See what they know${ic('right',14)}</a><p class="d i2">${up}</p></div>`,'Your goal, your days and what you like. Agents read it so you never have to say it twice.');
SC.abaD=()=>SC.agD().replace(more,know()+more);SC.abaM=()=>SC.agM().replace(more,know()+more);
// Claude has just saved answers: the section says so, and the activity never says which answer.
const told=f=>{log[0].unshift(['Sent answers for About you','','14:12']);const h=f();log[0].shift();return h.replace('Last used today, 14:10','Last used today, 14:12').replace(more,know(UP)+more)};
SC.abuM=()=>told(SC.agM);SC.abuD=()=>told(SC.agD);
// The first thing to say is what a new person wants: a program.
const make=m=>`<div class="row" style="gap:${m?16:28}px;padding:${m?14:20}px 0"><div style="width:${m?92:146}px;flex:none;display:flex;gap:${m?4:7}px">${['Barbell_Squat','Romanian_Deadlift','Wide-Grip_Lat_Pulldown'].map(p=>pic(p,m?28:44)).join('')}</div><div class="g"><p class="b m" style="line-height:23px">${quote('Create a program for me.')}</p><p class="d i2" style="margin-top:4px">It asks about your goal, your days and what you like. Then it makes a plan with you.</p></div></div>`;
SC.aecM=()=>SC.aeM().replace(says(1),make(1)+says(1));
SC.aecD=()=>SC.aeD().replace(says(0),make(0)+says(0));
Object.assign(window,{withAgents,sheetA,dialogA}); // for open.js
}
