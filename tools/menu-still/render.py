"""Renders the start menu's background still: both bots charging each other, anime style.

  python3 tools/menu-still/render.py        ->  public/images/menu-bg.jpg   (1920x1080)

Needs the arena running (npm start, port 3000; or set ARENA_URL) and Python Playwright with Chrome.
Set THREE_LOCAL to a local three@0.170.0 folder if the CDN isn't reachable.
"""
import asyncio, os
from playwright.async_api import async_playwright

ARENA = os.environ.get('ARENA_URL', 'http://127.0.0.1:3000')
THREE = os.environ.get('THREE_LOCAL')
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'images', 'menu-bg.jpg')

PAGE = '''<!DOCTYPE html><html><head><script type="importmap">{ "imports": { "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js", "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/" } }</script>
<style>html,body{margin:0;width:1920px;height:1080px;overflow:hidden;background:#050409}
#wrap{position:absolute;inset:0;overflow:hidden} #s{position:absolute;inset:-7%;transform:rotate(-4deg) scale(1.04)}
#fx{position:absolute;inset:0;width:1920px;height:1080px}</style></head>
<body><div id="wrap"><div id="s"></div></div><canvas id="fx" width="1920" height="1080"></canvas>
<script type="module">
import * as THREE from 'three';
import { Arena3D } from '/arena3d.js';
const A = new Arena3D(document.getElementById('s'));
A.manual = true; A.setSound(false); A.controls.enabled = false; A.hype = 1; A.cheer = 1;
A.setState([0, 9].map((position) => ({ hp: 100, maxHp: 100, energy: 100, position, burn: 0, frozen: 0 })));
const [L, R] = A.robots;
// both mid-sprint with the uppercut wound up, a stride apart from the clash
for (const [B, to] of [[L, -1.15], [R, 1.15]]) { B.setWeapon('axe'); B.weaponShow = 1; B.anim = { kind: 'attack', weapon: 'axe', style: 'uppercut', t0: 0, reach: false, run: { from: B.x, to, dur: 1.0, steps: 4 } }; }
A.turnT = 0; A.turnSpeed = 1; A.playing = true; A.events = [{ t: 1e9, fn() {} }];
A.director = (cam, target) => { cam.position.set(0.4, 1.05, 6.6); target.set(0, 1.75, 0); };
// run the scene up to the frame we want, kicking up dust behind them as they go
for (let i = 0; i < 52; i++) {
  A.frame(1 / 60, true);
  if (i > 20) for (const B of [L, R]) A.smoke.emit(2, { pos: new THREE.Vector3(B.root.position.x - B.facing * 0.5, 0.1, 0), posJitter: 0.3, dir: new THREE.Vector3(-B.facing, 0.5, 0), spread: 0.5, speed: [1, 3], life: [0.5, 0.9], size: [0.3, 0.55], grow: 2.2, drag: 2.5, ramp: 'dust' });
}
// a glint where the blades are about to meet
const p = new THREE.Vector3(0, 1.7, 0.3);
A.burst(p, 'spark', 60, 5, { life: [0.3, 0.6], size: [0.03, 0.07] }); A.light(p, 0xfff0d8, 30, 600);
A.frame(1 / 60, false);
// speed lines and a streak behind each bot, drawn over the render
const g = document.getElementById('fx').getContext('2d'), W = 1920, H = 1080, cx = W / 2, cy = H * 0.5, diag = Math.hypot(W, H) / 2;
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 190; i++) {
  const a = rnd() * Math.PI * 2, r0 = diag * (0.42 + rnd() * 0.3), r1 = diag * 1.05;
  g.strokeStyle = `rgba(255,255,255,${0.05 + rnd() * 0.2})`; g.lineWidth = 1 + rnd() * 3;
  g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
}
for (const [side, col] of [[-1, '253,137,37'], [1, '160,111,246']]) {
  for (let i = 0; i < 26; i++) {
    const y = H * (0.3 + rnd() * 0.45), x0 = cx + side * W * (0.16 + rnd() * 0.08), len = W * (0.12 + rnd() * 0.25);
    const gr = g.createLinearGradient(x0, y, x0 + side * len, y); gr.addColorStop(0, `rgba(${col},${0.25 + rnd() * 0.35})`); gr.addColorStop(1, `rgba(${col},0)`);
    g.strokeStyle = gr; g.lineWidth = 1 + rnd() * 4; g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + side * len, y); g.stroke();
  }
}
window.ready = true;
</script></body></html>'''

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', args=['--use-gl=angle', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 1920, 'height': 1080})
        if THREE:
            async def three(r): await r.fulfill(path=os.path.join(THREE, r.request.url.split('three@0.170.0/')[1]), content_type='application/javascript')
            await pg.route('**/cdn.jsdelivr.net/npm/three@0.170.0/**', three)
        await pg.route('**/__menu-still.html', lambda r: r.fulfill(body=PAGE, content_type='text/html'))
        await pg.goto(ARENA + '/__menu-still.html')
        await pg.wait_for_function('() => window.ready', timeout=120000)
        os.makedirs(os.path.dirname(OUT), exist_ok=True)
        await pg.screenshot(path=OUT, type='jpeg', quality=86)
        await b.close()
    print('wrote', os.path.normpath(OUT))

asyncio.run(main())
