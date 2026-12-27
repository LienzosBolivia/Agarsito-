// Same image-space rotation for previews, small exports, and PNG tiles.
function drawFramedImage(ctx,image,box,outputWidth,outputHeight,reference){
 const width=reference?.width || image.naturalWidth || image.width;
 const height=reference?.height || image.naturalHeight || image.height;
 const sx=outputWidth/box.width,sy=outputHeight/box.height;
 const angle=(Number(box.rotation)||0)%360;
 ctx.imageSmoothingQuality='high';
 if(!angle){ctx.drawImage(image,-box.x*sx,-box.y*sy,width*sx,height*sy);return;}
 ctx.save();
 try{
  ctx.scale(sx,sy);ctx.translate(width/2-box.x,height/2-box.y);
  ctx.rotate(angle*Math.PI/180);
  ctx.drawImage(image,-width/2,-height/2,width,height);
 }finally{ctx.restore();}
}
// Exact inverse of drawFramedImage: maps normalized [0,1] frame coords to normalized [0,1] source coords.
function frameToSourcePoint(u,v,box,width,height){
 if(!box || !width || !height)return [u,v];
 let px=box.x+u*box.width-width/2;
 let py=box.y+v*box.height-height/2;
 const angle=(Number(box.rotation)||0)%360;
 if(angle){
  const rad=-angle*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad);
  const rx=c*px-s*py,ry=s*px+c*py;
  px=rx;py=ry;
 }
 return [(px+width/2)/width,(py+height/2)/height];
}
// Applies the exact canvas transform so source-space [0..width, 0..height] strokes match the framed overlay.
function applyFrameTransform(ctx,box,outputWidth,outputHeight,width,height){
 if(!box || !width || !height)return;
 const sx=outputWidth/box.width,sy=outputHeight/box.height;
 const angle=(Number(box.rotation)||0)%360;
 ctx.scale(sx,sy);
 if(!angle){ctx.translate(-box.x,-box.y);return;}
 ctx.translate(width/2-box.x,height/2-box.y);
 ctx.rotate(angle*Math.PI/180);
 ctx.translate(-width/2,-height/2);
}
globalThis.drawFramedImage=drawFramedImage;
globalThis.frameToSourcePoint=frameToSourcePoint;
globalThis.applyFrameTransform=applyFrameTransform;
