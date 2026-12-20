/* Original Pi-GTS string-lane renderer. Visuals never grade or advance input. */
(() => {
    "use strict";
    const palette=["#4ee1cf","#ffbd57","#b693ff","#63b9ff","#ff7ab9","#c4ef64"];
    function draw(ctx,{plan,index=0,quarter=null,mode="wait",countIn=0,feedback="",width=960,height=420,hidden=false,colourBlind=false,targetColour="#ffdf38"}){
        ctx.save();ctx.clearRect(0,0,width,height);
        const bg=ctx.createLinearGradient(0,0,0,height);bg.addColorStop(0,"#101b32");bg.addColorStop(1,"#102f38");ctx.fillStyle=bg;ctx.fillRect(0,0,width,height);
        const label=(copy,x,y,size=18,color="#d8f4f1",align="center")=>{ctx.font=`700 ${size}px system-ui`;ctx.fillStyle=color;ctx.textAlign=align;ctx.fillText(String(copy),x,y);};
        if(hidden){label("Recall the passage · use Hint if needed",width/2,height/2,22);ctx.restore();return;}
        if(!plan?.steps?.length){label("Choose an exercise or passage to see the route",width/2,height/2,22);ctx.restore();return;}
        index=Math.max(0,Math.min(index,plan.steps.length-1));
        const target=plan.steps[index],n=plan.settings.courses.length,leftHand=plan.settings.handedness==="left",horizon=height*.15,hit=height*.77,look=8;
        const colors=colourBlind?["#56b4e9","#f0e442","#cc79a7","#009e73","#e69f00","#ffffff"]:palette;
        const project=(s,depth)=>({x:width/2+((leftHand?n-1-s:s)/Math.max(1,n-1)-.5)*width*(.86-.68*depth),y:horizon+(hit-horizon)*Math.pow(1-depth,1.6)});
        for(let s=0;s<n;s++){
            const far=project(s,1),near=project(s,0);ctx.strokeStyle=colors[s%colors.length]+"99";ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(far.x,far.y);ctx.lineTo(near.x,near.y);ctx.stroke();
            const midi=plan.settings.courses[s][0]+(plan.settings.capo||0),name=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"][midi%12]+(Math.floor(midi/12)-1);
            label(`${n-s} · ${name}`,near.x,hit+43,Math.min(18,width/n*.16),colors[s%colors.length]);
        }
        const q=quarter??target.quarter??index/(plan.settings.notesPerBeat||1),timed=mode==="timed"&&Number.isFinite(quarter);
        if(timed)for(let beat=Math.ceil(q);beat<=q+look;beat++){
            const d=(beat-q)/look,a=project(0,d),b=project(n-1,d);ctx.strokeStyle=beat%4===0?"#c2e6e655":"#c2e6e61a";ctx.lineWidth=beat%4===0?2:1;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
        }
        const a=project(0,0),b=project(n-1,0);ctx.strokeStyle=feedback==="hit"?"#6effc5":"#ffffff";ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(Math.min(a.x,b.x)-38,hit);ctx.lineTo(Math.max(a.x,b.x)+38,hit);ctx.stroke();
        let drawn=0;
        for(let i=Math.min(plan.steps.length-1,index+14);i>=index;i--){
            const step=plan.steps[i],delta=timed?(step.quarter??i/(plan.settings.notesPerBeat||1))-q:(i-index)*1.1;
            if(delta<-.5||delta>look)continue;
            const depth=Math.max(0,Math.min(1,delta/look)),current=i===index,positions=step.targetKind==="chord"?step.positions:step.position?[step.position]:step.positions||[];
            const points=[];
            for(const cell of positions||[]){
                if(!Number.isInteger(cell.string)||cell.string<0||cell.string>=n||!Number.isInteger(cell.fret))continue;
                const p=project(cell.string,depth),size=(current?26:23)*(1-depth*.45);points.push(p);
                // Open markers are rectangular with O; fretted notes have rounded sides.
                const fill=current?targetColour:colors[cell.string%colors.length],rgb=/^#[0-9a-f]{6}$/i.test(fill)?fill.slice(1).match(/../g).map(v=>parseInt(v,16)):[255,223,56],ink=rgb[0]*.299+rgb[1]*.587+rgb[2]*.114>150?"#102532":"#ffffff";
                ctx.fillStyle=fill;ctx.strokeStyle=current?"#ffffff":"#173444";ctx.lineWidth=current?4:2;
                ctx.beginPath();ctx.roundRect(p.x-size,p.y-size*.65,size*2,size*1.3,cell.fret===0?3:12);ctx.fill();ctx.stroke();
                label(cell.fret===0?"O":cell.fret,p.x,p.y+size*.27,size*1.05,ink);drawn++;
            }
            if(points.length>1){
                const min=Math.min(...points.map(p=>p.x)),max=Math.max(...points.map(p=>p.x)),y=points[0].y-31*(1-depth*.4);
                ctx.strokeStyle=current?"#ffffff":"#aacbdc";ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(min,y+6);ctx.lineTo(min,y);ctx.lineTo(max,y);ctx.lineTo(max,y+6);ctx.stroke();
                if(current)label("TOGETHER",width/2,y-8,16);
            }
        }
        label(countIn?`GET READY · ${countIn}`:timed?"PLAY AT THE WHITE LINE":"PLAY NOW · route waits for your guitar",width/2,28,20);
        label(target.targetKind==="chord"?(typeof target.chord==="string"?target.chord:target.note||"Chord"):target.note||"Follow the target",width/2,height-20,20);
        label("O = open · numbers = frets · lane labels = strings",width/2,55,13,"#9fbac9");
        ctx.restore();return {drawn,index,timed};
    }
    window.pigtsHighway={draw};
    function mount(){
        const bridge=window.pigtsSetupBridge,pages=window.pigtsPages;if(!bridge||!pages)return;
        let snapshot=bridge.getState(),session=snapshot?.practice,last=0,stopped=false;
        const panels=[],selectors=[];
        for(const pageId of ["practice","harmony"]){
            const page=pages.page(pageId),panel=document.createElement("section");panel.className="training-highway card";panel.hidden=true;
            const canvas=document.createElement("canvas");canvas.width=960;canvas.height=420;canvas.setAttribute("role","img");canvas.setAttribute("aria-label","String lanes, fret targets and upcoming notes");panel.append(canvas);
            const help=document.createElement("p");help.textContent="Follow the marked lane and fret. Linked notes are played together. Detection checks the sound; string locations guide your hands.";panel.append(help);
            const anchor=page.querySelector(pageId==="practice"?"#practice-live":".harmony-live");anchor?.after(panel);panels.push({pageId,panel,canvas,ctx:canvas.getContext("2d")});
            const label=document.createElement("label");label.className="highway-view-choice";label.append("Playing view ");const select=document.createElement("select");for(const[key,copy]of [["board","Fretboard / diagram"],["lanes","String lanes"],["both","Lanes + fretboard"]])select.add(new Option(copy,key));label.append(select);page.querySelector(".training-runbar")?.append(label);selectors.push(select);
            select.onchange=async()=>{select.disabled=true;try{await bridge.call("appearance/settings",{trainingVisual:select.value});}catch(e){help.textContent=e.message;}finally{select.disabled=false;}};
        }
        const arcadeLabel=document.createElement("label"),arcadeSelect=document.createElement("select");arcadeLabel.className="highway-view-choice";arcadeLabel.append("Playing view ");
        for(const[key,copy]of [["board","Game scene"],["lanes","String lanes · supported games"],["both","Lanes + fretboard"]])arcadeSelect.add(new Option(copy,key));
        arcadeLabel.append(arcadeSelect);pages.page("arcade").querySelector(".training-runbar")?.append(arcadeLabel);selectors.push(arcadeSelect);
        arcadeSelect.onchange=async()=>{arcadeSelect.disabled=true;try{await bridge.call("appearance/settings",{trainingVisual:arcadeSelect.value});}catch(e){pages.page("arcade").querySelector("#arcade-message").textContent=e.message;}finally{arcadeSelect.disabled=false;}};
        function take(next){if(!next){session=null;return;}const old=session;if(old?.id===next.id&&(next.revision<old.revision||next.revision===old.revision&&next.frame<old.frame)){if(next.plan&&!old.plan)old.plan=next.plan;return;}session={...next,plan:next.plan||(old?.id===next.id?old.plan:null)};}
        window.addEventListener("pigts:state",e=>{snapshot=e.detail;take(snapshot.practice);});
        window.addEventListener("pigts:practice",e=>take(e.detail.practice));
        window.addEventListener("pagehide",()=>{stopped=true;});
        function paint(now){
            if(stopped)return;requestAnimationFrame(paint);if(document.hidden||now-last<50)return;last=now;
            const pageId=pages.current(),view=snapshot?.appearance?.trainingVisual||"board";selectors.forEach(s=>{s.value=view;});
            if(pageId==="arcade")document.documentElement.dataset.gtsVisual=view;
            for(const item of panels){
                const active=session?.active&&(pageId==="harmony"?session.kind==="harmony":!["harmony","repertoire","arcade","rhythm","listening"].includes(session.kind));
                const preview=pageId==="harmony"?window.pigtsHarmonyVisualBridge?.getPreview():window.pigtsLabBridge?.getModel()?.plan;
                const plan=active?session.plan:preview;
                const allowed=(!session?.active||active)&&plan&&!plan.study&&!plan.listening&&!plan.repertoire&&plan.settings.mode!=="free"&&plan.settings.family!=="recall"&&!plan.arcade?.memory&&plan.steps.every(s=>["note","chord"].includes(s.targetKind||"note"));
                const visible=pageId===item.pageId&&view!=="board"&&allowed;item.panel.hidden=!visible;
                if(pageId===item.pageId)document.documentElement.dataset.gtsVisual=allowed?view:"board";
                if(visible&&item.ctx)draw(item.ctx,{plan,index:active?session.index:pageId==="harmony"?window.pigtsHarmonyVisualBridge?.getIndex()||0:0,quarter:active?session.rhythm?.quarter??session.visualQuarter:null,mode:active?session.mode:"wait",countIn:active?session.countIn:0,feedback:active?session.feedbackKind:"",colourBlind:snapshot?.appearance?.colourBlind,targetColour:snapshot?.appearance?.targetNoteColor||"#ffdf38"});
            }
        }
        requestAnimationFrame(paint);
    }
    if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",mount,{once:true});else mount();
})();
