// This module replaces three-global.js only in the experimental office page.
import * as THREE from '/vendor/three-0.187.0/three.module.js';
import { WebGPURenderer, PointLightNode, TSL } from '/vendor/three-0.187.0/three.webgpu.js';

const forceWebGL = new URLSearchParams(location.search).get('gpu') === 'webgl2';
THREE.ColorManagement.enabled = false;

const legacyAttenuation = TSL.Fn(([distance, cutoff, decay]) => {
  const attenuation = TSL.float(1).toVar();
  TSL.If(cutoff.greaterThan(0).and(decay.greaterThan(0)), () => {
    attenuation.assign(TSL.float(1).sub(distance.div(cutoff)).saturate().pow(decay));
  });
  return attenuation;
});

class LegacyPointLightNode extends PointLightNode {
  setupDirect(builder) {
    const vector = this.getLightVector(builder);
    return {
      lightDirection: vector.normalize(),
      lightColor: this.colorNode.mul(legacyAttenuation(vector.length(), this.cutoffDistanceNode, this.decayExponentNode)),
    };
  }
}
THREE.PointLight.registerNode(LegacyPointLightNode);

class OfficeGpuRenderer extends WebGPURenderer {
  constructor(options) {
    super({ ...options, alpha: false, forceWebGL });
    // vr.js builds its textures before the backend exists. The experiment leaves VR off.
    this.capabilities = { getMaxAnisotropy: () => 1 };
    const vr = document.getElementById('vr-btn');
    vr.disabled = true;
    vr.title = 'La realtà virtuale è disattivata con questo motore 3D.';
  }

  async setAnimationLoop(callback) {
    try {
      if (callback) {
        await this.init();
        const gl = this.backend.isWebGLBackend ? this.getContext() : null;
        const debug = gl?.getExtension('WEBGL_debug_renderer_info');
        const device = this.backend.device?.adapterInfo;
        const gpu = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : [device?.description, device?.architecture].join(' ');
        if (/swiftshader|llvmpipe|software/i.test(gpu)) clouds.visible = false;
      }
      await super.setAnimationLoop(callback);
    } catch (error) {
      console.error(error);
      this.domElement.hidden = true;
      const failure = document.createElement('p');
      failure.className = 'fail';
      failure.textContent = 'Il motore 3D sperimentale non si è avviato. Riapri la pagina senza l’opzione gpu.';
      this.domElement.after(failure);
      throw error;
    }
  }
}

// core.js creates the main renderer with just antialias. Portraits use alpha and preserveDrawingBuffer.
// The classic scripts keep their order and use the same scene classes from the shared three.core.js.
const Renderer = new Proxy(THREE.WebGLRenderer, {
  construct(Target, [options]) {
    return options?.preserveDrawingBuffer ? new Target(options) : new OfficeGpuRenderer(options);
  },
});
window.THREE = { ...THREE, WebGLRenderer: Renderer };
