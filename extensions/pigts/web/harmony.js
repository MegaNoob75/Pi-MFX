/* Harmony/technique page. The service owns evidence, timing and saved results. */
(() => {
    "use strict";
    const bridge=window.pigtsSetupBridge,lab=window.pigtsLabBridge,pages=window.pigtsPages,$=id=>document.getElementById(id),ns="http://www.w3.org/2000/svg";
    const names=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
    let snapshot=bridge.getState(),catalog=null,options=null,preview=null,session=null,profile="",busy=false,previewIndex=0,generation=0,boot="",sequence=0,ended="",audio=null,voices=new Set(),diagramKey="";
    const page=pages.page("harmony");
    page.innerHTML=`<div class="gts-context"><span id="harmony-context">Uses your shared Lab tuning, key and neck range.</span><button id="harmony-edit" type="button" class="secondary">Edit training pattern</button></div>
      <div class="harmony-pathways" id="harmony-pathways" aria-label="Learning pathways"></div><div class="card"><span class="eyebrow">CHOOSE YOUR NEXT STEP</span><div id="harmony-lessons" class="harmony-lessons"></div><h3 id="harmony-title">Harmony & Technique</h3><p id="harmony-instructions"></p>
      <div class="lab-controls" id="harmony-options"><label>Chord quality<select id="harmony-quality"></select></label><label>Verification<select id="harmony-verification"><option value="notes">Pick chord tones one at a time</option><option value="strum">Strum the requested chord</option></select></label><label>Progression<select id="harmony-progression"><option value="IviIVV">I–vi–IV–V · diatonic qualities</option><option value="IIVV">I–IV–V · diatonic qualities</option><option value="iiVI">ii–V–I · seventh chords</option><option value="one">One chord · selected quality</option></select></label><label>String set<select id="harmony-position"><option value="any">All selected strings</option><option value="low">Low three</option><option value="middle">Middle three</option><option value="high">High three</option></select></label><label>Starting inversion<select id="harmony-inversion"><option value="0">Root in bass</option><option value="1">1st inversion</option><option value="2">2nd inversion</option></select></label><label>Mode<select id="harmony-mode"><option value="wait">Wait for target</option><option value="timed">Engine-timed notes</option></select></label><label>Repeats<select id="harmony-repeats"><option>1</option><option selected>2</option><option>4</option><option>8</option></select></label><label>Time goal<select id="harmony-duration"><option value="0">Whole study · no time limit</option><option value="60">1 minute</option><option value="120">2 minutes</option><option value="300">5 minutes</option></select></label></div>
      <details><summary>Intonation & articulation targets</summary><div class="lab-controls"><label>Bend target<select id="harmony-bend"><option value="1">Half-step</option><option value="2">Whole-step</option></select></label><label>Hold<select id="harmony-holdMs"><option value="200">200 ms</option><option value="350">350 ms</option><option value="500">500 ms</option><option value="800">800 ms</option></select></label><label>Vibrato width<select id="harmony-vibratoWidth"><option value="25">±25 cents</option><option value="35">±35 cents</option><option value="50">±50 cents</option></select></label><label>Pitch tolerance<select id="harmony-toleranceCents"><option value="15">15 cents</option><option value="25">25 cents</option><option value="35">35 cents</option><option value="50">50 cents</option></select></label><label>Double-stop interval<select id="harmony-doubleInterval"><option value="thirds">Thirds</option><option value="sixths">Sixths</option></select></label></div></details>
      <label class="toggle"><input id="harmony-click" type="checkbox">Use Pi-MFX click (shared Lab BPM)</label><p class="muted">Chord quality applies to one-chord studies, triads, inversions and dyads. Named progressions use their diatonic qualities. Chord and continuous-pitch targets use wait mode; timed mode grades individual notes.</p>
      <div class="actions"><button id="harmony-chord-practice" type="button" class="secondary">Practise chord progressions</button><button id="harmony-start" type="button">Start training</button><button id="harmony-stop" type="button" class="secondary" hidden>Finish training</button><button id="harmony-demo" type="button" class="secondary">Hear this target</button><label>Example style<select id="harmony-demo-style"><option value="picked">Picked notes</option><option value="strum">Gentle strum</option></select></label><button id="harmony-records" type="button" class="secondary">View progress</button></div><p id="harmony-ready" class="muted"></p></div>
      <section class="card harmony-workspace"><div class="harmony-live" aria-live="polite"><span id="harmony-status" class="eyebrow">READY WHEN YOU ARE</span><h3 id="harmony-prompt">Choose a pathway</h3><p id="harmony-feedback"></p><p id="harmony-heard" class="muted"></p><progress id="harmony-progress" max="1" value="0"></progress><p id="harmony-counters" class="muted"></p></div><div class="harmony-chart"><svg id="harmony-diagram" role="img" aria-label="Suggested chord or target positions"></svg><div><p id="harmony-diagram-label"></p><p id="harmony-gate" class="harmony-gate"></p><div class="actions"><button id="harmony-prev" type="button" class="secondary">Previous target</button><button id="harmony-next" type="button" class="secondary">Next target</button></div><p class="muted">X = omitted course; O = open. Frets are above the capo. Diagrams suggest positions; sound cannot prove finger placement or that every string rang.</p></div></div></section>
      <section id="harmony-result" class="card" hidden><h3>Session result</h3><p id="harmony-result-copy"></p><form id="harmony-review"><span class="eyebrow">YOUR HANDS · YOUR ASSESSMENT</span><p class="muted">Optional: rate what the audio cannot establish. These ratings stay separate from detected results.</p><div class="lab-controls"><label>Clean execution<select id="review-clean"></select></label><label>Relaxed hands<select id="review-relaxed"></select></label><label>Muting control<select id="review-muting"></select></label></div><button type="submit">Save self-assessment</button><p id="harmony-review-status" role="status"></p></form></section><p id="harmony-message" role="status" class="lab-message"></p>`;
    const progress=document.createElement("section"); progress.className="card";
    progress.innerHTML=`<span class="eyebrow">HARMONY & TECHNIQUE</span><h3>Build reliable skills</h3><div id="harmony-stats" class="stats-grid"></div><p id="harmony-stats-note" class="muted"></p><div id="harmony-skill-stats"></div><h3>Recent training</h3><div id="harmony-history"></div><button type="button" id="harmony-refresh" class="secondary">Refresh training progress</button>`;
    pages.registerProgress("harmony",progress,"Harmony & Technique");
    const fields=["quality","verification","progression","position","inversion","mode","repeats","duration","bend","holdMs","vibratoWidth","doubleInterval","toleranceCents"];
    const numbers=new Set(["inversion","repeats","duration","bend","holdMs","vibratoWidth","toleranceCents"]);
    const text=(id,value)=>{if($(id).textContent!==String(value))$(id).textContent=String(value);};
    const active=()=>!!session?.active;
    const msg=value=>text("harmony-message",value || "");
    function controls() {
        const locked=!catalog || busy || !!snapshot?.practice?.active || active();
        for(const input of page.querySelectorAll("#harmony-options select,details select,#harmony-click,#harmony-lessons button,#harmony-pathways button"))input.disabled=locked;
        $("harmony-chord-practice").disabled=locked; $("harmony-start").disabled=locked || !preview || !lab.getConfig(); $("harmony-start").hidden=active(); $("harmony-stop").hidden=!active(); $("harmony-stop").disabled=busy;
        $("harmony-demo").disabled=locked || !preview; $("harmony-prev").disabled=$("harmony-next").disabled=locked || !preview;
    }
    async function run(work) { if(busy)return;busy=true;window.dispatchEvent(new CustomEvent("pigts:arcade-busy",{detail:true}));controls();msg("");try{await work();}catch(error){msg(error.message);}finally{busy=false;window.dispatchEvent(new CustomEvent("pigts:arcade-busy",{detail:false}));controls();} }
    function fill() {
        for(const field of fields){ const select=$("harmony-"+field);if(![...select.options].some(item=>item.value===String(options[field])))select.add(new Option(String(options[field]),options[field]));select.value=options[field]; }
        $("harmony-click").checked=options.click;
        const pathway=Object.keys(catalog.pathways).find(key=>catalog.pathways[key].includes(options.family));
        for(const button of $("harmony-pathways").children)button.setAttribute("aria-pressed",String(button.dataset.pathway===pathway));
        $("harmony-lessons").replaceChildren();
        for(const id of catalog.pathways[pathway]){const item=catalog.families.find(f=>f.id===id),button=document.createElement("button");button.type="button";button.textContent=item.name;button.setAttribute("aria-pressed",String(id===options.family));button.addEventListener("click",()=>run(()=>save({family:id})));$("harmony-lessons").append(button);}
        const family=catalog.families.find(f=>f.id===options.family);text("harmony-title",family.name);text("harmony-instructions",family.instructions);controls();
    }
    async function save(patch={}){const result=await bridge.call("harmony/settings",{settings:{...options,...patch}});options=result.settings;session=null;previewIndex=0;$("harmony-result").hidden=true;fill();await refreshPreview();}
    async function refreshPreview(){
        if(!catalog || snapshot?.practice?.active || active())return;
        const id=++generation;
        try{const result=await bridge.call("harmony/preview");if(id!==generation)return;preview=result.plan;previewIndex=Math.min(previewIndex,preview.steps.length-1);diagramKey="";
            text("harmony-ready",`${preview.steps.length} sound targets · ${preview.voicings.length} voicing units · ${preview.settings.mode==="timed" ? `${preview.settings.bpm} BPM, four-beat count-in` : "wait mode"}${preview.steps.some(s=>s.targetKind==="chord") ? " · estimated pitch classes, not full-string verification" : ""}`);
            text("harmony-context",`${preview.settings.instrumentLabel} · ${preview.settings.tuningLabel} · ${preview.rootName} · frets ${preview.settings.fromFret}–${preview.settings.toFret} above capo ${preview.settings.capo}`);render();
        }catch(error){if(id===generation){preview=null;text("harmony-ready",error.message);}}
        controls();
    }
    function svg(tag,attrs,parent){const node=document.createElementNS(ns,tag);for(const[k,v]of Object.entries(attrs))node.setAttribute(k,v);if(parent)parent.append(node);return node;}
    function draw(){
        const plan=session?.plan || preview,target=active()?session.target:plan?.steps[previewIndex];if(!target || !plan)return;
        const cells=target.positions || [{...target.position,midi:target.midi}],count=plan.settings.courses.length;
        const targetColour=document.documentElement.style.getPropertyValue("--gts-note-target").trim()||"#ffdf38";
        const key=JSON.stringify([target.index,cells,plan.settings.handedness,plan.settings.courses,plan.settings.capo,targetColour]);if(key===diagramKey)return;diagramKey=key;
        const rgb=/^#[0-9a-f]{6}$/i.test(targetColour)?targetColour.slice(1).match(/../g).map(v=>parseInt(v,16)):[255,223,56];
        const targetInk=rgb[0]*.299+rgb[1]*.587+rgb[2]*.114>150?"#07131f":"#ffffff";
        const board=$("harmony-diagram"),fretted=cells.filter(c=>c.fret>0),first=fretted.length?Math.max(1,Math.min(...fretted.map(c=>c.fret))):1;
        const span=Math.max(4,Math.max(...cells.map(c=>c.fret))-first+1),width=Math.max(310,count*48+75),height=Math.max(290,span*44+85),left=50,top=55,spacing=(width-90)/Math.max(1,count-1);
        board.setAttribute("viewBox",`0 0 ${width} ${height}`);board.replaceChildren();
        const x=s=>plan.settings.handedness==="left" ? width-50-s*spacing : 50+s*spacing;
        svg("rect",{x:28,y:top-6,width:width-56,height:span*44+12,rx:12,fill:"#152e3c",stroke:"#486778"},board);
        for(let f=0;f<=span;f++){svg("line",{x1:28,x2:width-28,y1:top+f*44,y2:top+f*44,stroke:f===0&&first===1?"#bacbc9":"#57717b","stroke-width":f===0&&first===1?5:2},board);if(f<span){const label=svg("text",{x:17,y:top+f*44+27,fill:"#a7bdcc","font-size":11,"text-anchor":"middle"},board);label.textContent=first+f;}}
        for(let s=0;s<count;s++){
            svg("line",{x1:x(s),x2:x(s),y1:top,y2:top+span*44,stroke:"#b4c9ce","stroke-width":1+(count-s)*.3},board);
            const cell=cells.find(c=>c.string===s),selected=!!cell&&(target.targetKind==="chord"||s===target.position?.string&&cell.fret===target.position?.fret);
            const label=svg("text",{x:x(s),y:28,fill:"#bfd6df","font-size":13,"text-anchor":"middle"},board);label.textContent=cell?"":"×";
            if(cell){
                const y=cell.fret===0?23:top+(cell.fret-first+.5)*44;
                if(selected)svg("circle",{cx:x(s),cy:y,r:21,fill:"none",stroke:"#ffffff","stroke-width":4},board);
                svg(cell.fret===0?"rect":"circle",{cx:x(s),cy:y,r:17,x:x(s)-17,y:y-16,width:34,height:32,rx:7,fill:selected?targetColour:"#f4ca84",stroke:"#10202e","stroke-width":2,opacity:selected?1:.65},board);
                const n=svg("text",{x:x(s),y:y+4,"text-anchor":"middle",fill:selected?targetInk:"#13312d","font-size":12,"font-weight":900},board);n.textContent=cell.fret===0?"O":names[cell.midi%12];
                if(selected){const arrow=svg("text",{x:x(s)+26,y:y+5,fill:"#ffffff","font-size":16,"text-anchor":"middle","aria-hidden":"true"},board);arrow.textContent="◀";}
            }
            const n=svg("text",{x:x(s),y:height-12,"text-anchor":"middle",fill:"#abc2d0","font-size":10},board);n.textContent=count-s;
        }
        const playCells=target.targetKind==="chord"?cells:cells.filter(c=>c.string===target.position?.string&&c.fret===target.position?.fret);
        text("harmony-diagram-label",`PLAY ${target.targetKind==="chord"?"TOGETHER":"NOW"} · ${target.chord || target.note || ""} · ${playCells.map(c=>`String ${count-c.string}: ${c.fret===0?"OPEN":`fret ${c.fret}`}`).join(" + ")} · ${target.targetKind==="chord" ? "Pitch-class estimate" : "Suggested position"}`);
    }
    function render(){
        const s=session,t=active()?s.target:preview?.steps[previewIndex];
        text("harmony-status",s?.active?`${s.simulated?"SIMULATED · ":""}TARGET ${s.index+1}/${s.steps}`:"READY WHEN YOU ARE");
        text("harmony-prompt",s?.active?s.countIn?`Count in · ${s.countIn}`:s.target?.prompt || "Next target":t?.prompt || "Choose a pathway");
        text("harmony-feedback",s?.active?s.feedback:"Review the target, hear its notes, then start when ready.");
        text("harmony-counters",s?`${s.correct} correct · ${s.wrong} retries · ${s.missed} missed · ${s.ungraded} ungraded · ${s.harmony.voicings} verified voicings · ${Math.floor(s.elapsed)} seconds`:"");
        $("harmony-progress").value=s?s.index/s.steps:0;
        const gate=s?.harmony;text("harmony-gate",gate?`${gate.stage}${gate.cents!=null?` · ${Math.round(gate.cents)>0?"+":""}${Math.round(gate.cents)}¢`:""}${gate.cycles?` · ${gate.cycles.toFixed(1)} cycles`:""}${gate.hold?` · ${Math.round(gate.hold*100)}% hold`:""}`:"");
        $("harmony-result").hidden=!s?.result || s.active;
        if(s?.result&&!s.active){const r=s.result;text("harmony-result-copy",`${r.completed?"Completed":r.reason || "Stopped"} · ${r.correct} correct targets · ${r.verifiedVoicings} verified voicings · ${r.changesPerMinute} ${r.verification.startsWith("estimated")?"estimated chord":"arpeggiated voicing"} changes/min. Verification: ${r.verification}. Hand technique remains guided/self-assessed.${r.simulated?" Simulation: no progress saved.":""}`);$("harmony-review").hidden=!!r.simulated;}
        const check=s?.harmony?.chordCheck;
        text("harmony-heard",s?.active&&s.target?.targetKind==="chord" ? window.pigtsChordCheckText(check) : "");
        $("harmony-heard").dataset.check=check?.status||"listening";
        draw();controls();
    }
    function take(next){
        if(next?.kind!=="harmony"||next.profile!==profile)return;
        if(next.id===session?.id&&(next.revision<session.revision||(next.revision===session.revision&&next.frame<session.frame))){if(next.plan&&!session.plan)session.plan=next.plan;return;}
        const changed=next.id!==session?.id;
        session={...next,plan:next.plan||(!changed?session?.plan:null)};
        if(changed){ended="";diagramKey="";silence();text("harmony-review-status","");}
        render();
        if(!next.active&&ended!==next.id){ended=next.id;void lab.restoreClock().catch(error=>msg(error.message));void refreshStats().catch(error=>msg(error.message));void bridge.call("state").catch(()=>{});}
    }
    function silence(){for(const v of voices){try{v.stop();}catch{}}voices.clear();}
    async function demo(){
        if(active()||snapshot?.practice?.active)return;silence();audio=audio||new(window.AudioContext||window.webkitAudioContext)();await audio.resume();
        const t=preview?.steps[previewIndex],notes=t?.chordNotes||[t?.base??t?.midi];
        notes.filter(n=>Number.isFinite(n)).slice(0,12).forEach((midi,i)=>{const voice=window.pigtsGuitarVoice.play(audio,midi,audio.currentTime+.03+i*($("harmony-demo-style").value==="strum"?.035:.35),$("harmony-demo-style").value==="strum"?1.2:.32,snapshot?.appearance||{},snapshot?.detectorConfig?.reference||440);if(voice){voices.add(voice);voice.addEventListener("ended",()=>voices.delete(voice),{once:true});}});
    }
    async function start(){
        silence();await lab.prepare();await save();if(!preview)throw Error("Choose a playable study first.");let id="";
        try{const result=await bridge.call("harmony/start");id=result.practice.id;take(result.practice);if(preview.settings.mode==="timed"||options.click)await lab.clock(preview.settings.bpm,options.click);}
        catch(error){if(id){try{take((await bridge.call("practice/stop",{id})).practice);}catch{}}await lab.restoreClock().catch(()=>{});throw error;}
    }
    async function finish(){if(active())take((await bridge.call("practice/stop",{id:session.id})).practice);await lab.restoreClock();}
    async function refreshStats(){
        const result=await bridge.call("harmony/progress");if(result.profile!==profile)return;const totals=result.totals||{},grid=$("harmony-stats");grid.replaceChildren();
        for(const[label,value]of[["sessions",totals.sessions||0],["correct targets",totals.correct||0],["active minutes",((totals.activeSeconds||0)/60).toFixed(1)],["best streak",totals.bestStreak||0]]){const tile=document.createElement("div"),strong=document.createElement("strong"),span=document.createElement("span");tile.className="stat-tile";strong.textContent=value;span.textContent=label;tile.append(strong,span);grid.append(tile);}
        text("harmony-stats-note",result.error||"Training history keeps 300 sessions; lifetime musical totals remain. Self-assessments are separate from audio evidence. Games stay in Arcade records.");
        const skills=$("harmony-skill-stats");skills.replaceChildren();for(const[id,bucket]of Object.entries(totals.byFamily||{})){const row=document.createElement("div");row.className="skill-stat";const n=document.createElement("span"),v=document.createElement("span");n.textContent=catalog.families.find(f=>f.id===id)?.name||id;v.textContent=`${bucket.sessions} sessions · ${bucket.correct} correct`;row.append(n,v);skills.append(row);}
        const history=$("harmony-history");history.replaceChildren();for(const r of (result.recent||[]).slice().reverse()){const row=document.createElement("div"),left=document.createElement("div"),h=document.createElement("strong"),small=document.createElement("small"),right=document.createElement("span");row.className="history-row";h.textContent=r.title;small.textContent=`${new Date(r.created*1000).toLocaleString()} · ${r.verification} · ${r.review?`self-rated clarity ${r.review.ratings.clean}/5, relaxed ${r.review.ratings.relaxed}/5, muting ${r.review.ratings.muting}/5`:"no self-assessment"}`;right.textContent=`${r.correct} correct · ${r.verifiedVoicings} voicings · ${r.ungraded} neutral`;left.append(h,small);row.append(left,right);history.append(row);}
    }
    $("harmony-edit").addEventListener("click",()=>pages.go("lab"));$("harmony-records").addEventListener("click",()=>pages.showProgress("harmony"));
    $("harmony-start").addEventListener("click",()=>run(start));$("harmony-stop").addEventListener("click",()=>run(finish));$("harmony-demo").addEventListener("click",()=>run(demo));$("harmony-refresh").addEventListener("click",()=>run(refreshStats));
    for(const field of fields)$("harmony-"+field).addEventListener("change",()=>run(()=>save({[field]:numbers.has(field)?Number($("harmony-"+field).value):$("harmony-"+field).value})));
    $("harmony-click").addEventListener("change",()=>run(()=>save({click:$("harmony-click").checked})));
    for(const[id,delta]of[["harmony-prev",-1],["harmony-next",1]])$(id).addEventListener("click",()=>{if(preview&&!active()){previewIndex=(previewIndex+delta+preview.steps.length)%preview.steps.length;diagramKey="";render();}});
    $("harmony-review").addEventListener("submit",event=>{event.preventDefault();void run(async()=>{if(!session?.result||session.simulated)return;await bridge.call("harmony/review",{id:session.id,ratings:Object.fromEntries(["clean","relaxed","muting"].map(key=>[key,Number($("review-"+key).value)]))});text("harmony-review-status","Self-assessment saved separately from detected results.");await refreshStats();});});
    for(const key of["clean","relaxed","muting"])$("review-"+key).replaceChildren(...[1,2,3,4,5].map(n=>new Option(`${n} / 5`,n)));for(const key of["clean","relaxed","muting"])$("review-"+key).value="3";
    window.addEventListener("pigts:page",event=>{silence();if(!catalog)return;if(event.detail.page==="harmony")void refreshPreview();if(event.detail.page==="progress")void refreshStats().catch(error=>msg(error.message));});
    window.addEventListener("pigts:state",event=>{const wasActive=!!snapshot?.practice?.active;snapshot=event.detail;if(!catalog)return;if(boot&&boot!==snapshot.bootId){sequence=0;session=null;silence();}boot=snapshot.bootId;
        if(profile!==snapshot.activeProfile){profile=snapshot.activeProfile;session=null;preview=null;options=snapshot.harmonySettings||catalog.defaults;fill();void refreshPreview();void refreshStats().catch(error=>msg(error.message));}
        else if(!busy&&!active()&&snapshot.harmonySettings&&JSON.stringify(snapshot.harmonySettings)!==JSON.stringify(options)){options=snapshot.harmonySettings;fill();void refreshPreview();}
        take(snapshot.practice);if(snapshot.practice?.active)silence();if(wasActive&&!snapshot.practice?.active&&pages.current()==="harmony")void refreshPreview();controls();if(snapshot.practiceSaveError)msg(snapshot.practiceSaveError);
    });
    window.addEventListener("pigts:practice",event=>{const v=event.detail;if(boot!==v.bootId){boot=v.bootId;sequence=0;session=null;}if(v.sequence<=sequence)return;sequence=v.sequence;if(catalog)take(v.practice);});
    $("harmony-chord-practice").onclick=()=>run(async()=>{
        await save({family:"chordChanges",verification:"strum",progression:"IviIVV",mode:"wait"});
        msg("Chord progression ready. Strum each displayed chord; the next target waits for a match. Choose Start training when ready.");
    });
    document.addEventListener("visibilitychange",()=>{if(document.hidden)silence();});window.addEventListener("pagehide",()=>{silence();if(audio)void audio.close();});
    async function init(){const result=await bridge.call("harmony/catalog");catalog=result.catalog;options=snapshot?.harmonySettings||result.settings;profile=snapshot?.activeProfile||"";$("harmony-quality").replaceChildren(...catalog.qualities.map(q=>new Option(q.name,q.id)));
        for(const key of Object.keys(catalog.pathways)){const button=document.createElement("button");button.type="button";button.dataset.pathway=key;button.textContent=key;button.addEventListener("click",()=>run(()=>save({family:catalog.pathways[key][0]})));$("harmony-pathways").append(button);}fill();await refreshPreview();await refreshStats();take(snapshot?.practice);}
    window.pigtsHarmonyVisualBridge={getPreview:()=>preview,getIndex:()=>previewIndex};
    controls();void init().catch(error=>msg(error.message));
})();
