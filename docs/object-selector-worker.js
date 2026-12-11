import './model-cache.js?v=1';
import {choosePromptMask} from './selection-mask.js?v=3';
let runtimePromise,model,processor,processed,embeddings;
let running=false;
function status(message){self.postMessage({status:message});}
async function runtime(){
  if(!runtimePromise)runtimePromise=import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.0').catch(error=>{runtimePromise=undefined;throw error;});
  const api=await runtimePromise;
  api.env.allowLocalModels=false;
  api.env.useBrowserCache=false;
  api.env.useCustomCache=true;
  api.env.customCache=createModelCache('transformers-cache');
  api.env.backends.onnx.wasm.numThreads=1;
  return api;
}
function progress(event){
  if(event.status==='progress' && Number.isFinite(event.progress))
    status('SAM · Descargando '+(event.file||'modelo')+' · '+Math.round(event.progress)+' %');
  else if(event.status==='done')status('SAM · Archivo listo: '+(event.file||'modelo'));
}
function dispose(value){for(const tensor of Object.values(value||{}))tensor?.dispose?.();}
self.onmessage=async({data})=>{
 if(running){self.postMessage({error:'SAM ya está procesando una solicitud.'});return;}
 running=true;
 let step='iniciar el motor CPU';
 try{
  const {SamModel,AutoProcessor,RawImage,Tensor}=await runtime();
  if(data.photo){
   if(!model){
    step='cargar SlimSAM';status('Descargando o recuperando SlimSAM de la caché…');
    processor=await AutoProcessor.from_pretrained('Xenova/slimsam-77-uniform',{progress_callback:progress});
    model=await SamModel.from_pretrained('Xenova/slimsam-77-uniform',{device:'wasm',dtype:'fp32',progress_callback:progress});
   }
   step='preparar la imagen';status('SAM · Preparando imagen…');
   dispose(embeddings);embeddings=undefined;
   dispose(processed);processed=undefined;
   const url=URL.createObjectURL(data.photo);
   try{processed=await processor(await RawImage.fromURL(url));}finally{URL.revokeObjectURL(url);}
   step='calcular la representación de la imagen';status('SAM · Analizando imagen en CPU…');
   embeddings=await model.get_image_embeddings(processed);
   processed.pixel_values?.dispose?.();delete processed.pixel_values;
   self.postMessage({ready:true});
  }else if(data.points){
   if(!embeddings||!processed)throw Error('Primero cargá la imagen en SAM.');
   step='interpretar los puntos';
   const size=processed.reshaped_input_sizes[0],n=data.points.length;
   if(!n||!size||size.length!==2)throw Error('No hay puntos o dimensiones válidas.');
   const input_points=new Tensor('float32',Float32Array.from(data.points.flatMap(p=>[p.x*size[1],p.y*size[0]])),[1,1,n,2]);
   const input_labels=new Tensor('int64',BigInt64Array.from(data.points.map(p=>BigInt(p.label))),[1,1,n]);
   let output,masks;
   try{
    step='ejecutar el decodificador';status('SAM · Detectando contorno…');
    output=await model({...embeddings,input_points,input_labels});
    step='reconstruir la máscara';
    masks=await processor.post_process_masks(output.pred_masks,processed.original_sizes,processed.reshaped_input_sizes);
    const tensor=masks[0],dims=tensor.dims,scores=output.iou_scores.data;
    // HF returns [pointBatch, candidates, height, width] (or [candidates,height,width]).
    // Read channels directly, rather than converting a boolean multi-mask tensor to an RGB image.
    const height=dims.at(-2),width=dims.at(-1),candidates=dims.at(-3),plane=width*height;
    if(!Number.isInteger(width)||!Number.isInteger(height)||!plane||candidates!==scores.length||tensor.data.length!==plane*candidates)
      throw Error('Dimensiones de máscara inesperadas: '+dims.join(' × '));
    const interleaved=new Uint8Array(plane*candidates);
    for(let c=0;c<candidates;c++)for(let i=0;i<plane;i++)interleaved[i*candidates+c]=tensor.data[c*plane+i]>0?255:0;
    const best=choosePromptMask(interleaved,scores,width,height,data.points);
    const alpha=new Uint8Array(plane);
    for(let i=0;i<plane;i++)alpha[i]=interleaved[i*candidates+best];
    self.postMessage({alpha,width,height},[alpha.buffer]);
   }finally{input_points.dispose?.();input_labels.dispose?.();dispose(output);for(const tensor of masks||[])tensor.dispose?.();}
  }
 }catch(error){self.postMessage({error:'SAM: no se pudo '+step+'. '+(error.message||String(error))});}
 finally{running=false;}
};
