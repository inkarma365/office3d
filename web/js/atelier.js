(() => {
  const view = document.querySelector('#atelier-scene');
  const status = document.querySelector('#atelier-status');
  const wave = document.querySelector('#atelier-wave');
  const seat = document.querySelector('#atelier-seat');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    status.textContent = 'Per entrare nell’atelier serve un browser con WebGL.';
    document.querySelectorAll('footer button').forEach(button => { button.disabled = true; });
    return;
  }
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#dfc7ae').convertSRGBToLinear();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;   // soft since three r182, which removed PCFSoftShadowMap
  renderer.domElement.setAttribute('aria-hidden', 'true');
  view.append(renderer.domElement);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 40);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Intensities times π: the light units of three r128, which the atelier was lit with.
  const sun = new THREE.DirectionalLight('#fff1d2', 1.1 * Math.PI);
  sun.position.set(-4, 9, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, far: 22 });
  sun.shadow.bias = -.0004;
  scene.add(sun, new THREE.HemisphereLight('#fff5ea', '#b08d82', .97 * Math.PI));

  // Generate the cloth grain locally so the scene needs no image downloads.
  const cloth = document.createElement('canvas');
  cloth.width = cloth.height = 128;
  const ctx = cloth.getContext('2d');
  const noise = ctx.createImageData(128, 128);
  let seed = 41;
  for (let i = 0; i < noise.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const value = 188 + (seed >>> 26);
    noise.data.set([value, value, value, 255], i);
  }
  ctx.putImageData(noise, 0, 0);
  const grain = new THREE.CanvasTexture(cloth);
  const mat = (color, fabric = false) => new THREE.MeshStandardMaterial({
    color: new THREE.Color(color).convertSRGBToLinear(),
    roughness: .92, ...(fabric ? { map: grain, bumpMap: grain, bumpScale: .021 } : {}),
  });
  const wood = mat('#ae7752'), oak = mat('#d4a47b'), plaster = mat('#e8c19c');
  const olive = mat('#647254', true), clay = mat('#c0634d', true), cream = mat('#f3d9b8', true);
  const brown = mat('#493637', true), dark = mat('#292323'), petal = mat('#eab453'), glass = mat('#9ebec5');
  const group = (parent = scene, x = 0, y = 0, z = 0) => {
    const object = new THREE.Group();
    object.position.set(x, y, z);
    parent.add(object);
    return object;
  };
  const mesh = (geometry, material, parent, x, y, z) => {
    const object = new THREE.Mesh(geometry, material);
    object.position.set(x, y, z);
    object.castShadow = object.receiveShadow = true;
    parent.add(object);
    return object;
  };
  const box = (p, m, x, y, z, w, h, d) => mesh(new THREE.BoxGeometry(w, h, d), m, p, x, y, z);
  const oval = (p, m, x, y, z, w, h, d) => {
    const object = mesh(new THREE.SphereGeometry(1, 20, 14), m, p, x, y, z);
    object.scale.set(w, h, d);
    return object;
  };
  const cylinder = (p, m, x, y, z, top, bottom, height) =>
    mesh(new THREE.CylinderGeometry(top, bottom, height, 36), m, p, x, y, z);

  box(scene, wood, 0, -.19, 0, 9.5, .28, 7.3);
  const planks = [oak, mat('#c58e65'), mat('#d9ab82')];
  for (let i = 0; i < 16; i++) {
    box(scene, planks[i % 3], 0, -.055, (i - 7.5) * .44, 9.36, .12, .432);
  }
  const rug = cylinder(scene, mat('#ac745b', true), .15, .018, .75, 2.45, 2.45, .035);
  rug.scale.z = .77;
  box(scene, plaster, 0, 1.17, -3.58, 9.45, 2.34, .18);
  box(scene, plaster, -4.64, .62, -.7, .18, 1.24, 5.7);
  const windowFrame = group(scene, -2.35, 1.42, -3.46);
  box(windowFrame, wood, 0, 0, 0, 2.75, 1.52, .11);
  box(windowFrame, glass, 0, 0, .068, 2.56, 1.34, .04);
  const skyline = mat('#839e98');
  for (let i = 0; i < 6; i++) {
    const h = [.25, .48, .32, .64, .43, .29][i];
    box(windowFrame, skyline, (i - 2.5) * .41, -.66 + h / 2, .095, .39, h, .021);
  }
  box(windowFrame, wood, 0, 0, .126, .065, 1.38, .06);
  box(windowFrame, wood, 0, -.24, .126, 2.61, .06, .06);
  box(windowFrame, oak, 0, -.78, .125, 2.86, .09, .3);
  const counter = group(scene, 2.8, 0, -2.86);
  box(counter, olive, 0, .45, 0, 2.65, .9, .8);
  box(counter, oak, 0, .94, 0, 2.79, .1, .9);
  for (const x of [-.87, 0, .87]) box(counter, wood, x, .66, .41, .26, .04, .035);
  const pinboard = group(scene, 2.68, 1.62, -3.44);
  box(pinboard, wood, 0, 0, 0, 2.26, 1.02, .09);
  [cream, clay, olive, petal, cream, glass].forEach((m, i) => {
    const note = box(pinboard, m, (i % 3 - 1) * .62, i < 3 ? .22 : -.23, .052, .39, .3, .016);
    note.rotation.z = (i % 3 - 1) * .12;
  });

  function plant(x, z, scale) {
    const p = group(scene, x, 0, z);
    p.scale.setScalar(scale);
    cylinder(p, clay, 0, .25, 0, .32, .23, .5);
    cylinder(p, brown, 0, .491, 0, .27, .27, .025);
    for (let i = 0; i < 7; i++) {
      const leaf = group(p, 0, .5, 0);
      leaf.rotation.y = i * 2.4;
      oval(leaf, olive, .13, .43 + (i % 3) * .15, 0, .12, .38, .09).rotation.z = -.45;
    }
  }
  plant(-3.88, 1.99, 1.35);
  plant(3.96, -2.08, .89);

  const table = group(scene, .15, 0, .66);
  cylinder(table, oak, 0, 1.02, 0, 1.34, 1.34, .12);
  cylinder(table, wood, 0, .52, 0, .16, .24, 1);
  cylinder(table, wood, 0, .045, 0, .48, .52, .09);
  cylinder(table, cream, .06, 1.21, -.05, .11, .13, .25);
  for (let i = 0; i < 4; i++) {
    cylinder(table, olive, .03 + i * .027, 1.39, -.05, .012, .012, .34);
    oval(table, petal, .01 + i * .041, 1.57 + (i % 2) * .05, -.06, .057, .045, .057);
  }
  for (const [x, z, m] of [[-.62, -.41, clay], [.6, -.35, olive], [.38, .72, cream]]) {
    cylinder(table, m, x, 1.17, z, .09, .07, .18);
    cylinder(table, brown, x, 1.261, z, .074, .074, .012);
    mesh(new THREE.TorusGeometry(.053, .016, 8, 20), m, table, x + .087, 1.18, z);
  }
  box(table, olive, -.44, 1.095, .55, .4, .04, .27).rotation.y = .3;

  function chair(x, z, angle) {
    const p = group(scene, x, 0, z);
    p.rotation.y = angle;
    box(p, wood, 0, .48, 0, .65, .09, .62);
    oval(p, cream, 0, .535, 0, .32, .072, .31);
    for (const x of [-.25, .25]) for (const z of [-.24, .24]) {
      box(p, wood, x, .24, z, .07, .48, .07);
    }
    for (const x of [-.25, .25]) box(p, wood, x, .75, -.27, .07, .51, .07);
    oval(p, wood, 0, .98, -.28, .34, .15, .064);
  }
  chair(-1.11, -.57, .64);
  chair(1.37, -.63, -.65);
  chair(1.26, 2.05, -2.53);

  function person({ x, z, angle, shirt, skin, hair, seated }) {
    const p = group(scene, x, 0, z);
    p.rotation.y = angle;
    const face = mat(skin, true), locks = mat(hair, true);
    const torso = group(p, 0, seated ? .85 : .99);
    oval(torso, shirt, 0, .02, 0, .3, .42, .22);
    const head = group(torso, 0, .58, .015);
    oval(head, face, 0, 0, 0, .275, .31, .245);
    oval(head, locks, 0, .163, -.065, .29, .208, .235);
    for (let i = 0; i < 9; i++) {
      const phase = i * .69;
      oval(head, locks, Math.sin(phase) * .21, .19 + Math.cos(phase) * .053, -.025 + Math.cos(phase) * .12, .086, .11, .086);
    }
    for (const side of [-1, 1]) {
      oval(head, face, side * .252, -.034, 0, .047, .069, .05);
      oval(head, dark, side * .084, .019, .222, .029, .042, .018);
      oval(head, cream, side * .084 - .008, .032, .238, .009, .011, .005);
      oval(head, clay, side * .133, -.069, .204, .035, .02, .011);
    }
    oval(head, face, 0, -.036, .233, .039, .049, .045);
    const smile = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(-.052, -.095, .218), new THREE.Vector3(0, -.142, .243), new THREE.Vector3(.052, -.095, .218),
    );
    mesh(new THREE.TubeGeometry(smile, 12, .009, 6, false), dark, head, 0, 0, 0);
    const arms = [-1, 1].map(side => {
      const shoulder = group(torso, side * .245, .18);
      shoulder.rotation.z = side * .25;
      oval(shoulder, shirt, 0, -.15, 0, .103, .23, .1);
      const fore = group(shoulder, 0, -.29);
      fore.rotation.x = seated ? -1.02 : -.27;
      oval(fore, shirt, 0, -.118, 0, .09, .16, .09);
      oval(fore, face, 0, -.258, 0, .085, .092, .074);
      return shoulder;
    });
    const thighs = [-1, 1].map(side => {
      const hip = group(p, side * .127, .59, 0);
      oval(hip, brown, 0, -.135, 0, .106, .206, .108);
      return hip;
    });
    const shins = [-1, 1].map(side => {
      const shin = group(p, side * .127, .28, 0);
      oval(shin, brown, 0, -.072, 0, .087, .162, .086);
      oval(shin, dark, 0, -.187, .063, .105, .064, .158);
      return shin;
    });
    function pose(sitting) {
      torso.position.y = sitting ? .85 : .99;
      thighs.forEach(hip => { hip.rotation.x = sitting ? -1.28 : 0; });
      shins.forEach(shin => { shin.position.z = sitting ? .266 : 0; });
    }
    pose(seated);
    return { p, arms, head, pose };
  }

  const ada = person({ x: -1.11, z: -.57, angle: .67, shirt: olive, skin: '#bd7858', hair: '#493133', seated: true });
  const leo = person({ x: 1.37, z: -.63, angle: -.45, shirt: clay, skin: '#e1a882', hair: '#74442f', seated: true });
  const guest = person({ x: -1.59, z: 2.18, angle: 2.38, shirt: cream, skin: '#8f5036', hair: '#2c1e19', seated: false });
  let seated = false, sittingPose = false, greet = -Infinity, angle = .43, orbit = angle, pointer;
  // The scene is still most of the time, so a frame is drawn only when something changed: the first frame, a resize,
  // a late font or a lost and restored context (`dirty`), or any value that moves (`lastDrawn`).
  let dirty = true, lastDrawn = '';
  const redraw = () => { dirty = true; };
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(redraw);
  addEventListener('load', redraw);
  renderer.domElement.addEventListener('webglcontextrestored', redraw);
  wave.onclick = () => {
    greet = performance.now();
    status.textContent = 'Ada ricambia il saluto. «Ciao, accomodati pure!»';
  };
  seat.onclick = () => {
    seated = !seated;
    seat.setAttribute('aria-pressed', String(seated));
    seat.textContent = seated ? 'Alzati' : 'Prendi posto';
    status.textContent = seated ? 'Sei al tavolo con Ada e Leo.' : 'Hai lasciato libero il tuo posto.';
  };
  const rotate = delta => { angle = THREE.MathUtils.clamp(angle + delta, -.48, .78); };
  document.querySelector('#atelier-left').onclick = () => rotate(-.21);
  document.querySelector('#atelier-right').onclick = () => rotate(.21);
  renderer.domElement.addEventListener('pointerdown', e => {
    pointer = e.clientX;
    renderer.domElement.setPointerCapture(e.pointerId);
  });
  renderer.domElement.addEventListener('pointermove', e => {
    if (pointer === undefined) return;
    rotate((pointer - e.clientX) * .007);
    pointer = e.clientX;
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    renderer.domElement.addEventListener(event, () => { pointer = undefined; });
  }
  new ResizeObserver(() => {
    const width = view.clientWidth, height = view.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    const ratio = width / height;
    const halfHeight = Math.max(3.66, 5.75 / ratio);
    Object.assign(camera, { left: -ratio * halfHeight, right: ratio * halfHeight, top: halfHeight, bottom: -halfHeight });
    camera.updateProjectionMatrix();
    redraw();
  }).observe(view);
  renderer.setAnimationLoop(time => {
    const ease = reduceMotion ? 1 : .15;
    orbit += (angle - orbit) * ease;
    if (Math.abs(angle - orbit) < 1e-4) orbit = angle;     // the ease never quite arrives: stop when the eye cannot tell
    camera.position.set(Math.sin(orbit) * 11, 6.8, Math.cos(orbit) * 11);
    camera.lookAt(0, .62, -.22);
    const elapsed = (time - greet) / 1000;
    ada.arms[1].rotation.z = elapsed < 1.8 && !reduceMotion ? 2 + Math.sin(elapsed * 15) * .25 : .25;   // the frame after the wave puts the arm back
    ada.head.rotation.y = -.13;
    leo.head.rotation.y = .12;
    guest.p.position.x += ((seated ? 1.26 : -1.59) - guest.p.position.x) * ease;
    guest.p.position.z += ((seated ? 2.05 : 2.18) - guest.p.position.z) * ease;
    guest.p.rotation.y += ((seated ? 3.75 : 2.38) - guest.p.rotation.y) * ease;
    for (const [axis, to] of [['x', seated ? 1.26 : -1.59], ['z', seated ? 2.05 : 2.18]]) if (Math.abs(to - guest.p.position[axis]) < 1e-4) guest.p.position[axis] = to;
    if (Math.abs((seated ? 3.75 : 2.38) - guest.p.rotation.y) < 1e-4) guest.p.rotation.y = seated ? 3.75 : 2.38;
    const atSeat = seated && Math.abs(guest.p.position.x - 1.26) < .1;
    if (atSeat !== sittingPose) {
      sittingPose = atSeat;
      guest.pose(sittingPose);
    }
    const now = [orbit, ada.arms[1].rotation.z, guest.p.position.x, guest.p.position.z, guest.p.rotation.y, sittingPose].join();
    if (!dirty && now === lastDrawn) return;
    dirty = false; lastDrawn = now;
    renderer.render(scene, camera);
  });
})();
