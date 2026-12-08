// Blend only painted pixels. Transparent pixels never contribute colour.
export function retouchPixels(data,width,height,weights,mode,sampleRadius=2){
 const output=new Uint8ClampedArray(data);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=y*width+x,k=i*4,w=weights[i];if(!w || !data[k+3])continue;
  if(mode==='erase'){output[k+3]=Math.round(data[k+3]*(1-w));continue;}
  let red=0,green=0,blue=0,total=0;
  for(const dy of [-sampleRadius,0,sampleRadius])for(const dx of [-sampleRadius,0,sampleRadius]){
   const xx=x+dx,yy=y+dy;if(xx<0||yy<0||xx>=width||yy>=height)continue;
   const j=(yy*width+xx)*4,a=data[j+3]/255;
   red+=data[j]*a;green+=data[j+1]*a;blue+=data[j+2]*a;total+=a;
  }
  if(total){const mix=w*.65;output[k]=data[k]*(1-mix)+red/total*mix;output[k+1]=data[k+1]*(1-mix)+green/total*mix;output[k+2]=data[k+2]*(1-mix)+blue/total*mix;}
 }
 return output;
}
