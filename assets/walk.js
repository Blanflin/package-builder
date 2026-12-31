/* Gallery walk: a 3D hall you move through by scrolling. Loaded by index.html only when it is near the screen.
   The rooms are built and lit in Blender (tools/site-hall, outside this repo): assets/hall holds the pieces (.glb) and their baked light (.webp).
   Pieces repeat, so adding a photo to GALLERY hangs it here too. Sizes marked * must match build_hall.py. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const V = '?v=2', HALL = 'assets/hall/', DARK = 0x0d0d0d, EYE = 1.6;
const ANGLE = THREE.MathUtils.degToRad(50), GAP = 2.7, LIGHT_MAX = 12, MAT_W = .075;    // *
const clamp01 = x => Math.min(1, Math.max(0, x));
const smooth = (x, a, b) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

function paint(w, h, draw){
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
async function picture(url, srgb, set){
  const img = new Image(); img.src = url; await img.decode();
  const t = new THREE.Texture(img); t.flipY = false; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = 8; Object.assign(t, set); t.needsUpdate = true; return t;
}

/* The hall file is gzipped by pack.py, since the web host sends .glb uncompressed (1.4 MB instead of .5) */
async function model(url){
  const r = await fetch(url); if(!r.ok) throw new Error(url + ' ' + r.status);
  return new GLTFLoader().parseAsync(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(), '');
}

/* Moulded frame: a carved profile run around the picture with mitred corners. [across, outward] in metres. */
const PROFILE = [[0, .012], [0, .03], [.006, .035], [.013, .034], [.017, .028], [.024, .027], [.034, .031], [.045, .041], [.053, .053], [.06, .058], [.068, .057], [.074, .05], [.078, .038], [.078, 0]];
function frameGeometry(w, h){
  const pos = [], col = [], at = (k, [o, z]) => [(k === 0 || k === 3 ? -1 : 1) * (w / 2 + o), (k < 2 ? 1 : -1) * (h / 2 + o), z];
  for(let k = 0; k < 4; k++) for(let i = 0; i + 1 < PROFILE.length; i++){
    const n = (k + 1) % 4, a = at(k, PROFILE[i + 1]), b = at(n, PROFILE[i + 1]), c = at(n, PROFILE[i]), d = at(k, PROFILE[i]);
    for(const v of [a, d, c, a, c, b]){ pos.push(...v); const l = .5 + .62 * clamp01(v[1] / h + .5); col.push(l, l, l); }   // lamp above: brighter toward the top
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals(); return g;
}

/* Photos hang in black and white and turn to color as you reach them, like the grid does on hover. */
function photoMaterial(){
  const m = new THREE.MeshBasicMaterial({ color: 0x2a2725, toneMapped: false }), sat = { value: 0 };
  m.userData.sat = sat;
  m.onBeforeCompile = s => {
    s.uniforms.uSat = sat;
    s.fragmentShader = 'uniform float uSat;\n' + s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      #ifdef USE_MAP
        diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(.2126,.7152,.0722))) * .62, diffuseColor.rgb, uSat) * mix(.8, 1.06, vMapUv.y);
      #endif`);
  };
  return m;
}

/* Surface color x baked light. The light files store the cube root, which keeps dark corners free of banding. */
function baked(opts, light, floor, gain){
  const m = new THREE.MeshBasicMaterial({ ...opts, lightMap: light, lightMapIntensity: LIGHT_MAX * gain });
  m.onBeforeCompile = s => {
    s.fragmentShader = s.fragmentShader.replace('lightMapTexel.rgb * lightMapIntensity * RECIPROCAL_PI', 'lightMapTexel.rgb * lightMapTexel.rgb * lightMapTexel.rgb * lightMapIntensity');
    if(!floor) return;
    Object.assign(s.uniforms, floor);                                    // polished marble: pattern from world position, plus a soft mirror image
    s.vertexShader = 'varying vec3 vW;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vW = (modelMatrix * vec4(transformed, 1.)).xyz;');
    s.fragmentShader = 'varying vec3 vW; uniform sampler2D tMarble, tMirror; uniform vec2 uRes; uniform float uLine;\n' + s.fragmentShader
      .replace('#include <map_fragment>', `diffuseColor.rgb = texture2D(tMarble, vW.xz / 3.6).rgb;
        float fw = fwidth(vW.x) + .0005, line = 1. - smoothstep(.011, .011 + fw, abs(abs(vW.x) - uLine)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.5, .33, .19), line);`)
      .replace('#include <opaque_fragment>', `vec3 eye = normalize(cameraPosition - vW); vec2 p = gl_FragCoord.xy / uRes; float far = length(cameraPosition - vW);
        vec3 r = vec3(0.); float sp = .0035; for(int i = -2; i <= 2; i++) r += textureLod(tMirror, p + vec2(float(i & 1) * sp * .5, float(i) * sp), 1.4).rgb * (i == 0 ? .3 : .175);
        outgoingLight += min(r, vec3(3.)) * mix(.09, .72, pow(1. - eye.y, 2.6)) * mix(vec3(1.), vec3(1.25, .9, .62), line);
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => floor ? 'floor' : 'baked';
  return m;
}

/* A small dark studio with warm soft boxes: what the brass reflects. */
function studio(renderer){
  const s = new THREE.Scene(), box = (w, h, x, y, z, r, g, b) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m); };
  s.background = new THREE.Color(.035, .024, .017);
  box(7, 1.6, 0, 6, 2, 9, 6.6, 4.6); box(2, 5, -6, 2, 4, 3.2, 2.3, 1.6); box(1.2, 5, 6, 1, 3, 2.2, 1.6, 1.1); box(9, 3, 0, -5, 3, .35, .22, .14); box(3, .6, 0, 2.5, 7, 2.4, 1.8, 1.3);
  const p = new THREE.PMREMGenerator(renderer), t = p.fromScene(s, .03).texture; p.dispose(); return t;
}

export async function mountWalk({ walk, stage, canvas, photos, rooms, film, onSpot, onFail }){
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 2.4;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const narrow = stage.clientWidth < stage.clientHeight * .8;            // phones get a slimmer hall so photos stay large
  const W = narrow ? 1.5 : 2.4, WALL = W + 1, STOP = narrow ? 3.5 : 3, YAW = narrow ? .37 : .34; let yaw = YAW;
  const SCREEN_W = narrow ? 4 : 6.4, SCREEN_H = SCREEN_W * 616 / 1280, CY = 2.15, CINE = narrow ? 8 : 9;       // *

  let focus = null, focusScroll = 0, live = false, raf = 0, last = 0, still = 0, first = true, current, dead = false;
  const scene = new THREE.Scene(); scene.background = new THREE.Color(DARK); scene.fog = new THREE.Fog(DARK, 14, 46);
  const camera = new THREE.PerspectiveCamera(50, 1, .05, 120);
  const hall = new THREE.Group(), floors = new THREE.Group();           // hall is drawn twice: once for real, once upside down for the floor's mirror image
  const add = (parent, geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; };

  /* ---- load the hall ---- */
  const size = narrow ? 'narrow' : 'wide', wrap = { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true };
  const PIECES = ['foyer', 'front', 'back', 'bay_tall', 'bay_wide', 'cinema'];
  const [gltf, marble, stone, plaster, ...lights] = await Promise.all([
    model(HALL + size + '.glb.bin' + V), picture(HALL + (narrow ? 'marble-s' : 'marble') + '.webp' + V, true, wrap), picture(HALL + 'stone.webp' + V, true, wrap), picture(HALL + 'plaster.webp' + V, true, wrap),
    ...PIECES.map(k => picture(`${HALL}${size}-${k}.webp${V}`, false, { channel: 1 }))]);
  stone.repeat.setScalar(1 / 1.6); plaster.repeat.setScalar(1 / 2.4);   // *
  const mirrorRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, samples: 0 });
  const polish = { tMarble: { value: marble }, tMirror: { value: mirrorRT.texture }, uRes: { value: new THREE.Vector2(1, 1) }, uLine: { value: narrow ? .55 : .95 } };
  const metal = { metalness: 1, roughness: .27, color: '#d29a66', envMap: studio(renderer), envMapIntensity: .8 };
  const brass = new THREE.MeshStandardMaterial({ ...metal, side: THREE.DoubleSide }), frameMat = new THREE.MeshStandardMaterial({ ...metal, roughness: .34, vertexColors: true });
  const PLAIN = { brass, sign: new THREE.MeshStandardMaterial({ ...metal, envMapIntensity: 1.7 }), glow: new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 3.6, 2.3) }), black: new THREE.MeshBasicMaterial({ color: 0x050404 }) };
  const SURFACE = { plaster: { map: plaster }, stone: { map: stone }, ceiling: { color: new THREE.Color(.07, .058, .05) }, velvet: { color: new THREE.Color(.062, .026, .021) }, seat: { color: new THREE.Color(.055, .028, .023) }, wood: { color: new THREE.Color(.05, .03, .02) } };
  const made = {}, material = (piece, name) => PLAIN[name] || (made[piece + name] ||= baked(SURFACE[name] || {}, lights[PIECES.indexOf(piece)], name === 'floor' && polish, piece === 'cinema' ? 1.6 : 1));
  const parts = {}; gltf.scene.traverse(o => { if(o.isMesh) (parts[(o.parent && gltf.parser && o.parent.isGroup && o.parent !== gltf.scene ? o.parent.name : o.name).replace('_rest', '')] ||= []).push(o); });
  function put(piece, z, flip){
    for(const o of parts[piece] || []){
      const m = new THREE.Mesh(o.geometry, material(piece, piece.startsWith('sign') ? 'sign' : o.material.name)); m.position.z = z; m.scale.x = flip ? -1 : 1; (o.material.name === 'floor' ? floors : hall).add(m);
    }
  }

  /* ---- hang the photos, room by room ---- */
  const matMap = paint(64, 256, (c, w, h) => {                          // mat board: lamp light from above, shadow of the frame along the edges
    c.fillStyle = '#e6dccd'; c.fillRect(0, 0, w, h); let g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, 'rgba(40,24,12,.62)'); g.addColorStop(.022, 'rgba(40,24,12,.05)'); g.addColorStop(1, 'rgba(40,24,12,.36)'); c.fillStyle = g; c.fillRect(0, 0, w, h);
  }), matBoard = new THREE.MeshBasicMaterial({ map: matMap, toneMapped: false }), bevel = new THREE.MeshBasicMaterial({ color: '#fbf4ea', toneMapped: false });
  const spots = [], targets = []; let z = -4.5, side = -1;
  const shade = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: .5, depthWrite: false });
  function door(z, name){
    const sign = 'sign_' + name.split(' ')[0].toLowerCase(); put('front', z); put(sign, z);
    for(const o of parts[sign]) for(const [x, y] of [[0, -.022], [.006, -.036]]){ const m = add(hall, o.geometry, shade, x, y, z + .004); m.scale.z = .02; }   // the letters' shadow on the wall
  }
  put('foyer', z);
  for(const room of rooms){
    room.z = z; door(z, room.name); put('back', z); z -= 3.2;
    for(const p of photos.filter(p => p.c === room.id)){
      const ar = p.w / p.h, tall = ar < 1.15, w = tall ? 1.7 * ar : Math.max(1.7, Math.min(1.95, ar)), h = w / ar, y = tall ? 1.565 : 1.69;   // *
      put(tall ? 'bay_tall' : 'bay_wide', z, side > 0);
      const g = new THREE.Group(); g.position.set(side * W, 0, z); g.rotation.y = -side * ANGLE; hall.add(g);
      const m = photoMaterial(), pic = add(g, new THREE.PlaneGeometry(w, h), m, 0, y, .017);
      add(g, new THREE.PlaneGeometry(w + .014, h + .014), bevel, 0, y, .015); add(g, new THREE.PlaneGeometry(w + MAT_W * 2, h + MAT_W * 2), matBoard, 0, y, .013);
      add(g, frameGeometry(w + MAT_W * 2, h + MAT_W * 2), frameMat, 0, y, 0);
      const n = new THREE.Vector3(-side * Math.sin(ANGLE), 0, Math.cos(ANGLE));
      const s = { kind: 'photo', p, z, side, w, h, mat: m, n, at: new THREE.Vector3(side * W, y, z).addScaledVector(n, .02) };
      pic.userData.spot = s; targets.push(pic); spots.push(s); side = -side; z -= GAP;
    }
    z -= 3;
  }

  /* ---- screening room ---- */
  const filmRoom = { id: 'film', name: 'Screening room', z }; door(z, filmRoom.name); put('cinema', z);
  const fit = () => { const v = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); return Math.max(SCREEN_W / (narrow ? .92 : .8) / 2 / (v * camera.aspect), SCREEN_H / .56 / 2 / v); };
  const hallEnd = z, screenZ = z - CINE + .555; let zEnd; resize();
  const screenMat = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false }); screenMat.map = new THREE.TextureLoader().load('assets/film/titles.jpg', t => { t.colorSpace = THREE.SRGBColorSpace; wake(); });
  add(hall, new THREE.PlaneGeometry(SCREEN_W, SCREEN_H), screenMat, 0, CY, screenZ);
  hall.children.forEach(o => { o.userData.z = o.position.z; });
  const mirror = hall.clone(); mirror.scale.y = -1; mirror.visible = false;
  scene.add(hall, mirror, floors);
  const pieces = [...hall.children, ...mirror.children, ...floors.children].filter(o => o.position.z !== screenZ);

  /* ---- photo files load a few steps ahead of the visitor ---- */
  async function load(s){
    s.loading = true;
    try {
      const img = new Image(); img.src = `assets/gallery/${s.p.f}.jpg`; await img.decode();
      let src = img; const max = narrow ? 1000 : 1400, k = max / Math.max(img.naturalWidth, img.naturalHeight);
      if(k < 1){ src = document.createElement('canvas'); src.width = img.naturalWidth * k; src.height = img.naturalHeight * k; src.getContext('2d').drawImage(img, 0, 0, src.width, src.height); }
      const t = new THREE.Texture(src); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true;
      renderer.initTexture(t); s.mat.map = t; s.mat.color.set(0xffffff); s.mat.needsUpdate = true; wake();
    } catch(e){ s.loading = false; s.failed = (s.failed || 0) + 1; }     // retried up to 3 times
  }

  /* ---- titles reel on the screen ---- */
  const video = film.video; let videoOn = false, wantFilm = film.auto;
  function setFilm(play){
    if(play){
      if(!video.src) video.src = film.src;
      video.play().then(() => {
        if(!videoOn){ const t = new THREE.VideoTexture(video); t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; screenMat.map = t; screenMat.needsUpdate = true; videoOn = true; }
        wake();
      }).catch(() => {});
    } else video.pause();
  }
  const watchFilm = () => film.onState(!video.paused); video.addEventListener('play', watchFilm); video.addEventListener('pause', watchFilm);

  /* ---- where the visitor is ---- */
  const Z0 = narrow ? 3.4 : 4.4;
  const range = () => walk.offsetHeight - stage.clientHeight;
  const walkTop = () => walk.getBoundingClientRect().top + scrollY;
  const wantZ = () => Z0 + (zEnd - Z0) * clamp01((scrollY - walkTop()) / range());
  const goZ = (zz, behavior) => scrollTo({ top: walkTop() + range() * clamp01((zz - Z0) / (zEnd - Z0)), behavior: calm ? 'instant' : behavior || 'smooth' });

  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), eul = new THREE.Euler(0, 0, 0, 'YXZ'), look = { x: 0, y: 0 };

  function pose(zz){
    if(focus){
      const v = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), d = Math.max(focus.h / (narrow ? .52 : .58) / 2 / v, (focus.w + .3) / .95 / 2 / (v * camera.aspect));
      pos.copy(focus.at).addScaledVector(focus.n, d); pos.y -= focus.h * (narrow ? .1 : .02); eul.set(0, Math.atan2(focus.n.x, focus.n.z), 0);
    } else {
      let turn = 0, lean = 0;
      for(const s of spots){ const w = Math.exp(-(((zz - s.z - STOP) / 1.05) ** 2)); turn -= s.side * w; lean -= s.side * w; }
      const end = smooth(zz, zEnd + 3, zEnd);
      pos.set(lean * .28, EYE + (CY - .35 - EYE) * end, zz);
      eul.set(-look.y * .03 + .02 * end, turn * yaw - look.x * .05, 0);
    }
    quat.setFromEuler(eul);
  }
  function report(zz){
    let s = focus || spots.reduce((a, b) => Math.abs(zz - b.z - STOP) < Math.abs(zz - a.z - STOP) ? b : a);
    const door = !focus && Math.abs(zz - s.z - STOP) > 1.6 && rooms.find(r => zz > r.z - 1 && zz < r.z + 10);
    if(!focus && zz < hallEnd + 3.4) s = filmRoom; else if(door) s = null;
    const room = s === filmRoom ? 'film' : s ? s.p.c : door.id, key = s === filmRoom ? 'film' : s ? s.p.f : door.id;
    if(key + !!focus === current) return; current = key + !!focus;
    onSpot({ start: !s && door === rooms[0], door: !s && door.name, film: s === filmRoom, photo: s && s.p, room, focused: !!focus, index: s && s.p ? spots.indexOf(s) : -1 });
  }
  function frame(now){
    raf = 0; if(!live || dead || !stage.clientHeight) return;            // hidden (grid view) = no height = no valid position
    const dt = Math.min(.05, Math.max(.004, (now - last) / 1000)); last = now;   // after a stutter, now can be earlier than last
    const zz = wantZ(); if(focus && Math.abs(scrollY - focusScroll) > 90) focus = null;
    pose(zz);
    const k = calm || first ? 1 : 1 - Math.exp(-dt * (focus ? 4.2 : 6.5)); first = false;
    const moved = camera.position.distanceTo(pos) + camera.quaternion.angleTo(quat);
    camera.position.lerp(pos, k); camera.quaternion.slerp(quat, k);
    const cz = camera.position.z;
    for(const s of spots){
      const d = cz - s.z; s.mat.userData.sat.value = focus === s ? 1 : 1 - smooth(d, 4, 7.2);
      if(!s.mat.map && !s.loading && (s.failed || 0) < 3 && d < 17 && d > -6) load(s);
    }
    const near = cz < hallEnd + 9; if(near && wantFilm && video.paused) setFilm(true); if(!near && !video.paused) setFilm(false);
    report(zz);
    for(const o of pieces) o.visible = cz - o.position.z < 42 && o.position.z - cz < 14;
    hall.visible = floors.visible = false; mirror.visible = true; renderer.setRenderTarget(mirrorRT); renderer.render(scene, camera);
    hall.visible = floors.visible = true; mirror.visible = false; renderer.setRenderTarget(null); renderer.render(scene, camera);
    still = moved > .0006 || !video.paused ? 0 : still + 1;
    if(still < 20) raf = requestAnimationFrame(frame);                    // sleeps when nothing moves
  }
  function wake(){ still = 0; if(live && !raf && !dead){ last = performance.now(); raf = requestAnimationFrame(frame); } }

  function resize(){
    const w = stage.clientWidth, h = stage.clientHeight; if(!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, narrow ? 1.75 : 2)); renderer.setSize(w, h, false);
    renderer.getDrawingBufferSize(polish.uRes.value); mirrorRT.setSize(polish.uRes.value.x >> 1, polish.uRes.value.y >> 1);
    camera.aspect = w / h; camera.fov = Math.min(78, Math.max(50, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(22)) / camera.aspect))));
    camera.updateProjectionMatrix();
    yaw = Math.max(YAW, Math.atan(W / STOP) - Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect) * .55);   // slim windows turn further toward each photo
    zEnd = Math.min(hallEnd - .8, screenZ + fit()); wake();
  }

  /* ---- input ---- */
  const ray = new THREE.Raycaster(), pt = new THREE.Vector2();
  const hit = e => { const r = canvas.getBoundingClientRect(); pt.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2); ray.setFromCamera(pt, camera); ray.far = 9; const h = ray.intersectObjects(targets, false)[0]; return h && h.object.userData.spot; };
  canvas.addEventListener('click', e => { const s = hit(e); if(focus) setFocus(null); else if(s) setFocus(s); });
  const cursor = document.getElementById('cursor');
  if(matchMedia('(hover: hover)').matches) canvas.addEventListener('pointermove', e => {
    const s = hit(e); canvas.style.cursor = s || focus ? 'pointer' : ''; if(cursor) cursor.classList.toggle('active', !!s);
    look.x = pt.x; look.y = -pt.y; wake();
  });
  function setFocus(s){ focus = s; focusScroll = scrollY; current = null; wake(); }
  const nearest = () => { const zz = wantZ(); return spots.reduce((b, s, i) => Math.abs(zz - s.z - STOP) < Math.abs(zz - spots[b].z - STOP) ? i : b, 0); };
  function step(dir){
    const zz = wantZ(), stops = spots.map(s => s.z + STOP);
    const i = focus ? spots.indexOf(focus) + dir : dir > 0 ? stops.findIndex(v => v < zz - .3) : stops.filter(v => v > zz + .3).length - 1;
    if(!spots[i]){ focus = null; return goZ(dir > 0 ? zEnd : Z0); }
    if(focus){ goZ(stops[i], 'instant'); setFocus(spots[i]); } else goZ(stops[i]);
  }

  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); dead = true; video.pause(); onFail(); });
  addEventListener('scroll', wake, { passive: true });
  new ResizeObserver(resize).observe(stage);
  new IntersectionObserver(([e]) => { live = e.isIntersecting; if(live) wake(); else video.pause(); }).observe(stage);

  return {
    step, look: () => setFocus(focus ? null : spots[nearest()]), leave: () => focus && setFocus(null),
    room: id => { focus = null; if(id === 'film') return goZ(zEnd); const r = rooms.find(r => r.id === id); goZ(r ? r.z + (r === rooms[0] ? 8.9 : narrow ? 5.5 : 6.8) : Z0); },
    toggleFilm: () => { wantFilm = video.paused; setFilm(video.paused); }
  };
}
