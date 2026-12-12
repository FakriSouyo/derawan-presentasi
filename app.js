import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const V3 = THREE.Vector3, C = THREE.Color;
THREE.ColorManagement.enabled = false;

/* =========================================================
   UTIL & TERRAIN MATH
   ========================================================= */
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const smoother = t => t * t * t * (t * (t * 6 - 15) + 10);
function rng(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const R = rng(20261107);
const rr = (a, b) => a + (b - a) * R();
const pick = a => a[Math.floor(R() * a.length)];
function hash2(x, y) { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < 5; i++) { s += a * vnoise(x * f, y * f); f *= 2.03; a *= 0.5; } return s; }

function terrainH(x, z) {
  const ix = x / 1.25, r = Math.hypot(ix, z);
  const n = fbm(x * 0.045 + 3.1, z * 0.045 - 1.7), n2 = fbm(x * 0.2, z * 0.2);
  let h = 5.2 * (1 - sstep(0, 15, r));
  h += -1.6 * sstep(11, 20, r);
  h += -1.4 * sstep(24, 34, r);
  h += -12 * sstep(34, 56, r);
  h += -7 * sstep(60, 110, r);
  h += (n - 0.5) * 2.4 * sstep(6, 30, r) + (n - 0.5) * 1.1;
  h += (n2 - 0.5) * 0.7 * sstep(18, 30, r);
  return h;
}
const P = (r, t, y) => [r * 1.25 * Math.cos(t), y, r * Math.sin(t)];

/* =========================================================
   RENDERER & SCENE
   ========================================================= */
const stage = document.getElementById('stage'), ui = document.getElementById('ui'), canvas = document.getElementById('gl');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (e) {
  const er = document.getElementById('err'); er.style.display = 'flex'; er.textContent = 'WebGL tidak tersedia di browser ini.'; throw e;
}
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 4000);
scene.fog = new THREE.FogExp2(0xcbdce2, 0.0016);

const SUN = new V3(0.6, 0.36, -0.7).normalize();
const U = {
  time: { value: 0 }, sun: { value: SUN },
  sunCol: { value: new C(1, 0.93, 0.8) }, amb: { value: new C(0.42, 0.48, 0.55) },
  caus: { value: 0.5 }, under: { value: 0 }, underCol: { value: new C(0.04, 0.3, 0.42) }
};
const hemi = new THREE.HemisphereLight(0xdff2ff, 0x8a7a5a, 0.9 * Math.PI);
const dirL = new THREE.DirectionalLight(0xfff0d8, 1.05 * Math.PI);
dirL.position.copy(SUN).multiplyScalar(100);
scene.add(hemi, dirL);

/* =========================================================
   GLSL SHARED
   ========================================================= */
const GL_NOISE = `
float hh(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hh(i),hh(i+vec2(1.,0.)),f.x),mix(hh(i+vec2(0.,1.)),hh(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*vn(p);p=p*2.03+17.;a*=.5;}return s;}
float caustic(vec2 uv,float time){
  vec2 p=mod(uv*6.28318,6.28318)-250.;
  vec2 i=p;float c=1.;float inten=.005;
  for(int n=0;n<4;n++){
    float t=time*(1.-(3.5/float(n+1)));
    i=p+vec2(cos(t-i.x)+sin(t+i.y),sin(t-i.y)+cos(t+i.x));
    c+=1./length(vec2(p.x/(sin(i.x+t)/inten),p.y/(cos(i.y+t)/inten)));
  }
  c/=4.;c=1.17-pow(c,1.4);
  return clamp(pow(abs(c),8.),0.,2.);
}
`;
const GL_SKY = `
vec3 skyCol(vec3 d, float t){
  float y=d.y;
  vec3 hor=vec3(1.0,.88,.72), mid=vec3(.56,.76,.92), zen=vec3(.17,.41,.80);
  vec3 c=mix(hor,mid,smoothstep(0.,.2,y)); c=mix(c,zen,smoothstep(.2,.9,y));
  float s=max(dot(d,uSun),0.);
  c+=vec3(1.,.78,.5)*pow(s,6.)*.32+vec3(1.,.95,.85)*pow(s,900.)*10.;
  c=mix(c,vec3(.80,.86,.88),smoothstep(0.02,-.06,y));
  return c;
}
`;
const fogU = () => THREE.UniformsUtils.clone(THREE.UniformsLib.fog);

/* =========================================================
   SKY, TERRAIN & OCEAN SURFACE
   ========================================================= */
const sky = new THREE.Mesh(new THREE.SphereGeometry(1800, 48, 24), new THREE.ShaderMaterial({
  uniforms: { uSun: U.sun, uTime: U.time, uUnder: U.under, uUnderCol: U.underCol },
  vertexShader: `varying vec3 vD; void main(){ vD=normalize(position); vec4 p=projectionMatrix*modelViewMatrix*vec4(position,1.); gl_Position=p.xyww; }`,
  fragmentShader: `uniform vec3 uSun,uUnderCol; uniform float uTime,uUnder; varying vec3 vD;
  ${GL_NOISE} ${GL_SKY}
  void main(){
    vec3 d=normalize(vD); vec3 c=skyCol(d,uTime);
    if(d.y>0.002){
      float s=max(dot(d,uSun),0.);
      // Layer 1: High-altitude wispy tropical cirrus streaks
      vec2 cp1=d.xz/(d.y+.18)*vec2(1.4,2.6)+vec2(uTime*.003,uTime*.0008);
      vec2 warp=vec2(fbm(cp1*.8+3.1),fbm(cp1*.8-2.4));
      float cir=smoothstep(.54,.84,fbm(cp1+warp*.65))*smoothstep(.02,.28,d.y)*smoothstep(.92,.35,d.y);
      c=mix(c,vec3(1.,.97,.92)*(.94+.22*pow(s,4.)),cir*.55);
      // Layer 2: Soft sunlit cumulus horizon bank with directional shadow base
      vec2 cp2=d.xz/(d.y+.09)*1.05+vec2(uTime*.005,-uTime*.0015);
      float baseD=fbm(cp2*1.2+vec2(fbm(cp2*1.8)*.55));
      float cum=smoothstep(.46,.76,baseD)*smoothstep(.0,.12,d.y)*smoothstep(.55,.16,d.y);
      float sunSample=fbm((cp2+uSun.xz*.08)*1.2);
      float litMix=clamp(.55+(baseD-sunSample)*2.6+pow(s,3.)*.35,0.,1.);
      vec3 cDark=mix(vec3(.62,.72,.83),vec3(.82,.78,.76),pow(s,2.)*.5);
      vec3 cBright=vec3(1.,.98,.94)+vec3(1.,.86,.65)*pow(s,6.)*.45;
      c=mix(c,mix(cDark,cBright,litMix),cum*.85);
    }
    c=mix(c,uUnderCol,uUnder);
    gl_FragColor=vec4(c,1.);
  }`,
  side: THREE.BackSide, depthWrite: false, fog: false
}));
sky.renderOrder = -10; sky.frustumCulled = false;
scene.add(sky);

{
  const g = new THREE.PlaneGeometry(440, 440, 260, 260); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, terrainH(p.getX(i), p.getZ(i)));
  g.computeVertexNormals(); g.deleteAttribute('uv');
  const m = new THREE.ShaderMaterial({
    uniforms: { ...fogU(), uTime: U.time, uSun: U.sun, uSunCol: U.sunCol, uAmb: U.amb, uCaus: U.caus },
    vertexShader: `varying vec3 vW; varying vec3 vN;
      #include <fog_pars_vertex>
      void main(){ vec4 wp=modelMatrix*vec4(position,1.); vW=wp.xyz; vN=normal;
        vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform float uTime,uCaus; uniform vec3 uSun,uSunCol,uAmb; varying vec3 vW; varying vec3 vN;
      ${GL_NOISE}
      #include <fog_pars_fragment>
      void main(){
        float h=vW.y; float n=vn(vW.xz*.25); float n2=fbm(vW.xz*.06); vec3 N=normalize(vN);
        vec3 dry=vec3(.97,.92,.80), wet=vec3(.86,.80,.66), g1=vec3(.22,.44,.17), g2=vec3(.36,.56,.21);
        vec3 lag=vec3(.88,.87,.74), sea=vec3(.30,.43,.26), deep=vec3(.42,.47,.48), rock=vec3(.52,.48,.43);
        vec3 col;
        if(h>.25){ col=mix(dry,mix(g1,g2,n),smoothstep(.9,1.7,h+n*.8)); }
        else if(h>-.05){ col=mix(wet,dry,smoothstep(-.05,.25,h)); }
        else{
          col=mix(wet,lag,smoothstep(-.05,-1.,h));
          float sg=smoothstep(.55,.68,n2)*smoothstep(-.4,-1.,h)*smoothstep(-3.2,-2.2,h);
          col=mix(col,sea,sg*.85);
          col=mix(col,deep,smoothstep(-4.,-16.,h));
          col*=.82+.36*n;
          col=mix(col,rock,smoothstep(.25,.6,1.-N.y)*.6);
        }
        float dif=max(dot(N,uSun),0.);
        vec3 lit=col*(uAmb+uSunCol*dif*.95);
        if(h<0.){
          float c=caustic(vW.xz*.11,uTime*.55);
          lit+=c*uCaus*vec3(.55,.85,1.)*smoothstep(-24.,-.4,h)*(.35+.65*max(N.y,0.));
          lit*=mix(vec3(1.),vec3(.62,.86,1.),smoothstep(0.,-12.,h));
        }
        gl_FragColor=vec4(lit,1.);
        #include <fog_fragment>
      }`,
    fog: true
  });
  scene.add(new THREE.Mesh(g, m));
}

const water = new THREE.Mesh((() => { const g = new THREE.PlaneGeometry(1700, 1700, 200, 200); g.rotateX(-Math.PI / 2); return g; })(),
  new THREE.ShaderMaterial({
    uniforms: { ...fogU(), uTime: U.time, uSun: U.sun },
    vertexShader: `uniform float uTime; varying vec3 vW;
      #include <fog_pars_vertex>
      void main(){ vec4 wp=modelMatrix*vec4(position,1.);
        wp.y+=sin(wp.x*.35+uTime*1.1)*.12+sin(wp.z*.28-uTime*.9)*.12+sin((wp.x+wp.z)*.6+uTime*1.7)*.05;
        vW=wp.xyz; vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform float uTime; uniform vec3 uSun; varying vec3 vW;
      ${GL_NOISE} ${GL_SKY}
      #include <fog_pars_fragment>
      float wh(vec2 p,float t){ return sin(p.x*.35+t*1.1)*.12+sin(p.y*.28-t*.9)*.12+sin((p.x+p.y)*.6+t*1.7)*.05
        +(vn(p*1.6+vec2(t*.6,t*.3))-.5)*.09+(vn(p*4.3-vec2(t*.9,-t*.5))-.5)*.04; }
      void main(){
        float t=uTime; float e=.07; vec2 p=vW.xz;
        float h0=wh(p,t); vec3 N=normalize(vec3(h0-wh(p+vec2(e,0.),t),e,h0-wh(p+vec2(0.,e),t)));
        vec3 V=normalize(cameraPosition-vW); float dist=length(cameraPosition-vW);
        N=normalize(mix(N,vec3(0.,1.,0.),smoothstep(40.,500.,dist)*.75));
        float r=length(vec2(vW.x/1.25,vW.z));
        if(gl_FrontFacing){
          float cosT=max(dot(N,V),0.); float fres=.02+.98*pow(1.-cosT,5.);
          vec3 shallow=vec3(.24,.86,.80), mid=vec3(.05,.56,.70), deep=vec3(.02,.21,.40);
          vec3 col=mix(shallow,mid,smoothstep(15.,34.,r)); col=mix(col,deep,smoothstep(36.,64.,r));
          vec3 R=reflect(-V,N); R.y=abs(R.y);
          col=mix(col,skyCol(R,t),fres*.9);
          float sp=max(dot(R,uSun),0.);
          col+=vec3(1.,.9,.75)*(pow(sp,350.)*7.+pow(sp,40.)*.22);
          float fo=smoothstep(.55,.95,vn(p*.9+t*.25)+vn(p*2.3-t*.3)*.5-.2);
          float band=exp(-pow((r-35.5)/2.2,2.))*.7+exp(-pow((r-13.6)/1.1,2.));
          float foam=clamp(fo*band,0.,1.);
          col=mix(col,vec3(.97,.99,1.),foam*.8);
          float a=mix(.5,.96,smoothstep(14.,52.,r)); a=max(a,fres); a=max(a,foam);
          gl_FragColor=vec4(col,a);
        } else {
          vec3 rd=-V;
          float win=smoothstep(.6,.78,rd.y+(N.x+N.z)*.35);
          vec3 refl=vec3(.03,.27,.40);
          vec3 skyIn=vec3(.78,.96,1.)*1.25;
          float sun=pow(max(dot(normalize(rd+vec3(N.x,0.,N.z)*.6),normalize(uSun+vec3(0.,.8,0.))),0.),70.)*3.;
          float rip=vn(p*1.3+t*.4)*vn(p*2.7-t*.5);
          vec3 col=mix(refl,skyIn,win)+sun*vec3(1.,.96,.82)*win+rip*.25*win;
          col=mix(col,refl*1.5,(1.-win)*.3*rip);
          gl_FragColor=vec4(col,.97);
        }
        #include <fog_fragment>
      }`,
    side: THREE.DoubleSide, transparent: true, depthWrite: false, fog: true
  }));
water.frustumCulled = false; water.renderOrder = 5;
scene.add(water);

function causticize(mat) {
  mat.onBeforeCompile = sh => {
    sh.uniforms.uTime = U.time; sh.uniforms.uCaus = U.caus;
    sh.vertexShader = 'varying vec3 vWP;\n' + sh.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>
       vec4 wpC=vec4(transformed,1.);
       #ifdef USE_INSTANCING
         wpC=instanceMatrix*wpC;
       #endif
       vWP=(modelMatrix*wpC).xyz;`);
    sh.fragmentShader = 'uniform float uTime; uniform float uCaus; varying vec3 vWP;\n' + GL_NOISE + '\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
       if(vWP.y<0.){ totalEmissiveRadiance+=caustic(vWP.xz*.11,uTime*.55)*uCaus*vec3(.5,.8,1.)*smoothstep(-24.,-.5,vWP.y)*.55*diffuseColor.rgb; }`);
  };
  return mat;
}

/* =========================================================
   ISLAND: VEGETATION, PALMS, HOUSES, JETTY, BOATS
   ========================================================= */
const islandPts = (n, test, tries = 6000) => {
  const out = [];
  for (let k = 0; k < tries && out.length < n; k++) {
    const x = rr(-20, 20), z = rr(-16, 16), h = terrainH(x, z);
    if (test(h, x, z)) out.push([x, h, z]);
  }
  return out;
};
const dummy = new THREE.Object3D();
{
  const pts = islandPts(300, h => h > 1.15);
  const m = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }), pts.length);
  const greens = ['#2f6b2a', '#3b7d31', '#4f8f3a', '#2a5c27', '#5e9a42'];
  pts.forEach((p, i) => {
    const s = rr(0.9, 2.3);
    dummy.position.set(p[0], p[1] + s * 0.35, p[2]); dummy.rotation.set(rr(0, 3), rr(0, 3), rr(0, 3)); dummy.scale.set(s, s * rr(0.7, 1.1), s);
    dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix); m.setColorAt(i, new C(pick(greens)));
  });
  scene.add(m);
}
{
  const parts = [];
  const curve = new THREE.CatmullRomCurve3([new V3(0, 0, 0), new V3(0.15, 2, 0), new V3(0.55, 4, 0), new V3(1.1, 5.6, 0)]);
  const trunk = new THREE.TubeGeometry(curve, 14, 0.16, 6);
  const tc = new Float32Array(trunk.attributes.position.count * 3);
  for (let i = 0; i < tc.length; i += 3) { tc[i] = 0.52; tc[i + 1] = 0.4; tc[i + 2] = 0.27; }
  trunk.setAttribute('color', new THREE.BufferAttribute(tc, 3)); parts.push(trunk);
  for (let k = 0; k < 9; k++) {
    const leaf = new THREE.PlaneGeometry(0.55, 3.2, 1, 8); leaf.translate(0, 1.6, 0);
    const lp = leaf.attributes.position;
    for (let i = 0; i < lp.count; i++) { const y = lp.getY(i), t = y / 3.2; lp.setZ(i, -t * t * 1.9); lp.setX(i, lp.getX(i) * (1 - t * 0.7)); }
    leaf.rotateX(-1.15); leaf.rotateY(k / 9 * Math.PI * 2 + rr(-0.15, 0.15)); leaf.translate(1.1, 5.55, 0);
    const lc = new Float32Array(lp.count * 3); const gc = new C().setHSL(0.27 + rr(-0.03, 0.03), 0.55, rr(0.26, 0.34));
    for (let i = 0; i < lc.length; i += 3) { lc[i] = gc.r; lc[i + 1] = gc.g; lc[i + 2] = gc.b; }
    leaf.setAttribute('color', new THREE.BufferAttribute(lc, 3)); parts.push(leaf);
  }
  const g = mergeGeometries(parts.map(p => p.toNonIndexed())); g.computeVertexNormals();
  const pts = islandPts(30, h => h > 0.45 && h < 2.0);
  const m = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.85 }), pts.length);
  pts.forEach((p, i) => {
    const out = Math.atan2(p[2], p[0] / 1.25);
    dummy.position.set(p[0], p[1] - 0.1, p[2]); dummy.rotation.set(0, -out + rr(-0.6, 0.6), 0);
    const s = rr(0.75, 1.15); dummy.scale.set(s, s, s); dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix);
  });
  scene.add(m);
}
{
  const pts = islandPts(16, (h, x, z) => h > 0.9 && h < 2.6 && z > -6);
  const walls = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 1.1, 1.3), new THREE.MeshStandardMaterial({ color: '#efe6d6', roughness: 0.8 }), pts.length);
  const roofG = new THREE.ConeGeometry(1.35, 0.9, 4); roofG.rotateY(Math.PI / 4);
  const roofs = new THREE.InstancedMesh(roofG, new THREE.MeshStandardMaterial({ roughness: 0.7 }), pts.length);
  const rc = ['#c4553b', '#2f6fae', '#d98b3a', '#3f8f7a', '#b23a3a'];
  pts.forEach((p, i) => {
    const yaw = rr(0, Math.PI);
    dummy.position.set(p[0], p[1] + 0.5, p[2]); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix(); walls.setMatrixAt(i, dummy.matrix);
    dummy.position.y = p[1] + 1.5; dummy.scale.set(1.15, 1, 1); dummy.updateMatrix(); roofs.setMatrixAt(i, dummy.matrix); roofs.setColorAt(i, new C(pick(rc)));
  });
  scene.add(walls, roofs);
}
{
  const wood = causticize(new THREE.MeshStandardMaterial({ color: '#8a6a4a', roughness: 0.9 }));
  const grp = new THREE.Group();
  const deck = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.18, 24), wood); deck.position.set(2, 1.1, -24); grp.add(deck);
  const deck2 = new THREE.Mesh(new THREE.BoxGeometry(14, 0.18, 1.6), wood); deck2.position.set(2, 1.1, -36); grp.add(deck2);
  const postG = new THREE.CylinderGeometry(0.09, 0.09, 1, 6);
  const postPts = [];
  for (let z = -13; z >= -36; z -= 2.2) postPts.push([1.3, z], [2.7, z]);
  for (let x = -5; x <= 9; x += 2.3) postPts.push([x, -35.3], [x, -36.7]);
  const posts = new THREE.InstancedMesh(postG, wood, postPts.length);
  postPts.forEach(([x, z], i) => { const h = terrainH(x, z); const len = 1.1 - h; dummy.position.set(x, h + len / 2, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, len, 1); dummy.updateMatrix(); posts.setMatrixAt(i, dummy.matrix); });
  grp.add(posts);
  const hutW = new THREE.MeshStandardMaterial({ color: '#e9dcc4', roughness: 0.8 });
  const roofM = new THREE.MeshStandardMaterial({ color: '#6b4a2e', roughness: 0.9 });
  [[-4, -38.6], [0, -38.8], [4, -38.6], [8, -38.4]].forEach(([x, z]) => {
    const d = new THREE.Mesh(new THREE.BoxGeometry(3, 0.18, 3.2), wood); d.position.set(x, 1.1, z); grp.add(d);
    const w = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.4, 2.2), hutW); w.position.set(x, 1.9, z); grp.add(w);
    const rg = new THREE.ConeGeometry(2.1, 1.3, 4); rg.rotateY(Math.PI / 4);
    const rf = new THREE.Mesh(rg, roofM); rf.position.set(x, 3.25, z); grp.add(rf);
    for (const [ox, oz] of [[-1.3, -1.4], [1.3, -1.4], [-1.3, 1.4], [1.3, 1.4]]) {
      const h = terrainH(x + ox, z + oz); const len = 1.1 - h;
      const pp = new THREE.Mesh(postG, wood); pp.position.set(x + ox, h + len / 2, z + oz); pp.scale.y = len; grp.add(pp);
    }
  });
  scene.add(grp);
}
const boats = [];
{
  const hull = new THREE.BoxGeometry(1.3, 0.55, 4.2, 1, 1, 4);
  const hp = hull.attributes.position;
  for (let i = 0; i < hp.count; i++) { const z = hp.getZ(i); if (z > 1.2) hp.setX(i, hp.getX(i) * (1 - (z - 1.2) * 0.92)); if (hp.getY(i) < 0) hp.setX(i, hp.getX(i) * 0.7); }
  hull.computeVertexNormals();
  const hm = new THREE.MeshStandardMaterial({ color: '#f2f2ee', roughness: 0.6 });
  const stripe = new THREE.MeshStandardMaterial({ color: '#249e8a', roughness: 0.6 });
  [[-9, -20, 0.6], [11, -26, -0.9], [-16, 9, 2.3]].forEach(([x, z, yaw]) => {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(hull, hm));
    const s = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.12, 3.6), stripe); s.position.y = 0.12; g.add(s);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 1.6), stripe); roof.position.set(0, 0.9, -0.5); g.add(roof);
    g.position.set(x, 0.12, z); g.rotation.y = yaw; scene.add(g); boats.push({ g, seed: R() * 10 });
  });
}

/* =========================================================
   2 PHOTO-REALISTIC DISTANT ISLANDS (MARATUA & SANGALAKI)
   + VOLUMETRIC SHADER 3D TROPICAL CLOUDS
   ========================================================= */
function buildDistantIsland(cx, cz, rx, rz, maxH, yaw, seed, isKarst) {
  const rnd = rng(seed);
  const grp = new THREE.Group();
  grp.position.set(cx, 0, cz);
  grp.rotation.y = yaw;

  // 1. Irregular organic coral reef flat, turquoise sandbank & animated surf ring
  const lagGeo = new THREE.PlaneGeometry(rx * 4.2, rz * 4.2, 1, 1);
  lagGeo.rotateX(-Math.PI / 2);
  const lagMat = new THREE.ShaderMaterial({
    uniforms: { ...fogU(), uTime: U.time, uSeed: { value: seed * 0.13 }, uBend: { value: isKarst ? 0.24 : 0.06 } },
    vertexShader: `varying vec2 vUv; varying vec3 vW;
      #include <fog_pars_vertex>
      void main(){ vUv=uv; vec4 wp=modelMatrix*vec4(position,1.); vW=wp.xyz;
        vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `uniform float uTime, uSeed, uBend; varying vec2 vUv; varying vec3 vW;
      ${GL_NOISE}
      #include <fog_pars_fragment>
      void main(){
        vec2 p=(vUv-.5)*2.;
        p.y+=uBend*p.x*p.x;
        float warp=(fbm(p*2.6+uSeed)-.5)*.28 + (fbm(p*6.2-uSeed)-.5)*.10;
        float r=length(p)+warp;
        if(r>1.02) discard;
        // Multi-band realistic coral atoll water: bright sandy shoal -> turquoise lagoon -> reef crest -> deep drop
        vec3 shoal=vec3(.48,.92,.85);
        vec3 lagC=vec3(.14,.74,.78);
        vec3 reefEdge=vec3(.05,.40,.58);
        float patchN=fbm(vW.xz*.07+uSeed);
        vec3 col=mix(shoal,lagC,smoothstep(.34,.64,r));
        col=mix(col,reefEdge,smoothstep(.64,.92,r));
        // Subtle submerged coral patches visible through shallow water
        col=mix(col,col*vec3(.58,.68,.62),smoothstep(.56,.78,patchN)*smoothstep(.88,.45,r)*.45);
        // Animated breaking surf foam along the outer reef crest & shoreline
        float wave=sin(r*24.-uTime*1.8+patchN*6.)*.5+.5;
        float crestFoam=exp(-pow((r-.76)/.042,2.))*(.45+.55*wave)*smoothstep(.35,.72,fbm(vW.xz*.16+uTime*.15));
        float shoreFoam=exp(-pow((r-.42)/.028,2.))*(.35+.65*wave)*.7;
        float foam=clamp(crestFoam+shoreFoam,0.,1.);
        col=mix(col,vec3(.96,.99,1.),foam*.85);
        float alpha=smoothstep(1.0,.72,r)*.86;
        gl_FragColor=vec4(col,clamp(alpha+foam*.5,0.,1.));
      #include <fog_fragment>
      }`,
    transparent: true, depthWrite: false, fog: true
  });
  const lag = new THREE.Mesh(lagGeo, lagMat);
  lag.position.y = 0.08;
  lag.renderOrder = 6;
  grp.add(lag);

  // 2. High-res sculpted organic landmass (smooth-shaded with custom tropical terrain & rainforest canopy shader!)
  const g = new THREE.PlaneGeometry(rx * 2.5, rz * 2.5, 96, 96);
  g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  const bendK = isKarst ? 0.24 : 0.06;
  const landH = (x, z) => {
    const bz = z + bendK * (x * x) / Math.max(rx, 1);
    const w = (fbm(x * 0.055 + seed, z * 0.055 - seed) - 0.5) * 0.34;
    const d = Math.hypot(x / rx, bz / rz) + w;
    if (d > 1.06) return -1.6;
    const ridge = fbm(x * 0.085 - seed * 0.7, z * 0.085 + seed * 0.3);
    const fine = fbm(x * 0.28 + seed, z * 0.28);
    // Maratua: dramatic terraced karst hills; Sangalaki: soft flat-crowned coral cay
    const base = isKarst
      ? maxH * Math.pow(Math.max(0, 1 - d * d), 1.08) * (0.62 + 0.72 * ridge)
      : maxH * Math.pow(Math.max(0, 1 - Math.pow(d, 2.2)), 0.75) * (0.78 + 0.38 * ridge);
    // Add organic canopy micro-undulation above beach height
    const canopyBump = base > 1.4 ? (fine - 0.5) * (isKarst ? 2.4 : 1.9) : 0;
    return base + canopyBump - 0.55;
  };
  for (let i = 0; i < p.count; i++) p.setY(i, landH(p.getX(i), p.getZ(i)));
  g.computeVertexNormals();

  const landMat = new THREE.ShaderMaterial({
    uniforms: { ...fogU(), uSun: U.sun, uSunCol: U.sunCol, uAmb: U.amb, uMaxH: { value: maxH }, uKarst: { value: isKarst ? 1 : 0 }, uSeed: { value: seed } },
    vertexShader: `varying vec3 vW; varying vec3 vN; varying float vH;
      #include <fog_pars_vertex>
      void main(){ vec4 wp=modelMatrix*vec4(position,1.); vW=wp.xyz; vH=position.y;
        vN=normalize(mat3(modelMatrix)*normal);
        vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `uniform vec3 uSun,uSunCol,uAmb; uniform float uMaxH,uKarst,uSeed;
      varying vec3 vW; varying vec3 vN; varying float vH;
      ${GL_NOISE}
      #include <fog_pars_fragment>
      void main(){
        vec3 N=normalize(vN);
        float slope=1.-max(N.y,0.);
        float n1=fbm(vW.xz*.14+uSeed);
        float n2=fbm(vW.xz*.55-uSeed);
        float micro=vn(vW.xz*1.45);
        // Realistic tropical island strata: wet sand -> warm dry sand -> coastal scrub -> dense layered rainforest -> pale limestone cliff
        vec3 wetSand=vec3(.82,.77,.65);
        vec3 drySand=vec3(.96,.91,.78);
        vec3 deepCanopy=vec3(.11,.29,.14);
        vec3 midCanopy=vec3(.20,.43,.18);
        vec3 sunCanopy=vec3(.34,.55,.22);
        vec3 karstCliff=vec3(.66,.64,.59);

        vec3 col=mix(wetSand,drySand,smoothstep(.02,.48,vH));
        // Rich dappled rainforest canopy (looks like thousands of dense crowns instead of geometric blobs)
        vec3 forest=mix(deepCanopy,midCanopy,smoothstep(.28,.68,n1));
        forest=mix(forest,sunCanopy,smoothstep(.45,.82,n2)*(.6+.4*micro));
        // Subtle crown ambient occlusion in canopy crevices
        forest*=(.76+.38*micro);
        float vegMask=smoothstep(.75,1.65,vH+(n1-.5)*1.1);
        col=mix(col,forest,vegMask);

        // Exposed tropical limestone karst cliffs on steep Maratua slopes
        if(uKarst>.5){
          float cliff=smoothstep(.26,.54,slope+(n2-.5)*.16)*smoothstep(.8,2.2,vH);
          col=mix(col,karstCliff*(.82+.32*n2),cliff*.85);
        }

        // Perturb lighting normal subtly for natural canopy texture
        vec3 Np=normalize(N+vec3((micro-.5)*.38,0.,(n2-.5)*.38)*vegMask);
        float dif=max(dot(Np,uSun),0.);
        vec3 lit=col*(uAmb*1.08+uSunCol*dif*.96);
        // Subtle warm coastal atmospheric perspective mist
        float dist=length(cameraPosition-vW);
        float haze=smoothstep(90.,360.,dist)*.42;
        lit=mix(lit,vec3(.78,.86,.91),haze);
        gl_FragColor=vec4(lit,1.);
      #include <fog_fragment>
      }`,
    fog: true
  });
  grp.add(new THREE.Mesh(g, landMat));

  // 3. Delicate shoreline miniature palm silhouettes (real curved palms, ZERO icosahedron balls!)
  const palmParts = [];
  const pCurve = new THREE.CatmullRomCurve3([new V3(0, 0, 0), new V3(0.18, 1.8, 0), new V3(0.55, 3.6, 0)]);
  const pTrunk = new THREE.TubeGeometry(pCurve, 8, 0.11, 5);
  const ptc = new Float32Array(pTrunk.attributes.position.count * 3);
  for (let i = 0; i < ptc.length; i += 3) { ptc[i] = 0.45; ptc[i + 1] = 0.35; ptc[i + 2] = 0.24; }
  pTrunk.setAttribute('color', new THREE.BufferAttribute(ptc, 3)); palmParts.push(pTrunk);
  for (let k = 0; k < 7; k++) {
    const lf = new THREE.PlaneGeometry(0.45, 2.4, 1, 5); lf.translate(0, 1.2, 0);
    const lp = lf.attributes.position;
    for (let i = 0; i < lp.count; i++) { const y = lp.getY(i), t = y / 2.4; lp.setZ(i, -t * t * 1.4); lp.setX(i, lp.getX(i) * (1 - t * 0.7)); }
    lf.rotateX(-1.1); lf.rotateY(k / 7 * Math.PI * 2); lf.translate(0.55, 3.55, 0);
    const lc = new Float32Array(lp.count * 3);
    for (let i = 0; i < lc.length; i += 3) { lc[i] = 0.22; lc[i + 1] = 0.44; lc[i + 2] = 0.18; }
    lf.setAttribute('color', new THREE.BufferAttribute(lc, 3)); palmParts.push(lf);
  }
  const pGeo = mergeGeometries(palmParts.map(x => x.toNonIndexed())); pGeo.computeVertexNormals();
  const palmCount = isKarst ? 26 : 18;
  const palms = new THREE.InstancedMesh(pGeo, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 }), palmCount);
  let pi = 0;
  for (let k = 0; k < palmCount * 10 && pi < palmCount; k++) {
    const tx = (rnd() * 2 - 1) * rx * 0.92, tz = (rnd() * 2 - 1) * rz * 0.92;
    const h = landH(tx, tz);
    if (h < 0.55 || h > 2.6) continue;
    const s = 0.65 + rnd() * 0.55;
    dummy.position.set(tx, h - 0.15, tz); dummy.rotation.set(0, rnd() * 6.28, 0); dummy.scale.setScalar(s);
    dummy.updateMatrix(); palms.setMatrixAt(pi++, dummy.matrix);
  }
  palms.count = pi;
  grp.add(palms);

  scene.add(grp);
  return grp;
}
// Pulau Maratua (dramatic crescent karst island) & Pulau Sangalaki (low tropical coral cay)
buildDistantIsland(36, -198, 40, 17, 15.5, -0.22, 311, true);
buildDistantIsland(-106, -124, 24, 15, 6.2, 0.42, 719, false);

// Photo-realistic Volumetric Shader 3D Tropical Cumulus Clouds (billowing domain-warped FBM, zero polygon edges!)
const CLOUDS = [];
{
  const cloudPlane = new THREE.PlaneGeometry(1, 1);
  const CLOUD_VS = `varying vec2 vUv; varying vec3 vW;
    #include <fog_pars_vertex>
    void main(){ vUv=uv; vec4 wp=modelMatrix*vec4(position,1.); vW=wp.xyz;
      vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
    #include <fog_vertex>
    }`;
  const CLOUD_FS = `uniform float uSeed, uTime; uniform vec3 uSun;
    varying vec2 vUv; varying vec3 vW;
    ${GL_NOISE}
    float cDensity(vec2 p, float sd){
      // Realistic cumulus shape: flat base (y ~ -0.35), piled billowy cauliflower crown on top
      vec2 q=p;
      float flatBase=smoothstep(-.48,-.16,q.y);
      float dome=1.-length(vec2(q.x*1.12, (q.y+.05)*1.42));
      float lobe2=1.-length(vec2((q.x-.28)*1.55, (q.y-.10)*1.75));
      float lobe3=1.-length(vec2((q.x+.30)*1.60, (q.y+.02)*1.85));
      float baseShape=max(dome, max(lobe2, lobe3)) * flatBase;
      vec2 w=vec2(fbm(p*2.6+sd+uTime*.006), fbm(p*2.6-sd-uTime*.005));
      float detail=fbm(p*3.8+w*.65+sd);
      float d=baseShape + (detail-.46)*.68;
      // Soft feather mask so plane edges NEVER show
      float edge=smoothstep(.96,.48,length(p*vec2(1.05,1.25)));
      return clamp(smoothstep(.04,.58,d)*edge,0.,1.);
    }
    #include <fog_pars_fragment>
    void main(){
      vec2 p=(vUv-.5)*2.;
      float d=cDensity(p,uSeed);
      if(d<.01) discard;
      // Directional self-shadowing toward sun for true 3D volumetric fluffiness
      float dSun=cDensity(p+vec2(.09,.12),uSeed);
      float light=clamp(.52+(d-dSun)*2.4 + smoothstep(-.35,.45,p.y)*.38, 0., 1.);
      vec3 shadowCol=vec3(.64,.73,.84);
      vec3 brightCol=vec3(1.0,.98,.94);
      vec3 col=mix(shadowCol,brightCol,light);
      // Warm golden silver-lining scatter along sunlit upper edges
      float rim=(1.-d)*d*3.4*smoothstep(-.1,.4,p.y);
      col+=vec3(1.,.90,.72)*rim*.42;
      float alpha=pow(d,.82)*.86;
      gl_FragColor=vec4(col,alpha);
    #include <fog_fragment>
    }`;

  const cloudConfigs = [
    [-165, 68, -165, 115, 48, 1.3],
    [-42,  76, -215, 145, 58, 2.7],
    [95,   70, -230, 138, 56, 4.1],
    [195,  66, -135, 120, 50, 5.5],
    [-195, 64,  -45, 110, 44, 6.9],
    [-120, 42,  165, 145, 52, 8.3],
    [25,   46,  180, 140, 50, 9.7],
    [185,  54,   65, 118, 46, 11.1],
    [-190, 40,   75, 130, 48, 12.1],
    [-15,  88, -135,  96, 38, 12.5],
    [140,  82,  -55, 105, 42, 13.9],
    [-235, 72, -220, 150, 60, 15.3]
  ];
  cloudConfigs.forEach(([x, y, z, w, h, sd], idx) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...fogU(), uSeed: { value: sd }, uTime: U.time, uSun: U.sun },
      vertexShader: CLOUD_VS, fragmentShader: CLOUD_FS,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true
    });
    const m = new THREE.Mesh(cloudPlane, mat);
    m.position.set(x, y, z);
    m.scale.set(w, h, 1);
    m.renderOrder = -2;
    scene.add(m);
    CLOUDS.push({ g: m, baseX: x, speed: 0.7 + (idx % 4) * 0.3, seed: sd });
  });
}

/* =========================================================
   CORAL REEF
   ========================================================= */
const coralMat = causticize(new THREE.MeshStandardMaterial({ roughness: 0.85, flatShading: true }));
const coralMat2 = causticize(new THREE.MeshStandardMaterial({ roughness: 0.85, flatShading: true, side: THREE.DoubleSide }));
function branchGeo(seed) {
  const rnd = rng(seed), parts = [], up = new V3(0, 1, 0);
  function br(start, dir, len, rad, depth) {
    const g = new THREE.CylinderGeometry(rad * 0.65, rad, len, 5, 1); g.translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir)); g.translate(start.x, start.y, start.z); parts.push(g);
    if (depth <= 0) return;
    const end = start.clone().addScaledVector(dir, len);
    const n = 2 + Math.floor(rnd() * 2);
    for (let k = 0; k < n; k++) {
      const d = dir.clone().add(new V3(rnd() - 0.5, rnd() * 0.5, rnd() - 0.5).multiplyScalar(1.3)).normalize();
      if (d.y < 0.25) { d.y = 0.25; d.normalize(); }
      br(end, d, len * (0.65 + rnd() * 0.25), rad * 0.72, depth - 1);
    }
  }
  for (let k = 0; k < 4; k++) br(new V3((rnd() - 0.5) * 0.4, 0, (rnd() - 0.5) * 0.4), new V3(rnd() - 0.5, 1.4, rnd() - 0.5).normalize(), 0.55 + rnd() * 0.3, 0.1, 3);
  const g = mergeGeometries(parts.map(p => { p.deleteAttribute('uv'); return p.toNonIndexed(); })); g.computeVertexNormals(); return g;
}
function boulderGeo() {
  const g = new THREE.IcosahedronGeometry(1, 3); const p = g.attributes.position; const v = new V3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const n = v.clone().normalize(); const d = 1 + (vnoise(n.x * 2.3 + 5, n.y * 2.3 + n.z * 1.7) - 0.5) * 0.35 + Math.sin(n.x * 14) * Math.sin(n.z * 14) * 0.035; v.copy(n).multiplyScalar(d); v.y = v.y * 0.62 + 0.25; p.setXYZ(i, v.x, v.y, v.z); }
  g.deleteAttribute('uv'); g.computeVertexNormals(); return g;
}
function tableGeo() {
  const a = new THREE.CylinderGeometry(1.5, 1.25, 0.16, 14); a.translate(0, 1.0, 0);
  const b = new THREE.CylinderGeometry(0.16, 0.32, 1.0, 6); b.translate(0, 0.5, 0);
  const g = mergeGeometries([a, b].map(x => { x.deleteAttribute('uv'); return x.toNonIndexed(); })); g.computeVertexNormals(); return g;
}
function fanGeo() {
  const sh = new THREE.Shape(); sh.moveTo(-0.06, 0);
  for (let k = 0; k <= 16; k++) { const a = Math.PI * (k / 16); const rad = 1.1 + vnoise(k * 0.7, 3) * 0.5; sh.lineTo(-Math.cos(a) * rad, 0.25 + Math.sin(a) * rad * 1.15); }
  sh.lineTo(0.06, 0);
  const g = new THREE.ShapeGeometry(sh, 4); g.deleteAttribute('uv'); return g;
}
function spongeGeo() {
  const parts = [[0, 0, 1.3], [0.38, 0.1, 0.9], [-0.3, 0.3, 1.05]].map(([x, z, h]) => { const c = new THREE.CylinderGeometry(0.22, 0.28, h, 9, 1, true); c.translate(x, h / 2, z); c.deleteAttribute('uv'); return c.toNonIndexed(); });
  const g = mergeGeometries(parts); g.computeVertexNormals(); return g;
}
const CORAL_TYPES = [
  { geo: branchGeo(11), n: 240, mat: coralMat, s: [1.0, 2.1], cols: ['#ff7f9f', '#c77dff', '#ffb36b', '#e8d36a', '#ff6b8a', '#b9f27c', '#9ad7ff'], depth: [-1.3, -13] },
  { geo: branchGeo(47), n: 220, mat: coralMat, s: [0.9, 1.9], cols: ['#ff9f7a', '#d68cff', '#f7c948', '#ff5d8f', '#7bdff2'], depth: [-1.3, -14] },
  { geo: boulderGeo(), n: 360, mat: coralMat, s: [0.6, 2.4], cols: ['#a88a5a', '#7f9a52', '#c9a66b', '#d98aa0', '#8c8a82', '#b58b6a', '#6f8f6a'], depth: [-1.2, -18] },
  { geo: tableGeo(), n: 100, mat: coralMat, s: [0.8, 1.8], cols: ['#b9a26b', '#8fb07a', '#d6a07a', '#c58aa0'], depth: [-2, -12] },
  { geo: fanGeo(), n: 140, mat: coralMat2, s: [0.8, 1.9], cols: ['#b44fd6', '#e0485e', '#ff8a3d', '#8a4fd6', '#ffcf3a'], depth: [-4, -18] },
  { geo: spongeGeo(), n: 130, mat: coralMat2, s: [0.7, 1.6], cols: ['#ff8a3d', '#9b5de5', '#f7c948', '#e05a47', '#4fb3bf'], depth: [-3, -18] }
];
for (const T of CORAL_TYPES) {
  const m = new THREE.InstancedMesh(T.geo, T.mat, T.n); let i = 0, guard = 0;
  while (i < T.n && guard++ < 40000) {
    const focus = R() < 0.65;
    const t = focus ? rr(-1.15, 0.75) : rr(-Math.PI, Math.PI);
    const r = rr(19, 62);
    const x = r * 1.25 * Math.cos(t), z = r * Math.sin(t), h = terrainH(x, z);
    if (h > T.depth[0] || h < T.depth[1]) continue;
    const s = rr(T.s[0], T.s[1]);
    dummy.position.set(x, h - 0.15, z); dummy.rotation.set(rr(-0.15, 0.15), rr(0, 6.28), rr(-0.15, 0.15)); dummy.scale.set(s, s * rr(0.8, 1.2), s);
    dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix); m.setColorAt(i, new C(pick(T.cols)).multiplyScalar(rr(0.85, 1.1))); i++;
  }
  m.count = i; scene.add(m);
}

/* =========================================================
   HIGH-DETAIL PROCEDURAL 3D FISH ENGINE
   Anatomical sculpting: snout/lips, gill crease, lateral line,
   spiny+soft dorsal, pelvic, animated fan pectorals, anal,
   sculpted caudal peduncle, fin rays, scales, chin barbels!
   ========================================================= */
const SPECIES = {
  scarus: {
    name: 'Kakatua / bayan', sci: 'Scarus sp.', fam: 'Scaridae',
    h: 0.25, w: 0.125, snout: 0.42, ped: 0.24, tail: 'trunc', tl: 0.21, ts: 0.96,
    dh: 0.24, d0: 0.26, d1: 0.87, ah: 0.21, a0: 0.58, a1: 0.87,
    top: '#18a89a', mid: '#38d8c4', belly: '#75dfd2', spot: '#176e7f', fin: '#27c2d4', accent: '#62b2ff',
    pat: 5, sc: 34, iris: '#ffcf6a', eye: 1.05, beak: 1, img: 'assets/image2.jpeg'
  },
  cephalopholis: {
    name: 'Kerapu bintik biru', sci: 'Cephalopholis sp.', fam: 'Serranidae',
    h: 0.24, w: 0.135, snout: 0.46, ped: 0.26, tail: 'round', tl: 0.22, ts: 0.96,
    dh: 0.28, d0: 0.28, d1: 0.88, ah: 0.26, a0: 0.62, a1: 0.87,
    top: '#7a5226', mid: '#a8763a', belly: '#d9b583', spot: '#58d4ff', fin: '#2d3b42', accent: '#d87e3c',
    pat: 6, sc: 30, iris: '#ffae42', eye: 1.08, jaw: 1, img: 'assets/image3.jpeg'
  },
  lethrinus: {
    name: 'Lencam', sci: 'Lethrinus sp.', fam: 'Lethrinidae',
    h: 0.27, w: 0.115, snout: 0.64, ped: 0.20, tail: 'fork', fork: 0.48, tl: 0.25, ts: 1.08,
    dh: 0.28, d0: 0.30, d1: 0.84, ah: 0.23, a0: 0.60, a1: 0.84,
    top: '#8a8255', mid: '#c6cb9c', belly: '#e4e7dd', spot: '#cc5252', fin: '#c94c54', accent: '#df5656',
    pat: 7, sc: 22, iris: '#f08a60', eye: 1.25, lips: 1, img: 'assets/image4.jpeg'
  },
  siganus: {
    name: 'Baronang totol', sci: 'Siganus guttatus', fam: 'Siganidae',
    h: 0.36, w: 0.088, snout: 0.50, ped: 0.16, tail: 'fork', fork: 0.34, tl: 0.23, ts: 0.96,
    dh: 0.24, d0: 0.18, d1: 0.90, ah: 0.22, a0: 0.46, a1: 0.89,
    top: '#8c949c', mid: '#b7c0c7', belly: '#e3e8ec', spot: '#e89b2c', fin: '#6f7370', accent: '#ffbe3d',
    pat: 8, sc: 28, iris: '#d9c58e', eye: 1.15, img: 'assets/image5.jpeg'
  },
  plectorhinchus: {
    name: 'Bibir tebal / gerot-gerot', sci: 'Plectorhinchus sp.', fam: 'Haemulidae',
    h: 0.31, w: 0.128, snout: 0.54, ped: 0.20, tail: 'trunc', tl: 0.24, ts: 1.05,
    dh: 0.28, d0: 0.24, d1: 0.86, ah: 0.24, a0: 0.62, a1: 0.85,
    top: '#959194', mid: '#c7c5c9', belly: '#e4e3e6', spot: '#3a2c2b', fin: '#b4b2b6', accent: '#d8bfc4',
    pat: 1, sc: 32, iris: '#d8c9b8', eye: 1.22, lips: 1, img: 'assets/image6.jpeg'
  },
  parupeneus: {
    name: 'Biji nangka / kuniran', sci: 'Parupeneus sp.', fam: 'Mullidae',
    h: 0.20, w: 0.105, snout: 0.62, ped: 0.20, tail: 'fork', fork: 0.56, tl: 0.25, ts: 1.08,
    dh: 0.29, d0: 0.28, d1: 0.82, ah: 0.20, a0: 0.62, a1: 0.82,
    top: '#dfb954', mid: '#f2c89f', belly: '#f4a4b2', spot: '#222026', fin: '#d99ec4', accent: '#f5dd6c',
    pat: 9, sc: 18, iris: '#f7df99', eye: 0.95, barbels: 1, img: 'assets/image7.jpeg'
  },
  chromis: {
    name: 'Betok laut hijau', sci: 'Chromis viridis', fam: 'Pomacentridae',
    h: 0.28, w: 0.095, snout: 0.56, ped: 0.19, tail: 'fork', fork: 0.62, tl: 0.27, ts: 1.15,
    dh: 0.27, d0: 0.24, d1: 0.85, ah: 0.24, a0: 0.58, a1: 0.85,
    top: '#32c8ba', mid: '#6eeed8', belly: '#c6fcf1', spot: '#88f8e8', fin: '#76e8d5', accent: '#9effef',
    pat: 0, sc: 20, iris: '#b5f7eb', eye: 1.25, img: 'assets/image8.jpeg'
  },
  pomacentrus: {
    name: 'Betok karang', sci: 'Pomacentrus sp.', fam: 'Pomacentridae',
    h: 0.31, w: 0.092, snout: 0.52, ped: 0.20, tail: 'fork', fork: 0.42, tl: 0.22, ts: 0.98,
    dh: 0.27, d0: 0.22, d1: 0.88, ah: 0.24, a0: 0.56, a1: 0.87,
    top: '#7c8a36', mid: '#b7c24a', belly: '#dfd86c', spot: '#384f22', fin: '#8b993a', accent: '#ffe158',
    pat: 0, sc: 24, iris: '#ffe164', eye: 1.25, img: 'assets/image9.jpeg'
  },
  ctenochaetus: {
    name: 'Botana cokelat', sci: 'Ctenochaetus sp.', fam: 'Acanthuridae',
    h: 0.37, w: 0.082, snout: 0.54, ped: 0.16, tail: 'lunate', tl: 0.26, ts: 1.22,
    dh: 0.27, d0: 0.20, d1: 0.89, ah: 0.25, a0: 0.46, a1: 0.89,
    top: '#382c22', mid: '#524234', belly: '#6a5646', spot: '#291f17', fin: '#32261e', accent: '#e5be48',
    pat: 3, sc: 65, iris: '#ffd54a', eye: 1.12, img: 'assets/image10.jpeg'
  },
  chaetodon: {
    name: 'Kepe-kepe', sci: 'Chaetodon lunulatus', fam: 'Chaetodontidae',
    h: 0.48, w: 0.064, snout: 0.68, ped: 0.15, tail: 'trunc', tl: 0.17, ts: 0.65,
    dh: 0.21, d0: 0.22, d1: 0.91, ah: 0.20, a0: 0.50, a1: 0.91,
    top: '#f0b842', mid: '#f8d86b', belly: '#fcf0a6', spot: '#b87628', fin: '#eb9a30', accent: '#121216',
    pat: 2, sc: 32, iris: '#f7d868', eye: 1.1, band: 1, img: 'assets/image11.jpeg'
  }
};

function fishGeometry(s) {
  const H = s.h, W = s.w, sn = s.snout ?? 0.52, ped = s.ped ?? 0.20;
  const nu = 44, nv = 26, zH = 0.52, zP = -0.36;

  // Sculpted anatomical fish silhouette: pointed snout, smooth forehead, full mid-body, pinched caudal peduncle
  const rawProf = u => {
    const head = Math.pow(Math.max(u, 0.0001), sn);
    const taper = Math.pow(Math.max(1 - u, 0.0001), 0.78);
    const base = head * taper;
    return base;
  };
  let pmax = 0;
  for (let i = 1; i < 200; i++) pmax = Math.max(pmax, rawProf(i / 200));
  const profY = u => {
    const core = rawProf(u) / pmax;
    const tailPinch = ped * Math.pow(sstep(0.62, 1.0, u), 1.4);
    return Math.max(core * (1 - 0.12 * sstep(0.65, 1.0, u)) + tailPinch * (1 - core), 0.025);
  };
  const profX = u => {
    const core = Math.pow(Math.max(u, 0.0001), sn * 0.85) * Math.pow(Math.max(1 - u, 0.0001), 1.05);
    return Math.max((core / (pmax * 0.72)) * (1 - 0.25 * u) + 0.08 * sstep(0.7, 1.0, u), 0.02);
  };
  const zAt = u => zH + (zP - zH) * u;

  const pos = [], idx = [];
  for (let i = 0; i <= nu; i++) {
    const u = i / nu, z = zAt(u), py = profY(u), px = profX(u);
    // Subtle gill/operculum indent around u=0.22 and mouth indent at u<0.05
    const gillIndent = 1 - 0.065 * Math.exp(-Math.pow((u - 0.225) / 0.022, 2));
    const snoutArch = 0.06 * H * Math.sin(u * Math.PI) * (1 - u);
    for (let j = 0; j <= nv; j++) {
      const v = j / nv * Math.PI * 2, sv = Math.sin(v), cv = Math.cos(v);
      // Slight dorsal keel & rounded belly cross-section (more realistic than pure ellipse)
      const dorsalPinch = sv > 0 ? (1 - 0.18 * Math.pow(sv, 2)) : (1 - 0.08 * Math.pow(-sv, 2));
      const x = W * px * cv * dorsalPinch * gillIndent;
      const y = H * py * sv + snoutArch;
      pos.push(x, y, z);
    }
  }
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j, b = a + nv + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  let body = new THREE.BufferGeometry();
  body.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  body.setIndex(idx);
  body.computeVertexNormals();
  const nn = body.attributes.normal;
  for (let i = 0; i < nn.count; i++) {
    if (!isFinite(nn.getX(i)) || (nn.getX(i) === 0 && nn.getY(i) === 0 && nn.getZ(i) === 0)) nn.setXYZ(i, 0, 0, 1);
  }
  body = body.toNonIndexed();

  const flat = arr => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    return g;
  };

  // Tail fin (caudal) with richer curve points
  const hp = H * profY(1) * 0.92, tl = s.tl ?? 0.24, ts = (s.ts ?? 1) * H * 1.02, z0 = zP + 0.02;
  let out;
  if (s.tail === 'lunate') {
    out = [
      [hp, z0], [ts * 0.55, z0 - tl * 0.32], [ts * 0.95, z0 - tl * 0.72], [ts * 1.12, z0 - tl * 1.05],
      [ts * 0.65, z0 - tl * 0.84], [ts * 0.25, z0 - tl * 0.66], [0, z0 - tl * 0.60],
      [-ts * 0.25, z0 - tl * 0.66], [-ts * 0.65, z0 - tl * 0.84], [-ts * 1.12, z0 - tl * 1.05],
      [-ts * 0.95, z0 - tl * 0.72], [-ts * 0.55, z0 - tl * 0.32], [-hp, z0]
    ];
  } else if (s.tail === 'round') {
    out = [[hp, z0]];
    for (let k = 0; k <= 14; k++) {
      const a = lerp(1.18, -1.18, k / 14);
      out.push([Math.sin(a) * ts * 0.84, z0 - tl * 0.28 - tl * 0.74 * Math.cos(a)]);
    }
    out.push([-hp, z0]);
  } else if (s.tail === 'trunc') {
    out = [
      [hp, z0], [ts * 0.62, z0 - tl * 0.45], [ts * 0.86, z0 - tl * 0.92], [ts * 0.45, z0 - tl],
      [0, z0 - tl * 0.96], [-ts * 0.45, z0 - tl], [-ts * 0.86, z0 - tl * 0.92], [-ts * 0.62, z0 - tl * 0.45], [-hp, z0]
    ];
  } else {
    const f = s.fork ?? 0.45;
    out = [
      [hp, z0], [ts * 0.58, z0 - tl * 0.45], [ts * 1.02, z0 - tl], [ts * 0.64, z0 - tl * 0.90],
      [ts * 0.24, z0 - tl * (1 - f * 0.72)], [0, z0 - tl * (1 - f)],
      [-ts * 0.24, z0 - tl * (1 - f * 0.72)], [-ts * 0.64, z0 - tl * 0.90], [-ts * 1.02, z0 - tl],
      [-ts * 0.58, z0 - tl * 0.45], [-hp, z0]
    ];
  }
  const tail = []; const cz = z0 + 0.03;
  for (let k = 0; k < out.length - 1; k++) {
    tail.push(0, 0, cz, 0, out[k][0], out[k][1], 0, out[k + 1][0], out[k + 1][1]);
  }

  // Spiny + soft dorsal fin & anal fin with natural scallop edge
  const strip = (u0, u1, hgt, sign, spiny) => {
    const a = [], N = 24;
    for (let k = 0; k < N; k++) {
      const ta = k / N, tb = (k + 1) / N, ua = lerp(u0, u1, ta), ub = lerp(u0, u1, tb);
      const env = t => {
        const base = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.82)), 0.55) * (1 - 0.16 * t);
        const notch = spiny ? (1 + 0.12 * Math.sin(t * 28.0) * (1 - t)) : 1.0;
        return base * notch;
      };
      const ba = sign * H * profY(ua) * 0.92, bb = sign * H * profY(ub) * 0.92;
      const ta2 = ba + sign * H * hgt * env(ta), tb2 = bb + sign * H * hgt * env(tb);
      const za = zAt(ua), zb = zAt(ub);
      a.push(0, ba, za, 0, ta2, za, 0, bb, zb, 0, ta2, za, 0, tb2, zb, 0, bb, zb);
    }
    return a;
  };
  const dors = strip(s.d0 ?? 0.24, s.d1 ?? 0.86, s.dh ?? 0.28, 1, true);
  const anal = strip(s.a0 ?? 0.56, s.a1 ?? 0.86, s.ah ?? 0.22, -1, false);

  // Fan-shaped Pectoral fins (multi-triangle curved paddle, tagged aFin=4 for gentle feathering!)
  const pec = [];
  const ue = 0.27, px = W * profX(ue) * 0.92, pz = zAt(ue), py = -H * profY(ue) * 0.24;
  for (const sg of [1, -1]) {
    const fanPts = [
      [px + 0.04, py + H * 0.10, pz - 0.16],
      [px + 0.075, py + H * 0.02, pz - 0.22],
      [px + 0.07, py - H * 0.14, pz - 0.20],
      [px + 0.05, py - H * 0.30, pz - 0.15],
      [px + 0.025, py - H * 0.34, pz - 0.07]
    ];
    for (let k = 0; k < fanPts.length - 1; k++) {
      pec.push(
        sg * px, py, pz,
        sg * fanPts[k][0], fanPts[k][1], fanPts[k][2],
        sg * fanPts[k + 1][0], fanPts[k + 1][1], fanPts[k + 1][2]
      );
    }
  }

  // Pelvic fins (sirip perut — paired ventral fins!)
  const pelv = [];
  const upv = 0.33, pvx = W * profX(upv) * 0.35, pvz = zAt(upv), pvy = -H * profY(upv) * 0.88;
  for (const sg of [1, -1]) {
    pelv.push(
      sg * pvx, pvy, pvz,
      sg * (pvx + 0.045), pvy - H * 0.26, pvz - 0.14,
      sg * (pvx + 0.015), pvy - H * 0.08, pvz - 0.18
    );
  }

  const parts = [
    [body, 0], [flat(tail), 1], [flat(dors), 1], [flat(anal), 1],
    [flat(pec), 4], [flat(pelv), 1]
  ];

  // Sculpted lips / beak at snout tip
  if (s.lips || s.beak) {
    const lip = new THREE.SphereGeometry(H * (s.beak ? 0.16 : 0.13), 10, 8);
    lip.scale(s.beak ? 0.55 : 0.65, s.beak ? 0.85 : 0.65, 0.75);
    lip.translate(0, -H * 0.05, zH - 0.015);
    lip.deleteAttribute('uv');
    parts.push([lip.toNonIndexed(), 5]);
  }

  // Twin chin barbels (kumis) for Goatfish (Parupeneus sp.)!
  if (s.barbels) {
    for (const sg of [1, -1]) {
      const bc = new THREE.CatmullRomCurve3([
        new V3(sg * 0.015, -H * 0.22, zH - 0.07),
        new V3(sg * 0.032, -H * 0.56, zH - 0.14),
        new V3(sg * 0.042, -H * 0.78, zH - 0.24)
      ]);
      const bg = new THREE.TubeGeometry(bc, 8, 0.0085, 5, false);
      bg.deleteAttribute('uv');
      parts.push([bg.toNonIndexed(), 5]);
    }
  }

  // Realistic layered eyes (outer socket ring, iris, glossy black pupil)
  const ueE = 0.115, ex = W * profX(ueE) * 0.86, ez = zAt(ueE), ey = H * profY(ueE) * 0.28;
  const re = 0.028 * (s.eye ?? 1) * (1 + H * 0.9);
  for (const sg of [1, -1]) {
    const iris = new THREE.SphereGeometry(re, 14, 10);
    iris.scale(0.45, 1, 1); iris.translate(sg * ex, ey, ez); iris.deleteAttribute('uv');
    parts.push([iris.toNonIndexed(), 3]);
    const pup = new THREE.SphereGeometry(re * 0.58, 12, 8);
    pup.scale(0.5, 1, 1); pup.translate(sg * (ex + re * 0.24), ey, ez); pup.deleteAttribute('uv');
    parts.push([pup.toNonIndexed(), 2]);
  }

  const geos = parts.map(([g, f]) => {
    const a = new Float32Array(g.attributes.position.count).fill(f);
    g.setAttribute('aFin', new THREE.BufferAttribute(a, 1));
    return g;
  });
  const g = mergeGeometries(geos);
  g.computeBoundingSphere();
  return g;
}

const FISH_VS = `
uniform float uPhase, uAmp, uGirth;
attribute float aFin; attribute float aPhase;
varying vec3 vPos; varying vec3 vN; varying float vFin; varying vec3 vWP;
#include <fog_pars_vertex>
void main(){
  vec3 p=position;
  p.y*=uGirth; p.x*=mix(1.,uGirth,.78);
  float ph=uPhase+aPhase;
  // Natural S-wave swimming spine: tiny head yaw, accelerating wave to tail
  float tw=smoothstep(.42,-.78,p.z);
  p.x+=sin(p.z*5.8-ph)*uAmp*tw*tw + sin(ph)*uAmp*.07*(1.-tw);
  // Subtle pectoral fin feathering (aFin == 4)
  if(aFin>3.5 && aFin<4.5){
    float flap=sin(ph*1.35)*0.045*smoothstep(.25,.02,p.z);
    p.x+=sign(p.x)*flap;
    p.y+=cos(ph*1.35)*0.015;
  }
  vPos=position; vFin=aFin; vec3 n=normal; vec4 wp=vec4(p,1.);
  #ifdef USE_INSTANCING
    wp=instanceMatrix*wp; n=mat3(instanceMatrix)*n;
  #endif
  wp=modelMatrix*wp; vWP=wp.xyz; vN=normalize(mat3(modelMatrix)*n);
  vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
  #include <fog_vertex>
}
`;

const FISH_FS = `
uniform vec3 uTop,uMid,uBelly,uSpot,uFin,uAccent,uIris,uSun,uSunCol,uAmb;
uniform float uPat,uScale,uH,uBand,uTime,uCaus;
varying vec3 vPos; varying vec3 vN; varying float vFin; varying vec3 vWP;
${GL_NOISE}
float cellD(vec2 p){
  vec2 i=floor(p),f=fract(p); float d=9.;
  for(int y=-1;y<=1;y++){ for(int x=-1;x<=1;x++){
    vec2 g=vec2(float(x),float(y));
    vec2 o=vec2(hh(i+g),hh(i+g+17.));
    d=min(d,length(g+.18+o*.64-f));
  }}
  return d;
}
#include <fog_pars_fragment>
void main(){
  vec3 N=normalize(vN); if(!gl_FrontFacing) N=-N;
  vec3 V=normalize(cameraPosition-vWP);
  float yy=vPos.y/uH;
  // 3-stop countershading (top -> mid flank -> silver belly)
  vec3 col=mix(uBelly,uMid,smoothstep(-.62,.08,yy));
  col=mix(col,uTop,smoothstep(.02,.68,yy));
  vec2 q=vec2(vPos.z,vPos.y);
  float isBody=1.-step(.5,vFin);

  // Subtle overlapping fish scales micro-texture + operculum gill arc + lateral line
  if(isBody>.5){
    vec2 scUV=q*vec2(46.,54.);
    float rowOff=mod(floor(scUV.y),2.)*.5;
    float scCell=length(fract(vec2(scUV.x+rowOff,scUV.y))-.5);
    float scaleSheen=smoothstep(.48,.34,scCell)*smoothstep(.22,.36,scCell);
    col*=(.95+.08*scaleSheen);
    // Gill cover (operculum) subtle dark curve around z ~ 0.30
    float gill=exp(-pow((vPos.z-(.285-.06*yy*yy))/.008,2.))*smoothstep(.55,.15,abs(yy));
    col*=(1.-.28*gill);
    // Lateral line gentle arch
    float latY=.22*uH*cos((vPos.z-.1)*2.4);
    float lat=exp(-pow((vPos.y-latY)/(.022*uH),2.))*smoothstep(.26,.16,vPos.z)*smoothstep(-.34,-.22,vPos.z);
    col=mix(col,col*1.12,.35*lat);
  }

  // Species-specific markings
  float pat=0.;
  if(uPat>.5&&uPat<1.5){ // Plectorhinchus leopard spots on body & fins
    float d=cellD(q*uScale); pat=1.-smoothstep(.16,.24,d);
    col=mix(col,uSpot,pat*smoothstep(-.5,.2,yy+.25));
  } else if(uPat>1.5&&uPat<2.5){ // Chaetodon chevron stripes + rear dark crescent
    pat=smoothstep(.18,.42,sin((q.x*.85+q.y)*uScale));
    col=mix(col,uSpot,pat*.55*isBody);
    float rear=exp(-pow((vPos.z+.24)/.055,2.))*isBody;
    col=mix(col,vec3(.1,.09,.1),rear*.75);
  } else if(uPat>2.5&&uPat<3.5){ // Ctenochaetus fine longitudinal lines + caudal spine highlight
    pat=smoothstep(.25,.65,sin(q.y*uScale))*.55;
    col=mix(col,uSpot,pat*isBody);
    float spine=exp(-pow((vPos.z+.31)/.028,2.))*exp(-pow(yy/.14,2.));
    col=mix(col,uAccent,spine*.85);
  } else if(uPat>4.5&&uPat<5.5){ // Scarus parrotfish turquoise scale reticulation + cheek patch
    vec2 s=q*uScale;
    float net=smoothstep(.76,.96,max(abs(sin(s.x+s.y)),abs(sin(s.x-s.y))));
    col=mix(col,uSpot,net*.58*isBody);
    float cheek=exp(-pow((vPos.z-.36)/.09,2.))*smoothstep(.25,-.3,yy);
    col=mix(col,vec3(.25,.92,.95),cheek*.55*isBody);
  } else if(uPat>5.5&&uPat<6.5){ // Cephalopholis blue ocelli with dark rings!
    float d=cellD(q*uScale);
    float ring=smoothstep(.25,.19,d)*(1.-smoothstep(.17,.12,d));
    float dotC=1.-smoothstep(.12,.17,d);
    col=mix(col,vec3(.18,.12,.08),ring*.75);
    col=mix(col,uSpot,dotC*.95);
  } else if(uPat>6.5&&uPat<7.5){ // Lethrinus faint dusky bars + crimson snout/fins
    float bar=smoothstep(.2,.8,sin(vPos.z*26.)*.5+.5)*smoothstep(-.1,.45,yy);
    col=mix(col,uTop*.78,bar*.4*isBody);
    float snoutRed=smoothstep(.35,.5,vPos.z);
    col=mix(col,uAccent,snoutRed*.42*isBody);
  } else if(uPat>7.5&&uPat<8.5){ // Siganus guttatus dense golden-orange spots + signature bright golden dorsal blotch!
    float d=cellD(q*uScale);
    float dots=1.-smoothstep(.15,.22,d);
    col=mix(col,uSpot,dots*.92*smoothstep(-.48,-.12,yy)*isBody);
    // Signature golden saddle blotch below rear dorsal fin
    float blotch=exp(-pow((vPos.z+.16)/.085,2.))*exp(-pow((yy-.52)/.24,2.));
    col=mix(col,uAccent,blotch*.88*isBody);
  } else if(uPat>8.5&&uPat<9.5){ // Parupeneus goatfish peduncle black spot + pink-gold stripe
    float pedSpot=exp(-pow((vPos.z+.285)/.045,2.))*exp(-pow((yy-.06)/.18,2.));
    col=mix(col,uSpot,pedSpot*.95*isBody);
    float stripe=exp(-pow((yy-.12)/.2,2.))*smoothstep(.42,.25,vPos.z);
    col=mix(col,uAccent,stripe*.55*isBody);
  }

  // Chaetodon black vertical eye bar edged in pale cream
  if(uBand>.5 && isBody>.5){
    float bz=abs(vPos.z-.415);
    float rim=exp(-pow(bz/.048,2.));
    float core=exp(-pow(bz/.030,2.));
    col=mix(col,vec3(.98,.96,.9),rim*.75);
    col=mix(col,vec3(.05,.05,.07),core*.98);
  }

  // Fin ray striations for dorsal/anal/caudal (aFin=1) and pectoral (aFin=4)
  if((vFin>.5&&vFin<1.5) || (vFin>3.5&&vFin<4.5)){
    float rays=sin((vPos.z*58.+vPos.y*48.))*.5+.5;
    vec3 fc=mix(uFin,col,.28);
    if(uPat>5.5&&uPat<6.5){ // dark tail edge on Cephalopholis
      fc=mix(fc,vec3(.08,.12,.16),smoothstep(-.38,-.54,vPos.z)*.7);
    }
    col=fc*(.84+.24*rays);
  }
  // Lips / barbels (aFin=5)
  if(vFin>4.5){ col=mix(uAccent,vec3(.96,.92,.88),.55); }

  float dif=max(dot(N,uSun),0.);
  vec3 lit=col*(uAmb*1.12+uSunCol*dif*.92);
  vec3 Hh=normalize(uSun+V);
  float spec=pow(max(dot(N,Hh),0.),44.)*.34*isBody;
  lit+=spec*uSunCol;
  // Subtle iridescent fresnel rim
  lit+=pow(1.-max(dot(N,V),0.),3.2)*.24*vec3(.55,.92,1.);

  // Glossy eye pupil & metallic iris
  if(vFin>1.5&&vFin<2.5) lit=vec3(.015)+pow(max(dot(N,Hh),0.),60.)*vec3(1.5);
  if(vFin>2.5&&vFin<3.5) lit=uIris*(.55+.48*dif)+pow(max(dot(N,Hh),0.),30.)*.25;

  if(vWP.y<0.) lit+=caustic(vWP.xz*.11,uTime*.55)*uCaus*.32*vec3(.6,.92,1.)*max(N.y,0.);
  gl_FragColor=vec4(lit,1.);
  #include <fog_fragment>
}
`;

const FISH_GEO = {}; for (const k in SPECIES) FISH_GEO[k] = fishGeometry(SPECIES[k]);
function fishMat(k) {
  const s = SPECIES[k];
  return new THREE.ShaderMaterial({
    uniforms: {
      ...fogU(), uTime: U.time, uSun: U.sun, uSunCol: U.sunCol, uAmb: U.amb, uCaus: U.caus,
      uPhase: { value: 0 }, uAmp: { value: 0.05 }, uGirth: { value: 1 },
      uTop: { value: new C(s.top) }, uMid: { value: new C(s.mid || s.top) }, uBelly: { value: new C(s.belly) },
      uSpot: { value: new C(s.spot || s.top) }, uFin: { value: new C(s.fin || s.top) },
      uAccent: { value: new C(s.accent || s.top) }, uIris: { value: new C(s.iris || '#d9c48a') },
      uPat: { value: s.pat || 0 }, uScale: { value: s.sc || 10 }, uH: { value: s.h }, uBand: { value: s.band || 0 }
    },
    vertexShader: FISH_VS, fragmentShader: FISH_FS, side: THREE.DoubleSide, fog: true
  });
}
function fishMesh(k, n) {
  const g = FISH_GEO[k].clone();
  const ph = new Float32Array(n); for (let i = 0; i < n; i++) ph[i] = R() * 6.283;
  g.setAttribute('aPhase', new THREE.InstancedBufferAttribute(ph, 1));
  const m = new THREE.InstancedMesh(g, fishMat(k), n);
  m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(m); return m;
}

/* ---- Ambient reef fish ---- */
const AMB = [];
function reefPt(rmin, rmax, tmin, tmax, above) {
  for (let k = 0; k < 200; k++) {
    const r = rr(rmin, rmax), t = rr(tmin, tmax), x = r * 1.25 * Math.cos(t), z = r * Math.sin(t), h = terrainH(x, z);
    if (h < -2.5) return new V3(x, h + above, z);
  }
  return new V3(55, -7, 0);
}
function addSingles(k, n, sc, low) {
  const mesh = fishMesh(k, n), items = [];
  for (let i = 0; i < n; i++) items.push({ c: reefPt(36, 60, -1.1, 0.75, low ? rr(0.5, 1.1) : rr(1.5, 4.4)), rx: rr(2.5, 7.5), rz: rr(2.5, 7.5), w: rr(0.11, 0.28) * (R() < 0.5 ? -1 : 1), ph: rr(0, 6.28), ay: rr(0.2, 0.6), s: sc * rr(0.85, 1.15) });
  AMB.push({ mesh, items, f: (it, t) => new V3(it.c.x + it.rx * Math.cos(it.w * t + it.ph), it.c.y + it.ay * Math.sin(0.6 * it.w * t + it.ph * 1.3), it.c.z + it.rz * Math.sin(it.w * t + it.ph)) });
}
function addSchool(k, n, sc, centers, rad) {
  const mesh = fishMesh(k, n), items = [];
  for (let i = 0; i < n; i++) { const c = i % centers.length; items.push({ c, off: new V3(rr(-1, 1) * rad, rr(-0.5, 0.5) * rad * 0.6, rr(-1, 1) * rad), w: rr(0.25, 0.4) * (c % 2 ? 1 : -1), ph: rr(0, 6.28), s: sc * rr(0.85, 1.15) }); }
  AMB.push({ mesh, items, f: (it, t) => {
    const cc = centers[it.c], a = it.w * t;
    const cx = cc.x + 3 * Math.cos(0.11 * t + it.c * 2), cy = cc.y + 0.6 * Math.sin(0.17 * t + it.c), cz = cc.z + 3 * Math.sin(0.11 * t + it.c * 2);
    return new V3(cx + it.off.x * Math.cos(a) - it.off.z * Math.sin(a), cy + it.off.y + 0.15 * Math.sin(t * 1.3 + it.ph), cz + it.off.x * Math.sin(a) + it.off.z * Math.cos(a));
  } });
}
addSchool('chromis', 100, 0.3, [reefPt(42, 46, -0.1, 0.15, 2.4), reefPt(43, 48, -0.55, -0.35, 2.6), reefPt(40, 45, 0.3, 0.5, 2.2), reefPt(44, 48, -0.9, -0.7, 2.5)], 1.8);
addSingles('pomacentrus', 22, 0.35); addSingles('chaetodon', 11, 0.55); addSingles('ctenochaetus', 10, 0.7);
addSingles('scarus', 6, 1.05); addSingles('siganus', 7, 0.85); addSingles('parupeneus', 7, 0.72, true);
addSingles('lethrinus', 4, 0.95); addSingles('cephalopholis', 4, 0.9, true); addSingles('plectorhinchus', 2, 1.25);

/* ---- Hero actors ---- */
const HEROES = {};
for (const k in SPECIES) HEROES[k] = { k, mesh: fishMesh(k, 1), pos: new V3(0, -80, 0), vel: new V3(), q: new THREE.Quaternion(), s: 1, pres: 0, tgt: null, exit: null, exitT: 0, seed: R() * 10, phase: 0, matrix: new THREE.Matrix4() };
const SCHOOL = {
  mesh: fishMesh('chromis', 25), pos: new V3(0, -80, 0), vel: new V3(), pres: 0, tgt: null, exit: null, exitT: 0, phase: 0,
  items: Array.from({ length: 25 }, () => ({ r: rr(0.5, 1.5), w: rr(0.6, 1.0) * (R() < 0.5 ? 1 : -1), ph: rr(0, 6.28), tilt: rr(-0.6, 0.6), yo: rr(-0.5, 0.5), s: rr(0.4, 0.52) }))
};
const ZERO = new V3(), UPV = new V3(0, 1, 0), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new V3();
const lookQ = dir => _q.setFromRotationMatrix(_m.lookAt(dir, ZERO, UPV)).clone();

/* =========================================================
   3D UNDERWATER EXHIBITION BOARDS (REAL PHOTOS & VIDEOS!)
   Floating glass-framed monoliths inside the 3D WebGL reef
   ========================================================= */
const texLoader = new THREE.TextureLoader();
const PHOTO_DATA = [
  { id: 'img1', src: 'assets/image2.jpeg', title: 'Ikan Kakatua / Bayan', sci: 'Scarus sp.', sub: 'Gambar 1 · Scaridae · Tangkapan nelayan, Derawan', group: 'nelayan', w: 2.85, h: 1.88 },
  { id: 'img2', src: 'assets/image3.jpeg', title: 'Kerapu Bintik Biru', sci: 'Cephalopholis sp.', sub: 'Gambar 2 · Serranidae · Tangkapan nelayan, Derawan', group: 'nelayan', w: 2.85, h: 1.88 },
  { id: 'img3', src: 'assets/image4.jpeg', title: 'Ikan Lencam', sci: 'Lethrinus sp.', sub: 'Gambar 3 · Lethrinidae · Tangkapan nelayan, Derawan', group: 'nelayan', w: 2.85, h: 1.88 },
  { id: 'img4', src: 'assets/image5.jpeg', title: 'Baronang Totol', sci: 'Siganus guttatus', sub: 'Gambar 4 · Siganidae · Tangkapan nelayan, Derawan', group: 'nelayan', w: 2.85, h: 1.88 },
  { id: 'img5', src: 'assets/image6.jpeg', title: 'Bibir Tebal / Gerot-gerot', sci: 'Plectorhinchus sp.', sub: 'Gambar 5 · Haemulidae · Tangkapan nelayan, Derawan', group: 'nelayan', w: 2.85, h: 1.88 },
  { id: 'img6', src: 'assets/image7.jpeg', title: 'Biji Nangka / Kuniran', sci: 'Parupeneus sp.', sub: 'Gambar 6 · Mullidae · Tangkapan nelayan, Derawan', group: 'nelayan', w: 2.85, h: 1.88 },
  { id: 'img7', src: 'assets/image8.jpeg', title: 'Betok Laut Hijau', sci: 'Chromis viridis', sub: 'Gambar 7 · Pomacentridae · Snorkeling, Pulau Maratua', group: 'snorkel', w: 3.6, h: 2.38 },
  { id: 'img8', src: 'assets/image9.jpeg', title: 'Betok Karang', sci: 'Pomacentrus sp.', sub: 'Gambar 8 · Pomacentridae · Snorkeling, Pulau Maratua', group: 'snorkel', w: 3.6, h: 2.38 },
  { id: 'img9', src: 'assets/image10.jpeg', title: 'Botana Cokelat', sci: 'Ctenochaetus sp.', sub: 'Gambar 9 · Acanthuridae · Snorkeling, Pulau Derawan', group: 'snorkel', w: 3.6, h: 2.38 },
  { id: 'img10', src: 'assets/image11.jpeg', title: 'Ikan Kepe-kepe', sci: 'Chaetodon lunulatus', sub: 'Gambar 10 · Chaetodontidae · Snorkeling, Pulau Maratua', group: 'snorkel', w: 3.6, h: 2.38 }
];

const VIDEO_DATA = [
  { id: 'vid0', src: 'assets/video1.mp4', title: 'Snorkeling Bawah Air · Ikan Karang', sub: 'Video 1 · 0:40 · Pengamatan langsung koloni ikan di perairan jernih', aspect: 816 / 464 },
  { id: 'vid1', src: 'assets/video2.mp4', title: 'Suasana Lapangan · Kapal & Snorkeling', sub: 'Video 2 · 0:22 · Dokumentasi vertikal aktivitas snorkeling di perairan dangkal', aspect: 464 / 832 },
  { id: 'vid2', src: 'assets/video3.mp4', title: 'Pengamatan Dekat Substrat Karang', sub: 'Video 3 · 0:12 · Ikan karang mencari makan di sela koloni karang', aspect: 848 / 478 },
  { id: 'vid3', src: 'assets/video4.mp4', title: 'Konservasi Penyu · Pulau Sangalaki', sub: 'Video 4 · 0:18 · Kunjungan pengamatan penyu (terpisah dari data ikan)', aspect: 960 / 540 }
];

const BOARD_VS = `
varying vec2 vUv; varying vec3 vN; varying vec3 vW;
void main(){
  vUv=uv;
  vec4 wp=modelMatrix*vec4(position,1.);
  vW=wp.xyz;
  vN=normalize(mat3(modelMatrix)*normal);
  gl_Position=projectionMatrix*viewMatrix*wp;
}
`;
const BOARD_FS = `
uniform sampler2D uMap;
uniform float uAlpha, uHover, uTime;
varying vec2 vUv; varying vec3 vN; varying vec3 vW;
${GL_NOISE}
void main(){
  vec4 tx=texture2D(uMap,vUv);
  vec3 col=tx.rgb;
  // Subtle underwater glass sheen & corner vignette so real photos blend cleanly into the 3D reef
  vec2 ec=abs(vUv-.5)*2.;
  float border=smoothstep(.94,.995,max(ec.x,ec.y));
  float vig=1.-dot(ec*.55,ec*.55)*.14;
  float shimmer=caustic(vUv*1.4+vec2(uTime*.04,0.),uTime*.35)*.06;
  col=col*vig+vec3(.45,.85,1.)*shimmer*(1.-.5*uHover);
  vec3 rimCol=mix(vec3(.48,.88,.98),vec3(.96,.86,.69),uHover);
  col=mix(col,rimCol,border*(.55+.45*uHover));
  gl_FragColor=vec4(col,uAlpha);
}
`;

const BOARDS = {};
const clickableMeshes = [];

function createBoard(id, texture, w, h, meta) {
  const grp = new THREE.Group();
  // Thin anodized titanium backing slab
  const frameMat = new THREE.MeshStandardMaterial({ color: '#0a1824', roughness: 0.35, metalness: 0.65, transparent: true, opacity: 0 });
  const back = new THREE.Mesh(new THREE.BoxGeometry(w + 0.14, h + 0.14, 0.06), frameMat);
  back.position.z = -0.04;
  grp.add(back);

  // Subtle glowing edge rim
  const rimMat = new THREE.LineBasicMaterial({ color: 0x7ee3f7, transparent: true, opacity: 0 });
  const rim = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.16, h + 0.16, 0.07)), rimMat);
  rim.position.z = -0.04;
  grp.add(rim);

  // Front crystal media plate
  const screenMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: texture }, uAlpha: { value: 0 }, uHover: { value: 0 }, uTime: U.time },
    vertexShader: BOARD_VS, fragmentShader: BOARD_FS, transparent: true, side: THREE.FrontSide
  });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMat);
  screen.userData = { boardId: id, meta };
  grp.add(screen);
  clickableMeshes.push(screen);

  grp.visible = false;
  grp.position.set(0, -90, 0);
  scene.add(grp);

  const b = {
    id, grp, screen, back, rim, screenMat, frameMat, rimMat, meta,
    baseW: w, baseH: h,
    pos: new V3(0, -90, 0), q: new THREE.Quaternion(), s: 1,
    tgt: null, alpha: 0, hover: 0, seed: R() * 10
  };
  BOARDS[id] = b;
  return b;
}

// Create 10 real photo 3D boards
for (const p of PHOTO_DATA) {
  const tex = texLoader.load(p.src);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  createBoard(p.id, tex, p.w, p.h, { type: 'photo', ...p });
}

// Create 4 HTMLVideoElements + VideoTextures + 3D Cinema Boards
const VIDEOS = VIDEO_DATA.map((v, idx) => {
  const el = document.createElement('video');
  el.src = v.src;
  el.loop = true;
  el.muted = true;
  el.playsInline = true;
  el.crossOrigin = 'anonymous';
  el.preload = 'metadata';
  const tex = new THREE.VideoTexture(el);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return { ...v, idx, el, tex };
});

// Main 3D cinema screen + 3 side selector boards on Slide 08
let activeVidIdx = 0;
const mainVidBoard = createBoard('vidMain', VIDEOS[0].tex, 6.2, 3.5, { type: 'video', vidIdx: 0 });
VIDEOS.forEach((v, idx) => {
  const bw = v.aspect < 1 ? 1.05 : 1.78, bh = v.aspect < 1 ? 1.85 : 1.0;
  createBoard('vidThumb' + idx, v.tex, bw, bh, { type: 'videoSelect', vidIdx: idx, ...v });
});

function selectVideo(idx, shouldPlay = true) {
  activeVidIdx = idx;
  const v = VIDEOS[idx];
  mainVidBoard.screenMat.uniforms.uMap.value = v.tex;
  mainVidBoard.meta = { type: 'video', vidIdx: idx, ...v };
  // Adapt 3D cinema board aspect ratio gracefully (landscape 16:9 vs portrait 9:16 for video2!)
  const targetH = v.aspect < 1 ? 4.35 : 3.65;
  const targetW = targetH * v.aspect;
  const sx = targetW / mainVidBoard.baseW, sy = targetH / mainVidBoard.baseH;
  mainVidBoard.aspectScale = new V3(sx, sy, 1);

  VIDEOS.forEach((vv, k) => {
    if (k === idx && shouldPlay) {
      vv.el.play().catch(() => {});
    } else if (k !== idx) {
      vv.el.pause();
    }
  });
  updateVideoUI();
}

function setVideoSlideActive(on) {
  if (on) {
    // Load first frames on thumbnails & play active video
    VIDEOS.forEach((v, k) => {
      if (v.el.readyState < 2) v.el.load();
      if (k === activeVidIdx) v.el.play().catch(() => {});
      else { v.el.play().then(() => { setTimeout(() => { if (k !== activeVidIdx) v.el.pause(); }, 250); }).catch(() => {}); }
    });
    updateVideoUI();
  } else {
    VIDEOS.forEach(v => { v.el.pause(); v.el.muted = true; });
  }
}

/* =========================================================
   PARTICLES: BUBBLES, MARINE SNOW, SUNBEAMS
   ========================================================= */
const NB = 500, bPos = new Float32Array(NB * 3), bLife = new Float32Array(NB), bSize = new Float32Array(NB), bVel = new Float32Array(NB * 3);
const bGeo = new THREE.BufferGeometry();
bGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3).setUsage(THREE.DynamicDrawUsage));
bGeo.setAttribute('aLife', new THREE.BufferAttribute(bLife, 1).setUsage(THREE.DynamicDrawUsage));
bGeo.setAttribute('aSize', new THREE.BufferAttribute(bSize, 1));
const ptScale = { value: 500 };
const bubbles = new THREE.Points(bGeo, new THREE.ShaderMaterial({
  uniforms: { uScale: ptScale, uUnder: U.under },
  vertexShader: `attribute float aLife; attribute float aSize; uniform float uScale; varying float vA;
    void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); gl_PointSize=aSize*uScale/max(-mv.z,.1); gl_Position=projectionMatrix*mv; vA=aLife; }`,
  fragmentShader: `uniform float uUnder; varying float vA;
    void main(){ vec2 c=gl_PointCoord-.5; float r=length(c); if(r>.5||vA<=0.) discard;
      float ring=smoothstep(.5,.42,r)*(.3+.7*smoothstep(.22,.46,r)); float hl=smoothstep(.13,0.,length(c-vec2(-.14,-.14)));
      gl_FragColor=vec4(vec3(.88,.98,1.),(ring*.65+hl)*min(vA*2.,1.)*uUnder); }`,
  transparent: true, depthWrite: false
}));
bubbles.frustumCulled = false; scene.add(bubbles);
let bCursor = 0;
function spawnBubble(p, spread, n, up = 1) {
  for (let k = 0; k < n; k++) {
    const i = bCursor = (bCursor + 1) % NB;
    bPos[i * 3] = p.x + rr(-1, 1) * spread; bPos[i * 3 + 1] = p.y + rr(-1, 1) * spread * 0.6; bPos[i * 3 + 2] = p.z + rr(-1, 1) * spread;
    bVel[i * 3] = rr(-0.25, 0.25); bVel[i * 3 + 1] = rr(1.0, 2.4) * up; bVel[i * 3 + 2] = rr(-0.25, 0.25);
    bLife[i] = 1; bSize[i] = rr(0.04, 0.2);
  }
  bGeo.attributes.aSize.needsUpdate = true;
}

const NS = 2200, sPos = new Float32Array(NS * 3);
for (let i = 0; i < NS * 3; i++) sPos[i] = R() * 60;
const sGeo = new THREE.BufferGeometry(); sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
const snow = new THREE.Points(sGeo, new THREE.ShaderMaterial({
  uniforms: { uScale: ptScale, uUnder: U.under, uTime: U.time, uCam: { value: new V3() } },
  vertexShader: `uniform float uScale,uTime; uniform vec3 uCam; varying float vA;
    void main(){ vec3 rel=mod(position-uCam+vec3(30.)+vec3(sin(uTime*.1+position.y)*.6,-uTime*.12,cos(uTime*.08+position.x)*.6),60.)-30.;
      vec3 wp=uCam+rel; vec4 mv=viewMatrix*vec4(wp,1.); float d=-mv.z;
      gl_PointSize=.05*uScale/max(d,.1); gl_Position=projectionMatrix*mv; vA=smoothstep(28.,6.,d)*smoothstep(.0,1.5,d)*step(wp.y,0.); }`,
  fragmentShader: `uniform float uUnder; varying float vA; void main(){ float r=length(gl_PointCoord-.5); if(r>.5) discard; gl_FragColor=vec4(.85,.95,1.,smoothstep(.5,0.,r)*.55*vA*uUnder); }`,
  transparent: true, depthWrite: false
}));
snow.frustumCulled = false; scene.add(snow);

const rayMat = new THREE.ShaderMaterial({
  uniforms: { uTime: U.time, uUnder: U.under },
  vertexShader: `varying vec2 vUv; varying float vD; varying float vS; void main(){ vUv=uv; vec4 wp=modelMatrix*vec4(position,1.); vD=length(cameraPosition-wp.xyz); vS=modelMatrix[3].x*.37+modelMatrix[3].z*.71; gl_Position=projectionMatrix*viewMatrix*wp; }`,
  fragmentShader: `uniform float uTime,uUnder; varying vec2 vUv; varying float vD; varying float vS;
    void main(){ float a=pow(vUv.y,1.8)*pow(max(1.-abs(vUv.x-.5)*2.,0.),1.6)*(.5+.5*sin(uTime*.5+vS))*smoothstep(3.,12.,vD)*smoothstep(90.,30.,vD);
      gl_FragColor=vec4(vec3(.72,.95,1.)*a*.2*uUnder,1.); }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide
});
const rays = [];
{
  const g = new THREE.PlaneGeometry(1, 1); g.translate(0, -0.5, 0);
  for (let i = 0; i < 26; i++) {
    const m = new THREE.Mesh(g, rayMat); const t = rr(-1.2, 0.8), r = rr(38, 70);
    m.position.set(r * 1.25 * Math.cos(t), 0.3, r * Math.sin(t)); m.scale.set(rr(1.5, 5), rr(22, 34), 1);
    m.frustumCulled = false; m.renderOrder = 6; scene.add(m); rays.push(m);
  }
}

/* =========================================================
   SLIDE 10: 4 REALISTIC ANATOMICAL 3D FISH HEAD & TEETH MODELS
   Laterally-compressed scaled fish busts + articulated jaws + enamel teeth
   ========================================================= */
const JAWS = {};
{
  const toothMat = new THREE.MeshStandardMaterial({
    color: '#fffef6', emissive: '#4d4638', emissiveIntensity: 0.45,
    roughness: 0.14, metalness: 0.12
  });
  const beakMat = new THREE.MeshStandardMaterial({
    color: '#e8faf2', emissive: '#2c4a42', emissiveIntensity: 0.4,
    roughness: 0.18, metalness: 0.08
  });
  const palateMat = new THREE.MeshStandardMaterial({ color: '#8f303a', roughness: 0.48, side: THREE.DoubleSide });
  const throatMat = new THREE.MeshStandardMaterial({ color: '#260b10', roughness: 0.85, side: THREE.DoubleSide });

  const JAW_SKIN_VS = `varying vec3 vPos; varying vec3 vN; varying vec3 vWP;
    #include <fog_pars_vertex>
    void main(){
      vPos=position;
      vec4 wp=modelMatrix*vec4(position,1.); vWP=wp.xyz;
      vN=normalize(mat3(modelMatrix)*normal);
      vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
    }`;
  const JAW_SKIN_FS = `uniform vec3 uTop,uMid,uBelly,uSpot,uAccent,uSun,uSunCol,uAmb;
    uniform float uMode,uTime,uCaus;
    varying vec3 vPos; varying vec3 vN; varying vec3 vWP;
    ${GL_NOISE}
    float cellD(vec2 p){ vec2 i=floor(p),f=fract(p); float d=9.;
      for(int y=-1;y<=1;y++){ for(int x=-1;x<=1;x++){ vec2 g=vec2(float(x),float(y)); vec2 o=vec2(hh(i+g),hh(i+g+17.)); d=min(d,length(g+.18+o*.64-f)); } }
      return d; }
    #include <fog_pars_fragment>
    void main(){
      vec3 N=normalize(vN); if(!gl_FrontFacing) N=-N;
      vec3 V=normalize(cameraPosition-vWP);
      float yy=clamp(vPos.y/.55,-1.,1.);
      vec3 col=mix(uBelly,uMid,smoothstep(-.7,.12,yy));
      col=mix(col,uTop,smoothstep(.05,.72,yy));

      // Overlapping iridescent diamond fish scales on posterior body & cheek
      float scaleZone=smoothstep(.18,-.15,vPos.z);
      vec2 scUV=vec2(vPos.z*19.,vPos.y*22.);
      float rowOff=mod(floor(scUV.y),2.)*.5;
      float scEdge=length(fract(vec2(scUV.x+rowOff,scUV.y))-.5);
      float scRim=smoothstep(.48,.34,scEdge)*smoothstep(.18,.34,scEdge);
      col*=(1.-.08*scaleZone + .16*scRim*scaleZone);

      // Sculpted gill cover (operculum) arc & preopercle line
      float gillZ=-.34-.08*yy*yy;
      float gill=exp(-pow((vPos.z-gillZ)/.018,2.))*smoothstep(.72,.15,abs(yy));
      col*=(1.-.36*gill);
      float preOp=exp(-pow((vPos.z-(gillZ+.14))/.012,2.))*smoothstep(.45,.05,abs(yy+.08));
      col*=(1.-.18*preOp);

      // Species-authentic biological markings
      if(uMode<.5){ // Herbivora Scarus: turquoise reticulated scales + luminous cyan cheek streak
        vec2 s=vec2(vPos.z,vPos.y)*16.;
        float net=smoothstep(.74,.95,max(abs(sin(s.x+s.y)),abs(sin(s.x-s.y))));
        col=mix(col,uSpot,net*.45*scaleZone);
        float cheek=exp(-pow((vPos.z-.06)/.14,2.))*smoothstep(.25,-.38,yy);
        col=mix(col,uAccent,cheek*.55);
      } else if(uMode<1.5){ // Karnivora Cephalopholis: glowing cerulean blue ocelli ringed in dark brown
        float d=cellD(vec2(vPos.z*14.,vPos.y*14.+vPos.x*5.));
        float ring=smoothstep(.26,.19,d)*(1.-smoothstep(.16,.11,d));
        float dotC=1.-smoothstep(.11,.16,d);
        col=mix(col,vec3(.16,.09,.06),ring*.75);
        col=mix(col,uSpot,dotC*.95);
      } else if(uMode<2.5){ // Planktivora Chromis: metallic aqua-turquoise iridescent sheen
        float irid=pow(1.-max(dot(N,V),0.),2.2);
        col=mix(col,uAccent,irid*.48);
      } else { // Detritivora Ctenochaetus: rich dark umber with fine longitudinal wavy striations
        float line=smoothstep(.2,.68,sin(vPos.y*48.+sin(vPos.z*12.)*.8));
        col=mix(col,uSpot,line*.45);
      }

      // Soft posterior fade into dark ocean depth so bust feels seamlessly organic
      float backFade=smoothstep(-1.02,-.58,vPos.z);
      float dif=max(dot(N,uSun),0.);
      vec3 lit=col*(uAmb*1.25+uSunCol*dif*.98);
      vec3 Hh=normalize(uSun+V);
      // Wet glossy mucus-coated fish skin specular
      lit+=pow(max(dot(N,Hh),0.),52.)*.42*uSunCol*(.6+.4*scRim);
      lit+=pow(1.-max(dot(N,V),0.),3.0)*.28*vec3(.55,.92,1.);
      lit+=caustic(vWP.xz*.11,uTime*.55)*uCaus*.28*vec3(.6,.92,1.)*max(N.y,0.);
      lit=mix(lit*.38,lit,backFade);
      gl_FragColor=vec4(lit,1.);
      #include <fog_fragment>
    }`;

  function createJawSkinMat(cfg) {
    return new THREE.ShaderMaterial({
      uniforms: {
        ...fogU(), uTime: U.time, uSun: U.sun, uSunCol: U.sunCol, uAmb: U.amb, uCaus: U.caus,
        uTop: { value: new C(cfg.top) }, uMid: { value: new C(cfg.mid) }, uBelly: { value: new C(cfg.belly) },
        uSpot: { value: new C(cfg.spot) }, uAccent: { value: new C(cfg.accent) }, uMode: { value: cfg.mode }
      },
      vertexShader: JAW_SKIN_VS, fragmentShader: JAW_SKIN_FS, side: THREE.DoubleSide, fog: true
    });
  }

  // Sculpt true laterally-compressed anatomical fish head & anterior body bust (NOT a sphere!)
  function createFishHeadGeo(H, W, snoutSharp, mouthOpenY) {
    const nu = 32, nv = 24;
    const pos = [], idx = [];
    for (let i = 0; i <= nu; i++) {
      const u = i / nu; // 0 = rear torso (z = -0.95), 1 = snout tip (z = +0.44)
      const z = lerp(-0.95, 0.44, u);
      // Streamlined profile: full torso tapering forward over forehead down to anatomical snout
      const tFront = sstep(0.0, 1.0, u);
      const profH = H * (0.98 - 0.14 * (1 - tFront)) * Math.pow(Math.max(1 - Math.pow(u, 2.2 / snoutSharp), 0.04), 0.42);
      const profW = W * Math.pow(Math.max(1 - Math.pow(u, 2.0), 0.05), 0.46);
      // Subtle operculum swell at u ~ 0.45
      const gillSwell = 1 + 0.08 * Math.exp(-Math.pow((u - 0.45) / 0.12, 2));
      const mouthMask = sstep(0.66, 0.96, u);

      for (let j = 0; j <= nv; j++) {
        const v = j / nv * Math.PI * 2;
        const sv = Math.sin(v), cv = Math.cos(v);
        // Realistic compressed cross-section (narrower dorsal ridge, fuller cheeks)
        const pinch = sv > 0 ? (1 - 0.28 * sv * sv) : (1 - 0.14 * sv * sv);
        let x = profW * cv * pinch * gillSwell;
        let y = profH * sv;
        // Forehead downward slope toward mouth
        y -= 0.08 * H * u * u;
        // Carve upper snout roof above open mouth cleft (lower jaw is built as separate articulated mandible!)
        if (mouthMask > 0.01 && sv < 0.0) {
          y = lerp(y, mouthOpenY + 0.02 * sv, mouthMask);
          x *= lerp(1.0, 0.88, mouthMask);
        }
        pos.push(x, y, z);
      }
    }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j, b = a + nv + 1; idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  // Sculpt articulated lower mandible (real parabolic U-shaped jawbone)
  function createMandibleGeo(jawW, jawLen, thick) {
    const pts = [];
    for (let k = -8; k <= 8; k++) {
      const t = k / 8; // -1..1 left-to-right arch
      const ang = t * Math.PI * 0.48;
      pts.push(new V3(Math.sin(ang) * jawW, -0.02 * (1 - t * t), Math.cos(ang) * jawLen - jawLen * 0.35));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    return new THREE.TubeGeometry(curve, 24, thick, 10, false);
  }

  function makeJawActor(id, type, cfg) {
    const root = new THREE.Group();
    const skinMat = createJawSkinMat(cfg);
    const lipMat = new THREE.MeshStandardMaterial({ color: cfg.lip, roughness: 0.32, metalness: 0.1 });
    const finMat = new THREE.MeshStandardMaterial({ color: cfg.fin, roughness: 0.4, transparent: true, opacity: 0.82, side: THREE.DoubleSide });

    // 1. Sculpted compressed fish head + anterior body bust
    const head = new THREE.Mesh(createFishHeadGeo(cfg.H, cfg.W, cfg.sharp, cfg.cleftY), skinMat);
    root.add(head);

    // Anterior dorsal fin ridge & paired fan pectoral fins attached seamlessly to back & side!
    const dShape = new THREE.Shape();
    dShape.moveTo(0.12, cfg.H * 0.48);
    dShape.quadraticCurveTo(0.48, cfg.H * 1.12, 0.92, cfg.H * 0.72);
    dShape.lineTo(0.92, cfg.H * 0.42);
    dShape.lineTo(0.12, cfg.H * 0.42);
    const dGeo = new THREE.ShapeGeometry(dShape, 10);
    dGeo.rotateY(Math.PI / 2); // maps +x (0.12..0.92) -> -z (-0.12..-0.92) right along the dorsal spine!
    root.add(new THREE.Mesh(dGeo, finMat));

    const pShape = new THREE.Shape();
    pShape.moveTo(0, 0); pShape.quadraticCurveTo(0.28, 0.12, 0.44, -0.06); pShape.quadraticCurveTo(0.26, -0.26, 0, -0.12);
    const pGeo = new THREE.ShapeGeometry(pShape, 8);
    for (const sg of [1, -1]) {
      const pf = new THREE.Mesh(pGeo, finMat);
      pf.position.set(sg * cfg.W * 0.88, -cfg.H * 0.22, -0.42);
      pf.rotation.y = sg > 0 ? 2.65 : 0.49;
      pf.rotation.z = -0.25;
      root.add(pf);
    }

    // Recessed oral throat & reddish palate
    const throat = new THREE.Mesh(new THREE.SphereGeometry(cfg.jawW * 0.92, 14, 12), throatMat);
    throat.scale.set(0.95, 0.72, 1.0);
    throat.position.set(0, -0.04, 0.02);
    root.add(throat);

    // 2. Articulated Upper & Lower Jaw Groups
    const upper = new THREE.Group();
    const lower = new THREE.Group();
    upper.position.set(0, 0.03, 0.06);
    lower.position.set(0, -0.08, 0.02);
    root.add(upper, lower);

    // Anatomical parabolic U-shaped upper lip & articulated lower mandible
    const upArch = new THREE.Mesh(createMandibleGeo(cfg.jawW, cfg.jawLen, 0.046), lipMat);
    upArch.position.set(0, 0.05, 0.14);
    upper.add(upArch);

    const loArch = new THREE.Mesh(createMandibleGeo(cfg.jawW * 0.98, cfg.jawLen * 1.04, 0.054), skinMat);
    loArch.position.set(0, -0.04, 0.16);
    lower.add(loArch);

    // Chin floor under lower mandible + moist pink oral tongue/floor
    const chinFloor = new THREE.Mesh(new THREE.CylinderGeometry(cfg.jawW * 0.78, cfg.jawW * 0.92, cfg.jawLen * 0.95, 14), skinMat);
    chinFloor.rotation.x = Math.PI / 2;
    chinFloor.scale.set(1, 1, 0.36);
    chinFloor.position.set(0, -0.09, 0.10);
    lower.add(chinFloor);

    const tongue = new THREE.Mesh(new THREE.SphereGeometry(cfg.jawW * 0.65, 12, 8), palateMat);
    tongue.scale.set(0.9, 0.25, 1.15);
    tongue.position.set(0, -0.02, 0.18);
    lower.add(tongue);

    let tube = null;
    if (type === 'herb') {
      // PARROTFISH (Scarus): Sculpted fused calcareous parrot-beak plates with realistic vertical tooth sutures!
      for (let side = 0; side < 2; side++) {
        const plate = new THREE.Group();
        const isUp = side === 0;
        for (let k = -4; k <= 4; k++) {
          const t = k / 4, ang = t * Math.PI * 0.42;
          const bw = 0.066 * (1 - 0.18 * Math.abs(t));
          const bh = (isUp ? 0.155 : 0.14) * (1 - 0.25 * Math.abs(t));
          const seg = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.046), beakMat);
          seg.position.set(
            Math.sin(ang) * cfg.jawW * 0.92,
            isUp ? -0.015 : 0.025,
            0.16 + Math.cos(ang) * cfg.jawLen * 0.96 - cfg.jawLen * 0.32
          );
          seg.rotation.y = ang;
          seg.rotation.x = isUp ? 0.22 : -0.22;
          plate.add(seg);
        }
        (isUp ? upper : lower).add(plate);
      }
    } else if (type === 'carn') {
      // GROUPER (Cephalopholis): Wide gaping predatory jaw lined with 2 rows of glistening curved sharp canine fangs!
      // Create gently curved fang geometry
      const fangCurve = new THREE.CatmullRomCurve3([new V3(0, 0, 0), new V3(0, 0.09, -0.012), new V3(0, 0.18, -0.045)]);
      const fangGeo = new THREE.TubeGeometry(fangCurve, 7, 0.018, 7, false);
      // Taper tip of curved fang to razor point
      const fp = fangGeo.attributes.position;
      for (let i = 0; i < fp.count; i++) {
        const y = fp.getY(i), t = clamp(y / 0.18, 0, 1);
        const s = Math.pow(1 - t, 0.85);
        const cx = 0, cz = -0.045 * t * t;
        fp.setX(i, cx + (fp.getX(i) - cx) * s);
        fp.setZ(i, cz + (fp.getZ(i) - cz) * s);
      }
      fangGeo.computeVertexNormals();

      for (let side = 0; side < 2; side++) {
        const isUp = side === 0;
        const grp = isUp ? upper : lower;
        // Outer prominent curved canine row
        for (let k = -6; k <= 6; k++) {
          const t = k / 6, ang = t * Math.PI * 0.45;
          const isFrontCanine = Math.abs(k) === 1 || Math.abs(k) === 2;
          const sc = isFrontCanine ? 1.22 : (0.72 + (1 - Math.abs(t)) * 0.24);
          const f = new THREE.Mesh(fangGeo, toothMat);
          f.scale.set(sc, sc * (isFrontCanine ? 1.25 : 0.92), sc);
          f.position.set(
            Math.sin(ang) * cfg.jawW * 0.94,
            isUp ? 0.02 : -0.01,
            0.16 + Math.cos(ang) * cfg.jawLen * 0.96 - cfg.jawLen * 0.30
          );
          f.rotation.y = ang;
          f.rotation.x = isUp ? Math.PI : 0;
          grp.add(f);
        }
        // Inner villiform grip teeth row
        for (let k = -4; k <= 4; k++) {
          const t = k / 4, ang = t * Math.PI * 0.38;
          const f = new THREE.Mesh(fangGeo, toothMat);
          f.scale.set(0.55, 0.58, 0.55);
          f.position.set(
            Math.sin(ang) * cfg.jawW * 0.72,
            isUp ? 0.02 : -0.01,
            0.12 + Math.cos(ang) * cfg.jawLen * 0.82 - cfg.jawLen * 0.30
          );
          f.rotation.y = ang;
          f.rotation.x = isUp ? Math.PI - 0.18 : 0.18;
          grp.add(f);
        }
      }
    } else if (type === 'plank') {
      // CHROMIS (Planktivora): Realistic translucent protractile premaxillary funnel extending forward!
      tube = new THREE.Group();
      const funnelMat = new THREE.MeshStandardMaterial({
        color: '#88f5e8', roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.88, side: THREE.DoubleSide
      });
      const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.195, 0.28, 22, 1, true), funnelMat);
      funnel.rotation.x = Math.PI / 2;
      funnel.scale.set(0.85, 1.0, 1.0);
      funnel.position.set(0, -0.01, 0.34);
      tube.add(funnel);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.145, 0.026, 10, 24), new THREE.MeshStandardMaterial({ color: '#c8fff6', roughness: 0.2 }));
      rim.scale.set(0.85, 1.0, 1.0);
      rim.position.set(0, -0.01, 0.48);
      tube.add(rim);
      // Glowing microscopic zooplankton drifting into the suction stream
      const pMat = new THREE.MeshBasicMaterial({ color: '#c4fbff' });
      const pGeo = new THREE.SphereGeometry(0.016, 6, 6);
      for (let k = 0; k < 14; k++) {
        const pm = new THREE.Mesh(pGeo, pMat);
        pm.position.set(rr(-0.18, 0.18), rr(-0.14, 0.14), rr(0.56, 1.05));
        tube.add(pm);
      }
      root.add(tube);
    } else if (type === 'detr') {
      // BRISTLETOOTH TANG (Ctenochaetus): Dense curved comb of 38 ultra-fine flexible brush teeth!
      const brCurve = new THREE.CatmullRomCurve3([new V3(0, 0, 0), new V3(0, 0.075, 0.012), new V3(0, 0.14, -0.012)]);
      const brGeo = new THREE.TubeGeometry(brCurve, 6, 0.0068, 5, false);
      for (let side = 0; side < 2; side++) {
        const isUp = side === 0;
        const grp = isUp ? upper : lower;
        for (let k = -9; k <= 9; k++) {
          const t = k / 9, ang = t * Math.PI * 0.44;
          const b = new THREE.Mesh(brGeo, toothMat);
          b.scale.set(1, 1 - 0.2 * Math.abs(t), 1);
          b.position.set(
            Math.sin(ang) * cfg.jawW * 0.92,
            isUp ? 0.02 : -0.01,
            0.16 + Math.cos(ang) * cfg.jawLen * 0.96 - cfg.jawLen * 0.30
          );
          b.rotation.y = ang;
          b.rotation.x = isUp ? Math.PI : 0;
          grp.add(b);
        }
      }
    }

    // 3. Multi-layered Realistic Biological Fish Eyes (socket rim + metallic iris + glossy cornea)
    const socketMat = new THREE.MeshStandardMaterial({ color: cfg.top, roughness: 0.55 });
    const irisMat = new THREE.MeshStandardMaterial({ color: cfg.iris, emissive: cfg.iris, emissiveIntensity: 0.22, roughness: 0.2, metalness: 0.35 });
    const pupMat = new THREE.MeshStandardMaterial({ color: '#030508', roughness: 0.04, metalness: 0.6 });
    const corneaMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.24 });

    for (const sg of [1, -1]) {
      const eg = new THREE.Group();
      eg.position.set(sg * cfg.W * 0.78, cfg.H * 0.24, -0.04);
      const sock = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.022, 10, 20), socketMat);
      sock.rotation.y = sg * Math.PI / 2; eg.add(sock);
      const ir = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 12), irisMat);
      ir.scale.set(0.45, 1, 1); eg.add(ir);
      const pu = new THREE.Mesh(new THREE.SphereGeometry(0.056, 14, 10), pupMat);
      pu.scale.set(0.45, 1, 1); pu.position.x = sg * 0.028; eg.add(pu);
      const co = new THREE.Mesh(new THREE.SphereGeometry(0.102, 14, 10), corneaMat);
      co.scale.set(0.55, 1, 1); co.position.x = sg * 0.01; eg.add(co);
      root.add(eg);
    }

    root.visible = false;
    root.position.set(0, -90, 0);
    scene.add(root);
    JAWS[id] = { id, type, root, upper, lower, tube, pos: new V3(0, -90, 0), q: new THREE.Quaternion(), s: 1, tgt: null, alpha: 0, seed: R() * 10 };
  }

  makeJawActor('jaw_herb', 'herb', {
    mode: 0, H: 0.56, W: 0.34, sharp: 1.05, cleftY: -0.02, jawW: 0.25, jawLen: 0.28,
    top: '#128f88', mid: '#2ac4b8', belly: '#75e2d6', spot: '#146273', accent: '#48e6ea', lip: '#38d2c6', fin: '#28a8c4', iris: '#ffd166'
  });
  makeJawActor('jaw_carn', 'carn', {
    mode: 1, H: 0.54, W: 0.38, sharp: 1.12, cleftY: -0.05, jawW: 0.31, jawLen: 0.34,
    top: '#6e3f1d', mid: '#9e5d2c', belly: '#cfa06e', spot: '#58d4ff', accent: '#d87e3c', lip: '#8a4c28', fin: '#323f44', iris: '#ffaa38'
  });
  makeJawActor('jaw_plank', 'plank', {
    mode: 2, H: 0.52, W: 0.30, sharp: 1.25, cleftY: -0.01, jawW: 0.20, jawLen: 0.22,
    top: '#24b4a8', mid: '#62e8d4', belly: '#c4fcf0', spot: '#7ef8e6', accent: '#9effef', lip: '#72ece0', fin: '#6ce2d0', iris: '#b4f8ec'
  });
  makeJawActor('jaw_detr', 'detr', {
    mode: 3, H: 0.62, W: 0.28, sharp: 1.02, cleftY: -0.04, jawW: 0.23, jawLen: 0.25,
    top: '#32251c', mid: '#4e3c2e', belly: '#685242', spot: '#241a13', accent: '#e8c44a', lip: '#5d493b', fin: '#382a20', iris: '#ffda48'
  });
}

function updJaws(dt, t) {
  const k = 1 - Math.exp(-dt * 4.0);
  for (const id in JAWS) {
    const j = JAWS[id];
    const want = j.tgt ? 1 : 0;
    j.alpha = lerp(j.alpha, want, 1 - Math.exp(-dt * (want ? 3.2 : 6.0)));
    if (j.alpha < 0.02) { j.root.visible = false; continue; }
    j.root.visible = true;
    if (j.tgt) {
      j.pos.lerp(new V3(j.tgt.pos.x, j.tgt.pos.y + Math.sin(t * 1.05 + j.seed) * 0.045, j.tgt.pos.z), k);
      j.q.slerp(j.tgt.q, k);
      j.s = lerp(j.s, j.tgt.s, k);
    }
    j.root.position.copy(j.pos);
    // Natural 3/4 biological profile turn so scaled head, eye, gill & protruding 3D teeth all read clearly!
    const yawOsc = -0.45 + Math.sin(t * 0.68 + j.seed) * 0.32;
    const qAnim = new THREE.Quaternion().setFromAxisAngle(UPV, yawOsc);
    j.root.quaternion.copy(j.q).multiply(qAnim);
    j.root.scale.setScalar(j.s * j.alpha);

    // Living anatomical jaw articulation
    const bite = Math.sin(t * 1.9 + j.seed) * 0.5 + 0.5;
    if (j.type === 'carn') {
      j.upper.rotation.x = -0.10 - bite * 0.14;
      j.lower.rotation.x = 0.28 + bite * 0.34;
    } else if (j.type === 'herb') {
      j.upper.rotation.x = -0.04 - bite * 0.10;
      j.lower.rotation.x = 0.12 + bite * 0.22;
    } else if (j.type === 'plank' && j.tube) {
      j.tube.position.z = bite * 0.22;
      j.upper.rotation.x = -0.03; j.lower.rotation.x = 0.08 + bite * 0.10;
    } else {
      j.upper.rotation.x = -0.05 - bite * 0.10;
      j.lower.rotation.x = 0.14 + bite * 0.18;
    }
    j.root.updateMatrixWorld(true);
  }
}

/* =========================================================
   SLIDE 18: BREACHING SPOTTED WHALES (PAUS TOTOL) + WATER SPLASH
   ========================================================= */
const WHALES = [];
const SPLASH_RINGS = [];
const NW_SPRAY = 420;
const spPos = new Float32Array(NW_SPRAY * 3), spVel = new Float32Array(NW_SPRAY * 3), spLife = new Float32Array(NW_SPRAY), spSize = new Float32Array(NW_SPRAY);
const spGeo = new THREE.BufferGeometry();
spGeo.setAttribute('position', new THREE.BufferAttribute(spPos, 3).setUsage(THREE.DynamicDrawUsage));
spGeo.setAttribute('aLife', new THREE.BufferAttribute(spLife, 1).setUsage(THREE.DynamicDrawUsage));
spGeo.setAttribute('aSize', new THREE.BufferAttribute(spSize, 1));
const sprayPts = new THREE.Points(spGeo, new THREE.ShaderMaterial({
  uniforms: { uScale: ptScale },
  vertexShader: `attribute float aLife; attribute float aSize; uniform float uScale; varying float vA;
    void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); gl_PointSize=aSize*uScale/max(-mv.z,.1); gl_Position=projectionMatrix*mv; vA=aLife; }`,
  fragmentShader: `varying float vA;
    void main(){ float r=length(gl_PointCoord-.5); if(r>.5||vA<=0.) discard;
      float a=smoothstep(.5,.08,r)*min(vA*2.2,1.)*.9;
      gl_FragColor=vec4(vec3(.96,.99,1.),a); }`,
  transparent: true, depthWrite: false
}));
sprayPts.frustumCulled = false; sprayPts.renderOrder = 8;
scene.add(sprayPts);
let spCursor = 0;

function spawnWaterSplash(x, z, intensity = 1) {
  // Burst of aerated white water spray droplets arcing under gravity
  const count = Math.floor(75 * intensity);
  for (let k = 0; k < count; k++) {
    const i = spCursor = (spCursor + 1) % NW_SPRAY;
    const ang = R() * Math.PI * 2, rad = rr(0.4, 3.2) * intensity;
    spPos[i * 3] = x + Math.cos(ang) * rad;
    spPos[i * 3 + 1] = rr(0.2, 1.4);
    spPos[i * 3 + 2] = z + Math.sin(ang) * rad;
    const spd = rr(2.5, 8.5) * intensity;
    spVel[i * 3] = Math.cos(ang) * spd * rr(0.5, 1.2);
    spVel[i * 3 + 1] = rr(6.5, 14.5) * intensity;
    spVel[i * 3 + 2] = Math.sin(ang) * spd * rr(0.5, 1.2);
    spLife[i] = rr(0.75, 1.35);
    spSize[i] = rr(0.45, 1.45) * intensity;
  }
  spGeo.attributes.aSize.needsUpdate = true;

  // Expanding concentric white foam ring on water surface
  const rg = new THREE.RingGeometry(0.72, 1.0, 40);
  rg.rotateX(-Math.PI / 2);
  const rm = new THREE.MeshBasicMaterial({ color: '#f4fbff', transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(rg, rm);
  ring.position.set(x, 0.14, z);
  ring.renderOrder = 7;
  scene.add(ring);
  SPLASH_RINGS.push({ mesh: ring, mat: rm, age: 0, maxAge: 2.6, maxScale: 16 * intensity });
}

{
  // Sculpted Spotted Whale / Whale Shark (Paus Totol) geometry
  function createWhaleGeo() {
    const nu = 44, nv = 24, zH = 0.52, zP = -0.52;
    const profY = u => Math.pow(Math.max(u, 0.001), 0.42) * Math.pow(Math.max(1 - u, 0.001), 0.92) * 0.44 + 0.02;
    const profX = u => Math.pow(Math.max(u, 0.001), 0.34) * Math.pow(Math.max(1 - u, 0.001), 1.02) * 0.56 + 0.02;
    const pos = [], idx = [];
    for (let i = 0; i <= nu; i++) {
      const u = i / nu, z = lerp(zH, zP, u), py = profY(u), px = profX(u);
      for (let j = 0; j <= nv; j++) {
        const v = j / nv * Math.PI * 2, sv = Math.sin(v), cv = Math.cos(v);
        pos.push(px * cv, sv > 0 ? py * sv : py * sv * 0.72, z);
      }
    }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j, b = a + nv + 1; idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    let body = new THREE.BufferGeometry();
    body.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); body.setIndex(idx); body.computeVertexNormals();
    body = body.toNonIndexed();

    const flat = arr => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); g.computeVertexNormals(); return g; };
    // Broad swept pectoral flippers
    const pec = [];
    for (const sg of [1, -1]) {
      pec.push(
        sg * 0.14, -0.04, 0.18,  sg * 0.52, -0.14, -0.08,  sg * 0.12, -0.05, -0.08,
        sg * 0.14, -0.04, 0.18,  sg * 0.46, -0.11, 0.05,   sg * 0.52, -0.14, -0.08
      );
    }
    // Prominent dorsal fin
    const dors = [0, 0.13, 0.04,  0, 0.32, -0.16,  0, 0.09, -0.18];
    // Tall lunate tail fluke (vertical caudal fin)
    const tail = [
      0, 0.03, -0.49,  0, 0.34, -0.74,  0, 0.0, -0.58,
      0, -0.03, -0.49, 0, -0.24, -0.68, 0, 0.0, -0.58
    ];
    const g = mergeGeometries([body, flat(pec), flat(dors), flat(tail)]);
    g.computeBoundingSphere();
    return g;
  }

  const whaleGeo = createWhaleGeo();
  const whaleMat = new THREE.ShaderMaterial({
    uniforms: { ...fogU(), uSun: U.sun, uSunCol: U.sunCol, uAmb: U.amb, uFlex: { value: 0 } },
    vertexShader: `uniform float uFlex; varying vec3 vPos; varying vec3 vN; varying vec3 vWP;
      #include <fog_pars_vertex>
      void main(){
        vec3 p=position;
        float tw=smoothstep(.2,-.7,p.z);
        p.y+=sin(p.z*4.5-uFlex)*0.085*tw;
        vPos=position;
        vec4 wp=modelMatrix*vec4(p,1.); vWP=wp.xyz;
        vN=normalize(mat3(modelMatrix)*normal);
        vec4 mvPosition=viewMatrix*wp; gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform vec3 uSun,uSunCol,uAmb; varying vec3 vPos; varying vec3 vN; varying vec3 vWP;
      ${GL_NOISE}
      float cellD(vec2 p){ vec2 i=floor(p),f=fract(p); float d=9.;
        for(int y=-1;y<=1;y++){ for(int x=-1;x<=1;x++){ vec2 g=vec2(float(x),float(y)); vec2 o=vec2(hh(i+g),hh(i+g+17.)); d=min(d,length(g+.18+o*.64-f)); } }
        return d; }
      #include <fog_pars_fragment>
      void main(){
        vec3 N=normalize(vN); if(!gl_FrontFacing) N=-N;
        vec3 V=normalize(cameraPosition-vWP);
        // Deep oceanic slate-blue dorsal back + crisp ivory spots (Paus Totol!) + creamy white belly
        vec3 backCol=vec3(.09,.18,.28);
        vec3 bellyCol=vec3(.88,.93,.96);
        float dorsalMask=smoothstep(-.05,.04,vPos.y);
        vec3 col=mix(bellyCol,backCol,dorsalMask);
        // White polka-dot spots & subtle pale checker lines across dorsal surface
        vec2 uvSpot=vec2(vPos.z*18.,vPos.x*16.+vPos.y*6.);
        float spots=1.-smoothstep(.16,.24,cellD(uvSpot));
        float bars=smoothstep(.82,.96,sin(vPos.z*42.))*.35;
        col=mix(col,vec3(.93,.97,1.),clamp(spots*.92+bars,0.,1.)*dorsalMask);
        float dif=max(dot(N,uSun),0.);
        vec3 lit=col*(uAmb*1.1+uSunCol*dif*.95);
        // Wet glistening specular highlight on breaching body
        vec3 Hh=normalize(uSun+V);
        lit+=pow(max(dot(N,Hh),0.),64.)*.72*uSunCol;
        lit+=pow(1.-max(dot(N,V),0.),3.)*.22*vec3(.65,.9,1.);
        gl_FragColor=vec4(lit,1.);
        #include <fog_fragment>
      }`,
    side: THREE.DoubleSide, fog: true
  });

  // 3 Spotted Whales positioned in the sunlit ocean foreground of Slide 18 (between camera [112,56,-62] and island [0,0,0])
  [
    { x: 42, z: -26, yaw: -2.25, scale: 14.5, phase: 0.0, period: 7.4, peak: 12.5 },
    { x: 64, z: -6,  yaw: -2.65, scale: 12.0, phase: 2.5, period: 8.2, peak: 10.5 },
    { x: 24, z: -48, yaw: -1.85, scale: 13.0, phase: 5.0, period: 7.8, peak: 11.5 }
  ].forEach(cfg => {
    const m = new THREE.Mesh(whaleGeo, whaleMat.clone());
    m.visible = false;
    scene.add(m);
    WHALES.push({ ...cfg, mesh: m, prevY: -10 });
  });
}

function updWhalesAndSplash(dt, t) {
  const showWhales = cur === N - 1 && started;
  for (const w of WHALES) {
    if (!showWhales) { w.mesh.visible = false; w.prevY = -10; continue; }
    const cyc = ((t + w.phase) % w.period) / w.period;
    // Active jump during cyc 0.0..0.52, resting underwater 0.52..1.0
    if (cyc < 0.52) {
      const p = cyc / 0.52; // 0 -> 1 parabolic breach
      const arc = Math.sin(p * Math.PI);
      const y = -4.2 + (w.peak + 4.2) * arc;
      const travel = (p - 0.5) * 20;
      const fx = Math.sin(w.yaw), fz = Math.cos(w.yaw);
      const wx = w.x + fx * travel, wz = w.z + fz * travel;

      w.mesh.visible = true;
      w.mesh.position.set(wx, y, wz);
      w.mesh.scale.setScalar(w.scale);
      w.mesh.material.uniforms.uFlex.value = t * 5.2 + w.phase;

      // Pitch steeply nose-up on exit, level at apex, dive nose-down on entry + graceful barrel roll!
      const pitch = -Math.atan2((w.peak + 4.2) * Math.PI * Math.cos(p * Math.PI) * 0.055, 1.0);
      const roll = Math.sin(p * Math.PI) * 0.55;
      w.mesh.rotation.order = 'YXZ';
      w.mesh.rotation.set(pitch, w.yaw, roll);

      // Trigger realistic water splash + foam ring on breach exit and splashdown entry!
      if (w.prevY < 0 && y >= 0) spawnWaterSplash(wx, wz, 0.95);
      if (w.prevY >= 0 && y < 0) spawnWaterSplash(wx, wz, 1.25);
      w.prevY = y;
    } else {
      w.mesh.visible = false;
      w.prevY = -10;
    }
  }

  // Update spray droplets under gravity
  for (let i = 0; i < NW_SPRAY; i++) {
    if (spLife[i] <= 0) continue;
    spLife[i] -= dt;
    spVel[i * 3 + 1] -= 15.5 * dt;
    spPos[i * 3] += spVel[i * 3] * dt;
    spPos[i * 3 + 1] += spVel[i * 3 + 1] * dt;
    spPos[i * 3 + 2] += spVel[i * 3 + 2] * dt;
    if (spPos[i * 3 + 1] < 0) spLife[i] = 0;
  }
  spGeo.attributes.position.needsUpdate = true;
  spGeo.attributes.aLife.needsUpdate = true;

  // Update expanding foam rings
  for (let i = SPLASH_RINGS.length - 1; i >= 0; i--) {
    const r = SPLASH_RINGS[i];
    r.age += dt;
    const p = r.age / r.maxAge;
    if (p >= 1) {
      scene.remove(r.mesh); r.mesh.geometry.dispose(); r.mat.dispose();
      SPLASH_RINGS.splice(i, 1);
    } else {
      const sc = lerp(2.2, r.maxScale, Math.pow(p, 0.65));
      r.mesh.scale.setScalar(sc);
      r.mat.opacity = (1 - p) * (1 - p) * 0.85;
    }
  }
}

/* =========================================================
   18 SLIDES: CAMERA, 3D ACTORS, 3D PHOTO/VIDEO BOARDS & TAGS
   ========================================================= */
function shot(pos, look, fov = 50) { return { pos: new V3(...pos), look: new V3(...look), fov }; }
function frame(pos, focus, sx = 0, sy = 0, fov = 50) {
  const p = new V3(...pos), f = new V3(...focus), fwd = f.clone().sub(p).normalize();
  const right = new V3().crossVectors(fwd, UPV).normalize(), up = new V3().crossVectors(right, fwd);
  return { pos: p, look: f.clone().addScaledVector(right, -sx).addScaledVector(up, sy), fov };
}
function basis(s) {
  const fwd = s.look.clone().sub(s.pos).normalize();
  const right = new V3().crossVectors(fwd, UPV).normalize();
  const up = new V3().crossVectors(right, fwd);
  return { fwd, right, up };
}

const ORDER = ['scarus', 'cephalopholis', 'lethrinus', 'siganus', 'plectorhinchus', 'parupeneus', 'chromis', 'pomacentrus', 'ctenochaetus', 'chaetodon'];
const FEED = [
  ['scarus', 'gigi menyatu seperti paruh', 'Herbivora · pengikis alga', '#a5e684'],
  ['cephalopholis', 'mulut lebar, gigi runcing', 'Karnivora · pemangsa', '#ff8c6b'],
  ['siganus', 'mulut kecil, gigi seri', 'Herbivora · alga & lamun', '#a5e684'],
  ['chromis', 'mulut kecil, dapat disembulkan', 'Planktivora · kolom air', '#7ee3f7'],
  ['ctenochaetus', 'mulut kecil, gigi seperti sikat', 'Herbivora / detritivora', '#f7c266']
];

const SL = [
  // 01 · Cover / Judul
  {
    shot: frame([-82, 64, 108], [0, 0, 0], 42, 6, 45), dur: 4.8,
    notes: 'Halo semuanya! Kami dari Kelompok 1 Akuakultur UBT. Hari ini kami mau berbagi cerita dari praktikum lapangan Biologi Perikanan di perairan Pulau Derawan dan Maratua, Berau.'
  },
  // 02 · Latar Belakang
  {
    shot: shot(P(64, 0.42, 2.5), P(28, 0.1, 0.5)),
    notes: 'Indonesia punya kekayaan ikan laut yang luar biasa, dan terumbu karang jadi rumah utamanya. Tiap jenis ikan punya bentuk tubuh dan cara makan yang berbeda—dari bentuknya itu kita bisa tahu peran mereka di alam. Makanya Derawan dan Maratua pas banget jadi lokasi pengamatan kami.'
  },
  // 03 · Rumusan Masalah & Tujuan
  {
    shot: frame([66, 16, 58], [0, 1, -4], 20, 2, 48),
    notes: 'Ada empat hal utama yang ingin kami jawab: ikan apa saja yang kami temukan, bagaimana hubungan bentuk tubuh dengan makanannya, variasi ukurannya seperti apa, dan bagaimana konsep hubungan panjang–beratnya.'
  },
  // 04 · Lokasi & Waktu Praktikum
  {
    shot: frame([48, 32, 68], [0, 2, -26], 20, 4, 50),
    tags: [
      { world: [0, 6.8, 0], dx: 55, dy: -65, html: '<b>Pulau Derawan</b><small>snorkeling &amp; tangkapan nelayan</small>' },
      { world: [34, 13, -195], dx: -55, dy: -55, html: '<b>Pulau Maratua</b><small>snorkeling terumbu karang</small>' },
      { world: [-108, 9, -122], dx: 45, dy: -55, html: '<b>Pulau Sangalaki</b><small>pengamatan penyu</small>' }
    ],
    notes: 'Praktikum kami jalan tanggal 7 November 2026 di Kepulauan Derawan, Berau. Di kejauhan juga terlihat Pulau Maratua dan Pulau Sangalaki. Pengamatan ikan kami lakukan di Derawan dan Maratua, sedangkan Sangalaki fokus untuk penyu.'
  },
  // 05 · Metode Praktikum (Menyelam + 4 Video Asli di Layar 3D!)
  {
    shot: shot(P(63, -0.14, -6.0), P(46, -0.22, -6.6)), via: [72, 3.8, 24], dur: 5.0,
    videoSlide: true,
    boards: [
      { id: 'vidMain', d: 7.7, x: 1.45, y: 0.12, yaw: -0.06, s: 0.72 },
      { id: 'vidThumb0', d: 8.1, x: 4.85, y: 1.68, yaw: -0.28, s: 0.54 },
      { id: 'vidThumb1', d: 8.1, x: 4.85, y: 0.50, yaw: -0.28, s: 0.42 },
      { id: 'vidThumb2', d: 8.1, x: 4.85, y: -0.58, yaw: -0.28, s: 0.54 },
      { id: 'vidThumb3', d: 8.1, x: 4.85, y: -1.48, yaw: -0.28, s: 0.54 }
    ],
    notes: 'Kami pakai metode observasi deskriptif lewat foto dan video. Di kanan layar ada rekaman asli kami di lapangan—klik layar kecil di pojok kanan untuk ganti klip, atau klik layar utama untuk perbesar.'
  },
  // 06 · Karakteristik Morfologi Ikan (natural staggered swim, clear above reef)
  {
    shot: shot(P(63, -0.44, -6.2), P(46, -0.52, -6.8)),
    heroes: [
      { sp: 'parupeneus', d: 8.2, x: 2.65, y: 1.48, face: -1, s: 1.95 },
      { sp: 'chaetodon', d: 7.4, x: 3.65, y: -0.08, face: 1, s: 1.75 },
      { sp: 'cephalopholis', d: 8.7, x: 2.35, y: -1.45, face: -1, s: 2.0 }
    ],
    tags: [
      { sp: 'parupeneus', at: [0, 0.25, 0.1], dx: -26, dy: -52, html: '<b>Ramping, mulut di bawah</b><i>Parupeneus sp.</i>' },
      { sp: 'chaetodon', at: [0, 0.48, 0.0], dx: -26, dy: -46, html: '<b>Pipih &amp; tinggi</b><i>Chaetodon lunulatus</i>' },
      { sp: 'cephalopholis', at: [0, 0.28, 0.1], dx: -26, dy: -48, html: '<b>Mulut lebar</b><i>Cephalopholis sp.</i>' }
    ],
    notes: 'Untuk mengenali ikan, ada empat hal utama yang kami perhatikan: bentuk tubuh dan kepala, posisi serta bentuk mulut, bentuk sirip dan ekor, lalu sisik dan pola warna tubuhnya.'
  },
  // 07 · Hasil Identifikasi Ikan (10 Foto Asli di Papan 3D!)
  {
    shot: shot(P(63, 0.12, -5.0), P(46, 0.04, -5.5)),
    boards: PHOTO_DATA.map((p, i) => ({
      id: p.id, d: 8.3 + (i % 5 === 2 ? -0.22 : 0), x: -4.45 + (i % 5) * 2.22, y: i < 5 ? 0.92 : -1.48,
      yaw: [0.15, 0.07, 0, -0.07, -0.15][i % 5], s: p.group === 'nelayan' ? 0.66 : 0.53
    })),
    tags: PHOTO_DATA.map(p => ({
      board: p.id, at: [0, -p.h / 2 - 0.02, 0.04], dx: 0, dy: 6, align: 'c', nodot: true, clickBoard: p.id,
      html: `<b>${p.title}</b><i>${p.sci}</i>`
    })),
    notes: 'Ini dia 10 jenis ikan yang berhasil kami dokumentasikan dan identifikasi. Foto mana saja bisa langsung diklik kalau mau dilihat lebih besar.'
  },
  // 08 · Keanekaragaman Famili Ikan (9 Famili — formasi renang natural di atas terumbu!)
  {
    shot: shot(P(64, -0.28, -5.8), P(46, -0.36, -6.5)),
    heroes: [
      { sp: 'scarus',        d: 8.1, x: -4.2, y:  1.15, face:  1, s: 1.38 },
      { sp: 'cephalopholis', d: 9.0, x: -2.1, y:  0.42, face: -1, s: 1.42 },
      { sp: 'lethrinus',     d: 7.8, x:  0.1, y:  1.25, face:  1, s: 1.32 },
      { sp: 'siganus',       d: 8.6, x:  2.2, y:  0.65, face: -1, s: 1.38 },
      { sp: 'plectorhinchus',d: 9.2, x:  4.3, y:  1.05, face: -1, s: 1.44 },
      { sp: 'parupeneus',    d: 8.3, x: -3.9, y: -1.05, face:  1, s: 1.34 },
      { sp: 'chromis',       d: 7.5, x: -1.6, y: -1.42, face:  1, s: 1.24 },
      { sp: 'pomacentrus',   d: 8.5, x:  0.7, y: -0.95, face: -1, s: 1.30 },
      { sp: 'ctenochaetus',  d: 8.0, x:  2.6, y: -1.35, face:  1, s: 1.34 },
      { sp: 'chaetodon',     d: 7.7, x:  4.2, y: -0.92, face: -1, s: 1.15 }
    ],
    tags: ORDER.map(k => ({ sp: k, at: [0, -0.48, 0], dx: 0, dy: 6, align: 'c', nodot: true, html: `<b>${SPECIES[k].fam}</b><small>${SPECIES[k].name}</small>` })),
    notes: 'Dari 10 jenis tadi, semuanya tersebar ke 9 famili. Enam jenis kami dapat dari foto tangkapan nelayan, dan empat jenis lainnya dari hasil snorkeling. Cuma famili Pomacentridae yang punya dua jenis.'
  },
  // 09 · Pengamatan Morfologi Baronang Totol
  {
    shot: shot(P(53, -0.38, -7.8), P(40, -0.46, -8.0)),
    heroes: [{ sp: 'siganus', d: 7.8, x: 2.95, y: -0.05, face: -1, s: 3.35 }],
    tags: [
      { sp: 'siganus', at: [0, -0.03, 0.50], dx: -55, dy: -135, html: '<b>Mulut kecil</b><small>posisi di ujung (terminal)</small>' },
      { sp: 'siganus', at: [0, 0.42, 0.02], dx: 45, dy: -105, html: '<b>Tubuh pipih &amp; oval</b>' },
      { sp: 'siganus', at: [0, 0, -0.56], dx: -40, dy: 145, html: '<b>Ekor bercagak</b>' },
      { sp: 'siganus', at: [0.09, -0.10, 0.08], dx: -55, dy: 165, html: '<b>Bintik oranye keemasan</b><small>ciri khasnya</small>' }
    ],
    notes: 'Sebagai contoh pengamatan morfologi, kita bedah baronang totol (Siganus guttatus). Tubuhnya pipih tegak dan oval, kepala kecil, mulut kecil di ujung, ekor bercagak, dan punya ciri khas bintik oranye keemasan di tubuh abu-abu keperakannya.'
  },
  // 10 · Hubungan Morfologi dengan Kebiasaan Makan (ZOOM 3D RAHANG & GIGI REALISTIS!)
  {
    shot: shot(P(64, -0.52, -6.8), P(46, -0.60, -7.2)),
    jaws: [
      { id: 'jaw_herb',  d: 6.8, x: 0.72, y:  1.10, yaw:  0.08, s: 0.90 },
      { id: 'jaw_carn',  d: 6.8, x: 2.86, y:  1.10, yaw: -0.04, s: 0.90 },
      { id: 'jaw_plank', d: 6.8, x: 0.72, y: -0.78, yaw:  0.08, s: 0.90 },
      { id: 'jaw_detr',  d: 6.8, x: 2.86, y: -0.78, yaw: -0.04, s: 0.90 }
    ],
    tags: [
      { jaw: 'jaw_herb',  at: [0, -0.64, 0.1], dx: 0, dy: 8, align: 'c', nodot: true, html: '<b>Paruh Pengikis</b><span class="chip" style="background:#a5e684;display:block;margin-top:4px">Herbivora · Scarus</span>' },
      { jaw: 'jaw_carn',  at: [0, -0.64, 0.1], dx: 0, dy: 8, align: 'c', nodot: true, html: '<b>Gigi Taring Tajam</b><span class="chip" style="background:#ff8c6b;display:block;margin-top:4px">Karnivora · Cephalopholis</span>' },
      { jaw: 'jaw_plank', at: [0, -0.64, 0.1], dx: 0, dy: 8, align: 'c', nodot: true, html: '<b>Mulut Protractile</b><span class="chip" style="background:#7ee3f7;display:block;margin-top:4px">Planktivora · Chromis</span>' },
      { jaw: 'jaw_detr',  at: [0, -0.64, 0.1], dx: 0, dy: 8, align: 'c', nodot: true, html: '<b>Gigi Sikat Halus</b><span class="chip" style="background:#f7c266;display:block;margin-top:4px">Detritivora · Ctenochaetus</span>' }
    ],
    notes: 'Kalau kita zoom ke mulut dan giginya, kelihatan banget bedanya: herbivora punya paruh pengikis alga, karnivora punya deretan taring tajam, planktivora punya mulut tabung yang bisa disembulkan, dan detritivora punya gigi halus seperti sikat.'
  },
  // 11 · Analisis Dugaan Kebiasaan Makan (formasi natural organik di air terbuka)
  {
    shot: shot(P(64, -0.62, -6.8), P(46, -0.70, -7.4)),
    heroes: [
      { sp: 'scarus',        d: 8.6, x: -4.1, y:  0.55, face:  1, s: 1.55 },
      { sp: 'cephalopholis', d: 9.4, x: -1.8, y: -0.75, face: -1, s: 1.62 },
      { sp: 'siganus',       d: 8.2, x:  0.2, y:  0.45, face:  1, s: 1.55 },
      { sp: 'chromis',       d: 7.9, x:  2.2, y: -0.65, face:  1, s: 1.48 },
      { sp: 'ctenochaetus',  d: 9.0, x:  4.1, y:  0.35, face: -1, s: 1.58 }
    ],
    tags: FEED.map(([k, morf, grp, col]) => ({ sp: k, at: [0, -0.48, 0], dx: 0, dy: 6, align: 'c', nodot: true, html: `<i>${SPECIES[k].sci}</i><small>${morf}</small><span class="chip" style="background:${col}">${grp}</span>` })),
    notes: 'Dari lima jenis yang kami analisis: Scarus dan Siganus diduga herbivora, Cephalopholis karnivora, Chromis planktivora, lalu Ctenochaetus herbivora atau detritivora. Catatan penting: ini masih dugaan dari bentuk mulut dan literatur, bukan hasil bedah isi lambung.'
  },
  // 12 · Struktur Ukuran Ikan (Konsep 3 Kategori — staggered natural depth above reef)
  {
    shot: shot(P(64, -0.68, -7.2), P(46, -0.74, -7.6)),
    heroes: [
      { sp: 'chromis', d: 8.4, x: 0.9, y:  0.65, face:  1, s: 0.78 },
      { sp: 'siganus', d: 9.0, x: 2.5, y: -0.25, face: -1, s: 1.62 },
      { sp: 'plectorhinchus', d: 9.6, x: 4.5, y: -0.85, face: 1, s: 2.45 }
    ],
    tags: [
      { sp: 'chromis', at: [0, -0.6, 0], dx: 0, dy: 10, align: 'c', nodot: true, html: '<b>Kecil</b>' },
      { sp: 'siganus', at: [0, -0.5, 0], dx: 0, dy: 10, align: 'c', nodot: true, html: '<b>Sedang</b>' },
      { sp: 'plectorhinchus', at: [0, -0.45, 0], dx: 0, dy: 10, align: 'c', nodot: true, html: '<b>Besar</b>' }
    ],
    notes: 'Untuk struktur ukuran, kami bagi jadi tiga kelompok relatif: kecil, sedang, dan besar. Pengelompokan ini dilihat dari perbandingan visual di foto dan video, bukan diukur pakai penggaris dalam sentimeter.'
  },
  // 13 · Hasil Struktur Ukuran Ikan (33 Individu)
  {
    shot: shot(P(56, -0.74, -9.0), P(43, -0.80, -9.2)),
    heroes: [{ sp: 'plectorhinchus', d: 11.4, x: 2.3, y: -1.4, face: -1, s: 2.8 }],
    school: { d: 8.8, x: 3.7, y: 0.95 },
    tags: [
      { school: true, dx: -65, dy: -135, html: '<b>25 ekor Chromis viridis</b><small>satu gerombolan, semuanya kecil</small>' },
      { sp: 'plectorhinchus', at: [0, -0.35, 0], dx: -55, dy: 85, html: '<b>Satu-satunya yang besar</b><i>Plectorhinchus sp.</i>' }
    ],
    notes: 'Hasilnya, dari 33 individu yang tercatat: 27 masuk kategori kecil, 5 sedang, dan cuma 1 yang besar. Kategori kecil kelihatan sangat banyak karena ada satu gerombolan Chromis viridis berisi 25 ekor.'
  },
  // 14 · Konsep Hubungan Panjang & Berat Ikan
  {
    shot: shot(P(59, -0.80, -10.0), P(46, -0.86, -10.3)),
    heroes: [{ sp: 'lethrinus', d: 8.2, x: 3.3, y: 0.2, face: -1, s: 3.1 }],
    tags: [
      { sp: 'lethrinus', at: [0, 0.02, 0.5], dx: -30, dy: -120, html: '<b>L = panjang tubuh</b><small>dalam sentimeter (cm)</small>' },
      { sp: 'lethrinus', at: [0, -0.1, -0.1], dx: 20, dy: 120, html: '<b>W = berat tubuh</b><small>dalam gram (g)</small>' }
    ],
    notes: 'Dalam biologi perikanan, hubungan panjang dan berat ikan ditulis lewat rumus W = aL pangkat b. W itu berat, L panjang, a konstanta, dan b koefisien eksponen yang menggambarkan pola tumbuhnya.'
  },
  // 15 · Pola Pertumbuhan Ikan (Slider Interaktif b!)
  {
    shot: shot(P(62, -0.86, -11.5), P(50, -0.90, -11.8)),
    heroes: [{ sp: 'lethrinus', d: 8.0, x: 3.35, y: 0.4, face: -1, s: 3.2 }],
    tags: [{ sp: 'lethrinus', at: [0, 0.35, 0], dx: -25, dy: -105, html: '<b>Coba geser nilai b</b><small>lihat bentuk ikannya ikut berubah</small>' }],
    notes: 'Dari nilai b, ada tiga pola pertumbuhan: kalau b = 3 disebut isometrik (seimbang), kalau lebih dari 3 alometrik positif (lebih cepat gemuk), kalau kurang dari 3 alometrik negatif (lebih cepat memanjang). Silakan geser slidernya untuk lihat bedanya.'
  },
  // 16 · Keterbatasan Praktikum
  {
    shot: shot(P(60, -0.35, -4.8), P(38, -0.15, -3.2)),
    notes: 'Kami juga mau terbuka soal kendala di lapangan: tidak ada penggaris, papan ukur, maupun timbangan digital, isi lambung tidak diamati, dan identifikasi bergantung pada kejelasan foto. Dampaknya, panjang–berat belum bisa kami hitung dan kebiasaan makan masih sebatas dugaan.'
  },
  // 17 · Kesimpulan & Saran
  {
    shot: shot(P(58, 0.08, -1.8), P(46, 0.16, 4.4)),
    notes: 'Singkatnya: kami menemukan 10 jenis dari 9 famili, melihat keterkaitan bentuk tubuh dengan dugaan makanannya, mengelompokkan 33 ikan secara relatif, dan belajar pentingnya kesiapan alat. Ke depannya, alat ukur, dokumentasi, dan pemeriksaan isi lambung perlu dipersiapkan lebih matang.'
  },
  // 18 · Penutup
  {
    shot: frame([112, 56, -62], [0, 0, 0], 42, 6, 45), via: [78, 1.2, -4], dur: 6.2,
    notes: 'Sekian presentasi dari Kelompok 1. Terima kasih sudah menyimak—silakan kalau ada pertanyaan!'
  }
];

const N = SL.length;
const PRELUDE = frame([-170, 120, 210], [0, 0, 0], 30, 10, 45);

/* =========================================================
   CAMERA CHOREOGRAPHY
   ========================================================= */
const cam = { from: null, to: PRELUDE, via: null, t: 1, dur: 3, pos: PRELUDE.pos.clone(), look: PRELUDE.look.clone(), fov: 45 };
const camSm = { pos: PRELUDE.pos.clone(), look: PRELUDE.look.clone(), init: false };
function goCam(s, via, dur) {
  cam.from = { pos: cam.pos.clone(), look: cam.look.clone(), fov: cam.fov };
  cam.to = s; cam.via = via ? new V3(...via) : null; cam.t = 0;
  cam.dur = dur || clamp(2.4 + cam.from.pos.distanceTo(s.pos) * 0.011, 2.6, 5.2);
}
function updCam(dt, t) {
  if (cam.t < 1 && cam.from) {
    cam.t = Math.min(1, cam.t + dt / cam.dur); const e = smoother(cam.t);
    if (cam.via) {
      const a = cam.from.pos, b = cam.via, c = cam.to.pos, k = 1 - e;
      cam.pos.set(k * k * a.x + 2 * k * e * b.x + e * e * c.x, k * k * a.y + 2 * k * e * b.y + e * e * c.y, k * k * a.z + 2 * k * e * b.z + e * e * c.z);
    } else cam.pos.lerpVectors(cam.from.pos, cam.to.pos, e);
    cam.look.lerpVectors(cam.from.look, cam.to.look, e); cam.fov = lerp(cam.from.fov, cam.to.fov, e);
  }
  const under = cam.pos.y < 0;
  // Slightly gentler drift on 3D photo/video exhibition slides so media stays rock-steady
  const hasBoards = cur >= 0 && SL[cur]?.boards?.length > 0;
  const amp = hasBoards ? 0.14 : (under ? 0.42 : 0.35 + Math.max(cam.pos.y, 0) * 0.011);
  const drift = new V3(Math.sin(t * 0.21) * 0.55, Math.sin(t * 0.33) * 0.35 * (under ? 1 : 0.5), Math.cos(t * 0.17) * 0.55).multiplyScalar(amp);
  const tp = cam.pos.clone().add(drift), tl = cam.look.clone().addScaledVector(drift, 0.35);
  const gh = terrainH(tp.x, tp.z) + 1.8; if (tp.y < gh) tp.y = gh;
  if (!camSm.init) { camSm.pos.copy(tp); camSm.look.copy(tl); camSm.init = true; }
  const k = 1 - Math.exp(-dt * 4.8);
  camSm.pos.lerp(tp, k); camSm.look.lerp(tl, k);
  camera.position.copy(camSm.pos); camera.lookAt(camSm.look);
  if (Math.abs(camera.fov - cam.fov) > 0.01) { camera.fov = cam.fov; camera.updateProjectionMatrix(); }
}

/* =========================================================
   ACTORS & 3D EXHIBITION BOARDS POSITIONING
   ========================================================= */
function applyActors(i) {
  const sl = SL[i], s = sl.shot, { fwd, right, up } = basis(s), usedFish = new Set(), usedBoards = new Set(), usedJaws = new Set();
  const place = (d, x, y, clampTerrain = true) => {
    const p = s.pos.clone().addScaledVector(fwd, d).addScaledVector(right, x).addScaledVector(up, y);
    if (clampTerrain) p.y = Math.max(p.y, terrainH(p.x, p.z) + 2.5);
    return p;
  };

  for (const hp of (sl.heroes || [])) {
    const h = HEROES[hp.sp]; usedFish.add(hp.sp);
    const pos = place(hp.d, hp.x, hp.y), dir = right.clone().multiplyScalar(hp.face || 1);
    if (h.pres <= 0.01) { h.pos.copy(pos).addScaledVector(dir, -15).addScaledVector(fwd, 2); h.vel.copy(dir).multiplyScalar(5); h.q.copy(lookQ(dir)); h.s = hp.s; }
    h.tgt = { pos, dir, s: hp.s }; h.pres = 1; h.exit = null;
  }
  const exitOf = h => { const side = Math.sign(h.pos.clone().sub(s.pos).dot(right)) || 1; return h.pos.clone().addScaledVector(right, side * 20).addScaledVector(fwd, 4); };
  for (const k in HEROES) { const h = HEROES[k]; if (!usedFish.has(k) && h.tgt) { h.exit = exitOf(h); h.tgt = null; h.exitT = 0; } }

  if (sl.school) {
    const pos = place(sl.school.d, sl.school.x, sl.school.y);
    if (SCHOOL.pres <= 0.01) { SCHOOL.pos.copy(pos).addScaledVector(right, 14); SCHOOL.vel.set(0, 0, 0); }
    SCHOOL.tgt = { pos }; SCHOOL.pres = 1; SCHOOL.exit = null;
  } else if (SCHOOL.tgt) { SCHOOL.exit = exitOf(SCHOOL); SCHOOL.tgt = null; SCHOOL.exitT = 0; }

  // 3D Photo & Video Boards
  for (const bp of (sl.boards || [])) {
    const b = BOARDS[bp.id]; if (!b) continue;
    usedBoards.add(bp.id);
    const pos = place(bp.d, bp.x, bp.y, false);
    // Orient board facing camera + optional curved arc yaw
    const lookDir = s.pos.clone().sub(pos).normalize();
    const qBase = lookQ(lookDir);
    const qYaw = new THREE.Quaternion().setFromAxisAngle(up, bp.yaw || 0);
    const qTarget = qYaw.multiply(qBase);
    if (b.alpha <= 0.02) {
      b.pos.copy(pos).addScaledVector(up, -1.6).addScaledVector(fwd, 1.5);
      b.q.copy(qTarget);
      b.s = (bp.s || 1) * 0.85;
    }
    b.tgt = { pos, q: qTarget, s: bp.s || 1 };
  }
  for (const id in BOARDS) {
    if (!usedBoards.has(id)) BOARDS[id].tgt = null;
  }
  // 3D Macro Jaw Models (Slide 10)
  for (const jp of (sl.jaws || [])) {
    const j = JAWS[jp.id]; if (!j) continue;
    usedJaws.add(jp.id);
    const pos = place(jp.d, jp.x, jp.y, false);
    const lookDir = s.pos.clone().sub(pos).normalize();
    const qBase = lookQ(lookDir);
    const qYaw = new THREE.Quaternion().setFromAxisAngle(up, jp.yaw || 0);
    const qTarget = qYaw.multiply(qBase);
    if (j.alpha <= 0.02) { j.pos.copy(pos).addScaledVector(fwd, 2.2); j.q.copy(qTarget); j.s = (jp.s || 1) * 0.7; }
    j.tgt = { pos, q: qTarget, s: jp.s || 1 };
  }
  for (const id in JAWS) {
    if (!usedJaws.has(id)) JAWS[id].tgt = null;
  }
  setVideoSlideActive(Boolean(sl.videoSlide));
}

function steer(o, dt, t, k) {
  let desired;
  if (o.tgt) {
    desired = o.tgt.pos.clone();
    // Natural organic figure-8 reef hovering so fish feel genuinely alive
    const sd = o.seed || 0;
    desired.x += Math.sin(t * 0.55 + sd) * 0.34;
    desired.y += Math.sin(t * 0.85 + sd * 1.9) * 0.22;
    desired.z += Math.cos(t * 0.48 + sd * 1.3) * 0.28;
  } else if (o.exit) {
    desired = o.exit.clone(); o.exitT += dt; if (o.exitT > 2.8) o.pres = Math.max(0, o.pres - dt * 1.1);
  } else return false;
  const st = desired.sub(o.pos).multiplyScalar(o.tgt ? 1.45 : 1.0); st.clampLength(0, 9.5);
  o.vel.lerp(st, 1 - Math.exp(-dt * k)); o.pos.addScaledVector(o.vel, dt);
  return true;
}

function updHeroes(dt, t) {
  for (const k in HEROES) {
    const h = HEROES[k];
    if (!steer(h, dt, t, 1.85) && h.pres <= 0) { h.mesh.visible = false; continue; }
    h.mesh.visible = h.pres > 0;
    const sp = h.vel.length();
    let face;
    if (h.tgt) { const w = sstep(0.5, 2, sp); face = h.tgt.dir.clone().multiplyScalar(1 - w).addScaledVector(h.vel.clone().normalize(), w); }
    else face = h.vel.clone();
    face.y *= 0.45; if (face.lengthSq() < 1e-4) face.set(1, 0, 0); face.normalize();
    h.q.slerp(lookQ(face), 1 - Math.exp(-dt * 3.4));
    if (h.tgt) h.s = lerp(h.s, h.tgt.s, 1 - Math.exp(-dt * 1.8));
    h.phase += dt * (6 + Math.min(sp, 8) * 1.4);
    const u = h.mesh.material.uniforms; u.uPhase.value = h.phase; u.uAmp.value = 0.042 + Math.min(sp, 6) * 0.007;
    h.matrix.compose(h.pos, h.q, _s.setScalar(h.s * sstep(0, 1, h.pres)));
    h.mesh.setMatrixAt(0, h.matrix); h.mesh.instanceMatrix.needsUpdate = true;
  }

  const o = SCHOOL;
  if (steer(o, dt, t, 1.5) || o.pres > 0) {
    o.mesh.visible = o.pres > 0; o.phase += dt * 8;
    o.mesh.material.uniforms.uPhase.value = o.phase;
    const pr = sstep(0, 1, o.pres);
    o.items.forEach((it, i) => {
      const fp = a => { const ang = it.w * a + it.ph; return new V3(Math.cos(ang) * it.r * 1.6, it.yo + Math.sin(ang * 1.3) * it.tilt * 0.6, Math.sin(ang) * it.r).add(o.pos); };
      const p = fp(t), q = fp(t + 0.05);
      dummy.position.copy(p); dummy.lookAt(q.add(o.vel.clone().multiplyScalar(0.05))); dummy.scale.setScalar(it.s * pr); dummy.updateMatrix();
      o.mesh.setMatrixAt(i, dummy.matrix);
    });
    o.mesh.instanceMatrix.needsUpdate = true;
  } else o.mesh.visible = false;
}

function updBoards(dt, t) {
  const k = 1 - Math.exp(-dt * 3.8);
  for (const id in BOARDS) {
    const b = BOARDS[id];
    const want = b.tgt ? 1 : 0;
    b.alpha = lerp(b.alpha, want, 1 - Math.exp(-dt * (want ? 2.6 : 5.5)));
    if (b.alpha < 0.01) { b.grp.visible = false; continue; }
    b.grp.visible = true;
    if (b.tgt) {
      const bob = Math.sin(t * 0.9 + b.seed) * 0.045;
      b.pos.lerp(new V3(b.tgt.pos.x, b.tgt.pos.y + bob, b.tgt.pos.z), k);
      b.q.slerp(b.tgt.q, k);
      b.s = lerp(b.s, b.tgt.s * (1 + b.hover * 0.035), k);
    }
    b.grp.position.copy(b.pos);
    b.grp.quaternion.copy(b.q);
    if (b.aspectScale) {
      b.grp.scale.set(b.s * b.aspectScale.x, b.s * b.aspectScale.y, b.s);
    } else {
      b.grp.scale.setScalar(b.s);
    }
    b.screenMat.uniforms.uAlpha.value = b.alpha;
    b.screenMat.uniforms.uHover.value = lerp(b.screenMat.uniforms.uHover.value, b.hover, 1 - Math.exp(-dt * 10));
    b.frameMat.opacity = b.alpha * 0.92;
    b.rimMat.opacity = b.alpha * (0.45 + 0.55 * b.hover);
    b.rimMat.color.setHex(b.hover > 0.5 ? 0xf4dcb2 : (id === 'vidThumb' + activeVidIdx ? 0xf4dcb2 : 0x7ee3f7));
    b.grp.updateMatrixWorld(true);
  }
}

function updAmbient(t) {
  for (const g of AMB) {
    g.mesh.material.uniforms.uPhase.value = t * 7.5;
    g.items.forEach((it, i) => {
      const p = g.f(it, t), q = g.f(it, t + 0.05);
      dummy.position.copy(p); dummy.lookAt(q); dummy.scale.setScalar(it.s); dummy.updateMatrix(); g.mesh.setMatrixAt(i, dummy.matrix);
    });
    g.mesh.instanceMatrix.needsUpdate = true;
  }
}

/* =========================================================
   3D RAYCASTING ON EXHIBITION BOARDS + LIGHTBOX
   ========================================================= */
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2(-9, -9);
let hoveredBoard = null;

function screenToNDC(e) {
  const r = canvas.getBoundingClientRect();
  pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
}
function checkBoardHover(e) {
  if (!started || lightboxOpen) return null;
  screenToNDC(e);
  raycaster.setFromCamera(pointer, camera);
  const active = clickableMeshes.filter(m => BOARDS[m.userData.boardId]?.alpha > 0.5);
  const hits = raycaster.intersectObjects(active, false);
  const hitId = hits.length ? hits[0].object.userData.boardId : null;
  for (const id in BOARDS) BOARDS[id].hover = (id === hitId) ? 1 : 0;
  hoveredBoard = hitId;
  canvas.style.cursor = hitId ? 'zoom-in' : 'pointer';
  return hitId;
}

const lbEl = document.getElementById('lightbox');
const lbMedia = document.getElementById('lb-media');
const lbCap = document.getElementById('lb-cap');
const lbPrev = document.getElementById('lb-prev');
const lbNext = document.getElementById('lb-next');
let lightboxOpen = false, lbGroup = null, lbIndex = 0;

function openPhotoLightbox(photoId) {
  const idx = PHOTO_DATA.findIndex(p => p.id === photoId);
  if (idx < 0) return;
  lbGroup = 'photo'; lbIndex = idx;
  renderLightbox();
  lbEl.classList.add('on');
  lightboxOpen = true;
}
function openVideoLightbox(vidIdx) {
  lbGroup = 'video'; lbIndex = vidIdx;
  VIDEOS.forEach(v => v.el.pause());
  renderLightbox();
  lbEl.classList.add('on');
  lightboxOpen = true;
}
function renderLightbox() {
  lbMedia.innerHTML = '';
  if (lbGroup === 'photo') {
    const p = PHOTO_DATA[lbIndex];
    const img = document.createElement('img');
    img.src = p.src; img.alt = p.title;
    lbMedia.appendChild(img);
    lbCap.innerHTML = `<b>${p.title} <em style="color:var(--sand);font-style:italic">(${p.sci})</em></b><span>${p.sub} · ${lbIndex + 1} / ${PHOTO_DATA.length}</span>`;
    lbPrev.style.display = lbNext.style.display = 'inline-flex';
  } else if (lbGroup === 'video') {
    const v = VIDEOS[lbIndex];
    const vid = document.createElement('video');
    vid.src = v.src; vid.controls = true; vid.autoplay = true; vid.loop = true; vid.playsInline = true;
    lbMedia.appendChild(vid);
    lbCap.innerHTML = `<b>${v.title}</b><span>${v.sub} · ${lbIndex + 1} / ${VIDEOS.length}</span>`;
    lbPrev.style.display = lbNext.style.display = 'inline-flex';
  }
}
function closeLightbox() {
  if (!lightboxOpen) return;
  lbEl.classList.remove('on');
  lbMedia.innerHTML = '';
  lightboxOpen = false;
  if (cur >= 0 && SL[cur].videoSlide) selectVideo(activeVidIdx, true);
}
lbPrev.addEventListener('click', e => {
  e.stopPropagation();
  const len = lbGroup === 'photo' ? PHOTO_DATA.length : VIDEOS.length;
  lbIndex = (lbIndex - 1 + len) % len;
  renderLightbox();
});
lbNext.addEventListener('click', e => {
  e.stopPropagation();
  const len = lbGroup === 'photo' ? PHOTO_DATA.length : VIDEOS.length;
  lbIndex = (lbIndex + 1) % len;
  renderLightbox();
});
document.getElementById('lb-close').addEventListener('click', e => { e.stopPropagation(); closeLightbox(); });
lbEl.addEventListener('click', e => { if (e.target === lbEl) closeLightbox(); });

function handleBoardClick(boardId) {
  const b = BOARDS[boardId]; if (!b) return;
  if (b.meta.type === 'photo') openPhotoLightbox(boardId);
  else if (b.meta.type === 'videoSelect') selectVideo(b.meta.vidIdx, true);
  else if (b.meta.type === 'video') openVideoLightbox(activeVidIdx);
}

// Slide 08 video toolbar controls
const vidBtns = [...document.querySelectorAll('[data-vpick]')];
const vidPlayBtn = document.getElementById('vidPlay');
const vidMuteBtn = document.getElementById('vidMute');
const vidExpandBtn = document.getElementById('vidExpand');
const vidTitleEl = document.getElementById('vidTitle');
const vidSubEl = document.getElementById('vidSub');

function updateVideoUI() {
  const v = VIDEOS[activeVidIdx];
  vidBtns.forEach(b => b.classList.toggle('on', +b.dataset.vpick === activeVidIdx));
  if (vidTitleEl) vidTitleEl.textContent = v.title;
  if (vidSubEl) vidSubEl.textContent = v.sub;
  if (vidPlayBtn) vidPlayBtn.textContent = v.el.paused ? '▶ Putar' : '❚❚ Jeda';
  if (vidMuteBtn) vidMuteBtn.textContent = v.el.muted ? '🔇 Bisu' : '🔊 Suara';
}
vidBtns.forEach(btn => btn.addEventListener('click', e => { e.stopPropagation(); selectVideo(+btn.dataset.vpick, true); }));
vidPlayBtn?.addEventListener('click', e => {
  e.stopPropagation();
  const v = VIDEOS[activeVidIdx].el;
  if (v.paused) v.play().catch(() => {}); else v.pause();
  updateVideoUI();
});
vidMuteBtn?.addEventListener('click', e => {
  e.stopPropagation();
  const v = VIDEOS[activeVidIdx].el;
  v.muted = !v.muted;
  updateVideoUI();
});
vidExpandBtn?.addEventListener('click', e => { e.stopPropagation(); openVideoLightbox(activeVidIdx); });

// Slide 10 specimen inset photo click
document.getElementById('siganusInset')?.addEventListener('click', e => { e.stopPropagation(); openPhotoLightbox('img4'); });

// Slide 06 & 07 quick-inspect buttons
document.querySelectorAll('[data-open-photo]').forEach(btn => {
  btn.addEventListener('click', e => { e.stopPropagation(); openPhotoLightbox(btn.dataset.openPhoto); });
});

/* =========================================================
   3D PINNED LABELS
   ========================================================= */
const tagsEl = document.getElementById('tags');
let liveTags = [];
function clearTags() { for (const tg of liveTags) { tg.el.classList.remove('in'); const el = tg.el; setTimeout(() => el.remove(), 800); } liveTags = []; }
function makeTags(i) {
  clearTags();
  (SL[i].tags || []).forEach((cfg, k) => {
    const el = document.createElement('div'); el.className = 'tag' + (cfg.align === 'c' ? ' c' : '');
    const dx = cfg.dx ?? 0, dy = cfg.dy ?? 60, len = Math.hypot(dx, dy), ang = Math.atan2(dy, dx) * 180 / Math.PI;
    const tx = cfg.align === 'c' ? '-50%' : (dx < 0 ? '-100%' : '0'), ty = dy < 0 ? '-100%' : '0';
    el.innerHTML = (cfg.nodot ? '' : '<div class="dot"></div>') + (len > 1 && !cfg.nodot ? `<div class="ln" style="width:${len}px;transform:rotate(${ang}deg)"></div>` : '') +
      `<div class="lb${cfg.clickBoard ? ' clickable' : ''}" style="left:${dx}px;top:${dy}px;transform:translate(${tx},${ty})">${cfg.html}</div>`;
    if (cfg.clickBoard) {
      el.querySelector('.lb').addEventListener('click', e => { e.stopPropagation(); handleBoardClick(cfg.clickBoard); });
    }
    tagsEl.appendChild(el);
    const tg = { el, cfg, world: cfg.world ? new V3(...cfg.world) : null };
    liveTags.push(tg);
    setTimeout(() => { if (liveTags.includes(tg)) el.classList.add('in'); }, 1400 + k * 90);
  });
}
const _v = new V3();
function updTags() {
  for (const tg of liveTags) {
    if (tg.world) _v.copy(tg.world);
    else if (tg.cfg.sp) _v.set(...(tg.cfg.at || [0, 0, 0])).applyMatrix4(HEROES[tg.cfg.sp].matrix);
    else if (tg.cfg.board && BOARDS[tg.cfg.board]) _v.set(...(tg.cfg.at || [0, 0, 0])).applyMatrix4(BOARDS[tg.cfg.board].grp.matrixWorld);
    else if (tg.cfg.jaw && JAWS[tg.cfg.jaw]) _v.set(...(tg.cfg.at || [0, 0, 0])).applyMatrix4(JAWS[tg.cfg.jaw].root.matrixWorld);
    else if (tg.cfg.school) _v.copy(SCHOOL.pos);
    _v.project(camera);
    tg.el.style.transform = `translate(${((_v.x + 1) / 2 * 1920).toFixed(1)}px,${((1 - _v.y) / 2 * 1080).toFixed(1)}px)`;
    tg.el.style.visibility = _v.z < 1 ? 'visible' : 'hidden';
  }
}

/* =========================================================
   SLIDE 15: INTERACTIVE W = aL^b SLIDER
   ========================================================= */
const bs = document.getElementById('bslider'), bval = document.getElementById('bval'), bmode = document.getElementById('bmode'), plot = document.getElementById('plot');
function curve(b, a = 0.012) {
  let d = '';
  for (let L = 0; L <= 30; L += 0.5) {
    const W = a * Math.pow(L, b);
    const x = 50 + L / 30 * 650, y = 195 - Math.min(W / 950, 1.1) * 175;
    d += (L ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
  }
  return d;
}
function drawPlot() {
  const b = parseFloat(bs.value); bval.textContent = b.toFixed(2);
  const col = b < 2.95 ? '#ff8c6b' : b > 3.05 ? '#a5e684' : '#7ee3f7';
  plot.innerHTML = `<defs><clipPath id="cp"><rect x="50" y="0" width="660" height="198"/></clipPath></defs>
    <line x1="50" y1="195" x2="705" y2="195" stroke="rgba(255,255,255,.35)"/><line x1="50" y1="8" x2="50" y2="195" stroke="rgba(255,255,255,.35)"/>
    <text x="705" y="216" fill="#8eaab8" font-family="JetBrains Mono" font-size="13" text-anchor="end">panjang L (cm)</text>
    <text x="58" y="18" fill="#8eaab8" font-family="JetBrains Mono" font-size="13">berat W (g)</text>
    <g clip-path="url(#cp)"><path d="${curve(2.6)}" stroke="rgba(255,140,107,.28)" fill="none" stroke-width="1.8" stroke-dasharray="5 6"/>
    <path d="${curve(3)}" stroke="rgba(126,227,247,.32)" fill="none" stroke-width="1.8" stroke-dasharray="5 6"/>
    <path d="${curve(3.4)}" stroke="rgba(165,230,132,.28)" fill="none" stroke-width="1.8" stroke-dasharray="5 6"/>
    <path d="${curve(b)}" stroke="${col}" fill="none" stroke-width="3.6" stroke-linecap="round"/></g>`;
  bmode.innerHTML = b < 2.95 ? '<span style="color:#ff8c6b">Alometrik negatif</span> — tubuh ikan cenderung makin ramping'
    : b > 3.05 ? '<span style="color:#a5e684">Alometrik positif</span> — tubuh ikan cenderung makin gemuk'
    : '<span style="color:#7ee3f7">Isometrik</span> — berat dan panjang tumbuh seimbang';
  HEROES.lethrinus.mesh.material.uniforms.uGirth.value = 1 + (b - 3) * 0.62;
}
bs.addEventListener('input', drawPlot); drawPlot();
bs.addEventListener('change', () => bs.blur());
['pointerdown', 'click', 'keydown'].forEach(ev => bs.addEventListener(ev, e => e.stopPropagation()));

/* =========================================================
   PROCEDURAL OCEAN AUDIO
   ========================================================= */
let actx = null, lp = null, ng = null, nbuf = null, muted = false, nextBlip = 3;
function initAudio() {
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    const len = actx.sampleRate * 6; nbuf = actx.createBuffer(2, len, actx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = nbuf.getChannelData(ch); let last = 0;
      for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.2; }
      const f = 2000; for (let i = 0; i < f; i++) { const k = i / f; d[i] = d[i] * k + d[len - f + i] * (1 - k); }
    }
    const src = actx.createBufferSource(); src.buffer = nbuf; src.loop = true;
    lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    ng = actx.createGain(); ng.gain.value = 0;
    src.connect(lp).connect(ng).connect(actx.destination); src.start();
  } catch (e) { actx = null; }
}
function blip() {
  if (!actx || muted) return; const t0 = actx.currentTime;
  for (let k = 0; k < 1 + Math.floor(Math.random() * 3); k++) {
    const o = actx.createOscillator(), g = actx.createGain(), st = t0 + k * rr(0.06, 0.16), f = rr(280, 600);
    o.type = 'sine'; o.frequency.setValueAtTime(f, st); o.frequency.exponentialRampToValueAtTime(f * 2.6, st + 0.07);
    g.gain.setValueAtTime(0, st); g.gain.linearRampToValueAtTime(0.032, st + 0.01); g.gain.exponentialRampToValueAtTime(0.0005, st + 0.1);
    o.connect(g).connect(actx.destination); o.start(st); o.stop(st + 0.12);
  }
}
function splash(down) {
  if (!actx || muted) return; const t0 = actx.currentTime;
  const s = actx.createBufferSource(); s.buffer = nbuf; const bp = actx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.setValueAtTime(down ? 1400 : 700, t0); bp.frequency.exponentialRampToValueAtTime(down ? 300 : 1600, t0 + 1.2); bp.Q.value = 0.7;
  const g = actx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.5, t0 + 0.08); g.gain.exponentialRampToValueAtTime(0.001, t0 + 1.4);
  s.connect(bp).connect(g).connect(actx.destination); s.start(t0, Math.random() * 3); s.stop(t0 + 1.5);
}
function updAudio(dt, t, u) {
  if (!actx) return; const now = actx.currentTime;
  const videoUnmuted = cur >= 0 && SL[cur].videoSlide && !VIDEOS[activeVidIdx].el.muted;
  lp.frequency.setTargetAtTime(lerp(1100, 330, u), now, 0.4);
  const swell = 0.33 + 0.22 * Math.sin(t * 0.45) + 0.1 * Math.sin(t * 1.27);
  ng.gain.setTargetAtTime((muted || videoUnmuted) ? 0 : lerp(swell, 0.56, u) * 0.5, now, 0.3);
  if (u > 0.5 && !videoUnmuted) { nextBlip -= dt; if (nextBlip < 0) { blip(); nextBlip = rr(2.8, 6.5); } }
}

/* =========================================================
   NAVIGATION, FULLSCREEN & HUD
   ========================================================= */
const slides = [...document.querySelectorAll('.slide')];
const numEl = document.getElementById('num'), progEl = document.getElementById('prog'), autoTag = document.getElementById('autoTag');
const notesEl = document.getElementById('notes'), helpEl = document.getElementById('help'), gridEl = document.getElementById('grid');
const startEl = document.getElementById('start'), topbar = document.getElementById('topbar');
const depthEl = document.getElementById('depth'), dval = document.getElementById('dval'), dlabel = document.getElementById('dlabel'), dmark = document.getElementById('dmark');
const fsBtn = document.getElementById('btnFs'), gridBtn = document.getElementById('btnGrid'), muteBtn = document.getElementById('btnMute'), notesBtn = document.getElementById('btnNotes');

let cur = -1, started = false, autoplay = false, slideT = 0;
const pad = n => String(n).padStart(2, '0');
gridEl.innerHTML = slides.map((s, i) => `<div class="c" data-i="${i}"><i>${pad(i + 1)}</i><b>${s.dataset.title}</b></div>`).join('');
gridEl.addEventListener('click', e => { const c = e.target.closest('.c'); if (c) { go(+c.dataset.i); gridEl.classList.remove('on'); } });

function go(i) {
  i = clamp(i, 0, N - 1); if (i === cur) return;
  const prev = cur; cur = i; slideT = 0;
  slides.forEach((s, k) => s.classList.toggle('on', k === i));
  const sl = SL[i], seq = prev === i - 1;
  goCam(sl.shot, seq ? sl.via : null, seq ? sl.dur : null);
  applyActors(i); makeTags(i);
  numEl.textContent = `${pad(i + 1)} / ${pad(N)}`;
  progEl.style.width = ((i + 1) / N * 100) + '%';
  notesEl.innerHTML = `<small>${pad(i + 1)} · ${slides[i].dataset.title.toUpperCase()}</small>${sl.notes || ''}${i < N - 1 ? `<div class="nx">berikutnya → ${slides[i + 1].dataset.title}</div>` : ''}`;
  [...gridEl.children].forEach((c, k) => c.classList.toggle('on', k === i));
}
const next = () => go(cur + 1), prev = () => go(cur - 1);

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}
document.addEventListener('fullscreenchange', () => {
  const on = Boolean(document.fullscreenElement);
  fsBtn?.classList.toggle('active', on);
  if (fsBtn) fsBtn.title = on ? 'Keluar layar penuh (F)' : 'Layar penuh (F)';
  setTimeout(resize, 60);
});

function begin() {
  if (started) return;
  started = true;
  startEl.classList.add('gone');
  topbar.classList.add('on');
  initAudio();
  selectVideo(0, false);
  go(0);
}
startEl.addEventListener('click', e => { e.stopPropagation(); if (ready) begin(); });

stage.addEventListener('mousemove', checkBoardHover);
stage.addEventListener('click', e => {
  if (lightboxOpen) return;
  if (!started) { if (ready) begin(); return; }
  if (e.target.closest('.ia, .dock, #topbar, .inset-photo, .lb.clickable')) return;
  const hitId = checkBoardHover(e);
  if (hitId) { handleBoardClick(hitId); return; }
  next();
});

fsBtn?.addEventListener('click', e => { e.stopPropagation(); toggleFullscreen(); });
gridBtn?.addEventListener('click', e => { e.stopPropagation(); gridEl.classList.toggle('on'); });
notesBtn?.addEventListener('click', e => { e.stopPropagation(); notesEl.classList.toggle('on'); notesBtn.classList.toggle('active', notesEl.classList.contains('on')); });
muteBtn?.addEventListener('click', e => {
  e.stopPropagation(); muted = !muted;
  muteBtn.classList.toggle('active', muted);
  muteBtn.querySelector('span').textContent = muted ? 'Mati' : 'Suara';
});

function toggleAuto() { autoplay = !autoplay; autoTag.classList.toggle('on', autoplay); slideT = 0; }
window.addEventListener('keydown', e => {
  if (e.target === bs) return;
  const k = e.key;
  if (lightboxOpen) {
    if (k === 'Escape') closeLightbox();
    else if (k === 'ArrowRight') lbNext.click();
    else if (k === 'ArrowLeft') lbPrev.click();
    return;
  }
  if (!started) {
    if ([' ', 'Enter', 'ArrowRight'].includes(k) && ready) begin();
    if ((k === 'a' || k === 'A') && ready) { begin(); toggleAuto(); }
    return;
  }
  if (['ArrowRight', ' ', 'PageDown', 'Enter'].includes(k)) { e.preventDefault(); next(); }
  else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(k)) { e.preventDefault(); prev(); }
  else if (k === 'Home') go(0); else if (k === 'End') go(N - 1);
  else if (k === 'a' || k === 'A') toggleAuto();
  else if (k === '?' || k === '/') helpEl.classList.toggle('on');
  else if (k === 'g' || k === 'G') gridEl.classList.toggle('on');
  else if (k === 'n' || k === 'N') { notesEl.classList.toggle('on'); notesBtn?.classList.toggle('active', notesEl.classList.contains('on')); }
  else if (k === 'm' || k === 'M') { muted = !muted; muteBtn?.classList.toggle('active', muted); }
  else if (k === 'f' || k === 'F') toggleFullscreen();
  else if (k === 'Escape') { helpEl.classList.remove('on'); gridEl.classList.remove('on'); }
});

let tx0 = null;
stage.addEventListener('touchstart', e => { tx0 = e.touches[0].clientX; }, { passive: true });
stage.addEventListener('touchend', e => {
  if (tx0 === null || lightboxOpen) return;
  const dx = e.changedTouches[0].clientX - tx0;
  if (Math.abs(dx) > 50) { dx < 0 ? next() : prev(); }
  tx0 = null;
});

let idleT;
window.addEventListener('mousemove', () => {
  document.body.classList.remove('idle');
  clearTimeout(idleT);
  idleT = setTimeout(() => { if (!lightboxOpen) document.body.classList.add('idle'); }, 3000);
});

function resize() {
  const W = window.innerWidth, H = window.innerHeight;
  const s = Math.min(W / 1920, H / 1080), w = Math.round(1920 * s), h = Math.round(1080 * s);
  Object.assign(stage.style, { width: w + 'px', height: h + 'px', left: Math.round((W - w) / 2) + 'px', top: Math.round((H - h) / 2) + 'px' });
  ui.style.transform = `scale(${s})`;
  renderer.setSize(w, h, false);
  camera.aspect = 16 / 9; camera.updateProjectionMatrix();
  ptScale.value = h * renderer.getPixelRatio() / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
}
window.addEventListener('resize', resize);
new ResizeObserver(resize).observe(document.body);
resize();

/* =========================================================
   MAIN RENDER LOOP
   ========================================================= */
const FOG_A = new C(0.80, 0.86, 0.88), FOG_U1 = new C(0.05, 0.36, 0.48), FOG_U2 = new C(0.01, 0.13, 0.24), fogTmp = new C();
const HEMI_A = new C(0xdff2ff), HEMI_U = new C(0.55, 0.85, 0.95), GND_A = new C(0x8a7a5a), GND_U = new C(0.12, 0.32, 0.42);
let last = performance.now(), wasUnder = false, ambBub = 0, ready = false;

function tick(now) {
  const dt = Math.min((now - last) / 1000, 0.05); last = now;
  const t = (U.time.value += dt);
  updCam(dt, t);
  const cy = camera.position.y, u = sstep(0.25, -0.25, cy), dk = sstep(0, -18, cy);
  U.under.value = u;
  fogTmp.copy(FOG_U1).lerp(FOG_U2, dk); scene.fog.color.copy(FOG_A).lerp(fogTmp, u);
  scene.fog.density = lerp(0.0016, lerp(0.032, 0.048, dk), u);
  U.underCol.value.copy(scene.fog.color);
  U.amb.value.setRGB(lerp(0.42, 0.28, u), lerp(0.48, 0.48, u), lerp(0.55, 0.58, u));
  U.sunCol.value.setRGB(lerp(1, 0.58, u), lerp(0.93, 0.84, u), lerp(0.8, 0.92, u));
  U.caus.value = lerp(0.5, 0.95, u) * (1 - dk * 0.4);
  hemi.color.copy(HEMI_A).lerp(HEMI_U, u); hemi.groundColor.copy(GND_A).lerp(GND_U, u); hemi.intensity = lerp(0.9, 0.78, u) * Math.PI;
  dirL.color.setRGB(lerp(1, 0.62, u), lerp(0.94, 0.86, u), lerp(0.85, 0.96, u)); dirL.intensity = lerp(1.05, 0.58, u) * Math.PI;
  sky.position.copy(camera.position);
  water.position.set(Math.round(camera.position.x / 10) * 10, 0, Math.round(camera.position.z / 10) * 10);
  snow.material.uniforms.uCam.value.copy(camera.position);
  const ro = u > 0.5 ? 7 : 3; bubbles.renderOrder = ro; snow.renderOrder = ro;
  for (const r of rays) r.rotation.y = Math.atan2(camera.position.x - r.position.x, camera.position.z - r.position.z);
  for (const b of boats) { b.g.position.y = 0.12 + Math.sin(t * 1.1 + b.seed) * 0.08; b.g.rotation.z = Math.sin(t * 0.9 + b.seed) * 0.04; }
  for (const c of CLOUDS) {
    c.g.position.x = c.baseX + Math.sin(t * 0.012 * c.speed + c.seed) * 28;
    c.g.lookAt(camera.position.x, c.g.position.y, camera.position.z);
    c.g.visible = u < 0.85;
  }

  const isUnder = cy < 0;
  if (isUnder !== wasUnder && started) {
    const f = new V3(); camera.getWorldDirection(f);
    spawnBubble(camera.position.clone().addScaledVector(f, 2.5).add(new V3(0, isUnder ? -0.8 : -1.2, 0)), 2.2, isUnder ? 160 : 60);
    splash(isUnder);
  }
  wasUnder = isUnder;
  if (u > 0.5) {
    ambBub -= dt;
    if (ambBub < 0) {
      ambBub = rr(0.3, 0.9);
      const f = new V3(); camera.getWorldDirection(f);
      const p = camera.position.clone().addScaledVector(f, rr(6, 16)).add(new V3(rr(-6, 6), 0, rr(-6, 6)));
      p.y = terrainH(p.x, p.z) + 0.3; spawnBubble(p, 0.15, 1 + Math.floor(R() * 4));
    }
  }
  for (let i = 0; i < NB; i++) {
    if (bLife[i] <= 0) continue;
    bLife[i] -= dt / 3.2; bPos[i * 3] += (bVel[i * 3] + Math.sin(t * 3 + i) * 0.25) * dt; bPos[i * 3 + 1] += bVel[i * 3 + 1] * dt; bPos[i * 3 + 2] += (bVel[i * 3 + 2] + Math.cos(t * 2.6 + i) * 0.25) * dt;
    if (bPos[i * 3 + 1] > -0.05) bLife[i] = 0;
  }
  bGeo.attributes.position.needsUpdate = true; bGeo.attributes.aLife.needsUpdate = true;

  updAmbient(t); updHeroes(dt, t); updBoards(dt, t); updJaws(dt, t); updWhalesAndSplash(dt, t); updTags(); updAudio(dt, t, u);

  depthEl.classList.toggle('on', started && !(cur >= 0 && (SL[cur].boards?.length > 0 || SL[cur].jaws?.length > 0)));
  const dm = cy; dlabel.textContent = dm < 0 ? 'KEDALAMAN' : 'KETINGGIAN';
  dval.textContent = (dm < 0 ? '−' : '+') + Math.abs(dm).toFixed(dm < 0 ? 1 : 0) + ' m';
  dmark.style.top = (clamp(50 - (dm >= 0 ? Math.min(dm / 120, 1) * 50 : Math.max(dm / 20, -1) * 50), 0, 100)) + '%';

  if (started && !lightboxOpen) {
    slideT += dt;
    if (autoplay && cam.t >= 1 && slideT > (SL[cur].auto || 10)) { if (cur < N - 1) next(); else toggleAuto(); }
  }
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);
ready = true;
document.getElementById('startHint').textContent = 'klik untuk mulai · → maju · F layar penuh · ? bantuan';
