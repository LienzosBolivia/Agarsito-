const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const html=fs.readFileSync('index.html','utf8');
 const block='let selectionHistoryController,pendingRecoveredSelection;'+html.split('let selectionHistoryController,pendingRecoveredSelection;')[1].split('function saveLatestWork(')[0];
 const photoA=new Blob(['A']),photoB=new Blob(['B']);
 let current={photo:photoA,colors:['0','0','0'],strokes:[],eraseStrokes:[]},recovered=0,keyboard;
 const context=vm.createContext({Blob,WeakMap,JSON,queueMicrotask,editorBusy:false,restoringDraft:false,workingPhoto:photoA,
  undoWorkspace:{},redoWorkspace:{},workspaceStatus:{},latestWork:()=>current,
  recoverWork:async draft=>{recovered++;current={...draft};context.workingPhoto=draft.photo;},saveLatestWork(){},
  document:{addEventListener(type,handler){if(type==='keydown')keyboard=handler;}}
 });
 vm.runInContext(block,context);
 vm.runInContext('rememberWorkspaceChange()',context);
 current={...current,photo:photoB};context.workingPhoto=photoB;vm.runInContext('rememberWorkspaceChange()',context);
 await context.undoWorkspace.onclick();assert.equal(current.photo,photoA);assert.equal(recovered,1);
 await context.redoWorkspace.onclick();assert.equal(current.photo,photoB);
 current={...current,colors:['15','0','0']};vm.runInContext('rememberWorkspaceChange()',context);
 await context.undoWorkspace.onclick();assert.equal(current.colors[0],'0');
 await context.redoWorkspace.onclick();assert.equal(current.colors[0],'15');
 await context.undoWorkspace.onclick();current={...current,colors:['25','0','0']};vm.runInContext('rememberWorkspaceChange()',context);assert.equal(context.redoWorkspace.disabled,true);
 let prevented=false;keyboard({ctrlKey:true,key:'z',target:{tagName:'DIV'},preventDefault(){prevented=true;}});await new Promise(resolve=>setImmediate(resolve));assert(prevented);assert.equal(current.colors[0],'0');
 prevented=false;keyboard({ctrlKey:true,key:'z',target:{tagName:'INPUT',type:'text'},preventDefault(){prevented=true;}});assert.equal(prevented,false);
 assert(!html.includes('Guardar avance'));assert(!html.includes('saveWorkspace'));
 const picker=html.split('picker.onchange = () => {')[1].split('function setWorkingPhoto')[0];assert(!picker.includes('resetWorkspaceHistory'));
 console.log('OK: historial único de fotos y ajustes, deshacer/rehacer, rama nueva, Ctrl+Z y guardado automático sin botón.');
})();
