"""Post-process the physically rendered duo reproducibly. All page geometry remains in duet.py."""
import numpy as np, json
from scipy.ndimage import median_filter,gaussian_filter,distance_transform_edt
from PIL import Image, ImageDraw, ImageFilter
from pathlib import Path
dir=Path(__file__).parent
picture=Image.open(dir/'duet-lit.png').convert('RGBA')
a=np.asarray(picture)
alpha=a[:,:,3]
p=a[:,:,:3].astype(np.float32)
lum=(p[:,:,0]+p[:,:,1]+p[:,:,2])/3
# Render noise comes from the low sample count, not synthetic texture. Suppress isolated grain
# while preserving the real cast shadow, cut edge, and alpha contour.
median=median_filter(lum,size=3)
smoothed=gaussian_filter(median,.66)
high_contrast=np.abs(gaussian_filter(median,1.6)-median)>6
mix=np.where(high_contrast,.40,.85)
res=lum*(1-mix)+smoothed*mix
f=np.asarray([np.clip(p[:,:,k]+res-lum,0,255) for k in range(3)]).transpose(1,2,0).astype(np.uint8)
f=np.dstack([f,alpha])
n=Image.fromarray(f)
bounds=Image.fromarray((alpha>12).astype(np.uint8)*255).getbbox()
crop=(111,20,1002,750) # preserve the original exact camera crop
n=n.crop(crop)
n.save(dir/'collabdocs-duet-lit.webp',format='WEBP',quality=86,method=6)
mobile=n.copy()
mobile.thumbnail((650,650),Image.Resampling.LANCZOS)
mobile.save(dir/'collabdocs-duet-lit-mobile.webp',format='WEBP',quality=86,method=6)
m=json.loads((dir/'duet-lit-corners.json').read_text())
m['visible_bounds']=bounds;m['crop']=crop;m['cropped_size']=n.size
for plane in ('front','rear'):
    m[plane+'_cropped']=[[round(x-crop[0],2),round(y-crop[1],2)] for x,y in m[plane]]
    tl,tr,br,bl=m[plane+'_cropped']
    m[plane+'_matrix_100x100']=[round((tr[0]-tl[0])/100,5),round((tr[1]-tl[1])/100,5),round((bl[0]-tl[0])/100,5),round((bl[1]-tl[1])/100,5),tl[0],tl[1]]
# Rear print placement: conservative non-occluded band x=8..42 on rear page,
# y=10..90. Foreground printable x=8..92 y=8..92.
m['safe_print_area']={'front':[8,8,88,81],'rear':[8,10,37,88]}
(dir/'placement-lit.json').write_text(json.dumps(m,indent=2))
# Optional separated layers for short closing gesture. The rear's occluded pixels are
# filled with nearest genuine rear-pixel content; moving toward the front keeps this
# approximation hidden by the foreground rather than exposing a fabricated page.
scale=4
def mask_for(points):
    mask=Image.new('L',(n.width*scale,n.height*scale));d=ImageDraw.Draw(mask)
    d.polygon([(round(x*scale),round(y*scale)) for x,y in points],fill=255)
    return np.asarray(mask.resize(n.size,Image.Resampling.LANCZOS)).astype(float)/255
# Match the actual curled front silhouette rather than rectangular plane corners.
a,b,c,d,tx,ty=m['front_matrix_100x100']
def curved(u,v):
    t=max(0,(u-v-.68)/.32)
    turn=t*t
    uu=(u-.45/4.63*turn)*100
    vv=(1-v-.46/5.7*turn)*100
    top_lift=.10*max(0,(.12-u)/.12)**2 * max(0,(v-.55)/.45)**2
    z=1.08*turn+top_lift
    return (a*uu+c*vv+tx,b*uu+d*vv+ty-z*4.8546)
samples=np.linspace(0,1,220)
front_outline=[curved(u,1) for u in samples]+[curved(1,v) for v in samples[::-1]]+[curved(u,0) for u in samples[::-1]]+[curved(0,v) for v in samples]
fgmask=mask_for(front_outline)
rgmask=mask_for(m['rear_cropped'])
raw=np.asarray(n)
original=raw[:,:,3].astype(float)/255
foreground=raw.copy();foreground[:,:,3]=(np.minimum(original,fgmask)*255).astype(np.uint8)
valid=(original>.95)&(fgmask<.05)
idx=distance_transform_edt(~valid,return_distances=False,return_indices=True)
rear=raw.copy()
occluded=fgmask>.02
for i in range(3):rear[:,:,i][occluded]=raw[:,:,i][tuple(idx[:,occluded])]
rear[:,:,3]=(np.maximum(original*(1-fgmask),rgmask*fgmask)*255).astype(np.uint8)
Image.fromarray(foreground).save(dir/'duet-lit-front.webp',quality=88,method=6)
Image.fromarray(rear).save(dir/'duet-lit-rear.webp',quality=88,method=6)
# Visual proof of alpha, tonal range and layer extraction under both page themes.
tile=n.copy();tile.thumbnail((620,510),Image.Resampling.LANCZOS)
sheet=Image.new('RGB',(1280,560),'#dce1e6')
sheet.paste('#15171b',(640,0,1280,560))
for x in [0,640]:
    sheet.paste(tile,(x+(640-tile.width)//2,(560-tile.height)//2),tile)
sheet.save(dir/'duet-lit-review.jpg',quality=91)
print(json.dumps(m,indent=2))
