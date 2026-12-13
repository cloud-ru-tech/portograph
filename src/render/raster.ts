/** Bound a single uncompressed RGBA surface to 256 MiB. Resvg also
 * needs temporary storage and an encoder. Never silently change scale. */
export function checkRasterSize(width:number,height:number,scale:number) {
  if (!Number.isFinite(scale) || scale<=0) throw new Error('PNG scale must be a positive finite number');
  const w=Math.ceil(width*scale), h=Math.ceil(height*scale);
  const pixels=64*1024*1024;
  if (w*h<=pixels && w>0 && h>0) return;
  const suggestion=Number((0.99*Math.sqrt(pixels/(width*height))).toPrecision(3));
  const smaller=Number.isFinite(suggestion) && suggestion>0 && Math.ceil(width*suggestion)*Math.ceil(height*suggestion)<=pixels
    ? ' Try --scale '+suggestion+' or export SVG.' : ' Export SVG instead.';
  throw new Error('PNG size '+w+' × '+h+' exceeds the 64 megapixel limit.'+smaller);
}
