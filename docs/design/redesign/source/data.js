// Invented training data, 28 September to 16 December 2026, and everything derived from it.
const N=null,W=['28 Sep','5 Oct','12 Oct','19 Oct','26 Oct','2 Nov','9 Nov','16 Nov','23 Nov','30 Nov','7 Dec','14 Dec'];
const RAW=[
['Barbell squat','Barbell_Squat','Quads',0,6,8,'bar',[75,75,77.5,80,80,82.5,82.5,85,87.5,87.5,90,90]],
['Romanian deadlift','Romanian_Deadlift','Hamstrings',1,6,8,'bar',[62.5,65,65,67.5,67.5,70,70,N,72.5,75,75,N]],
['Bench press','Barbell_Bench_Press_-_Medium_Grip','Chest',0,6,8,'bar',[45,45,47.5,47.5,50,50,50,50,52.5,52.5,55,55]],
['Leg press','Leg_Press','Quads',2,12,15,'bar',[100,105,110,110,115,120,N,120,125,125,130,N]],
['Lat pulldown','Wide-Grip_Lat_Pulldown','Back',2,6,8,'bar',[40,40,42.5,42.5,45,45,N,47.5,47.5,50,50,N]],
['Bent-over row','Bent_Over_Barbell_Row','Back',0,6,8,'bar',[40,40,42.5,42.5,42.5,45,45,45,45,47.5,47.5,47.5]],
['Cable row','Seated_Cable_Rows','Back',0,12,15,'bar',[35,35,35,37.5,37.5,40,40,40,40,42.5,42.5,42.5]],
['Shoulder press','Dumbbell_Shoulder_Press','Shoulders',1,12,15,'db',[12,12,12,14,14,14,14,N,14,16,16,N]],
['Triceps pushdown','Triceps_Pushdown','Arms',0,12,15,'bar',[17.5,17.5,20,20,20,22.5,22.5,22.5,22.5,25,25,25]],
['Dumbbell row','One-Arm_Dumbbell_Row','Back',0,10,12,'db',[18,18,20,20,20,22,22,22,22,24,24,24]],
['Face pull','Face_Pull','Shoulders',1,12,15,'bar',[12.5,12.5,15,15,15,17.5,17.5,N,17.5,20,20,N]],
['Lateral raise','Side_Lateral_Raise','Shoulders',1,12,15,'db',[6,6,6,7,7,7,7,N,8,8,8,N]]];
const OTHER={0:[['Warm-up moves',6],['Bike intervals',1]],1:[['Warm-up moves',6],['Side plank',2],['Rowing',4]],2:[['Warm-up moves',6],['Back extension',3],['Plank',2]]};
const dayDone=(w,d)=>RAW.some(r=>r[3]===d&&r[7][w]!==N),dateOf=(w,d)=>new Date(Date.UTC(2026,8,28+7*w+2*d)),fd=x=>x.toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'}).replace('Sept','Sep');
const ALLS=[];W.forEach((_,w)=>[0,1,2].forEach(d=>{if(dayDone(w,d))ALLS.push({w,d,date:dateOf(w,d)})}));
const steps=t=>{const o=[];if(t==='bar')for(let x=10;x<=300;x+=10)o.push(x);else{for(let x=2;x<=10;x+=2)o.push(x);for(let x=15;x<=80;x+=5)o.push(x)}return o};
const epley=(k,r)=>k*(1+r/30),avg=a=>a.reduce((x,y)=>x+y,0)/a.length,sum=a=>a.reduce((x,y)=>x+y,0);
// everything known after the first n workouts
function model(n){const S=ALLS.slice(0,n),has=(w,d)=>S.some(s=>s.w===w&&s.d===d);
 const L=RAW.map(([name,p,m,day,lo,hi,type,kg])=>{const l={n:name,p,m,day,lo,hi,type,pts:[]};let best=0,prev=N,reps=0;const dk=type==='db'?2:kg[0]>=40?5:2.5;
  kg.forEach((k,w)=>{if(k===N||!has(w,day))return;const r=prev===N||k>prev?lo:Math.min(hi,reps+(w===7||w===8?0:1));
   const sets=[[k-2*dk,hi],[k-dk,hi],[k,r]];l.pts.push({w,date:dateOf(w,day),k,r,sets,pb:best>0&&k>best,res:prev===N?N:k>prev||r>reps?'up':'same',e:Math.round(epley(k,r)*10)/10,vol:sum(sets.map(s=>s[0]*s[1]))});best=Math.max(best,k);prev=k;reps=r});
  if(l.pts.length){const a=l.pts[0],z=l.pts.at(-1);l.first=a.k;l.now=z.k;l.r=z.r;l.pc=Math.round((z.e/a.e-1)*100);const st=steps(type);l.won=st.filter(x=>x>l.first&&x<=best).map(x=>({x,date:l.pts.find(q=>q.k>=x).date}));l.next=st.find(x=>x>best);l.far=st.find(x=>x>l.next);const from=Math.max(l.first,...st.filter(x=>x<=best));l.f=(best-from)/(l.next-from);l.togo=l.next-best;
   const rec=l.pts.slice(-8),pace=rec.length>3?(rec.at(-1).k-rec[0].k)/(rec.at(-1).w-rec[0].w):0;l.weeks=pace>0?Math.ceil(l.togo/pace):N}return l}).filter(l=>l.pts.length);
 const setsOf=s=>[...L.filter(l=>l.day===s.d).flatMap(l=>{const q=l.pts.find(x=>x.w===s.w);return q.sets.map((z,i)=>({n:l.n,t:`${z[0]} kg × ${z[1]}`,pb:q.pb&&i===2}))}),...OTHER[s.d].flatMap(([n,c])=>Array.from({length:c},()=>({n,t:''})))];
 S.forEach(s=>{s.sets=setsOf(s);s.ton=sum(L.filter(l=>l.day===s.d).map(l=>l.pts.find(x=>x.w===s.w).vol))/1000});
 const main=['Barbell squat','Bench press','Bent-over row','Cable row'].map(x=>L.find(l=>l.n===x)).filter(Boolean);
 const enough=main.every(l=>l.pts.length>=6),base=l=>avg(l.pts.slice(0,3).map(q=>q.e));
 const index=enough?W.map((_,w)=>({w,v:avg(main.map(l=>avg(l.pts.filter(q=>q.w<=w).slice(-3).map(q=>q.e))/base(l)))*100-100})):[];
 const str=enough?Math.round(avg(main.map(l=>avg(l.pts.slice(-3).map(q=>q.e))/base(l)))*100-100):N;
 const wn=[1,5,10,25,50],tn=[10,25,50,100,200],ton=sum(S.map(s=>s.ton));
 const workPl={won:wn.filter(x=>x<=n),next:wn.find(x=>x>n)},tonPl={won:tn.filter(x=>x<=ton),next:tn.find(x=>x>ton)};
 const frac=(v,a,b)=>(v-a)/(b-a);workPl.f=frac(n,workPl.won.at(-1)||0,workPl.next);tonPl.f=frac(ton,tonPl.won.at(-1)||0,tonPl.next);
 return {n,S,L,main,index,str,ton,sets:sum(S.map(s=>s.sets.length)),pb:sum(L.map(l=>l.pts.filter(q=>q.pb).length)),up:sum(L.map(l=>l.pts.filter(q=>q.res==='up').length)),workPl,tonPl,plates:sum(L.map(l=>l.won.length))+workPl.won.length+tonPl.won.length}}
const FULL=model(ALLS.length),ini=n=>n.split(/[ -]/).map(x=>x[0]).join('').slice(0,2).toUpperCase();
// the workout planned for today
const TODAY=[{n:'Warm-up',p:'Band_Pull_Apart',a:'6 quick moves',b:'8 min',w:1},{n:'Romanian deadlift',p:'Romanian_Deadlift',a:'75 × 7',b:'75 × 8'},{n:'Shoulder press',p:'Dumbbell_Shoulder_Press',a:'16 × 13',b:'16 × 14'},{n:'Face pull',p:'Face_Pull',a:'20 × 13',b:'20 × 14',g:1},{n:'Lateral raise',p:'Side_Lateral_Raise',a:'8 × 14',b:'8 × 15',g:1},{n:'Side plank',p:'Plank',a:'35 s',b:'35 s'},{n:'Rowing',p:'Rowing_Stationary',a:'250 m',b:'250 m'}];
