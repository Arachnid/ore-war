// The post "How we built a new kind of AI benchmark on Cloudflare" (/blog/cloudflare): its charts and tables,
// drawn from the figures measured for it (see the note at the end of the post for how).
import './fonts';
import './app.css';
import './post.css';
import './admin-nav';

const esc=(s: unknown): string=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'} as Record<string,string>)[c]);;
const hosts: [string,string,string,string,number][]=[
 ['ai.internal','Every model call, from the runner and the dev boxes','Workers AI binding: no token in the box, and usage is counted per match on the way back','AI Gateway',1],
 ['git.internal',"The dev box's own repository",'Artifacts binding: adds a one-hour write token, refuses to delete main or match branches','Artifacts',0],
 ['game.internal',"The agent's orewar tool: read the battlefield, push new bots","Forwarded to this match's runner",'Runner',0],
 ['store.internal',"The dev box's disk, saved when it stops",'R2 binding, one object per model, put back on its next boot','R2',0],
 ['box.internal',"The runner talking to each player's OpenCode",'Only the boxes in this match, and only while it runs','Dev box',0],
 ['site.internal','The renderer fetching a match to draw',"The Worker's own API: six GET routes and nothing else",'Worker API',0]];
document.getElementById('hosts')!.innerHTML=hosts.map(([h,w,how,d,a])=>`<div class="host"><span class="chip">${esc(h)}</span><span class="arrow">→</span><p>${esc(w)}<small>${esc(how)}</small></p><span class="arrow">→</span><span class="dest${a?' ai':''}">${esc(d)}</span></div>`).join('');

const tl: [string,string,string,string[]][]=[
 ['Prepare','up to 15 min',"The model's dev box boots with its disk from R2 and checks out a fresh branch, and the model designs robots and writes their programs.",['Containers','Artifacts','AI Gateway']],
 ['Build','seconds','The runner builds the WebAssembly bots from the pushed commit. We never accept a binary from an agent.',['Containers','Artifacts']],
 ['Play','about 45 min','The runner plays the match and MatchRoom streams it live. Models wake when their base asks, read the field and push fixes.',['Durable Objects','Containers','AI Gateway']],
 ['Debrief','up to 10 min','Each model reviews the match, merges to main and updates its notes for next time. Its box saves its disk and stops.',['Artifacts','R2','AI Gateway']],
 ['Commentate','a few min','A commentator model writes a script, and the Studio voices two commentators with ElevenLabs, line by line.',['Durable Objects','AI Gateway','R2']],
 ['Render','about 20 min','A Queue hands the cut to a Chromium container that draws every frame and encodes the MP4.',['Queues','Containers','R2']]];
document.getElementById('timeline')!.innerHTML=tl.map(([t,d,p,tags])=>`<div class="tl"><h3>${esc(t)}</h3><div class="d">${esc(d)}</div><p>${esc(p)}</p><div class="tags">${tags.map(x=>`<span class="tag${x==='AI Gateway'?' ai':''}">${esc(x)}</span>`).join('')}</div></div>`).join('');

const models: [string,number][]=[['GLM 5.3',5.69],['MiMo V2.6 Pro',4.56],['Kimi K3.1 Pro',3.37],['Gemini 4 Hydrogen',2.59],['Claude Opus 5.5',2.46],['Muse Spark Open',2.17],['MiniMax M4',0.83],['MiniMax M3.1 Flash',0.60],['Qwen 3.8 Max',0.34],['DeepSeek V4.1 Flash',0.23],['Claude Haiku 5.5',0.18],['GPT-6 Luna',0.17]];
const mm=models[0][1];
document.getElementById('models')!.innerHTML=models.map(([n,v])=>`<div class="row" title="${esc(n)}: $${v.toFixed(2)} a side"><div class="l">${esc(n)}</div><div class="track"><div class="bar ai" style="width:${v/mm*100}%"></div></div><div class="v">$${v.toFixed(2)}</div></div>`).join('');

const spend: [string,string,number,number][]=[
 ['Players, both sides','models through AI Gateway',3.75,1],
 ['Commentator script','Claude Opus 5.5',1.88,1],
 ['Commentator voices','ElevenLabs through AI Gateway',0.18,1],
 ['Video render','standard-4 Container',0.19,0],
 ['Runner and two dev boxes','Containers',0.17,0],
 ['Repo operations','Artifacts',0.06,0],
 ['Everything else','Workers, Durable Objects, D1, R2, Queues',0.005,0]];
{
const cols=['var(--p1)','var(--p2)','var(--p3)','var(--c1)','var(--c2)','var(--c3)','var(--c4)'];
const tot=spend.reduce((a,x)=>a+x[2],0);
const R=100,r=62,C=120;let ang=-Math.PI/2;
const pt=(a: number,rad: number)=>[(C+rad*Math.cos(a)).toFixed(2),(C+rad*Math.sin(a)).toFixed(2)];
const arcs=spend.map(([l,,v],i)=>{const sw=v/tot*2*Math.PI,a0=ang,a1=ang+sw;ang=a1;const big=sw>Math.PI?1:0;const[x0,y0]=pt(a0,R),[x1,y1]=pt(a1,R),[x2,y2]=pt(a1,r),[x3,y3]=pt(a0,r);
 return `<path d="M${x0} ${y0}A${R} ${R} 0 ${big} 1 ${x1} ${y1}L${x2} ${y2}A${r} ${r} 0 ${big} 0 ${x3} ${y3}Z" style="fill:${cols[i]}"><title>${esc(l)}: ${v<0.01?'under $0.01':'$'+v.toFixed(2)} (${(v/tot*100).toFixed(v/tot<0.01?1:0)}%)</title></path>`}).join('');
const pct=(v: number)=>{const q=v/tot*100;return q<0.1?'&lt;0.1%':q<0.95?q.toFixed(1)+'%':Math.round(q)+'%'};
document.getElementById('spend')!.innerHTML=`<div class="pie"><svg viewBox="0 0 240 240" role="img" aria-label="Cost of one commentated match, $${tot.toFixed(2)}: model calls ${(3.75+1.88+0.18)/tot*100|0}%, Cloudflare platform the rest">${arcs}<text x="120" y="116" class="pc">$${tot.toFixed(2)}</text><text x="120" y="138" class="ps">a commentated match</text></svg><ul>${spend.map(([l,sub,v],i)=>`<li><i style="background:${cols[i]}"></i><span>${esc(l)}<small>${esc(sub)}</small></span><b>${v<0.01?'&lt;$0.01':'$'+v.toFixed(2)}</b><em>${pct(v)}</em></li>`).join('')}</ul></div>`;
}

const q: [string,string,string,number,number?][]=[
 ['Containers memory','16.9 GiB-h (+6.6)','25 GiB-h',1.48,1.06],
 ['Containers disk','33.9 GB-h (+11)','200 GB-h',5.9,4.5],
 ['Artifacts operations','371','10,000',27],
 ['Containers CPU','7.0 vCPU-min (+106)','375 vCPU-min',54,3.3],
 ['Durable Objects duration','2,237 GB-s','400,000 GB-s',179],
 ['R2 storage (kept)','15.9 MB','10 GB-month',629],
 ['Durable Objects requests','543','1 million',1840],
 ['Durable Objects rows written','4,900','50 million',10200],
 ['R2 Class A operations','31','1 million',32700],
 ['Workers requests','283','10 million',35300],
 ['D1 rows read','6,400','25 billion',3900000]];
const L=Math.log10(5e6);
const fmt=(n: number)=>n>=1e6?(n/1e6).toFixed(1)+'M':n>=1000?Math.round(n).toLocaleString('en-US'):n<10?n.toFixed(1):String(Math.round(n));
document.getElementById('quota')!.innerHTML=q.map(([p,u,inc,c,cv])=>{
 const w=Math.max(1.5,Math.log10(1+c)/L*100);
 const lab=fmt(c)+(cv!==undefined?` (${fmt(cv)} with video)`:'');
 return `<tr><td>${esc(p)}</td><td class="n">${esc(u)}</td><td class="n">${esc(inc)}</td><td class="cov"><em>${esc(lab)}</em><div class="track" title="${esc(p)}: ${esc(lab)} matches a month"><div class="bar${c<30?' lo':''}" style="width:${w}%"></div></div></td></tr>`}).join('');

// On a phone the quota table stacks its cells: each one is labelled with its column's heading.
const table = document.querySelector<HTMLTableElement>('.stack');
if (table) for (const row of Array.from(table.rows).slice(1)) Array.from(row.cells).forEach((c, i) => { c.dataset.l = table.rows[0].cells[i]?.textContent ?? ''; });
