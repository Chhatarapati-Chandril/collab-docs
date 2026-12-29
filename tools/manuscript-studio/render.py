import bpy, math, os, json
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view
D=os.path.dirname(os.path.abspath(__file__))
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)
scene=bpy.context.scene
scene.render.engine='CYCLES'
scene.cycles.samples=16; scene.cycles.use_adaptive_sampling=True; scene.cycles.adaptive_threshold=.045; scene.cycles.adaptive_min_samples=6; scene.cycles.max_bounces=3; scene.cycles.diffuse_bounces=1; scene.cycles.glossy_bounces=1
scene.cycles.use_denoising=False
scene.render.threads_mode='FIXED'; scene.render.threads=2

scene.render.resolution_x=1120; scene.render.resolution_y=840; scene.render.resolution_percentage=150
scene.render.image_settings.file_format='PNG'; scene.render.image_settings.color_mode='RGBA'
scene.render.film_transparent=True
scene.world.color=(.075,.075,.075)
scene.view_settings.view_transform='AgX'
scene.view_settings.look='AgX - Medium High Contrast'
def paper(name, gray):
    m=bpy.data.materials.new(name);m.use_nodes=True
    n=m.node_tree.nodes;l=m.node_tree.links;p=n.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(gray,gray,gray,1)
    p.inputs['Roughness'].default_value=.91
    noise=n.new('ShaderNodeTexNoise');noise.inputs['Scale'].default_value=185;noise.inputs['Detail'].default_value=2;noise.inputs['Roughness'].default_value=.65
    bump=n.new('ShaderNodeBump');bump.inputs['Strength'].default_value=.20;bump.inputs['Distance'].default_value=.005
    l.new(noise.outputs['Fac'],bump.inputs['Height']);l.new(bump.outputs['Normal'],p.inputs['Normal'])
    return m
mats=[paper('Ivory cellulose %d'%i,.72+.04*(i%4)) for i in range(4)]
front=paper('Bright neutral writing surface',.87)
edge=paper('Cut paper edge',.58)
# Two independently writable pages and a thin graphite backer below the rear.
w,h=4.63,5.70
poses=[
    ((1.35,-.04,.76),10,.94),
    ((-1.48,.45,.15),-7,.57),
    ((-1.53,.39,.09),-7.5,.25),
]
def plane(u,v,k):
    loc,ang,_=poses[k];a=math.radians(ang);X=(u-.5)*w;Y=(v-.5)*h
    return Vector((loc[0]+math.cos(a)*X-math.sin(a)*Y,loc[1]+math.sin(a)*X+math.cos(a)*Y,loc[2]))
def placement(u,v,k,N):
    p=plane(u,v,k)
    if k<2:
        # The printed area remains planar; only the extreme free edges flex.
        if k==0:
            # A diagonal lifted corner, not a distortion of the manuscript’s print field.
            t=max(0,(u-v-.68)/.32)
            turn=t*t
            a=math.radians(poses[k][1])
            inward_x,inward_y=-.45*turn,.46*turn
            p.x+=math.cos(a)*inward_x-math.sin(a)*inward_y
            p.y+=math.sin(a)*inward_x+math.cos(a)*inward_y
            p.z+=1.08*turn
        else:
            p.z += .13*max(0,(u-.84)/.16)**2 * max(0,(.27-v)/.27)**2
        p.z += (.10 if k==0 else .25)*max(0,(.12-u)/.12)**2 * max(0,(v-.55)/.45)**2
    return p
def build_page(k,N):
    nx,ny=24,28
    verts=[placement(i/nx,j/ny,k,N) for j in range(ny+1) for i in range(nx+1)]
    faces=[]
    for j in range(ny):
      for i in range(nx):
         a=j*(nx+1)+i;faces.append((a,a+1,a+nx+2,a+nx+1))
    mesh=bpy.data.meshes.new('Leaf');mesh.from_pydata(verts,[],faces);mesh.update()
    obj=bpy.data.objects.new('Manuscript %02d'%k,mesh);scene.collection.objects.link(obj)
    obj.data.materials.append(paper('Surface %d'%k,poses[k][2]));obj.data.materials.append(edge)
    for p in obj.data.polygons:p.use_smooth=True
    sol=obj.modifiers.new('Physical thickness','SOLIDIFY');sol.thickness=.018;sol.offset=-1;sol.material_offset=0;sol.material_offset_rim=1
    bev=obj.modifiers.new('Cut edge','BEVEL');bev.width=.006;bev.segments=2
N=3
for k in range(N-1,-1,-1):build_page(k,N)
def aim(o,p):o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
def area(name,loc,power,size,target,shape='DISK'):
    dat=bpy.data.lights.new(name,'AREA');dat.energy=power;dat.shape=shape;dat.size=size
    obj=bpy.data.objects.new(name,dat);scene.collection.objects.link(obj);obj.location=loc;aim(obj,target)
area('Raking key',(6.4,1.8,4.3),1550,2.7,(0,0,0))
area('Long soft fill',(-5.3,5.7,7.8),340,5,(.2,0,0))
area('Low soft reflection',(0,-7,4),95,5,(0,0,0))
camdat=bpy.data.cameras.new('Orthographic plate');cam=bpy.data.objects.new('Orthographic plate',camdat);scene.collection.objects.link(cam)
cam.location=(0,-.8,14);aim(cam,(0,-.15,0));camdat.type='ORTHO';camdat.ortho_scale=10.7
scene.camera=cam
bpy.context.view_layer.update()
pages=[]
for k in range(2):
    pts=[]
    for uv in [(0,1),(1,1),(1,0),(0,0)]:
        q=world_to_camera_view(scene,cam,plane(*uv,k));pts.append([round(q.x*1120,2),round((1-q.y)*840,2)])
    pages.append(pts)
print('CORNERS '+str(pages),flush=True)
with open(D+'/duet-final-corners.json','w') as f:json.dump({'size':[1120,840],'front':pages[0],'rear':pages[1]},f)
# Genuine separate layers. Geometry remains in the scene for reflection, diffuse bounce,
# and shadow interactions; only the camera visibility changes. Neither layer relies
# on inferred hidden pixels or contains the other page's silhouette.
objs=[bpy.data.objects['Manuscript %02d'%k] for k in range(3)]
objs[0].visible_camera=False
objs[1].visible_camera=True
objs[2].visible_camera=True
scene.cycles.samples=16
scene.render.filepath=D+'/duet-final-rear-raw.png'
bpy.ops.render.render(write_still=True)
objs[0].visible_camera=True
objs[1].visible_camera=False
objs[2].visible_camera=False
scene.cycles.samples=12
scene.render.filepath=D+'/duet-final-front-raw.png'
bpy.ops.render.render(write_still=True)
