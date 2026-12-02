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
