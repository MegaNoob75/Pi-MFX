/* Optional guitar examples. Server owns capture, validation and persistence. */
(() => {
    "use strict";
    const bridge=window.pigtsSetupBridge,pages=window.pigtsPages,$=id=>document.getElementById(id);
    let snapshot=bridge.getState(),session=null,busy=false,hearing=false,hearTimer=null,error="";
    const panel=document.createElement("section");panel.className="card instrument-calibration";
    panel.innerHTML=`<span class="eyebrow">YOUR GUITAR · OPTIONAL</span><h2>String & chord calibration</h2>
      <p>Teach Pi-GTS the sound of this guitar. Keep the same pickup, tone controls and input gain. Tune first and use a clean input.</p>
      <p>Start once, then follow the diagrams automatically. Play four separate attacks per target, muting between them. Three examples teach the sound; the fourth checks it. Play the named string carefully: audio cannot verify the labels you supply.</p>
      <p id="instrument-coverage"></p><label>Training<select id="instrument-training"><option value="add">Add more examples · keep learning</option><option value="replace">Replace examples · new guitar or changed pickup</option></select></label>
      <label><input type="checkbox" id="instrument-enabled" checked> Use saved guitar examples</label><label>What to calibrate<select id="instrument-mode"><option value="both">Strings and chords</option><option value="strings">Strings only</option><option value="chords">Chords only</option></select></label>
      <div class="actions"><button id="instrument-start">Start guided guitar calibration</button><button id="instrument-cancel" class="secondary" hidden>Cancel · keep saved examples</button></div>
      <div id="instrument-workspace" hidden><p id="instrument-step" class="eyebrow"></p><h3 id="instrument-target"></h3>
      <svg id="instrument-diagram" viewBox="0 0 800 290" role="img" aria-label="Calibration target string and fret"></svg>
      <p id="instrument-directions"></p><progress id="instrument-progress" max="1" value="0"></progress>
      <div class="actions"><button id="instrument-capture">Pause</button><button id="instrument-example" class="secondary">Hear reference pitches</button><button id="instrument-save" hidden>Save guitar examples</button></div>
      <p id="instrument-report"></p></div><p id="instrument-notice" role="status" aria-live="polite"></p>
      <details><summary>When to repeat this</summary><p>Select your saved guitar above before training. Use Add more examples for that guitar and setup. Add a separate named guitar setup to keep training for a different guitar or pickup. Replace examples only when you want to retrain the selected setup. A saved profile does not guarantee string identification. When sounds overlap, the note stays visible with “String uncertain”. Chord practice still requires measured target tones; calibration never fills in notes you did not play.</p></details>`;
    pages.page("settings").prepend(panel);
    const note=document.createElement("p");note.id="instrument-note";note.className="instrument-note";note.setAttribute("role","status");$("board-panel").querySelector(".board-heading").append(note);
    const name=midi=>["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"][midi%12]+(Math.floor(midi/12)-1);
    window.pigtsStringForBoard=d=>{
        const s=d?.display&&"string" in d.display?d.display.string:d?.stringDetection,c=window.pigtsLabBridge?.getConfig();
        return s?.certain&&c&&s.fret<=c.frets-c.capo&&JSON.stringify(s.tuning)===JSON.stringify(c.courses.map(course=>course[0]+c.capo))?s:null;
    };
    const text=(id,value)=>{if($(id).textContent!==value)$(id).textContent=value;};
    async function run(fn){if(busy)return;busy=true;error="";render();try{await fn();}catch(e){error=e.message;}finally{busy=false;if(session&&(document.hidden||pages.current()!=="settings")){try{await cancel();}catch(e){error=e.message;}}render();}}
    function draw(target){
        const board=$("instrument-diagram"),ns="http://www.w3.org/2000/svg";board.replaceChildren();
        if(!target)return;
        const add=(tag,attrs,copy)=>{const n=document.createElementNS(ns,tag);for(const[k,v]of Object.entries(attrs))n.setAttribute(k,v);if(copy)n.textContent=copy;board.append(n);};
        const count=snapshot?.lab?.courses?.length||6,fretted=target.positions.filter(p=>p.fret>0),first=fretted.length?Math.max(1,Math.min(...fretted.map(p=>p.fret))):1;
        const height=Math.max(290,count*42+50);board.setAttribute("viewBox",`0 0 800 ${height}`);
        const last=Math.max(first+3,...fretted.map(p=>p.fret)),width=570/(last-first+1);
        add("rect",{x:175,y:15,width:600,height:height-30,rx:12,fill:"#142b38",stroke:"#80a7b4"});
        for(let f=first;f<=last+1;f++)add("line",{x1:190+(f-first)*width,x2:190+(f-first)*width,y1:25,y2:height-30,stroke:f===1?"#edf7ff":"#65848d","stroke-width":f===1?7:2});
        for(let s=1;s<=count;s++){
            const y=35+(s-1)*(height-85)/Math.max(1,count-1),p=target.positions.find(p=>p.string===s);
            add("line",{x1:110,x2:760,y1:y,y2:y,stroke:p?"#d4f5ff":"#64818b","stroke-width":1+s*.3});
            add("text",{x:12,y:y+6,fill:"#d4eaf0","font-size":18},"String "+s);
            if(p){const x=p.fret===0?130:190+(p.fret-first+.5)*width;add(p.fret===0?"rect":"circle",{cx:x,cy:y,r:19,x:x-20,y:y-18,width:40,height:36,rx:8,fill:"#ffdf38",stroke:"#ffffff","stroke-width":4});add("text",{x,y:y+6,"text-anchor":"middle",fill:"#10212b","font-size":17,"font-weight":900},p.fret===0?"O":String(p.fret));}
        }
        add("text",{x:130,y:height-5,"text-anchor":"middle",fill:"#d4eaf0","font-size":16},"OPEN");
        for(let f=first;f<=last;f++)add("text",{x:190+(f-first+.5)*width,y:height-5,"text-anchor":"middle",fill:"#d4eaf0","font-size":20},String(f));
    }
    let diagramKey="";
    function render(){
        const locked=busy||!!snapshot?.practice?.active||!!snapshot?.setup;
        const player=snapshot?.profiles?.find(p=>p.id===snapshot.activeProfile);
        $("instrument-enabled").checked=player?.settings?.instrumentEnabled!==false;
        $("instrument-enabled").disabled=locked||!!session||!player;
        $("instrument-start").hidden=!!session;$("instrument-start").disabled=locked;
        $("instrument-training").disabled=locked||!!session;
        const saved=snapshot?.instrumentSummary;
        $("instrument-start").textContent=saved&&$("instrument-training").value==="add"?"Add more training · new notes and chords":"Start guided guitar calibration";
        text("instrument-coverage",saved?`${saved.sessions} saved training runs · ${saved.stringExamples} useful note examples · ${saved.chordExamples} chord examples. `+saved.coverage.filter(c=>c.frets.length).map(c=>`String ${c.string}: ${c.frets.map(f=>f===0?"open":f).join(", ")}`).join(" · "):"Your first run starts with open, fifth and twelfth frets. Additional runs cover different notes and chord shapes.");
        $("instrument-mode").disabled=locked||!!session;$("instrument-cancel").hidden=!session;$("instrument-cancel").disabled=busy;
        $("instrument-workspace").hidden=!session;
        if(!session){if(!busy)text("instrument-notice",error||snapshot?.instrumentNotice||(snapshot?.instrumentSaved?"Saved examples are available for the current tuning and player.":"No matching guitar examples loaded. Calibration is optional."));return;}
        const t=session.target;
        text("instrument-step",session.complete?"REVIEW YOUR EXAMPLES":`TARGET ${session.index+1} / ${session.total} · ${session.samples} / 4 attacks`);
        text("instrument-target",t?t.kind==="string"?`${name(t.midi)} · String ${t.string} · ${t.fret===0?"OPEN":"fret "+t.fret}`:`Strum ${t.name}`:"Capture complete");
        text("instrument-directions",t?.kind==="string"?"Play only the marked string. Use your usual picking position and strength. Mute it fully before each new attack.":t?"Play the marked notes together. Mute omitted strings, let the chord ring, then mute before the next strum.":"Review the held-out check. You can save or cancel; existing examples stay unchanged until Save.");
        const key=JSON.stringify(t);if(key!==diagramKey){diagramKey=key;draw(t);}
        $("instrument-diagram").hidden=!t;
        $("instrument-capture").hidden=session.complete;$("instrument-capture").disabled=busy||hearing;
        $("instrument-capture").textContent=session.armed?"Pause":"Resume";
        $("instrument-example").hidden=session.complete;$("instrument-example").disabled=busy||session.armed||hearing;
        $("instrument-save").hidden=!session.complete;$("instrument-save").disabled=busy;
        $("instrument-progress").value=(session.index+session.samples/4)/session.total;
        const r=session.result;text("instrument-report",r?`${r.closestCorrect} / ${r.checked} held-out string examples closest to their named string · ${r.uncovered} without complete comparisons · ${r.chordSimilar} / ${r.chordChecked} held-out chords similar to their saved examples · ${r.chordExamples} chord training examples. ${r.note}`:"");
        text("instrument-notice",error||(session.armed&&session.countdown?`Next target in ${session.countdown} · get ready and mute the strings.`:session.notice));
    }
    function take(value){snapshot=value;session=value.instrumentCalibration||null;render();}
    $("instrument-enabled").onchange=()=>{const enabled=$("instrument-enabled").checked;void run(async()=>take(await bridge.call("instrument/enable",{enabled})));};
    $("instrument-training").onchange=render;
    $("instrument-start").onclick=()=>run(async()=>{await window.pigtsLabBridge.prepare();take(await bridge.call("instrument/start",{mode:$("instrument-mode").value,training:$("instrument-training").value}));});
    $("instrument-capture").onclick=()=>run(async()=>take(await bridge.call(session.armed?"instrument/pause":"instrument/capture",{id:session.id})));
    $("instrument-save").onclick=()=>run(async()=>take(await bridge.call("instrument/save",{id:session.id})));
    function stopReference(){clearTimeout(hearTimer);hearing=false;window.pigtsLabBridge?.stopStudyAudio();}
    async function cancel(){stopReference();if(session)take(await bridge.call("instrument/cancel",{id:session.id}));}
    $("instrument-cancel").onclick=()=>run(cancel);
    $("instrument-example").onclick=()=>run(async()=>{const notes=[...session.target.notes];hearing=true;try{await window.pigtsLabBridge.hearStudy(notes);}finally{hearTimer=setTimeout(()=>{hearing=false;render();},notes.length*420+800);}});
    window.addEventListener("pigts:state",e=>take(e.detail));
    window.addEventListener("pigts:instrument",e=>{session=e.detail;render();});
    window.addEventListener("pigts:page",e=>{if(e.detail.page!=="settings"&&session)void run(cancel);});
    document.addEventListener("visibilitychange",()=>{if(document.hidden&&session)void run(cancel);});
    window.addEventListener("pagehide",()=>{stopReference();if(session)void bridge.call("instrument/cancel",{id:session.id}).catch(()=>{});});
    window.addEventListener("pigts:live",e=>{const d=e.detail.detection,s=window.pigtsStringForBoard(d),heard=d.display&&"note" in d.display?d.display.note:(d.valid?d:null);text("instrument-note",heard?`${heard.note} · ${s?"String "+s.string+" · "+(s.fret===0?"OPEN":"fret "+s.fret):"String uncertain"}`:"");});
    render();
})();
