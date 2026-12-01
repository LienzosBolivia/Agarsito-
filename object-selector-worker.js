import {choosePromptMask} from './selection-mask.js?v=2';
import {env,SamModel,AutoProcessor,RawImage,Tensor} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.0';
env.allowLocalModels=false;
env.backends.onnx.wasm.numThreads=1;
let model,processor,processed,embeddings;
self.onmessage=async({data})=>{
 try {
  if(data.photo){
   if(!model){
    self.postMessage({status:'Descargando y preparando SlimSAM por primera vez…'});
    processor=await AutoProcessor.from_pretrained('Xenova/slimsam-77-uniform');
    model=await SamModel.from_pretrained('Xenova/slimsam-77-uniform',{device:'wasm',dtype:'fp32'});
   }
   if(embeddings) for(const t of Object.values(embeddings)) t.dispose?.();
   const url=URL.createObjectURL(data.photo);
   try {processed=await processor(await RawImage.fromURL(url));} finally {URL.revokeObjectURL(url);}
   embeddings=await model.get_image_embeddings(processed);
   self.postMessage({ready:true});
  } else if(data.points){
   const size=processed.reshaped_input_sizes[0],n=data.points.length;
   const input_points=new Tensor('float32',data.points.flatMap(p=>[p.x*size[1],p.y*size[0]]),[1,1,n,2]);
   const input_labels=new Tensor('int64',data.points.map(p=>BigInt(p.label)),[1,1,n]);
   let output;
   try {
    output=await model({...embeddings,input_points,input_labels});
    const masks=await processor.post_process_masks(output.pred_masks,processed.original_sizes,processed.reshaped_input_sizes);
    const mask=RawImage.fromTensor(masks[0][0]);
    const scores=output.iou_scores.data;
    const best=choosePromptMask(mask.data,scores,mask.width,mask.height,data.points);
    const alpha=new Uint8Array(mask.width*mask.height);
    for(let i=0;i<alpha.length;i++) alpha[i]=mask.data[scores.length*i+best] ? 255:0;
    self.postMessage({alpha,width:mask.width,height:mask.height},[alpha.buffer]);
   } finally {input_points.dispose?.();input_labels.dispose?.();if(output) for(const t of Object.values(output)) t.dispose?.();}
  }
 }catch(e){self.postMessage({error:e.message || String(e)});}
};
