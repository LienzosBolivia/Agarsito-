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
globalThis.drawFramedImage=drawFramedImage;
