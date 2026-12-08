// Intersect the model selection with the painted permission mask.
export function clipSelection(alpha,width,height,area,areaWidth,areaHeight){
 const result=new Uint8Array(alpha);
 if(area)for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const ax=Math.min(areaWidth-1,Math.floor(x*areaWidth/width)),ay=Math.min(areaHeight-1,Math.floor(y*areaHeight/height));
  if(area[(ay*areaWidth+ax)*4+3]<128)result[y*width+x]=0;
 }
 return result;
}
// A negative prompt may remove selection, but can never grow it.
export function restrictExclusion(next,previous,width,height,point){
 const result=new Uint8Array(next),cx=Math.min(width-1,Math.floor(point.x*width)),cy=Math.min(height-1,Math.floor(point.y*height));
 for(let i=0;i<result.length;i++)if(!previous[i])result[i]=0;
 result[cy*width+cx]=0;
 return result;
}
// Prefer candidate masks that obey foreground/background prompts before IoU.
export function choosePromptMask(data,scores,width,height,points){
 let best=0,bestValue=-Infinity;
 for(let candidate=0;candidate<scores.length;candidate++){
  let value=scores[candidate];
  for(const p of points){
   const x=Math.min(width-1,Math.floor(p.x*width)),y=Math.min(height-1,Math.floor(p.y*height));
   const inside=data[(y*width+x)*scores.length+candidate]!==0;
   if(inside!==(p.label===1))value-=2;
  }
  if(value>bestValue){bestValue=value;best=candidate;}
 }
 return best;
}

// Complement the final clipped selection over the entire image.
export function invertSelection(alpha){
 return Uint8Array.from(alpha,value=>255-value);
}
