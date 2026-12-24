"""Build local maps with numpy, scipy, Pillow and pyarrow. See README for sources."""
import sys
from pathlib import Path
import numpy as np
from scipy.ndimage import gaussian_filter
import pyarrow.parquet as pq
from PIL import Image

source, atlas = map(Path, sys.argv[1:])
out = Path('data/maps')
out.mkdir(parents=True,exist_ok=True)
# WGS84. Distribute H3 centre counts to adjacent pixels, conserving total mass.
global_counts = np.zeros((180*16,360*16),np.float32)
asia = np.zeros((40*200,64*200),np.float32)
def accumulate(dst,lon,lat,people,west,north,scale):
    x=(lon-west)*scale-.5
    y=(north-lat)*scale-.5
    col=np.floor(x).astype(int)
    row=np.floor(y).astype(int)
    for j,wy in [(row,1-(y-row)),(row+1,y-row)]:
        for i,wx in [(col,1-(x-col)),(col+1,x-col)]:
            np.add.at(dst,(j.clip(0,dst.shape[0]-1),i.clip(0,dst.shape[1]-1)),people*wx*wy)

def save_grid(counts,north,scale,name):
    lat=north-(np.arange(len(counts))+.5)/scale
    area=(111.195/scale)**2*np.cos(np.radians(lat))[:,None]
    density=counts/area
    # 8-bit logarithmic coding. Zero stays transparent.
    code=np.rint(21*np.log1p(density)).clip(0,255).astype('uint8')
    Image.fromarray(code).save(out/name)

def chunks(image,scale,prefix):
    width=scale*4
    for y in range(10):
        for x in range(16):
            image.crop((x*width,y*width,(x+1)*width,(y+1)*width)).save(out/f'{prefix}-{x}-{y}.png')

paths=sorted((source/'tiles/r8').glob('*/*.parquet'))
if len(paths)!=12761: raise ValueError('Incomplete Kontur tiles')
for start in range(0,len(paths),150):
    block=pq.read_table(paths[start:start+150],columns=['lng','lat','population'],partitioning=None)
    lon,lat,people=(block[k].to_numpy().astype(float) for k in ('lng','lat','population'))
    accumulate(global_counts,lon,lat,people,-180,90,16)
    sel=(lon>=72)&(lon<136)&(lat>16)&(lat<=56)
    accumulate(asia,lon[sel],lat[sel],people[sel],72,56,200)
print('Total',global_counts.sum(dtype=float),'Asia window',asia.sum(dtype=float))
assert abs(global_counts.sum(dtype=float)-8031924024)<5000
save_grid(global_counts,90,16,'population.png')
# Suppress interference between the H3 centres and the rectangular output grid.
gaussian_filter(asia,0.66,output=asia)
for y in range(10):
    for x in range(16):
        save_grid(asia[y*800:y*800+800,x*800:x*800+800],56-4*y,200,f'population-{x}-{y}.png')
chunks(Image.open(atlas/'asia.png'),120,'light')
Image.open(atlas/'world.png').resize((5760,2304), Image.Resampling.BOX).save(out/'light.png')
