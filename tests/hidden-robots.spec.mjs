import { test, expect } from './office.mjs';

// A robot on another floor is not drawn, so its pose is not worked out. When its floor is shown, the very first drawn
// frame must already have the right pose, not the one it had when it was last seen.
test('a robot on another floor shows the right pose on the first frame its floor is on screen', async ({ page, office }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => { try { localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, crew: 'robots', city: 'milan' })); } catch (_) {} });
  await page.goto(office.url + '/?demo');
  await page.waitForFunction(() => window.agentOffice && window.agentOffice.agents.filter(a => a.kind === 'main' && !a.gone).length >= 6, null, { timeout: 120_000 });
  const r = await page.evaluate(async () => {
    window.agentOffice.held = true; renderer.setAnimationLoop(null);
    await window.agentOffice.advance(3);
    const other = floors.find(f => f !== curFloor && agents.some(a => a.floor === f && a.kind === 'main' && !a.gone && !a.path.length && a.spot));
    if (!other) return { skip: true };
    const a = agents.find(x => x.floor === other && x.kind === 'main' && !x.gone && !x.path.length && x.spot);
    a.cheerUntil = 0; a.pose = 'raise';
    step(.05); step(.05);                                     // still on the other floor
    const hidden = { visible: a.g.visible, stale: a.lookStale, armR: a.armR.rotation.x };
    goToFloor(other.i); a.pose = 'raise';
    step(.001);                                               // the first frame with its floor on screen
    const first = { visible: a.g.visible, stale: a.lookStale, armR: a.armR.rotation.x, face: a.faceT };
    return { hidden, first };
  });
  test.skip(r.skip, 'the demo has only one floor here');
  expect(r.hidden).toMatchObject({ visible: false, stale: true });
  expect(r.hidden.armR).toBeGreaterThan(-1);                  // nobody worked out the raised arm while the floor was off screen
  expect(r.first).toMatchObject({ visible: true, stale: false });
  expect(r.first.armR).toBeCloseTo(-2.95, 1);                 // no stale pose, no pop
});

// The same robot goes through the same changes twice: once with its floor (or the roof) on screen all the time, once
// hidden until the end. On the first frame it is drawn, the hidden one must look like the one that was never hidden.
test('a robot hidden through its changes looks, on its first drawn frame, like one that stayed visible', async ({ page, office }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => { try { localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, crew: 'robots', city: 'milan' })); } catch (_) {} });
  await page.goto(office.url + '/?demo');
  await page.waitForFunction(() => window.agentOffice && window.agentOffice.agents.filter(a => a.kind === 'main' && !a.gone).length >= 6, null, { timeout: 120_000 });
  const rows = await page.evaluate(async () => {
    window.agentOffice.held = true; renderer.setAnimationLoop(null);
    await window.agentOffice.advance(3);
    const first = curFloor;
    const R = agents.find(a => a.kind === 'main' && !a.gone && a.floor !== first && a.spot && !a.path.length);
    if (!R) return null;
    const home = { spot: R.spot, x: R.g.position.x, z: R.g.position.z };
    const read = a => ({ armL: a.armL.rotation.x, armR: a.armR.rotation.x, legL: a.hips[0].rotation.x, legR: a.hips[1].rotation.x, head: a.head.rotation.x,
      pivotY: a.pivot.position.y, lean: a.pivot.rotation.x, carry: a.carry.visible, laptop: a.laptop.visible, ring: a.selRing.visible, visible: a.g.visible });
    const run = (n, dt = .05) => { for (let i = 0; i < n; i++) step(dt); };
    const scenarios = {
      'sitting and typing': { setup: a => { a.pose = 'type'; a.state = 'working'; a.busy = true; }, floorView: true },
      'walking': { setup: a => { a.pose = 'idle'; a.path = [{ x: home.x + 30, y: home.z }]; }, floorView: true },
      'on the roof': { setup: a => { a.onRoof = true; a.pose = 'type'; }, floorView: false },
      'selected': { setup: a => { a.pose = 'think'; selected = a; }, floorView: true },
    };
    const out = {};
    for (const [name, sc] of Object.entries(scenarios)) {
      const result = [];
      for (const hide of [false, true]) {
        // before: the robot is on screen and raises its arm, so any stale pose is a different one from the scenario's
        R.onRoof = false; R.path = []; R.spot = home.spot; R.g.position.x = home.x; R.g.position.z = home.z; R.arrive = null; selected = null; R.cheerUntil = 0;
        goToFloor(R.floor.i); roofGroup.visible = false; R.pose = 'raise'; run(40);
        if (sc.floorView) { if (hide) goToFloor(first.i); } else { goToFloor(first.i); if (!hide) roofGroup.visible = true; }
        sc.setup(R); R.animT = 0; R.fidget = null; R.fidgetIn = 1e9; run(60);   // a fidget is chosen at random, and only a robot that is drawn has one: both runs go without
        if (sc.floorView) goToFloor(R.floor.i); else roofGroup.visible = true;
        step(.001);
        // A drawn robot trails its target a little (it eases toward it), so before comparing it is let settle on the target of this very instant: no time passes (sdt 0), the easing is complete (dt 100).
        if (!hide) { const moving = R.path.length > 0, swivel = !moving && !!R.spot && !!R.spot.chair && R.pose === 'think'; animateLook(R, 100, 0, swivel, moving, false); }
        const f1 = read(R); step(.001); const f2 = read(R);
        result.push({ f1, f2 });
        R.onRoof = false; R.path = []; selected = null;
      }
      out[name] = result;
    }
    return out;
  });
  test.skip(!rows, 'the demo has only one floor here');
  for (const [name, [seen, hidden]] of Object.entries(rows)) {
    expect(hidden.f1.visible, name).toBe(true);
    for (const k of ['carry', 'laptop', 'ring']) expect(hidden.f1[k], `${name} ${k}`).toBe(seen.f1[k]);
    for (const k of ['armL', 'armR', 'legL', 'legR', 'head', 'pivotY', 'lean']) {
      expect(Math.abs(hidden.f1[k] - seen.f1[k]), `${name} ${k}: ${hidden.f1[k]} against ${seen.f1[k]}`).toBeLessThan(.01);
      expect(Math.abs(hidden.f2[k] - hidden.f1[k]), `${name} ${k} pops on the second frame`).toBeLessThan(.02);
    }
  }
});
