// The tissue look: one patch on MeshPhysicalMaterial, switched by defines
// (banding, pits, cut-face fibre fields, cristae, chromatin, helices, rims and
// subsurface glow), the stain-free palette and the material recipes.
export function createMaterials(THREE, P, rng) {
  // ── the tissue shader: one patch on MeshPhysicalMaterial, features switched by defines ──────────────────────────
  // BAND      cross-striations along local z (A, I, H, M, Z), with a faint Z-line furrow (relief)
  // PITS      T-tubule openings on the sarcolemma at each A-I junction
  // CAPFIB    a fascicle's cut face at muscle scale: fibre profiles, endomysium, capillaries, peripheral nuclei
  // SIDEFIB   a fascicle's side at muscle scale: fibres running along it
  // CAPMYO    a fibre's cut face at fascicle scale: myofibril fields (Cohnheim) and a darker rim
  // CRISTAE   mitochondria: folds across the long (local x) axis
  // CHROMATIN nuclei: mottled chromatin, heterochromatin dense at the envelope
  // HELIX     myosin backbone: the tails' helical ridges
  // RIM       membranes: alpha and light rise at grazing angles (fresnel)
  // SSS       light scattered inside soft tissue: a warm glow that rises toward the silhouette
  const GLSL = /* glsl */ `
    varying vec3 vLoc; varying vec3 vPos; varying vec3 vLocN; varying vec2 vUV2; varying vec4 vCell; varying vec3 vAxV;
    uniform float uSL, uPhase, uThickL, uThinL, uBand, uRelief, uFib, uR, uSSSk, uRimA, uRimK, uGlowNew;
    uniform vec3 uADark, uSSS, uRimC, uC2, uC3, uC4;
    float tH1(float n){ return fract(sin(n) * 43758.5453123); }
    vec2 tH2(vec2 p){ p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return fract(sin(p) * 43758.5453123); }
    float tN3(vec3 p){
      vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
      float n = dot(i, vec3(1.0, 57.0, 113.0));
      return mix(mix(mix(tH1(n), tH1(n + 1.0), f.x), mix(tH1(n + 57.0), tH1(n + 58.0), f.x), f.y),
                 mix(mix(tH1(n + 113.0), tH1(n + 114.0), f.x), mix(tH1(n + 170.0), tH1(n + 171.0), f.x), f.y), f.z);
    }
    vec4 tWorley(vec2 p, float jit, out vec2 rel){
      vec2 n = floor(p); vec2 f = fract(p);
      float F1 = 8.0, F2 = 8.0, F3 = 8.0, id = 0.0; rel = vec2(0.0);
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = 0.5 + jit * (tH2(n + g) - 0.5);
        vec2 r = g + o - f; float d = length(r);
        if (d < F1) { F3 = F2; F2 = F1; F1 = d; id = dot(n + g, vec2(7.0, 113.0)); rel = -r; }
        else if (d < F2) { F3 = F2; F2 = d; } else if (d < F3) { F3 = d; }
      }
      return vec4(F1, F2, F3, id);
    }
    float tBand(float z){
      float w = max(fwidth(z), 1e-5);
      float s = mod(z - uPhase + 0.5 * uSL, uSL) - 0.5 * uSL;
      float a = abs(s);
      float hA = 0.5 * uThickL;
      float hH = max(0.5 * uSL - uThinL, 0.0);
      float aa = w * 0.8 + 0.006;
      float inA = 1.0 - smoothstep(hA - aa, hA + aa, a);
      float inH = 1.0 - smoothstep(hH - aa, hH + aa, a);
      float mL = 1.0 - smoothstep(0.02, 0.02 + aa * 2.0, a);
      float zL = 1.0 - smoothstep(0.035, 0.035 + aa * 2.0, abs(a - 0.5 * uSL));
      float d = inA * (1.0 - 0.36 * inH) + 0.3 * mL * inA;
      d = max(d, 1.3 * zL);
      float meanD = (uThickL - 0.72 * hH) / uSL + 0.05;
      return mix(d, meanD, smoothstep(0.1, 0.4, w / uSL));
    }
    float tZ(float z){
      float s = mod(z - uPhase, uSL) - 0.5 * uSL; // 0 at the Z-line
      return 1.0 - smoothstep(0.0, 0.09, abs(s));
    }
  `;
  function tissueMaterial(params, defines = {}, uniforms = {}) {
    const m = new THREE.MeshPhysicalMaterial(params);
    m.defines = { ...(m.defines ?? {}), ...defines };
    const u = {
      uSL: { value: 2.5 },
      uPhase: { value: 0 },
      uThickL: { value: 1.6 },
      uThinL: { value: 1.0 },
      uBand: { value: 1 },
      uRelief: { value: 0.6 },
      uFib: { value: 50 },
      uR: { value: 25 },
      uSSSk: { value: 0.0 },
      uRimA: { value: 0 },
      uRimK: { value: 0 },
      uGlowNew: { value: 0 },
      uADark: { value: new THREE.Color(0.55, 0.36, 0.42) },
      uSSS: { value: new THREE.Color(0.5, 0.06, 0.06) },
      uRimC: { value: new THREE.Color(1, 1, 1) },
      uC2: { value: new THREE.Color(0xe9e2d6) },
      uC3: { value: new THREE.Color(0x3b2c8f) },
      uC4: { value: new THREE.Color(0xb3202a) },
      ...uniforms,
    };
    m.userData.u = u;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", `#include <common>\nattribute vec4 aCell; attribute vec2 aUV;\nvarying vec3 vLoc; varying vec3 vPos; varying vec3 vLocN; varying vec2 vUV2; varying vec4 vCell; varying vec3 vAxV;`)
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vLoc = position; vLocN = normal; vUV2 = aUV; vCell = aCell;
          #ifdef USE_INSTANCING
            vPos = (instanceMatrix * vec4(position, 1.0)).xyz;
          #else
            vPos = position;
          #endif
          vAxV = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>\n${GLSL}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float capness = smoothstep(0.75, 0.97, abs(vLocN.z));
          #ifdef BAND
            float bd = tBand(vPos.z);
            diffuseColor.rgb *= mix(vec3(1.0), uADark, clamp(bd, 0.0, 1.3) * uBand * (1.0 - capness));
            diffuseColor.rgb *= mix(1.0, 0.8, capness);
          #endif
          #ifdef PITS
            {
              float s = mod(vPos.z - uPhase + 0.5 * uSL, uSL) - 0.5 * uSL;
              float dz = abs(abs(s) - 0.5 * uThickL);
              float circ = atan(vPos.y, vPos.x) * uR / 1.25;
              float cell = fract(circ + 0.5 * step(0.0, s)) - 0.5;
              float pit = (1.0 - smoothstep(0.08, 0.16, length(vec2(cell * 1.25, dz)))) * (1.0 - smoothstep(0.02, 0.06, fwidth(vPos.z)));
              diffuseColor.rgb *= 1.0 - 0.45 * pit;
            }
          #endif
          #ifdef CAPFIB
            {
              vec2 q = vPos.xy / uFib; vec2 rel;
              vec4 W = tWorley(q, 0.85, rel);
              float px = max(fwidth(q.x), 1e-4);
              float border = W.y - W.x;
              float endo = 1.0 - smoothstep(0.035, 0.035 + px * 1.5, border);
              float corner = 1.0 - smoothstep(0.12, 0.12 + px * 2.0, W.z - W.x);
              float fh = tH1(W.w);
              vec3 fib = diffuseColor.rgb * mix(0.72, 1.12, fh);
              float ang = atan(rel.y, rel.x);
              float sec = (ang + 3.14159) / 6.28318 * 22.0;
              float sid = floor(sec);
              float on = step(0.83, tH1(W.w * 1.37 + sid * 3.17));
              float sa = abs(fract(sec) - 0.5);
              float nuc = on * (1.0 - smoothstep(0.25, 0.4, sa)) * (smoothstep(0.035, 0.05, border) - smoothstep(0.085, 0.11, border));
              vec3 col = fib;
              col = mix(col, uC3, nuc * 0.95 * (1.0 - smoothstep(0.06, 0.16, px)));
              col = mix(col, uC2, endo * 0.9 * (1.0 - smoothstep(0.05, 0.16, px)));
              col = mix(col, uC4, corner * 0.85);
              float far = smoothstep(0.08, 0.3, px);
              col = mix(col, mix(fib, uC2, 0.12), far);
              diffuseColor.rgb = mix(diffuseColor.rgb, col, capness);
            }
          #endif
          #ifdef SIDEFIB
            {
              float u = vUV2.x / (uFib * 0.9);
              float k = floor(u);
              float f = fract(u + 0.3 * (tH1(k) - 0.5));
              float px = max(fwidth(u), 1e-4);
              float line = 1.0 - smoothstep(0.0, 0.06 + px, min(f, 1.0 - f));
              float tone = mix(0.85, 1.08, tH1(k * 1.7));
              vec3 col = diffuseColor.rgb * tone;
              col = mix(col, col * 0.62, line * 0.8 * (1.0 - smoothstep(0.12, 0.45, px)));
              diffuseColor.rgb = mix(col, diffuseColor.rgb, capness);
            }
          #endif
          #ifdef CAPMYO
            {
              vec2 q = (vPos.xy - vCell.xy) / 1.25; vec2 rel;
              vec4 W = tWorley(q, 0.9, rel);
              float px = max(fwidth(q.x), 1e-4);
              float border = W.y - W.x;
              float line = (1.0 - smoothstep(0.04, 0.04 + px * 1.5, border)) * (1.0 - smoothstep(0.15, 0.5, px));
              float rr = length(vPos.xy - vCell.xy) / max(vCell.z, 1e-3);
              vec3 col = diffuseColor.rgb * (1.0 - 0.32 * line) * mix(1.04, 0.86, smoothstep(0.7, 1.0, rr));
              diffuseColor.rgb = mix(diffuseColor.rgb, col, capness);
            }
          #endif
          #ifdef CRISTAE
            {
              float f = sin(vLoc.x * 26.0 + 1.3 * sin(vLoc.y * 9.0)) * 0.5 + 0.5;
              float px = fwidth(vLoc.x * 26.0);
              diffuseColor.rgb *= 1.0 - 0.28 * smoothstep(0.55, 0.9, f) * (1.0 - smoothstep(0.6, 2.0, px));
            }
          #endif
          #ifdef CHROMATIN
            {
              float n = tN3(vLoc * 3.2) * 0.6 + tN3(vLoc * 7.9) * 0.4;
              diffuseColor.rgb *= mix(0.78, 1.18, n);
            }
          #endif
          #ifdef HELIX
            {
              float f = sin(atan(vLoc.y, vLoc.x) * 3.0 - vLoc.z * 6.2832 / 0.0429) * 0.5 + 0.5;
              diffuseColor.rgb *= 0.86 + 0.18 * f;
            }
          #endif
          if (uGlowNew > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.16, 1.3, 1.12) + vec3(0.05, 0.03, 0.0), uGlowNew * vCell.w);`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          #ifdef BAND
            {
              float e = 0.025;
              float dz = (tZ(vPos.z + e) - tZ(vPos.z - e)) / (2.0 * e);
              float side = 1.0 - capness;
              float fade = 1.0 - smoothstep(0.04, 0.2, fwidth(vPos.z));
              normal = normalize(normal + normalize(vAxV) * dz * uRelief * side * fade * 0.08);
            }
          #endif`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            float ndv = abs(dot(normalize(normal), normalize(vViewPosition)));
            #ifdef SSS
              totalEmissiveRadiance += uSSS * uSSSk * (0.3 + 0.7 * pow(1.0 - ndv, 2.0));
            #endif
            #ifdef CHROMATIN
              diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.0, 0.45, ndv));
            #endif
            #ifdef RIM
              totalEmissiveRadiance += uRimC * uRimK * pow(1.0 - ndv, 3.0);
            #endif
          }`,
        )
        .replace(
          "#include <opaque_fragment>",
          `#ifdef RIM
            {
              float ndv2 = abs(dot(normalize(normal), normalize(vViewPosition)));
              diffuseColor.a = clamp(diffuseColor.a + uRimA * pow(1.0 - ndv2, 2.5), 0.0, 1.0);
            }
          #endif
          #include <opaque_fragment>`,
        );
    };
    m.customProgramCacheKey = () => `tissue-${Object.keys(m.defines).sort().join(",")}`;
    return m;
  }


  // ── palette (stain-free medical 3D) and materials ────────────────────────────────────────────────────────────
  const C = {
    muscle: 0xb8323c, // fibre red
    muscleLight: 0xd95a64,
    aDark: [0.6, 0.38, 0.44], // A-band relative tone (denser, slightly cooler)
    nucleus: 0x4a3aa8, // deep violet-blue
    satNucleus: 0x2b1f6e, // heterochromatic, darker
    collagen: 0xf1ebe2, // pale translucent sheath
    septum: 0xe8dccd,
    mito: 0xe08a3a, // amber
    actin: 0xf7c04a, // gold
    tropomyosin: 0xc4503a, // brick red
    troponin: 0xa996e0, // lilac
    myosin: 0x3f86c9, // steel blue
    myosinHead: 0x6fb0e8,
    titin: 0x8fe0a8, // pale green
    zdisc: 0xf2ece3,
    sr: 0x86c6e8, // pale blue
    ttubule: 0xf3d98a, // pale yellow
    artery: 0xc23a45,
    vein: 0x5b4a92,
    nerve: 0xeadba8,
    blood: 0x6e0a12,
    endothelium: 0xd0535b,
  };
  const collagenMap = (() => {
    const c = P.canvasOf(512);
    const ctx = c.getContext("2d");
    const r = rng(77);
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 700; i++) {
      const y0 = r() * 512;
      const a = (r() - 0.5) * 0.7;
      ctx.strokeStyle = `rgba(255,255,255,${0.08 + r() * 0.18})`;
      ctx.lineWidth = 1 + r() * 3;
      ctx.beginPath();
      for (let x = -20; x <= 532; x += 16) {
        const y = y0 + Math.tan(a) * x + Math.sin(x / 40 + i) * 3;
        x < 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    return P.texture(P.normalFrom(c, 1.4), { repeat: 2 });
  })();
  function fibreMat(extra = {}, defines = {}) {
    const m = tissueMaterial(
      { color: C.muscle, roughness: 0.4, metalness: 0, sheen: 0.28, sheenColor: new THREE.Color(0xff8080), sheenRoughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.3, ...extra },
      { SSS: "", ...defines },
      { uSSSk: { value: 0.32 }, uADark: { value: new THREE.Color(...C.aDark) } },
    );
    m.userData.cut = 0x9c2430;
    return m;
  }
  function membraneMat(color, { opacity = 0.35, rim = 0.55, rimK = 0.35, rough = 0.3, defines = {}, normal = true, uniforms = {} } = {}) {
    const m = tissueMaterial(
      {
        color,
        roughness: rough,
        metalness: 0,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        clearcoat: 0.8,
        clearcoatRoughness: 0.25,
        sheen: 0.5,
        sheenColor: new THREE.Color(0xffffff),
        normalMap: normal ? collagenMap : null,
        normalScale: new THREE.Vector2(0.35, 0.35),
      },
      { RIM: "", ...defines },
      { uRimA: { value: rim }, uRimK: { value: rimK }, ...uniforms },
    );
    m.userData.cut = color;
    return m;
  }
  const solid = (color, { rough = 0.45, sheen = 0.4, clear = 0.3, defines = {}, uniforms = {}, side } = {}) =>
    tissueMaterial(
      { color, roughness: rough, metalness: 0, sheen, sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.5), sheenRoughness: 0.5, clearcoat: clear, clearcoatRoughness: 0.3, ...(side ? { side } : {}) },
      defines,
      uniforms,
    );
  const nucleusMat = (color = C.nucleus) => solid(color, { rough: 0.38, sheen: 0.6, clear: 0.5, defines: { CHROMATIN: "" } });
  const mitoMat = () => solid(C.mito, { rough: 0.4, sheen: 0.5, clear: 0.4, defines: { CRISTAE: "", SSS: "" }, uniforms: { uSSSk: { value: 0.25 }, uSSS: { value: new THREE.Color(0.6, 0.25, 0.05) } } });


  return { C, GLSL, tissueMaterial, collagenMap, fibreMat, membraneMat, solid, nucleusMat, mitoMat };
}
