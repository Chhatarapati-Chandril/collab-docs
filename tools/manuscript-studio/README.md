# Manuscript studio art

Two original, text-free sheets share an orthographic camera. Each physically curled sheet is rendered separately. The neighboring sheet is visible to the lights but not the camera, so shadows remain genuine and closing the sheets cannot expose a duplicate silhouette. The centered printing areas stay planar: browser text, accessible controls, and the actual proposed edit are not baked into either asset. No Blender or Python dependency ships in the client.

## Reproduce offline

1. Copy this directory to a temporary working folder. With Blender/Cycles available, run `blender -b -t 2 -P render.py`. Both transparent 1680 × 1260 captures are generated from the same scene.
2. With Python, Pillow, NumPy and SciPy available, run `python3 pack.py`. It preserves edge alpha, suppresses sampling noise and produces aligned versions at three sizes.
3. Copy `duet-final-rear-1_5x.webp` and `duet-final-front-1_5x.webp` to `client/public/studio/draft-a.webp` and `draft-b.webp`. Each is 1337 × 1095 pixels mapped into the same logical 891 × 730 SVG space. Together the shipped layers are 48,612 bytes; the original scene and intermediate outputs are not requested by the browser.
