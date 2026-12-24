'use strict';

// WGS84 grids bundled with the site. Keep a bounded cache of single-channel data.
const localGrids = (() => {
  const canvas = document.getElementById('map-raster');
  const caption = document.getElementById('raster-caption');
  const cache = new Map();
  const pending = new Map();
  let generation = 0;
  let timer;

  async function decode(name) {
    const image = new Image();
    image.src = 'data/maps/' + name + '.png';
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const data = new Uint8Array(width * height);
    const strip = document.createElement('canvas');
    strip.width = width;
    strip.height = 128;
    const ctx = strip.getContext('2d', {willReadFrequently: true});
    for (let y = 0; y < height; y += 128) {
      const h = Math.min(128, height - y);
      ctx.drawImage(image, 0, y, width, h, 0, 0, width, h);
      const rgba = ctx.getImageData(0, 0, width, h).data;
      for (let j = 0; j < width*h; j++) data[y*width+j] = rgba[j*4];
    }
    if (!name.includes('-')) {
      // Retain at most one global overview when changing overlays.
      cache.delete(name === 'light' ? 'population' : 'light');
    }
    cache.set(name, {width, height, data});
    if (cache.size > 24) cache.delete(cache.keys().next().value);
    return cache.get(name);
  }

  function load(name) {
    if (cache.has(name)) return Promise.resolve(cache.get(name));
    if (!pending.has(name)) pending.set(name, decode(name).finally(() => pending.delete(name)));
    return pending.get(name);
  }

  function tiles(west,south,east,north) {
    const ids = [];
    for (let y=Math.max(0,Math.floor((56-north)/4)); y<10 && 56-4*y>south; y++) {
      for (let x=Math.max(0,Math.floor((west-72)/4)); x<16 && 72+4*x<east; x++) ids.push([x,y]);
    }
    return ids;
  }

  // The POI basemap is in GCJ-02. Interpolate the shift across small screen
  // blocks, avoiding a full coordinate transformation per pixel.
  function draw(kind,blocks,overview) {
    const bounds = map.getBounds();
    const sw = bounds.getSouthWest(), ne = bounds.getNorthEast();
    const west = sw.getLng(), east = ne.getLng() + (ne.getLng()<west ? 360 : 0);
    const merc = lat => Math.asinh(Math.tan(lat*Math.PI/180));
    const top = merc(ne.getLat()), bottom = merc(sw.getLat());
    const w = canvas.width = Math.min(1440,canvas.clientWidth);
    const h = canvas.height = Math.min(1080,canvas.clientHeight);
    if (!w || !h) return;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(w,h);
    const light = kind==='light';
    const colors = light ? ['#14284e','#194eb9','#1285cd','#14ac88','#b6cd39','#ffb219','#fa6528','#dc3351','#9e2a85']
      : ['#d9ecff','#bedfff','#a8e2f0','#a7e4d0','#bee6b6','#dfe99f','#f4e89b','#f9ce9f','#f5b0a0','#ed9298','#e56f7b'];
    const thresholds = light ? [-21.8,-21.5,-21,-20.5,-20,-19.5,-19,-18] : [10,50,150,500,2000,10000,20000,30000,40000,50000];
    const palette = Array.from({length:256},(_,i)=>{
      const value = light ? -(16+(i-1)*6/254) : Math.expm1(i/21);
      const c = colors[thresholds.filter(t=>value>=t).length];
      return [parseInt(c.slice(1,3),16),parseInt(c.slice(3,5),16),parseInt(c.slice(5,7),16),light?148:132];
    });
    const step = 16;
    function row(y) {
      const lat = Math.atan(Math.sinh(top+(bottom-top)*(y+.5)/h))*180/Math.PI;
      const coords = [];
      for (let x=0;x<w+step;x+=step) coords.push(gcj02ToWgs84(west+(east-west)*(x+.5)/w,lat));
      return coords;
    }
    let a = row(0), b;
    for (let y=0;y<h;y++) {
      if (y%step===0) { a=b || a; b=row(y+step); }
      const fy=(y%step)/step;
      for (let x=0;x<w;x++) {
        const j=Math.floor(x/step), fx=(x%step)/step;
        let lon=(1-fy)*(a[j][0]*(1-fx)+a[j+1][0]*fx)+fy*(b[j][0]*(1-fx)+b[j+1][0]*fx);
        const lat=(1-fy)*(a[j][1]*(1-fx)+a[j+1][1]*fx)+fy*(b[j][1]*(1-fx)+b[j+1][1]*fx);
        if (lon>180) lon-=360;
        const tx=Math.floor((lon-72)/4), ty=Math.floor((56-lat)/4);
        const tile=tx>=0 && tx<16 && ty>=0 && ty<10 && blocks[ty*16+tx];
        let code;
        if (tile) {
          const scale=tile.width/4;
          code=tile.data[Math.floor((56-4*ty-lat)*scale)*tile.width+Math.floor((lon-72-4*tx)*scale)];
        } else if (overview) {
          const iy=Math.floor(((light?85:90)-lat)*16);
          code=overview.data[iy*overview.width+Math.floor((lon+180)*16)];
        }
        if (code) image.data.set(palette[code],4*(y*w+x));
      }
    }
    ctx.putImageData(image,0,0);
  }

  async function refresh(id) {
    const kind=activeOverlay;
    const bounds=map.getBounds();
    const sw=bounds.getSouthWest(), ne=bounds.getNorthEast();
    const west=sw.getLng()-.02, south=sw.getLat()-.02, east=ne.getLng()+.02, north=ne.getLat()+.02;
    const ids=tiles(west,south,east,north);
    const detailed=ids.length>0 && ids.length<=16 && east>west;
    const blocks=[];
    let missing=false, overview;
    if (detailed) {
      await Promise.all(ids.map(async ([x,y])=>{
        try { blocks[y*16+x]=await load(kind+'-'+x+'-'+y); }
        catch { missing=true; }
      }));
    }
    if (id!==generation) return;
    if (!detailed || missing || west<72 || east>136 || south<16 || north>56) {
      try { overview=await load(kind); } catch { missing=true; }
    }
    if (id!==generation) return;
    if (!overview && !blocks.some(Boolean)) {
      caption.textContent='图层加载失败，请移动地图重试';
      return;
    }
    canvas.hidden=false;
    draw(kind,blocks,overview);
    const detail = detailed && !missing && !overview;
    caption.textContent = kind==='light'
      ? 'Falchi 2016 · 天顶亮度 SQM · 左暗右亮'
      : 'Kontur 2023 · 人/平方公里 · '+(detail?'约 500 米':'含约 7 公里概览');
    if (missing) showToast(overview?'部分精细数据不可用，已使用概览':'部分地图数据加载失败，移动地图可重试');
    if (kind==='light' && (south < -59 || north > 85)) showToast('光污染数据覆盖南纬 59° 至北纬 85°');
  }

  function schedule(immediate=false) {
    const id=++generation;
    clearTimeout(timer);
    canvas.hidden=true;
    if (!map || !['population','light'].includes(activeOverlay)) return;
    caption.textContent='正在读取本地图层…';
    timer=setTimeout(()=>refresh(id).catch(()=>{
      if (id===generation) caption.textContent='加载失败，请移动地图重试';
    }),immediate===true?0:100);
  }
  // Clip scan lines to the non-zero winding region, so overlaps count once
  // and interior rings subtract. Integrate four subrows per 0.005° pixel.
  async function estimate(rings,signal) {
    let west=180, east=-180, north=-90, south=90;
    for (const ring of rings) for (const [lng,lat] of ring) {
      west=Math.min(west,lng); east=Math.max(east,lng);
      south=Math.min(south,lat); north=Math.max(north,lat);
    }
    if (west<72 || east>=136 || south<=16 || north>56) throw Error('本地精细人口图超出范围');
    const blocks=[];
    await Promise.all(tiles(west,south,east,north).map(async ([x,y])=>{
      blocks[y*16+x]=await load('population-'+x+'-'+y);
    }));
    const grid=rings.map(r=>r.map(([lng,lat])=>[(lng-72)*200,(56-lat)*200]));
    let total=0;
    for (let y=Math.floor((56-north)*200)+.125; y<(56-south)*200; y+=.25) {
      if (signal.aborted) throw new DOMException('Cancelled','AbortError');
      const crossings=[];
      for (const ring of grid) for (let k=1;k<ring.length;k++) {
        const [x0,y0]=ring[k-1], [x1,y1]=ring[k];
        if ((y0>y)===(y1>y)) continue;
        crossings.push([x0+(x1-x0)*(y-y0)/(y1-y0),y1>y0?1:-1]);
      }
      crossings.sort((a,b)=>a[0]-b[0]);
      const area=(111.195/200)**2*Math.cos((56-y/200)*Math.PI/180)/4;
      let winding=0, start=0;
      for (const [end,change] of crossings) {
        if (winding) {
          for (let x=Math.floor(start);x<end;x++) {
            const block=blocks[Math.floor(y/800)*16+Math.floor(x/800)];
            const code=block.data[(Math.floor(y)%800)*800+x%800];
            total+=Math.expm1(code/21)*area*(Math.min(end,x+1)-Math.max(start,x));
          }
        }
        winding+=change;
        start=end;
      }
    }
    return Math.round(total);
  }
  return {schedule,estimate};
})();
