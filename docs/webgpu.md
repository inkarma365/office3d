# WebGPU per Office3D

## Decisione

Preparare e aspettare. Tenere WebGLRenderer come motore predefinito e provare WebGPU su GPU reali prima di decidere.

WebGPU offre TSL, un solo linguaggio per gli shader dei due backend, e apre la strada a calcoli sulla GPU e a nuovi effetti. Office3D non usa ancora queste funzioni. L'unione dei mobili fissi, le geometrie condivise dei robot e i tasselli di Milano lavorano già sulla scena. Il cambio di motore, da solo, non riduce il numero di oggetti da disegnare né i dati della città. Il fallback usa lo stesso motore a nodi e genera shader GLSL per WebGL 2. [Guida ufficiale](https://threejs.org/manual/pages/webgpurenderer)

## Prova e costo

Sul server Node, aprire `/?gpu=webgpu` per provare WebGPU con fallback automatico, oppure `/?gpu=webgl2` per forzarlo. Aggiungere `&gpu=…` a `/?demo` per la demo. Il server cambia solo il primo script del documento sperimentale. Gli script classici restano nell'ordine esistente, il costruttore crea il renderer senza attendere e il ciclo parte dopo `init()`. Evitare `await` al livello del modulo che pubblica `THREE`, perché gli script classici possono partire prima della sua risoluzione. In una migrazione stabile, usare una funzione esplicita per costruire il renderer e affidare l'attesa a `boot.js`. [Prototipo](../web/js/three-gpu-eval.js) · [Avvio attuale](../web/js/boot.js#L96) · [Renderer](https://threejs.org/docs/pages/Renderer.html)

L'installazione di three.js 0.187.0 contiene `three.module.js` (658.900 byte, 130.086 gzip) e `three.core.js` (1.474.799 byte, 291.505 gzip). Il prototipo conserva entrambi per i ritratti. Aggiunge `three.webgpu.js` (1.350.894 byte, 266.022 gzip) e la sua dipendenza `three.tsl.js` (1.065.544 byte, 212.005 gzip). Tutti importano lo stesso `./three.core.js`, scaricato una volta. Con il cambio di caricatore e HTML il totale sale di **2.418.255 byte, 478.823 gzip**. La pagina normale aggiunge zero byte. `three.webgpu.nodes.js` incorpora TSL e usa una libreria di conversione più piccola, quindi richiederebbe di convertire i materiali esplicitamente. Il server serve i file da una lista versionata. Le risposte Node arrivano senza gzip. [Caricamento](../web/js/three-global.js#L6) · [File ammessi](../server/server.js#L23)

## Compatibilità

- **Luci e colore.** La sostituzione di `ShaderChunk.lights_pars_begin` agisce solo su WebGLRenderer. Il prototipo registra un `PointLightNode` che calcola la stessa curva di attenuazione in TSL, in entrambi i backend sperimentali. Conserva `LIGHT_UNITS = Math.PI`, `ColorManagement.enabled = false` e `LinearSRGBColorSpace`. Verificare giorno, notte e festa prima di cambiare questi valori. [Core](../web/js/core.js#L99) · [Lampade](../web/js/furniture.js#L8) · [Tema](../web/js/floors.js#L386) · [Festa](../web/js/party.js#L44) · [Codice TSL](../web/js/three-gpu-eval.js#L8)
- **Materiali e ombre.** `StandardNodeLibrary` converte automaticamente Standard, Basic, Lambert, LineBasic, Sprite e Points. La scena non usa `onBeforeCompile`, `ShaderMaterial`, `RawShaderMaterial`, `customDepthMaterial` o `customDistanceMaterial`. Per eventuali shader personalizzati usare TSL, ad esempio `castShadowNode` e `castShadowPositionNode` per ombre personalizzate. Entrambi i motori accettano `PCFShadowMap`, con filtri e passaggi diversi. Nella sonda a nodi, variare `light.shadow.autoUpdate` e `needsUpdate`. [Materiali](../web/js/core.js#L125) · [Ombra](../web/js/core.js#L118) · [Sonda](../scripts/perf-probe.mjs#L106)
- **Texture, trasparenze e città.** `CanvasTexture.needsUpdate` aggiorna anche le texture del renderer a nodi. Etichette e fumetti mantengono `renderOrder` e `depthTest`. Nebbia, vetri con `depthWrite: false`, dissolvenze e selezione dei tasselli sono supportati. Verificare i bordi e le sovrapposizioni. Con entrambi i backend a nodi i punti luminosi dell'elicottero e dei tetti passano da 5–6 pixel a un pixel. Sostituirli con quad orientati verso la camera. Lo spegnimento delle nuvole su SwiftShader usa il backend dopo `init()`. [Volti ed etichette](../web/js/characters.js#L426) · [Fumetti](../web/js/outcomes.js#L194) · [Nebbia](../web/js/skyline.js#L3) · [Vetri](../web/js/world.js#L127) · [Dissolvenze](../web/js/floors.js#L181) · [Tasselli](../web/js/skyline-tiles.js#L163) · [Punti e nuvole](../web/js/skyline-life.js#L27)
- **Geometrie.** Nessun `InstancedMesh` viene creato. `bakeStatic` li esclude e il renderer a nodi supporta l'instancing. I robot usano mesh raggruppate per snodo e condividono geometrie. Le ottimizzazioni esistenti si possono mantenere. [Mobili](../web/js/batch.js#L21) · [Robot](../web/js/characters.js#L240)
- **Ritratti, atelier e VR.** `faceShot` rende e legge subito il canvas con `toDataURL` e `preserveDrawingBuffer`. Il prototipo tiene il renderer WebGL dedicato. Per sostituirlo serve un render target con `readRenderTargetPixelsAsync`, poi la codifica PNG e una cache asincrona. L'atelier ha un renderer proprio e resta su WebGL. Il prototipo disattiva il pulsante VR. r187 ha `XRManager` per entrambi i backend. La sessione nativa attuale fallirebbe perché manca la feature `webgpu` e richiede `XRGPUBinding`. La vecchia API `renderer.capabilities` va adattata. [Ritratti](../web/js/characters.js#L433) · [Creatore](../web/js/ui.js#L444) · [Catalogo](../web/js/catalog.js#L15) · [Atelier](../web/js/atelier.js#L8) · [VR](../web/js/vr.js#L6) · [Texture VR](../web/js/vr.js#L172)
- **Perdita del contesto e strumenti.** L'atelier ridisegna su `webglcontextrestored`. Per il motore a nodi gestire `onDeviceLost` e ricreare il renderer e le risorse. Il fallback automatico riguarda l'avvio. Nella sonda usare `info.render.drawCalls` e `info.memory.programs` con i nodi. Il limite storico di Playwright misura il percorso WebGLRenderer. [Ripristino atelier](../web/js/atelier.js#L215) · [Test prestazioni](../tests/perf.spec.mjs#L20)

<details>
<summary>Altri punti da verificare nel codice</summary>

La stessa attenuazione in TSL, usata da `LegacyPointLightNode.setupDirect` e registrata con `PointLight.registerNode`.

```js
const legacyAttenuation = TSL.Fn(([distance, cutoff, decay]) => {
  const attenuation = TSL.float(1).toVar();
  TSL.If(cutoff.greaterThan(0).and(decay.greaterThan(0)), () => {
    attenuation.assign(TSL.float(1).sub(distance.div(cutoff)).saturate().pow(decay));
  });
  return attenuation;
});
```

- Luci del mobilio a [furniture.js:8](../web/js/furniture.js#L8), [127](../web/js/furniture.js#L127), [213](../web/js/furniture.js#L213) e [245](../web/js/furniture.js#L245). Luci del tetto a [world.js:198](../web/js/world.js#L198), [257](../web/js/world.js#L257) e [306](../web/js/world.js#L306). Luci degli altri canvas a [characters.js:439](../web/js/characters.js#L439) e [atelier.js:16](../web/js/atelier.js#L16).
- Aggiornamenti canvas di [skyline.js:9](../web/js/skyline.js#L9), [changes.js:192](../web/js/changes.js#L192), [party.js:23](../web/js/party.js#L23), [furniture.js:197](../web/js/furniture.js#L197), [326](../web/js/furniture.js#L326) e [356](../web/js/furniture.js#L356), [floors.js:10](../web/js/floors.js#L10) e [179](../web/js/floors.js#L179), [office3d.js:187](../web/js/office3d.js#L187), [outcomes.js:186](../web/js/outcomes.js#L186) e [characters.js:488](../web/js/characters.js#L488).
- Ordinamento di [skyline.js:4](../web/js/skyline.js#L4), [skyline-life.js:63](../web/js/skyline-life.js#L63), [characters.js:110](../web/js/characters.js#L110) e [outcomes.js:194](../web/js/outcomes.js#L194). Vetro a [core.js:134](../web/js/core.js#L134) e [world.js:148](../web/js/world.js#L148). La selezione di un tassello usa le coordinate del canvas a [skyline-tiles.js:294](../web/js/skyline-tiles.js#L294).
- Dimensioni e ciclo a [layout.js:50](../web/js/layout.js#L50), [boot.js:96](../web/js/boot.js#L96) e [atelier.js:251](../web/js/atelier.js#L251). Controlli XR nella scena a [boot.js:86](../web/js/boot.js#L86), [floors.js:222](../web/js/floors.js#L222), [motion.js:284](../web/js/motion.js#L284) e [ui.js:5](../web/js/ui.js#L5). Lettura delle risorse dei robot in [batching.spec.mjs:43](../tests/batching.spec.mjs#L43).

</details>

## Misure

Chromium headless 159 sulla VM a 4 vCPU, SwiftShader e viewport 1280×800. Una prova a cache fredda per riga. I draw call separano scena e ombre. Il tempo per frame è la mediana di 12 intervalli tra richiami del browser. Il primo render misura la prima chiamata conclusa dopo la navigazione, prima di aggiungere i robot della demo. L'heap è quello di JavaScript e non comprende la memoria video. I MB scaricati escludono gli header HTTP.

| Scena | Motore | Draw scena + ombre | Frame ms | Primo render ms | Heap MB | Scaricati MB |
|---|---|---:|---:|---:|---:|---:|
| Lobby (9) | WebGLRenderer | 355 + 238 | 858 | 3.118 | 57,2 | 3,82 |
| Demo (30) | WebGLRenderer | 371 + 210 | 92 | 3.916 | 62,9 | 3,81 |
| Demo (100) | WebGLRenderer | 780 + 511 | 75 | 3.873 | 78,1 | 3,81 |
| Lobby (9) | WebGL 2 forzato | 351 + 234 | 83 | 2.346 | 66,8 | 6,23 |
| Demo (30) | WebGL 2 forzato | 371 + 210 | 42 | 1.595 | 73,1 | 6,23 |
| Demo (100) | WebGL 2 forzato | 780 + 511 | 75 | 2.053 | 90,3 | 6,23 |
| Lobby e demo | WebGPU su SwiftShader | — | — | — | — | — |

Il fallback presenta lo stesso numero di draw call nelle due demo e usa tra 9,6 e 12,2 MB in più di heap. I tempi software sono rumorosi. Il salto della lobby è compatibile con stalli della coda di rendering e non dimostra un vantaggio sui client.

Il backend WebGPU si inizializza, ma durante la lobby Chromium perde il dispositivo con `Instance dropped in popErrorScope`. Succede sia con `--enable-features=Vulkan` sia selezionando SwiftShader in Dawn con `--use-webgpu-adapter=swiftshader` e senza il compositore Vulkan. La VM permette quindi di confrontare stabilmente solo WebGLRenderer e il fallback. Per prestazioni, consumi, stabilità dei driver e resa WebGPU serve hardware reale. [Opzioni di prova Chromium](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/web_tests/FlagSpecificConfig)

Gli scatti mostrano il solo canvas. Nella demo con sei robot la differenza media RGB è 0,007 su 255 e lo 0,014% dei pixel supera 16 in almeno un canale. Nella lobby il primo confronto dà 1,167 e 2,464%. Ripetendo lo scatto del fallback rispetto allo stesso riferimento, scende a 0,047 e 0,010%. I timer reali della lobby continuano a cambiare le attività dei robot durante la cattura. Questo può spiegare la variazione tra gli scatti. Restano scarti localizzati sui vetri e sui bordi, compatibili con differenze nel campionamento delle trasparenze, nell'antialiasing e nei bordi delle ombre. La prova non isola il contributo di ciascun passaggio. [Timer della lobby](../web/js/office3d.js#L63) · [Cattura](../scripts/shots.mjs#L33)

Per ripetere prove e confronto nella sandbox usare `bash scripts/webgpu-vm.sh`. Le immagini e i dati grezzi restano in `test-results/webgpu-eval`.

Passano i 115 test unitari, la suite browser su GitHub e le prove del fallback automatico e forzato sulla VM. Il server ha un test che confronta l'HTML normale byte per byte e verifica quali query attivano il prototipo. [Test server](../server/server.test.js#L76) · [Test browser](../tests/webgpu.spec.mjs#L4) · [CI del codice](https://github.com/inkarma365/office3d/actions/runs/46915661616)

## Ordine di lavoro

1. **1–2 giorni.** Separare inizializzazione e creazione del renderer. Mantenere il flag, la sonda e i test di avvio e di perdita del dispositivo.
2. **2–4 giorni.** Verificare colore, ombre, vetri, luci della città e aggiornamenti canvas in lobby, demo, notte e tetto. Tenere i ritratti WebGL finché portarne la cache in asincrono porta un vantaggio misurabile.
3. **2–3 giorni.** Provare avvio a cache fredda, frame lenti e memoria su una GPU integrata, un telefono e una macchina desktop. Misurare separatamente il fallback e confrontare con WebGLRenderer. La VM può mostrare errori e differenze visive, ma non rappresenta driver, GPU, batteria e memoria dei client.
4. **1–2 giorni se le prove mostrano un vantaggio.** Aprire il nuovo motore a un gruppo di utenti con possibilità di tornare al motore attuale. Decidere a parte se e quando portare atelier, ritratti e VR.
