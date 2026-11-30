/* Fretboard Lab and practice UI. The service remains the grading authority. */
(() => {
    "use strict";
    const bridge=window.pigtsSetupBridge, $=id => document.getElementById(id);
    const ns="http://www.w3.org/2000/svg";
    let snapshot=bridge.getState(), catalog=null, config=null, model=null, profile="", tab="board", family="notes";
    let session=null, sessionBoot="", streamSequence=0, busy=false, generation=0, seed=0, debounce=0;
    let latestPitch=null, nodes=[], boardSignature="", hintUntil=0, hitUntil=0, feedbackId=-1;
    let clickOwned=false, clickTask=null, tempoRequest="", tempoFailed=false, demo=null, audio=null;
    let stats=null, finishedId="", demoIndex=-1, stopped=false, initialized=false, arcadePending=false;
    const tunings=new Map();
    const controls={"lab-root":"root","lab-scale":"scale","lab-frets":"frets","lab-capo":"capo","lab-from":"fromFret","lab-to":"toFret",
        "lab-labels":"labels","lab-hand":"handedness","practice-mode":"mode","practice-direction":"direction","practice-octaves":"octaves",
        "practice-bpm":"bpm","practice-subdivision":"notesPerBeat","practice-rounds":"rounds","practice-duration":"duration","practice-targets":"targets",
        "practice-pattern":"pattern","practice-interval":"interval","practice-permutation":"permutation","practice-formula":"formula",
        "practice-tolerance":"toleranceCents","practice-ladder-step":"ladderStep","practice-ceiling":"maximumBpm"};
    const numeric=new Set(["frets","capo","fromFret","toFret","root","octaves","bpm","notesPerBeat","rounds","duration","targets","interval","toleranceCents","ladderStep","maximumBpm"]);
    const names=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
    const noteName=midi => names[((midi%12)+12)%12]+(Math.floor(midi/12)-1);
    const same=(a,b) => JSON.stringify(a)===JSON.stringify(b);
    const text=(id,value) => { if($(id).textContent!==String(value)) $(id).textContent=String(value); };
    const message=value => text("lab-message",value || "");
    const isActive=() => !!session?.active;
    const svg=(tag,attributes={},parent=null) => { const node=document.createElementNS(ns,tag); for(const [key,value] of Object.entries(attributes)) node.setAttribute(key,String(value)); if(parent) parent.append(node); return node; };
    function updateDisabled() {
        const locked=busy || arcadePending || isActive();
        for(const field of $("lab-config").querySelectorAll("input,select,button")) field.disabled=locked;
        for(const field of $("practice-options").querySelectorAll("input,select")) field.disabled=locked;
        for(const id of ["practice-pattern","practice-interval","practice-permutation","practice-formula","practice-tolerance","practice-ladder-step","practice-ceiling","practice-click","practice-ladder","practice-shuffle"]) $(id).disabled=locked;
        for(const button of $("lab-lessons").querySelectorAll("button")) button.disabled=locked;
        $("practice-start").disabled=locked || !model?.plan;
        $("lab-demo").disabled=locked || !model?.plan;
        $("setup-open").disabled=isActive() || arcadePending;
        $("practice-stop").hidden=!isActive() || session?.kind==="arcade";
        $("lab-hint").disabled=arcadePending || (isActive() && ["arcade","harmony","rhythm","repertoire","listening"].includes(session?.kind));
        if($("practice-stop-top")) $("practice-stop-top").hidden=!isActive() || session?.kind==="arcade";
        $("practice-start").hidden=isActive();
        $("lab-config").hidden=isActive() || tab==="progress";
        $("lab").classList.toggle("practicing",isActive());
    }
    async function run(work) {
        if(busy) return;
        busy=true; message(""); updateDisabled();
        try { await work(); } catch(error) { message(error.message); }
        finally { busy=false; updateDisabled(); }
    }
    function changeTab(next) {
        window.pigtsPages.go(next);
    }
    window.addEventListener("pigts:page",event=>{
        tab=event.detail.page==="lab" ? "board" : event.detail.page;
        updateDisabled();
        if(tab==="progress" && initialized) void refreshStats().catch(error=>message(error.message));
    });
    function chosenTuning() {
        const key=$("lab-tuning").value;
        if(key.startsWith("custom:")) { const item=config.customTunings[Number(key.split(":")[1])]; return {courses:item.courses,instrumentLabel:`${item.courses.length}-course custom instrument`,tuningLabel:item.name}; }
        return tunings.get(key) || {courses:config.courses,instrumentLabel:config.instrumentLabel,tuningLabel:config.tuningLabel};
    }
    function read() {
        const value={...config,...chosenTuning(),family};
        for(const [id,key] of Object.entries(controls)) value[key]=numeric.has(key) ? Number($(id).value) : $(id).value;
        if(value.scale.startsWith("saved:")) { value.customFormula=config.customScales[Number(value.scale.split(":")[1])].intervals; value.scale="custom"; }
        value.click=$("practice-click").checked; value.ladder=$("practice-ladder").checked;
        value.maximumBpm=Math.max(value.bpm,value.maximumBpm);
        value.strings=same(value.courses,config.courses) ? [...$("lab-strings").querySelectorAll("input:checked")].map(input=>Number(input.value)) : [];
        if(!value.strings.length) value.strings=[];
        value.toFret=Math.min(value.toFret,value.frets-value.capo);
        return value;
    }
    function fill() {
        if(!config || !catalog) return;
        family=config.family;
        const tuning=$("lab-tuning"); tuning.replaceChildren(new Option(`${config.instrumentLabel} · ${config.tuningLabel}`,"current"));
        for(const [key,value] of tunings) tuning.add(new Option(`${value.instrumentLabel} · ${value.tuningLabel}`,key));
        config.customTunings.forEach((item,index)=>tuning.add(new Option(`Saved · ${item.name}`,`custom:${index}`)));
        const customIndex=config.customTunings.findIndex(item=>item.name===config.tuningLabel && same(item.courses,config.courses));
        if(customIndex>=0) tuning.value=`custom:${customIndex}`;
        const scale=$("lab-scale"); scale.replaceChildren(...catalog.scales.map(item=>new Option(item.name,item.id)),new Option("Custom formula","custom"));
        config.customScales.forEach((item,index)=>scale.add(new Option(`Saved · ${item.name}`,`saved:${index}`)));
        for(const [id,key] of Object.entries(controls)) $(id).value=config[key];
        if(config.scale==="custom") { const index=config.customScales.findIndex(item=>same(item.intervals,config.customFormula)); if(index>=0) scale.value=`saved:${index}`; }
        $("practice-click").checked=config.click; $("practice-ladder").checked=config.ladder;
        const strings=$("lab-strings"); strings.replaceChildren();
        config.courses.forEach((course,index)=>{ const label=document.createElement("label"),input=document.createElement("input"); input.type="checkbox"; input.value=index; input.checked=!config.strings.length || config.strings.includes(index); label.append(input,document.createTextNode(`${config.courses.length-index} · ${course.map(noteName).join("/")}`)); strings.append(label); input.addEventListener("change",schedule); });
        for(const button of $("lab-lessons").querySelectorAll("button")) button.setAttribute("aria-pressed",String(button.dataset.family===family));
        text("lab-instructions",catalog.families.find(item=>item.id===family)?.instructions || "");
        $("lab-formula").value=config.customFormula.join(" ");
        $("lab-tuning-notes").value=config.courses.map(course=>course.map(noteName).join("/")).join(" ");
        boardSignature=""; updateDisabled();
    }
    async function apply(save=true,patch=null) {
        if(isActive()) throw Error("Finish the session before changing the pattern.");
        stopDemo();
        const token=++generation;
        const value=patch ? {...config,...patch} : read();
        const result=await bridge.call(save ? "lab/settings" : "lab/preview",{settings:value,seed});
        if(token!==generation) return null;
        config=result.lab; model=result; fill();
        message(result.planError || "");
        return result;
    }
    function schedule() { clearTimeout(debounce); debounce=setTimeout(()=>run(()=>apply()),120); }
    function drawBoard() {
        if(!model || !config) return;
        const target=demoIndex>=0 ? model.plan?.steps[demoIndex] : session?.active ? session.target : null;
        const root=target?.root ?? config.root;
        const signature=JSON.stringify([config.courses,config.capo,config.fromFret,config.toFret,config.labels,config.handedness,config.scale,config.customFormula,config.strings,root]);
        if(signature===boardSignature) return;
        boardSignature=signature;
        const board=$("lab-board"), count=config.courses.length, columns=config.toFret-config.fromFret+1;
        const width=Math.max(900,columns*62+150),height=Math.max(235,120+(count-1)*52),left=95,right=35,top=62;
        const step=(width-left-right)/columns;
        const mirror=x=>config.handedness==="left" ? width-x : x;
        board.setAttribute("viewBox",`0 0 ${width} ${height}`); board.style.minWidth=`${Math.max(760,columns*52+130)}px`;
        board.replaceChildren(); nodes=[];
        const defs=svg("defs",{},board),wood=svg("linearGradient",{id:"gts-wood",x1:0,y1:0,x2:0,y2:1},defs),metal=svg("linearGradient",{id:"gts-metal",x1:0,y1:0,x2:0,y2:1},defs);
        for(const [offset,color] of [["0%","#344044"],["14%","#1d292e"],["50%","#28383b"],["100%","#16232b"]]) svg("stop",{offset,"stop-color":color},wood);
        for(const [offset,color] of [["0%","#e1e8ec"],["45%","#a0b2c1"],["100%","#536b7a"]]) svg("stop",{offset,"stop-color":color},metal);
        svg("rect",{x:28,y:top-24,width:width-56,height:(count-1)*52+48,rx:14,fill:"url(#gts-wood)",stroke:"#5b6b6c","stroke-width":2},board);
        for(let i=0;i<18;i++) svg("line",{x1:30,x2:width-30,y1:top-20+i*((count-1)*52+40)/18,y2:top-20+i*((count-1)*52+40)/18,stroke:"#91a18c",opacity:.035},board);
        for(let i=0;i<=columns;i++) { const x=mirror(left+i*step); svg("line",{x1:x,x2:x,y1:top-23,y2:top+(count-1)*52+23,stroke:i===0 && config.fromFret===0 ? "#d0d8d7" : "#8b9b9d","stroke-width":i===0 && config.fromFret===0 ? 7 : 3},board); }
        for(let fret=config.fromFret;fret<=config.toFret;fret++) {
            const x=mirror(left+(fret-config.fromFret+.5)*step),absolute=fret+config.capo;
            const label=svg("text",{x,y:height-25,fill:"#a4bacb","text-anchor":"middle","font-size":13},board); label.textContent=fret===0 ? config.capo ? `Capo ${config.capo}` : "Open" : String(fret);
            if([3,5,7,9,12,15,17,19,21,24,27,29,31,33,36].includes(absolute)) {
                const mid=top+(count-1)*26;
                for(const offset of absolute%12===0 ? [-12,12] : [0]) svg("circle",{cx:x,cy:mid+offset,r:5,fill:"#c5c8ae",opacity:.20},board);
            }
        }
        config.courses.forEach((course,index)=>{
            const y=top+(count-1-index)*52,visible=!config.strings.length || config.strings.includes(index);
            const label=svg("text",{x:mirror(67),y:y+5,fill:visible ? "#c9dbe5" : "#526577","text-anchor":"middle","font-size":12},board); label.textContent=`${count-index} · ${course.map(note=>noteName(note+config.capo)).join("/")}`;
            svg("line",{x1:mirror(left),x2:mirror(width-right),y1:y,y2:y,stroke:"url(#gts-metal)","stroke-width":1.4+(count-index)*.42,opacity:visible ? .9 : .25},board);
        });
        const offsets=config.scale==="custom" ? config.customFormula : catalog.scales.find(item=>item.id===config.scale).intervals;
        for(const cell of model.board) {
            const x=mirror(left+(cell.fret-config.fromFret+.5)*step),y=top+(count-1-cell.string)*52;
            const interval=((cell.midi-root)%12+12)%12,degree=offsets.indexOf(interval)+1,isRoot=interval===0,inScale=degree>0;
            const group=svg("g",{class:"gts-fret-note",tabindex:0,role:"button","data-gts-note":"1","aria-label":`${cell.note}, string or course ${count-cell.string}, fret ${cell.fret} above capo`},board);
            svg("rect",{x:x-23,y:y-24,width:46,height:48,fill:"transparent"},group);
            svg("circle",{cx:x,cy:y,r:20,class:"live-ring",fill:"none",stroke:"#8ac8ff","stroke-width":3},group);
            svg("circle",{cx:x,cy:y,r:24,class:"target-ring",fill:"none",stroke:"#ecf6ff","stroke-width":2,"stroke-dasharray":"4 3"},group);
            svg("circle",{cx:x,cy:y,r:15,class:"note-base",fill:isRoot ? "#f7c575" : inScale ? "#66e5c3" : "#223c4c",stroke:isRoot ? "#ffe3a4" : inScale ? "#b3ffeb" : "#4c6679","stroke-width":isRoot ? 2 : 1,opacity:inScale ? .96 : .35},group);
            const label=svg("text",{x,y:y+4,fill:inScale ? "#0a2221" : "#99b2c5","text-anchor":"middle","font-size":config.labels==="intervals" ? 8 : 11,"font-weight":700},group);
            label.textContent=config.labels==="none" ? "" : config.labels==="degrees" ? degree || "" : config.labels==="intervals" ? catalog.intervals[interval] : config.labels==="fingers" ? cell.fret===0 ? "O" : String((cell.fret-Math.max(1,config.fromFret)+4)%4+1) : cell.note;
            if(isRoot) { const rootLabel=svg("text",{x:x+14,y:y-14,fill:"#f7c575","font-size":8,"text-anchor":"middle"},group); rootLabel.textContent="R"; }
            group.addEventListener("click",()=>{
                text("lab-note-info",`${cell.note} · ${catalog.intervals[interval]} from ${names[root]} · suggested string/course ${count-cell.string}, fret ${cell.fret}${config.capo ? " above capo" : ""}. Pitch can occur at other positions.`);
                if(!isActive()) previewTone(cell.midi);
            });
            group.addEventListener("keydown",event=>{ if(event.key==="Enter" || event.key===" ") { event.preventDefault(); group.dispatchEvent(new MouseEvent("click",{bubbles:true})); } });
            nodes.push({group,cell,flags:-1});
        }
        const scaleName=config.scale==="custom" ? "Custom scale" : catalog.scales.find(item=>item.id===config.scale).name;
        text("lab-pattern-label",`${names[root]} · ${scaleName}`);
        text("lab-board-title",`${config.instrumentLabel} · ${config.tuningLabel}${config.capo ? ` · capo ${config.capo}` : ""}`);
    }
    function paint() {
        if(stopped) return;
        if($("board-panel").getClientRects().length===0) { requestAnimationFrame(paint); return; }
        drawBoard();
        const now=performance.now(),memory=session?.arcade?.memory;
        const target=demoIndex>=0 ? model?.plan?.steps[demoIndex] : isActive() ? memory?.preview ? {position:memory.position} : session.target : now<hintUntil ? model?.plan?.steps[0] : null;
        if(isActive() && session.family==="recall" && now>=hintUntil) text("practice-prompt",session.countIn ? `Count in · ${session.countIn}` : "Play the next note from memory");
        const hiddenRecall=isActive() && session.family==="recall" && now>hintUntil;
        const showTarget=demoIndex>=0 || memory?.preview || !["notes","roots","recall"].includes(session?.family) || now<hintUntil;
        for(const node of nodes) {
            const detected=latestPitch?.valid && node.cell.pitches.some(pitch=>Math.abs(latestPitch.midiFloat-pitch)<=.5);
            const selected=target?.position?.string===node.cell.string && target?.position?.fret===node.cell.fret;
            const flags=(detected ? 1:0)|(selected && showTarget ? 2:0)|(selected && demoIndex>=0 ? 4:0)|(hiddenRecall ? 8:0)|(detected && now<hitUntil ? 16:0);
            if(flags!==node.flags) { node.flags=flags; node.group.setAttribute("class","gts-fret-note"+(flags&1?" detected":"")+(flags&2?" target":"")+(flags&4?" demo":"")+(flags&8?" recall":"")+(flags&16?" hit":"")); }
        }
        if(demo) tickDemo(now);
        requestAnimationFrame(paint);
    }
    async function prepareAudio() {
        if(!audio) audio=new (window.AudioContext || window.webkitAudioContext)();
        await audio.resume();
    }
    function tone(midi,when,duration=.35) {
        if(!audio) return;
        const frequency=(snapshot?.detectorConfig?.reference || 440)*2**((midi-69)/12);
        if(frequency<20 || frequency>4000) return;
        const oscillator=audio.createOscillator(),gain=audio.createGain();
        oscillator.frequency.value=frequency; oscillator.type="triangle";
        gain.gain.setValueAtTime(0,when); gain.gain.linearRampToValueAtTime(.055,when+.015); gain.gain.exponentialRampToValueAtTime(.0001,when+duration);
        oscillator.connect(gain); gain.connect(audio.destination); oscillator.start(when); oscillator.stop(when+duration+.02);
        if(demo) demo.voices.add(oscillator);
        oscillator.onended=()=>{ demo?.voices.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
    }
    async function previewTone(midi) { try { await prepareAudio(); tone(midi,audio.currentTime+.02); } catch { message("Audio preview isn't available on this device. You can still use the visual fretboard."); } }
    function stopDemo() {
        if(demo) for(const voice of demo.voices) { try { voice.stop(); } catch { /* already ended */ } }
        demo=null; demoIndex=-1; boardSignature=""; $("lab-demo-stop").hidden=true;
    }
    async function startDemo() {
        if(!model?.plan || isActive()) return;
        stopDemo();
        let audible=$("lab-demo-audio").checked;
        if(audible) { try { await prepareAudio(); } catch { audible=false; message("Showing the visual demonstration. Audio isn't available on this device."); } }
        demo={steps:model.plan.steps,start:performance.now()+80,interval:60000/config.bpm/config.notesPerBeat,audioStart:audio ? audio.currentTime+.08 : 0,audible,next:0,voices:new Set()};
        $("lab-demo-stop").hidden=false;
        text("lab-note-info","Watch the suggested path. Demonstrations don't record progress; example audio plays on this browser's device.");
    }
    function tickDemo(now) {
        if(now<demo.start) return;
        const index=Math.floor((now-demo.start)/demo.interval);
        if(index>=demo.steps.length) { stopDemo(); text("lab-note-info","Demonstration complete. Choose Practice when you're ready."); return; }
        if(index!==demoIndex) { demoIndex=index; text("lab-note-info",`Demonstration · ${index+1}/${demo.steps.length} · ${demo.steps[index].prompt}`); }
        while(demo.audible && demo.next<=Math.min(index+1,demo.steps.length-1)) {
            const at=demo.audioStart+demo.next*demo.interval/1000;
            if(at>=audio.currentTime-.02) tone(demo.steps[demo.next].midi,Math.max(at,audio.currentTime),Math.min(.45,demo.interval/1000*.75));
            demo.next++;
        }
    }
    async function restoreClick() {
        if(clickTask) return clickTask;
        if(!clickOwned || bridge.standalone) return;
        clickTask=bridge.call("host/practice-click",{enabled:false}).then(()=>{ clickOwned=false; }).finally(()=>{ clickTask=null; });
        return clickTask;
    }
    async function setClick(bpm,click) {
        if(bridge.standalone) throw Error("Timed practice and the engine click are available when Pi-GTS is opened from Pi-MFX.");
        await bridge.call("host/practice-click",{enabled:true,bpm,click}); clickOwned=true;
    }
    async function start() {
        await restoreClick();
        tempoFailed=false; tempoRequest="";
        await apply();
        if(!model?.plan) throw Error(model?.planError || "Choose a playable pattern first.");
        stopDemo();
        try {
            if(config.mode==="timed" || config.click) await setClick(config.bpm,config.click);
            const result=await bridge.call("practice/start",{seed});
            takeSession(result.practice);
            changeTab("practice");
        } catch(error) { await restoreClick().catch(()=>{}); throw error; }
    }
    async function finish() { if(isActive()) await bridge.call("practice/stop",{id:session.id}); await restoreClick(); }
    function takeSession(next) {
        if(!next) return;
        if(next.profile && next.profile!==profile) return;
        if(next.id===session?.id && (next.revision<session.revision || (next.revision===session.revision && next.frame<session.frame))) {
            if(next.plan && !session.plan) session.plan=next.plan;
            return;
        }
        const changed=next.id!==session?.id;
        if(changed) { feedbackId=-1; finishedId=""; }
        const previousPlan=changed ? null : session?.plan;
        session={...next,plan:next.plan || previousPlan};
        if(session.plan && !["arcade","harmony","rhythm","repertoire","listening"].includes(session.kind)) { model={...model,plan:session.plan}; config=session.plan.settings; }
        if(next.feedbackId!==feedbackId) { feedbackId=next.feedbackId; if(next.feedbackKind==="hit") hitUntil=performance.now()+180; }
        updatePractice();
        if(!next.active && finishedId!==next.id) {
            finishedId=next.id;
            void restoreClick().catch(error=>message("Practice finished, but the previous click setting couldn't be restored: "+error.message));
            void refreshStats().catch(error=>message(error.message));
            void bridge.call("state").catch(()=>{});
        }
        if(next.active && next.awaitingTempo && !tempoFailed && tempoRequest!==`${next.id}:${next.round}:${next.bpm}`) {
            tempoRequest=`${next.id}:${next.round}:${next.bpm}`;
            void setClick(next.bpm,config.click).catch(error=>{ tempoFailed=true; message(error.message); updatePractice(); });
        }
        updateDisabled();
    }
    function updatePractice() {
        if(!session) return;
        const live=$("practice-live");
        if(["arcade","harmony","rhythm","repertoire","listening"].includes(session.kind)) {
            live.hidden=session.active;
            if(!session.active) {
                text("practice-prompt","Pick an exercise, then start");
                text("practice-feedback","Your practice settings are ready. Other training results are on their own pages.");
                text("practice-result","");
                $("practice-counters").replaceChildren(); $("practice-counters").dataset.value="";
                $("practice-progress").value=0;
            }
            return;
        }
        live.hidden=false;
        text("practice-round",`${session.simulated ? "SIMULATED · " : ""}ROUND ${session.round}/${session.rounds} · ${session.bpm} BPM`);
        const recall=session.family==="recall" && performance.now()>hintUntil;
        text("practice-prompt",session.active ? session.mode==="free" ? "Explore your pattern" : session.countIn ? `Count in · ${session.countIn}` : recall ? "Play the next note from memory" : session.target?.prompt || "Next round" : session.result?.completed ? "Session complete" : "Session finished");
        text("practice-feedback",session.awaitingTempo ? "Waiting for the engine tempo update — grading is paused" : session.feedback);
        live.dataset.feedback=session.feedbackKind;
        $("practice-progress").value=session.mode==="free" ? session.duration ? Math.min(1,session.elapsed/session.duration) : 0 : ((session.round-1)*session.steps+session.index)/(session.rounds*session.steps);
        const counters=$("practice-counters");
        const signature=JSON.stringify([session.correct,session.wrong,session.missed,session.ungraded,session.streak,Math.floor(session.elapsed)]);
        if(counters.dataset.value!==signature) {
            counters.dataset.value=signature; counters.replaceChildren();
            for(const [label,value] of [["correct",session.correct],["retry attempts",session.wrong],["missed targets",session.missed],["ungraded",session.ungraded],["streak",session.streak],["seconds",Math.floor(session.elapsed)]]) { const span=document.createElement("span"),strong=document.createElement("b"); strong.textContent=value; span.append(strong,document.createTextNode(label)); counters.append(span); }
        }
        $("lab-preview-badge").hidden=!session.simulated;
        $("practice-tempo-retry").hidden=!session.active || !session.awaitingTempo || !tempoFailed;
        $("practice-stop-top").hidden=!session.active;
        if(!session.active && session.result) {
            const result=session.result;
            text("practice-result",`${result.completed ? "Completed" : result.reason || "Stopped"} · ${result.seconds}s · ${result.correct} correct · ${result.wrong} retries · ${result.missed} missed · ${result.ungraded} ungraded${result.simulated ? " · preview only, not saved" : ""}${result.cleanBpm ? ` · clean tempo ${result.cleanBpm} BPM` : ""}`);
        }
    }
    async function refreshStats() {
        stats=await bridge.call("practice/progress");
        const totals=stats.totals || {},grid=$("practice-stats"); grid.replaceChildren();
        for(const [label,value] of [["sessions",totals.sessions || 0],["practice minutes",((totals.seconds || 0)/60).toFixed(1)],["active playing minutes",((totals.activeSeconds || 0)/60).toFixed(1)],["correct targets",totals.correct || 0],["best streak",totals.bestStreak || 0],["uncertain targets",totals.ungraded || 0]]) { const tile=document.createElement("div"),strong=document.createElement("strong"),span=document.createElement("span"); tile.className="stat-tile"; strong.textContent=value; span.textContent=label; tile.append(strong,span); grid.append(tile); }
        const comparable=totals.bySetup?.[model?.plan?.id];
        text("practice-stats-note",stats.error || `Only live practice is saved. Detailed history keeps 300 sessions; lifetime totals remain. Current exercise settings: ${comparable?.sessions || 0} sessions, ${comparable?.cleanBpm || "—"} clean BPM. Compare clean BPM within the same timed exercise settings.`);
        const skills=$("practice-skill-stats"); skills.replaceChildren();
        for(const [family,bucket] of Object.entries(totals.byFamily || {})) { const row=document.createElement("div"),title=document.createElement("span"),value=document.createElement("span"); row.className="skill-stat"; title.textContent=catalog.families.find(item=>item.id===family)?.name || family; value.textContent=`${bucket.sessions} sessions · ${bucket.cleanBpm || "—"} clean BPM`; row.append(title,value); skills.append(row); }
        const heat=$("practice-note-stats"); heat.replaceChildren();
        for(const [midi,bucket] of Object.entries(totals.byNote || {}).sort((a,b)=>Number(a[0])-Number(b[0]))) { const item=document.createElement("div"),small=document.createElement("small"); item.append(document.createTextNode(noteName(Number(midi)))); small.textContent=`${bucket.correct} correct / ${bucket.wrong} retry`; item.append(small); heat.append(item); }
        const history=$("practice-history"); history.replaceChildren();
        for(const result of (stats.recent || []).slice().reverse()) { const row=document.createElement("div"),left=document.createElement("div"),title=document.createElement("strong"),small=document.createElement("small"),right=document.createElement("span"); row.className="history-row"; title.textContent=result.title; small.textContent=`${new Date(result.created*1000).toLocaleString()} · ${result.mode} · ${result.settings.tuningLabel} · ${names[result.settings.root]}`; right.textContent=`${result.seconds}s · ${result.correct} correct · ${result.wrong} retries · ${result.ungraded} ungraded`; left.append(title,small); row.append(left,right); history.append(row); }
        if(!stats.recent?.length) { const empty=document.createElement("p"); empty.textContent="Your first live practice session will appear here."; history.append(empty); }
    }
    async function profileChanged(next) {
        profile=next;
        stopDemo();
        await restoreClick().catch(error=>message("Couldn't restore the previous click setting: "+error.message));
        session=null; finishedId=""; boardSignature="";
        text("practice-result",""); text("practice-prompt","Pick an exercise, then start");
        text("practice-feedback","Your player settings and progress are ready.");
        config=snapshot.lab || catalog.defaults;
        family=config.family;
        await apply(false,config);
        await refreshStats();
    }
    async function init() {
        const result=await bridge.call("lab/catalog"); catalog=result.catalog; config=snapshot?.lab || result.lab; family=config.family;
        $("lab-root").replaceChildren(...names.map((name,index)=>new Option(name,index)));
        $("practice-interval").replaceChildren(...catalog.intervals.slice(1).map((name,index)=>new Option(name,index+1)),new Option("Octave",12));
        const symbols={notes:"A ♯",positions:"◎",roots:"R",octaves:"8",scale:"↗",sequence:"123",intervals:"↔",chromatic:"1234",spider:"⋈",formula:"1 3 5",transfer:"C → D",recall:"?"};
        for(const item of catalog.families) { const button=document.createElement("button"),symbol=document.createElement("strong"); button.type="button"; button.dataset.family=item.id; symbol.textContent=symbols[item.id]; button.append(symbol,document.createTextNode(item.name)); button.setAttribute("aria-pressed",String(item.id===family)); button.addEventListener("click",()=>run(async()=>{ family=item.id; changeTab("practice"); await apply(); })); $("lab-lessons").append(button); }
        const stop=document.createElement("button"); stop.id="practice-stop-top"; stop.type="button"; stop.textContent="Finish this session"; stop.className="secondary"; stop.hidden=true; stop.addEventListener("click",()=>run(finish)); $("practice-live").append(stop);
        for(const type of ["tuning","scale"]) {
            const remove=document.createElement("button"); remove.type="button"; remove.className="secondary"; remove.textContent=`Forget selected saved ${type}`;
            remove.addEventListener("click",()=>run(async()=>{
                const key=$(type==="tuning" ? "lab-tuning" : "lab-scale").value;
                const prefix=type==="tuning" ? "custom:" : "saved:";
                if(!key.startsWith(prefix)) throw Error(`Select one of your saved ${type}s first.`);
                const field=type==="tuning" ? "customTunings" : "customScales";
                await apply(true,{[field]:config[field].filter((_,index)=>index!==Number(key.split(":")[1]))});
            }));
            $(type==="tuning" ? "lab-save-tuning" : "lab-save-scale").after(remove);
        }
        tunings.set("standard",{courses:[[40],[45],[50],[55],[59],[64]],instrumentLabel:"6-string guitar",tuningLabel:"Standard"});
        try { for(const instrument of await bridge.getTunings()) for(const preset of instrument.presets || []) tunings.set(`${instrument.id}:${preset.id}`,{courses:preset.courses.map(course=>course.map(bridge.noteMidi)),instrumentLabel:instrument.label,tuningLabel:preset.label}); } catch { /* custom/standard tuning remains available offline */ }
        profile=snapshot?.activeProfile || ""; fill(); await apply(false,config);
        initialized=true;
        tab=window.pigtsPages.current()==="lab" ? "board" : window.pigtsPages.current();
        updateDisabled();
        if(tab==="progress") void refreshStats().catch(error=>message(error.message));
        if(snapshot?.practice) takeSession(snapshot.practice);
        requestAnimationFrame(paint);
    }
    for(const id of Object.keys(controls)) $(id).addEventListener("change",schedule);
    for(const id of ["lab-tuning","practice-click","practice-ladder"]) $(id).addEventListener("change",schedule);
    for(const item of ["board","practice","progress","arcade"]) $("tab-"+item).addEventListener("click",()=>changeTab(item));
    $("practice-start").addEventListener("click",()=>run(start)); $("practice-stop").addEventListener("click",()=>run(finish));
    $("practice-refresh").addEventListener("click",()=>run(refreshStats));
    $("practice-shuffle").addEventListener("click",()=>run(async()=>{ seed=Math.floor(Math.random()*2147483647); await apply(); }));
    $("practice-tempo-retry").addEventListener("click",()=>run(async()=>{ await setClick(session.bpm,config.click); tempoFailed=false; }));
    $("lab-demo").addEventListener("click",()=>{ void startDemo(); }); $("lab-demo-stop").addEventListener("click",stopDemo);
    $("lab-hint").addEventListener("click",()=>run(async()=>{ if(isActive()) await bridge.call("practice/hint",{id:session.id}); hintUntil=performance.now()+4000; if(session) updatePractice(); text("lab-note-info","Hint: the white marker is a suggested position. Matching pitch is accepted at other positions."); }));
    $("lab-manage-player").addEventListener("click",()=>{ window.pigtsPages.go("settings"); $("connection-tools").open=true; $("profiles").scrollIntoView({block:"center"}); $("profiles").focus(); });
    $("lab-use-host").addEventListener("click",()=>run(async()=>{ const tuning=await bridge.readHostTuning(); await apply(true,{courses:tuning.courses,instrumentLabel:tuning.instrumentLabel,tuningLabel:tuning.tuningLabel,capo:tuning.capo,strings:[],fromFret:0,toFret:Math.min(12,config.frets-tuning.capo)}); }));
    $("lab-whole").addEventListener("click",()=>run(()=>apply(true,{fromFret:0,toFret:config.frets-config.capo,strings:[]})));
    $("lab-box").addEventListener("click",()=>run(()=>apply(true,{toFret:Math.min(config.frets-config.capo,config.fromFret+4),strings:[]})));
    $("lab-single").addEventListener("click",()=>run(()=>apply(true,{fromFret:0,toFret:config.frets-config.capo,strings:[config.strings[0] || 0]})));
    for(const [id,direction] of [["lab-shift-left",-1],["lab-shift-right",1]]) $(id).addEventListener("click",()=>run(()=>{ const span=config.toFret-config.fromFret,from=Math.max(0,Math.min(config.frets-config.capo-span,config.fromFret+direction*4)); return apply(true,{fromFret:from,toFret:from+span}); }));
    $("lab-save-tuning").addEventListener("click",()=>run(async()=>{
        const name=$("lab-tuning-name").value.trim(); if(!name) throw Error("Name your custom tuning first.");
        const courses=$("lab-tuning-notes").value.trim().split(/[\s,]+/).map(course=>course.split("/").map(bridge.noteMidi));
        const list=config.customTunings.filter(item=>item.name!==name); list.push({name,courses});
        await apply(true,{courses,instrumentLabel:`${courses.length}-course custom instrument`,tuningLabel:name,strings:[],customTunings:list});
    }));
    $("lab-save-scale").addEventListener("click",()=>run(async()=>{
        const name=$("lab-scale-name").value.trim(); if(!name) throw Error("Name your custom scale first.");
        const intervals=$("lab-formula").value.trim().split(/[\s,]+/).map(Number);
        if(intervals.some(value=>!Number.isInteger(value))) throw Error("Use whole-number semitone offsets, such as 0 2 3 5 7 8 10.");
        const list=config.customScales.filter(item=>item.name!==name); list.push({name,intervals});
        await apply(true,{scale:"custom",customFormula:intervals,customScales:list});
    }));
    for(const id of ["lab-tuning-name","lab-tuning-notes","lab-scale-name","lab-formula","practice-permutation"]) $(id).addEventListener("click",()=>{
        if(!bridge.onScreenKeyboard()) return;
        void run(async()=>{ const value=await bridge.call("keyboard",{label:$(id).closest("label").textContent,value:$(id).value}); if(value.value!==null) $(id).value=value.value; });
    });
    window.addEventListener("pigts:state",event=>{
        snapshot=event.detail;
        if(sessionBoot && snapshot.bootId!==sessionBoot) {
            session=null; stopDemo();
            $("practice-live").hidden=false;
            text("practice-prompt","The training service restarted — start a fresh session");
            void restoreClick().catch(error=>message(error.message));
            updateDisabled();
        }
        sessionBoot=snapshot.bootId;
        const player=snapshot.profiles.find(item=>item.id===snapshot.activeProfile);
        text("lab-player-label",player ? `${player.name} · progress saved on your Pi` : "Choose a player to save progress");
        if(snapshot.practiceSaveError) message(snapshot.practiceSaveError);
        if(!initialized) return;
        if(profile!==snapshot.activeProfile) void profileChanged(snapshot.activeProfile).catch(error=>message(error.message));
        else if(snapshot.practice && (!session || !session.active || snapshot.practice.id===session.id)) takeSession(snapshot.practice);
    });
    window.addEventListener("pigts:practice",event=>{
        const value=event.detail;
        if(value.bootId!==sessionBoot) { sessionBoot=value.bootId; streamSequence=0; }
        if(value.sequence<=streamSequence) return;
        streamSequence=value.sequence;
        if(value.practice && initialized) takeSession(value.practice);
    });
    window.addEventListener("pigts:live",event=>{ latestPitch=event.detail.detection; });
    document.addEventListener("visibilitychange",()=>{ if(document.hidden) stopDemo(); });
    window.addEventListener("pagehide",()=>{ stopped=true; stopDemo(); if(session?.active) bridge.call("practice/stop",{id:session.id}).catch(()=>{}); void restoreClick().catch(()=>{}); if(audio) audio.close(); });
    window.addEventListener("pigts:arcade-busy",event=>{ arcadePending=event.detail; updateDisabled(); });
    window.addEventListener("pigts:arcade-hint",()=>{ hintUntil=performance.now()+5000; });
    window.pigtsLabBridge={openArcade:()=>changeTab("arcade"), prepare:async()=>{ await restoreClick(); await apply(); },
        clock:setClick, restoreClock:restoreClick, getConfig:()=>config};
    void init().catch(error=>message(error.message));
})();
