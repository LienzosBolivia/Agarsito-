const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const html=fs.readFileSync('index.html','utf8');
 const code='let switchingWorkspace=false;'+html.split('let switchingWorkspace=false;')[1].split('function selectWorkspaceTool(key)')[0];
 const original=new Blob(['original']),edited=new Blob(['edited']),mesh=new Blob(['mesh']);
 let saves=0;
 const context=vm.createContext({console,workspaceTab:'color',editorBusy:false,restoringDraft:false,workingPhoto:original,
  separateMeshLayer:undefined,selectionHistoryController:{blocked:()=>false},backgroundColorEdit:undefined,colorBitmap:{},compareColor:{checked:true},colorSliders:[{value:'20'}],
  composedResult:undefined,meshResult:undefined,restoredBitmap:undefined,cutoutBlob:undefined,savedCutoutActive:false,frameImage:undefined,
  workspaceStatus:{},rememberWorkspaceChange(){},busy(value){context.editorBusy=value;},
  workspaceOutput:async()=>({photo:context.workspaceTab==='mesh'?mesh:edited}),
  setWorkingPhoto(photo){context.workingPhoto=photo;context.colorBitmap=undefined;context.colorSliders=[{value:'0'}];context.meshResult=undefined;},
  showCutout(){},refreshColorSource:async()=>{},selectWorkspaceTool:key=>{context.workspaceTab=key;},
  historySnapshot:()=>({photo:context.workingPhoto}),historyKey:d=>d.photo===edited?'edited':'mesh',saveLatestWork:async()=>{saves++;},syncWorkspaceView(){}
 });
 vm.runInContext(code,context);
 await context.switchWorkspaceTool('mesh');assert.equal(context.workingPhoto,edited);assert.equal(context.workspaceTab,'mesh');assert.equal(saves,1);
 context.meshResult=mesh;await context.switchWorkspaceTool('restore');assert.equal(context.workingPhoto,mesh);assert.equal(saves,2);
 await context.switchWorkspaceTool('color');assert.equal(context.workingPhoto,mesh);assert.equal(saves,3);
 assert.equal(context.editorBusy,false);
 // Errors keep the outgoing tool and edited photo intact for retry.
 context.colorBitmap={};context.colorSliders=[{value:'10'}];context.workspaceOutput=async()=>{throw Error('fallo de conversión');};
 await context.switchWorkspaceTool('background');assert.equal(context.workspaceTab,'color');assert.equal(context.workingPhoto,mesh);assert.equal(context.editorBusy,false);
 // Navigation out of a changed frame must never bake a new photo or reset sliders.
 context.workspaceTab='frame';context.frameImage={};context.framing={hidden:false};
 const before= context.workingPhoto;const controlValues=['20,27','portrait','67','50','110','0'];
 context.frameControls=controlValues.map(value=>({value}));context.frameFill=undefined;
 context.workspaceOutput=()=>{throw Error('Cambiar de herramienta no debe aplicar el encuadre');};
 await context.switchWorkspaceTool('mesh');assert.equal(context.workingPhoto,before);assert.equal(context.frameControls[2].value,'67');assert.equal(context.frameControls[4].value,'110');
 await context.switchWorkspaceTool('frame');assert.equal(context.workingPhoto,before);
 console.log('OK: color y malla pasan a la foto activa al cambiar de herramienta; guardado esperado y fallo sin pérdida.');
})();
