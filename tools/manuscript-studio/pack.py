"""Produce genuine independently rendered, antialiased manuscript layers.

Render with:
  blender -b -t 2 --python render.py
  OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=2 python3 pack.py
Requires Pillow, NumPy and SciPy.  All geometry/camera coordinates match the manuscript component.
"""
from pathlib import Path
from PIL import Image, ImageDraw
import numpy as np
from scipy.ndimage import gaussian_filter, median_filter, distance_transform_edt
import json,sys
D=Path(__file__).parent
LOGICAL=(891,730)
CROP=(111,20,1002,750)
HI=(1337,1095)
SCALE=1.5
CROP_PIXELS=tuple(x*SCALE for x in CROP)
GUARD=[(77,-3),(585,58),(513,677),(-1,618)] # ~7px expanded to encompass native cut edge

def crop(im,size):
    # Pillow's RGBA Resampling.LANCZOS performs alpha-premultiplied antialiasing.
    return im.resize(size,Image.Resampling.LANCZOS,box=CROP_PIXELS)

def material(im, name):
    a=np.asarray(im).copy()
    rgb=a[:,:,:3].astype(np.float32)
    alpha=a[:,:,3]/255.0
    # Fill almost transparent color samples with their nearest opaque paper color;
    # those samples retain their original alpha, avoiding color fringes.
    inside=alpha>.98
    distance,nearest=distance_transform_edt(~inside,return_indices=True)
    mask=~inside
    rgb[mask]=rgb[tuple(nearest[:,mask])]
    # Alpha-aware low-noise reference for each physical layer. Broad penumbrae and
    # light gradients survive; isolated Cycles sampling noise is suppressed.
    lum=np.dot(rgb,[.2126,.7152,.0722])
    median=median_filter(lum,3)
    sigma=2.6 if name=='rear' else 2.0
    den=gaussian_filter(alpha,sigma)
    base=gaussian_filter(median*alpha,sigma)/np.maximum(den,1e-6)
    # Where smooth geodesic reference gradients are high, retain true cut-edge
    # contrast rather than averaging over it. Preserve just a little material grain.
    guide=gaussian_filter(median,1.0)
    dy,dx=np.gradient(guide)
    strength=np.hypot(dx,dy)
    smooth=np.clip(1-(strength-4)/20,.08,.95)
    # Very edge-adjacent pixels use nearest real opaque samples, retain measured alpha.
    smooth*=np.clip((distance_transform_edt(inside)-1)/4,0,1)
    output=median+(base-median)*smooth
    # Original monochrome renderer; preserve tiny real neutral color differences.
    rgb+= (output-lum)[:,:,None]
    a[:,:,:3]=np.clip(rgb,0,255).astype(np.uint8)
    return Image.fromarray(a,'RGBA')

def guard_rear(im):
    m=Image.new('L', (im.width*3,im.height*3))
    d=ImageDraw.Draw(m)
    d.polygon([(round(x*im.width/LOGICAL[0]*3),round(y*im.height/LOGICAL[1]*3)) for x,y in GUARD],fill=255)
    m=m.resize(im.size,Image.Resampling.LANCZOS)
    a=np.array(im)
    allowed=np.array(m)
    outside=(a[:,:,3]>3)&(allowed==0)
    leakage={'nonzero_pixels_before_guard':int(outside.sum()), 'max_outside_alpha':int(a[:,:,3][outside].max(initial=0))}
    a[:,:,3]=np.minimum(a[:,:,3],allowed)
    return Image.fromarray(a,'RGBA'), leakage

def save_web(p,name):
    p.save(D/name,'WEBP',quality=90,method=3,alpha_quality=100,exact=False)

outputs={};info={}
for name in (sys.argv[1:] or ('rear','front')):
    raw=Image.open(D/f'duet-final-{name}-raw.png').convert('RGBA')
    assert raw.size==(1680,1260),raw.size
    hi=crop(raw,HI)
    hi=material(hi,name)
    if name=='rear':
        hi,leakage=guard_rear(hi)
        info['rear_guard']=leakage
    logical=hi.resize(LOGICAL,Image.Resampling.LANCZOS)
    if name=='rear':
        logical,leakage=guard_rear(logical)
        info['rear_logical_guard']=leakage
    save_web(hi,f'duet-final-{name}-1_5x.webp')
    save_web(logical,f'duet-final-{name}.webp')
    mobile=logical.copy()
    mobile.thumbnail((650,650),Image.Resampling.LANCZOS)
    save_web(mobile,f'duet-final-{name}-mobile.webp')
    outputs[name]=logical
    info[name]={'bbox':logical.getchannel('A').point(lambda x:255 if x>12 else 0).getbbox(),
                'high_resolution_size':hi.size,
                'logical_size':logical.size}

if len(outputs)==1:
    name=next(iter(outputs))
    paper=Image.new('RGBA',LOGICAL,'#15171b')
    paper.alpha_composite(outputs[name])
    paper.convert('RGB').save(D/f'duet-final-{name}-proof.jpg',quality=94)
    info['files']={p.name:p.stat().st_size for p in sorted(D.glob(f'duet-final-{name}*.webp'))}
    print(json.dumps(info,indent=2))
    raise SystemExit(0)

# Proof for the closing gesture: a real, independent rear sheet beneath the front.
proof = Image.new('RGBA', LOGICAL, '#15171b')
proof.alpha_composite(outputs['rear'], (145, 0))
proof.alpha_composite(outputs['front'])
proof.convert('RGB').save(D/'duet-final-closed-proof.jpg', quality=91)
info['files'] = {p.name: p.stat().st_size for p in sorted(D.glob('duet-final-*.webp'))}
info['crop_logical'] = CROP
info['rear_guard_vertices'] = GUARD
(D/'duet-final-delivery.json').write_text(json.dumps(info, indent=2))
print(json.dumps(info, indent=2))
