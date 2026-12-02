const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const html=fs.readFileSync('index.html','utf8');
 const overlay=new Blob(['unchanged-layer']),original=new Blob(['original-base']),edited=new Blob(['edited-base']),merged=new Blob(['merged']);
 let colourCalls=0,merges=0;
 const context=vm.createContext({console,Blob,workingPhoto:original,separateMeshLayer:{overlay,nativeSize:true},workspaceTab:'color',editorBusy:false,restoringDraft:false,savedCutoutActive:false,cutoutBlob:undefined,backgroundColorEdit:undefined,
  colorBitmap:{width:100,height:140},colorEnabled:()=>true,compareColor:{checked:true},colorSliders:[{value:'20'}],restoredBitmap:undefined,composedResult:undefined,meshResult:undefined,frameImage:undefined,
  paintColors:canvas=>{colourCalls++;assert.equal(canvas.width,100);},OffscreenCanvas:class {constructor(w,h){this.width=w;this.height=h;}async convertToBlob(){return edited;}},
  renderSeparateMesh:async(photo,layer)=>{merges++;assert.equal(photo,edited);assert.equal(layer.overlay,overlay);return {png:merged};},
  selectionHistoryController:{blocked:()=>false},workspaceStatus:{},rememberWorkspaceChange(){},busy:v=>context.editorBusy=v,
  setWorkingPhoto(photo,label,fromEdit,preserve){context.workingPhoto=photo;context.colorBitmap=undefined;context.colorSliders=[{value:'0'}];if(preserve===false)context.separateMeshLayer=undefined;},
  selectWorkspaceTool:key=>context.workspaceTab=key,historySnapshot:()=>({photo:context.workingPhoto,separateMeshLayer:context.separateMeshLayer}),historyKey:()=>'',saveLatestWork:async()=>{},syncWorkspaceView(){},refreshColorSource:async()=>{}
 });
 const outputs='async function workspaceBaseOutput('+html.split('async function workspaceBaseOutput(')[1].split('exportWorkspace.onclick =')[0];
 vm.runInContext(outputs,context);
 const baseOnly=await context.workspaceOutput({mergeLayer:false});assert.equal(baseOnly.photo,edited);assert.equal(merges,0);assert.equal(context.workingPhoto,original);
 const downloaded=await context.workspaceOutput();assert.equal(downloaded.photo,merged);assert.equal(merges,1);assert(context.separateMeshLayer,'Descargar no debe destruir la separación editable');
 assert.equal(await overlay.text(),'unchanged-layer');
 // Changing tabs applies colour to the base while retaining the same original layer.
 const navigation='let switchingWorkspace=false;'+html.split('let switchingWorkspace=false;')[1].split('function selectWorkspaceTool(key)')[0];vm.runInContext(navigation,context);
 await context.switchWorkspaceTool('mesh');assert.equal(context.workingPhoto,edited);assert.equal(context.separateMeshLayer.overlay,overlay);assert.equal(merges,1);
 // Accept explicitly merges once and removes the editable layer.
 context.workspaceTab='color';context.colorBitmap={width:100,height:140};context.colorSliders=[{value:'20'}];
 const accept='async function acceptSeparateMeshLayer('+html.split('async function acceptSeparateMeshLayer(')[1].split('meshSeparate.onchange=')[0];vm.runInContext(accept,context);
 await context.acceptSeparateMeshLayer();assert.equal(context.workingPhoto,merged);assert.equal(context.separateMeshLayer,undefined);assert.equal(merges,2);
 assert(colourCalls>=3);assert(html.includes('separateMeshLayer,keepMeshSeparate:meshSeparate.checked'));assert(html.includes('setSeparateMeshLayer(draft.separateMeshLayer)'));
 console.log('OK: color solo sobre base, capa intacta entre pestañas, descarga fusionada sin destruir edición, aceptación y persistencia.');
})();
