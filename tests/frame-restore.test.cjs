const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
(async()=>{
 const html=fs.readFileSync('index.html','utf8');
 const controls=Array.from({length:6},()=>({value:''})),renders=[];
 let readyA,readyB;
 const makeSource=(src,decode)=>({src,decode,naturalWidth:800,naturalHeight:1080,closest:()=>({hidden:false})});
 const a=makeSource('photo-A',()=>new Promise(resolve=>readyA=resolve)),b=makeSource('photo-B',()=>new Promise(resolve=>readyB=resolve));
 const context=vm.createContext({frameRequest:0,frameImage:undefined,frameControls:controls,orientation:controls[1],frameX:controls[2],frameY:controls[3],frameZoom:controls[4],frameExpand:controls[5],framing:{hidden:true},applyFrame:{},workspaceTab:'frame',clearFrameFill(){},showFramePreview(){renders.push(controls.map(c=>c.value));},syncWorkspaceView(){},queueAutosave(){},document:{querySelector:()=>({textContent:''})}});
 const code='async function openFraming('+html.split('async function openFraming(')[1].split('function closeFraming(')[0];vm.runInContext(code,context);
 const old=context.openFraming(a,'anterior',['20,27','portrait','67','50','110','0']);
 const fresh=context.openFraming(b,'deshacer',['20,27','portrait','61','54','115','0']);
 readyB();await fresh;assert.equal(controls[2].value,'61');assert.equal(controls[4].value,'115');
 readyA();await old;assert.equal(controls[2].value,'61');assert.equal(controls[4].value,'115');assert.equal(renders.length,1);
 console.log('OK: controles restaurados antes de dibujar; una decodificación antigua no sobrescribe Deshacer.');
})();
