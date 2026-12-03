const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('index.html','utf8');
const elements={'mesh-adjust':{checked:false},'mesh-adjust-controls':{hidden:true},'mesh-shift-x':{value:'0'},'mesh-shift-y':{value:'0'},'mesh-size':{value:'100'}};
const context=vm.createContext({Number,meshResult:undefined,editorBusy:false,separateMeshLayer:undefined,document:{querySelector:id=>elements[id.slice(1)],getElementById:id=>elements[id]},clearMesh(){},refreshMeshControls(){},saveLatestWork(){},syncSeparateMeshView(){}});
const code='const meshAdjust='+html.split('const meshAdjust=')[1].split('const meshFile=')[0];vm.runInContext(code,context);
assert.equal(context.activeMeshPlacement(),undefined);assert.equal(elements['mesh-adjust-controls'].hidden,true);
elements['mesh-adjust'].checked=true;elements['mesh-adjust'].onchange();assert.equal(elements['mesh-adjust-controls'].hidden,false);
elements['mesh-shift-x'].value='10';elements['mesh-shift-y'].value='20';elements['mesh-size'].value='50';
elements['mesh-shift-x'].oninput();elements['mesh-shift-y'].oninput();context.separateMeshLayer={overlay:'original'};elements['mesh-size'].oninput();
assert.equal(context.separateMeshLayer.placement.x,.1);assert.equal(context.separateMeshLayer.placement.y,.2);assert.equal(context.separateMeshLayer.placement.scale,.5);
elements['mesh-adjust'].checked=false;elements['mesh-adjust'].onchange();assert.equal(elements['mesh-adjust-controls'].hidden,true);assert.equal(context.separateMeshLayer.placement,undefined);
elements['mesh-adjust'].checked=true;elements['mesh-adjust'].onchange();assert.equal(context.separateMeshLayer.placement.scale,.5,'Conserva el ajuste al volver a marcar');
assert(html.includes('id="mesh-shift-x" type="range" min="-5" max="5" step="0.01"'));
assert(html.includes('id="mesh-size" type="range" min="90" max="110" step="0.01"'));
console.log('OK: barras ocultas por defecto, ajuste opcional de capa separada y vuelta a posición original al desmarcar.');

// Saved values outside the newer fine range must not be clamped or reset.
context.setMeshTransformState({x:.12,y:-.08,scale:.6});
assert.equal(elements['mesh-size'].min,'60');assert.equal(elements['mesh-size'].value,'60');
elements['mesh-shift-x'].value='0.01';elements['mesh-shift-x'].oninput();
assert.equal(context.activeMeshPlacement().scale,.6);assert.equal(context.activeMeshPlacement().y,-.08);
assert.equal(context.activeMeshPlacement().x,.0001);
// A delayed resize/load callback must render the current controls, not a stale descriptor.
const styles={};context.acceptMeshLayer={};context.editorBusy=false;context.workspaceTab='mesh';context.meshDimensions={};context.displayedFrameBox=undefined;
context.separateMeshStage={style:{}};context.separateMeshImage={style:{setProperty:(name,value)=>styles[name]=value}};
const image={getBoundingClientRect:()=>({left:10,top:20,width:1000,height:1400})};
context.stage={clientLeft:0,clientTop:0,getBoundingClientRect:()=>({left:10,top:20}),querySelector:()=>({querySelector:()=>image})};
context.separateMeshLayer={overlay:'original',anchor:{x:.8,y:.2},placement:{x:99,y:99,scale:1}};
const viewCode='function syncSeparateMeshView('+html.split('function syncSeparateMeshView(')[1].split('async function renderSeparateMesh(')[0];vm.runInContext(viewCode,context);
context.syncSeparateMeshView();const stable={...styles};context.syncSeparateMeshView();assert.deepEqual(styles,stable);
assert.equal(styles.width,'600px');assert.equal(styles.height,'840px');
assert(Math.abs(parseFloat(styles.left)-320.1)<1e-8);
elements['mesh-adjust'].checked=false;elements['mesh-adjust'].onchange();assert.equal(styles.width,'1000px');
elements['mesh-adjust'].checked=true;elements['mesh-adjust'].onchange();assert.equal(styles.width,'600px');
console.log('OK: no hay saltos por rangos antiguos, otra barra ni refrescos tardíos; comparación reversible estable.');

// Framing crops both base and overlay using the same original coordinate space.
context.frameImage={naturalWidth:1000,naturalHeight:1400};context.displayedFrameBox={x:100,y:200,width:500,height:700};
context.syncSeparateMeshView();assert.equal(styles.width,'1200px');assert.equal(styles.height,'1680px');
console.log('OK: encuadre compartido conserva las coordenadas originales de la malla.');
