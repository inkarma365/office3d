import { test, expect } from './office.mjs';

// The building's static meshes are joined at load time (web/js/batch.js). In the real page: the join happened, clicks
// still find screens, robots and floors, and nothing piles up on the GPU when themes, floors and the roof change.
const open = async (page, office) => {
  await page.addInitScript(() => { try { localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, crew: 'robots' })); } catch (_) {} });
  await page.goto(office.url + '/');
  await page.waitForFunction(() => window.agentOffice && window.agentOffice.agents.filter(a => a.kind === 'main' && !a.gone).length >= 1, null, { timeout: 120_000 });
  await page.evaluate(async () => { window.agentOffice.held = true; renderer.setAnimationLoop(null); await window.agentOffice.advance(2); });
};

test('the building is joined into few meshes, and clicks still find screens, robots and floors', async ({ page, office }) => {
  test.setTimeout(180_000);
  await open(page, office);
  const r = await page.evaluate(() => {
    const meshes = []; interior.traverse(o => { if (o.isMesh) meshes.push(o); });
    // The screen point of an object's centre, in page pixels.
    const at = o => { const v = new THREE.Vector3(); new THREE.Box3().setFromObject(o).getCenter(v); v.project(camera);
      const b = canvas.getBoundingClientRect(); return [b.left + (v.x + 1) / 2 * b.width, b.top + (1 - v.y) / 2 * b.height]; };
    goal.radius = cam.radius = 9; goal.target.set(term.mesh.parent.position.x, 1.4, -6); cam.target.copy(goal.target); goal.theta = cam.theta = 0; goal.phi = cam.phi = 1.2;
    applyCam(); renderer.render(scene, camera);
    const screen = screenAt(...at(term.mesh));
    goToFloor(0); applyCam(); renderer.render(scene, camera);
    const a = agents.find(x => x.kind === 'main' && !x.gone && x.floor === curFloor && x.g.visible);
    const robot = a && agentAt(...at(a.hit));
    return { meshes: meshes.length, baked: window.agentOffice.baked, screen: screen && screen.on === term, robot: !a || robot === a, floor: floorAt(...at(curFloor.pick)) === curFloor };
  });
  expect(r.meshes).toBeLessThan(250);
  expect(r.baked[0].from).toBeGreaterThan(900);
  expect(r).toMatchObject({ screen: true, robot: true, floor: true });
});

test('themes, floors, the roof and desk changes leave GPU geometries and textures where they were', async ({ page, office }) => {
  test.setTimeout(180_000);
  await open(page, office);
  const counts = await page.evaluate(async () => {
    const out = [];
    for (let k = 0; k < 4; k++) {
      for (const key of ['night', 'golden', 'greenhouse', 'loft']) { applyScene(key); renderer.render(scene, camera); }
      goRoofView(); await window.agentOffice.advance(1.5); renderer.render(scene, camera);
      goToFloor(curFloor.i); await window.agentOffice.advance(1.5); renderer.render(scene, camera);
      rebuildTower(); refreshFloorVisuals(); drawDesks(); renderer.render(scene, camera);
      out.push({ geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures });
    }
    return out;
  });
  // The first round uploads what only the roof and the other themes show; after that the numbers must not move.
  for (const c of counts.slice(2)) expect(c).toEqual(counts[1]);
});
