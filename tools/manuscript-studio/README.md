# Manuscript studio art

The hero uses two original, text-free manuscript sheets. The camera is orthographic, so a single two-dimensional affine transform places accessible browser-rendered type onto each page. The sheets have local physical curls and cast shadows; the projected central printing areas are planar. No Blender or Python code runs in the client, and no file is fetched from an external image host.

Optional offline reproduction (Blender with Cycles; Python with Pillow, SciPy and NumPy):

1. Copy this directory to a temporary working folder. Run `blender -b -t 2 -P render.py` there.
2. Run `python3 pack.py`. The WebP layers are rendered from one image; pixels on the rear hidden by the front sheet are filled only to support the bounded closing gesture.
3. Copy `duet-lit-rear.webp` and `duet-lit-front.webp` to `client/public/studio/draft-a.webp` and `draft-b.webp`, respectively. The visible crop is 891 × 730. See the manuscript component for the independent print transforms and focus outline.
