"""The menu music for n8n Battle Bots: seamless rock loops with a steampunk edge.
Same instruments and riffs as the trailer score (distorted double-tracked guitar, bass, drums),
plus clockwork ticks, an anvil, a steam whistle and a hiss of steam.

  python3 tools/music/menu_loop.py          ->  both tracks   (needs numpy, scipy, ffmpeg)
  python3 tools/music/menu_loop.py iron     ->  public/audio/menu-iron.mp3     "Iron Strut", 150 bpm, in E
  python3 tools/music/menu_loop.py boiler   ->  public/audio/menu-boiler.mp3   "Boiler Room", 132 bpm, in A

Each loop is 16 bars. We render it three times over so every tail and echo is in place, keep the
middle copy plus half a second either side, and music.js loops between those two points.
"""
import sys
SONGS = {'iron': 150, 'boiler': 132}
if len(sys.argv) < 2:
    import subprocess as sp
    for name in SONGS: sp.run([sys.executable, __file__, name], check=True)
    raise SystemExit
SONG = sys.argv[1]
import subprocess, os
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
from scipy.io import wavfile

SR = 44100
BPM = SONGS[SONG]
B = 60 / BPM            # beat = 0.4 s
BARS = 16
LOOP = BARS * 4 * B     # 25.6 s at 150 bpm, 29.1 s at 132
PAD = 0.5
DUR = 3 * LOOP + 2.0
N = int(SR * DUR)
OFF = 0.0
rng = np.random.default_rng(7)
L = np.zeros(N); R = np.zeros(N)

def bt(b): return OFF + b * B                      # beat -> seconds
def idx(t): return int(t * SR)
def filt(x, kind, f, order=2):
    return sosfilt(butter(order, f, kind, fs=SR, output='sos'), x)

def add(sig, t, gain=1.0, pan=0.0):
    i = idx(t)
    if i >= N: return
    s = sig[:N - i] * gain
    L[i:i + len(s)] += s * np.sqrt(0.5 * (1 - pan))
    R[i:i + len(s)] += s * np.sqrt(0.5 * (1 + pan))

# ---------- drums ----------
def kick():
    n = int(0.35 * SR); t = np.arange(n) / SR
    f = 48 + 110 * np.exp(-t * 28)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 9)
    click = filt(rng.standard_normal(n), 'highpass', 2500) * np.exp(-t * 300) * 0.35
    return np.tanh((body + click) * 1.8) * 0.9

def snare():
    n = int(0.3 * SR); t = np.arange(n) / SR
    tone = np.sin(2 * np.pi * 185 * t) * np.exp(-t * 25) * 0.6
    nz = filt(rng.standard_normal(n), 'bandpass', [1200, 8000]) * np.exp(-t * 14)
    return np.tanh((tone + nz) * 1.5) * 0.75

def hat(open_=False):
    n = int((0.25 if open_ else 0.06) * SR); t = np.arange(n) / SR
    return filt(rng.standard_normal(n), 'highpass', 7000) * np.exp(-t * (12 if open_ else 70)) * 0.25

def crash(length=2.5):
    n = int(length * SR); t = np.arange(n) / SR
    x = filt(rng.standard_normal(n), 'highpass', 3500) * np.exp(-t * 2.2)
    return x * 0.35

def tom(f0):
    n = int(0.4 * SR); t = np.arange(n) / SR
    f = f0 * (1 + 0.6 * np.exp(-t * 20))
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 8) * 0.7

K, S = kick(), snare()
HC, HO = hat(), hat(True)

# room reverb for snare / toms bus
ir_n = int(0.9 * SR)
IR = rng.standard_normal(ir_n) * np.exp(-np.arange(ir_n) / SR * 6)
IR = filt(IR, 'lowpass', 6000); IR /= np.abs(IR).sum() / 6
verbL = np.zeros(N); verbR = np.zeros(N)
def add_verb(sig, t, gain, pan=0.0):
    add(sig, t, gain, pan)
    i = idx(t); s = sig[:N - i] * gain * 0.35
    verbL[i:i + len(s)] += s; verbR[i:i + len(s)] += s

# ---------- guitar ----------
E2 = 82.41
def note_hz(semi): return E2 * 2 ** (semi / 12)

def power_chord(semi, dur, mute=False, detune=0.0, seed=0):
    n = int(dur * SR); t = np.arange(n) / SR
    r = np.random.default_rng(seed)
    x = np.zeros(n)
    for interval, amp in ((0, 1.0), (7, 0.8), (12, 0.6)):
        f = note_hz(semi + interval) * (1 + detune)
        ph = r.uniform(0, 1)
        saw = 2 * ((f * t + ph) % 1) - 1
        x += saw * amp
    x = filt(x, 'lowpass', 1400 if mute else 4500)
    x = np.tanh(x * (6 if mute else 9))                 # amp distortion
    x = filt(x, 'highpass', 90)
    x = filt(x, 'lowpass', 2200 if mute else 5200, 4)    # cab
    x = filt(x, 'bandstop', [380, 520])                  # scoop mids a touch
    if mute:
        env = np.exp(-t * 18)
    else:
        env = np.minimum(1, t / 0.004) * np.exp(-t * 0.6)
    rel = int(0.012 * SR)
    env[-rel:] *= np.linspace(1, 0, rel)
    return x * env * 0.32

def bass_note(semi, dur):
    n = int(dur * SR); t = np.arange(n) / SR
    f = note_hz(semi) / 2
    x = np.sin(2 * np.pi * f * t) + 0.35 * (2 * ((f * t) % 1) - 1)
    x = np.tanh(filt(x, 'lowpass', 900) * 2)
    env = np.minimum(1, t / 0.005); env[-int(0.01 * SR):] *= np.linspace(1, 0, int(0.01 * SR))
    return x * env * 0.38

gcache = {}
def guitar(semi, t, dur, mute=False, gain=1.0):
    for side, det, seed, pan in ((0, -0.0015, 1, -0.75), (1, 0.0018, 2, 0.75)):
        key = (semi, round(dur, 3), mute, side)
        if key not in gcache:
            gcache[key] = power_chord(semi, dur, mute, det, seed)
        add(gcache[key], t + side * 0.008, gain, pan)

# riff: list of (semitone above E2, eighth-notes length, muted)
RIFF_A = [(0,1,1),(0,1,1),(0,1,1),(3,1,0),(0,1,1),(0,1,1),(5,1,0),(6,1,0),
          (0,1,1),(0,1,1),(0,1,1),(3,1,0),(0,1,1),(10,1,0),(8,1,0),(7,1,0)]   # 2 bars
RIFF_B = [(0,1,1),(0,1,1),(12,2,0),(0,1,1),(0,1,1),(10,2,0),
          (0,1,1),(0,1,1),(8,2,0),(7,2,0),(5,2,0)]                           # 2 bars

def play_riff(riff, start_beat, gain=1.0, with_bass=True):
    b = start_beat
    for semi, eighths, mute in riff:
        d = eighths * B / 2
        guitar(semi, bt(b), d * 0.95, bool(mute), gain)
        if with_bass:
            add(bass_note(semi, d * 0.9), bt(b), 1.0)
        b += eighths / 2
    return b

def beat_drums(b0, bars, style='full'):
    for bar in range(bars):
        base = b0 + bar * 4
        for e in range(8):                       # eighths
            b = base + e / 2
            if style == 'half':
                if e in (0, 5): add(K, bt(b))
                if e == 4: add_verb(S, bt(b), 1.0)
                add(HC, bt(b), 0.8, 0.3)
            elif style == 'full':
                if e in (0, 3, 4 if False else 99, 5) or e == 0: add(K, bt(b))
                if e in (2, 6): add_verb(S, bt(b), 1.0)
                add(HO if e % 2 else HC, bt(b), 0.7 if e % 2 else 0.9, 0.3)
            elif style == 'drive':               # double kick 16ths, snare 2 and 4
                for s in range(2):
                    add(K, bt(b + s / 4), 0.75)
                if e in (2, 6): add_verb(S, bt(b), 1.1)
                add(HC, bt(b), 0.9, 0.3)



# ---------- steampunk ----------
def tick(gain=1.0):
    n = int(0.03 * SR); t = np.arange(n) / SR
    return filt(rng.standard_normal(n), 'bandpass', [2500, 6000]) * np.exp(-t * 220) * 0.3 * gain
TICK = tick()
def anvil():
    n = int(1.2 * SR); t = np.arange(n) / SR; x = np.zeros(n)
    for ratio, amp, dec in ((1, 1, 4), (2.76, 0.6, 6), (5.4, 0.35, 9), (8.93, 0.2, 12)):
        x += np.sin(2 * np.pi * 523 * ratio * t) * amp * np.exp(-t * dec)
    x += filt(rng.standard_normal(n), 'highpass', 3000) * np.exp(-t * 60) * 0.6
    return x * 0.16
ANVIL = anvil()
def whistle(dur=1.4):
    n = int(dur * SR); t = np.arange(n) / SR
    env = np.minimum(1, t / 0.08) * np.minimum(1, (dur - t) / 0.25)
    bend = 1 + 0.03 * np.minimum(1, t / 0.15)
    x = sum(np.sin(2 * np.pi * np.cumsum(np.full(n, f) * bend) / SR) * a for f, a in ((880, 1), (1108, 0.7), (1318, 0.5)))
    breath = filt(rng.standard_normal(n), 'bandpass', [900, 4000]) * 0.5
    return (x * 0.5 + breath) * env * 0.1
def steam(dur=0.9):
    n = int(dur * SR); t = np.arange(n) / SR
    env = np.minimum(1, t / 0.05) * np.exp(-t * 3.5)
    return filt(rng.standard_normal(n), 'highpass', 2500) * env * 0.22
def drone(semi, t, dur, gain=0.6):
    n = int(dur * SR); tt = np.arange(n) / SR; f = note_hz(semi) / 2
    x = sum(2 * ((f * k * tt) % 1) - 1 for k in (1, 1.004, 0.997))
    x = filt(np.tanh(filt(x, 'lowpass', 600) * 3), 'lowpass', 900)
    env = np.minimum(1, tt / 0.4) * np.minimum(1, (dur - tt) / 0.3)
    add(x * env * 0.18 * gain, t, 1.0, -0.2); add(x * env * 0.18 * gain, t + 0.01, 1.0, 0.2)

def bar(n): return n * 4 * B
def period_iron(t0):
    """Iron Strut: one 16-bar pass, starting at t0. The noise restarts each pass, so every pass is identical."""
    global OFF, rng
    rng = np.random.default_rng(11)
    def drums(b0, bars, style):
        global OFF
        keep = OFF; OFF = t0 + bar(b0); beat_drums(0, bars, style); OFF = keep
    def riff(b0, r, gain=1.0):
        global OFF
        keep = OFF; OFF = t0 + bar(b0); play_riff(r, 0, gain); OFF = keep
    # bars 0-3: the main riff, a strutting beat
    add(crash(2.5), t0, 0.6); drums(0, 4, 'full'); riff(0, RIFF_A, 0.8); riff(2, RIFF_A, 0.8)
    # bars 4-7: the second riff, driving
    add(crash(2.5), t0 + bar(4), 0.6); drums(4, 4, 'drive'); riff(4, RIFF_B, 0.85); riff(6, RIFF_B, 0.85)
    for b in (5, 7): add(ANVIL, t0 + bar(b) + 3 * B, 0.9, 0.35)
    # bars 8-11: the engine room: half time, muted chugs, clockwork, a steam whistle
    add(whistle(), t0 + bar(8), 1.0, -0.3); add(steam(), t0 + bar(8) + 0.05, 1.0, 0.4)
    drone(0, t0 + bar(8), bar(4), 0.8)
    drums(8, 4, 'half')
    for i in range(4 * 4 * 4):                       # sixteenths: the clockwork
        add(TICK, t0 + bar(8) + i * B / 4, 0.9 if i % 4 == 0 else 0.45, 0.5 if i % 2 else -0.5)
    for i in range(4 * 8):                           # eighths: chugging gears
        tt = t0 + bar(8) + i * B / 2
        guitar([0, 0, 3, 0, 5, 0, 3, 1][i % 8], tt, B / 2 * 0.9, True, 0.55)
        if i % 2 == 0: add(bass_note(0, B * 0.9), tt, 0.7)
    for b in (9, 11): add(ANVIL, t0 + bar(b) + 2 * B, 1.0, -0.35); add(ANVIL, t0 + bar(b) + 3.5 * B, 0.7, 0.35)
    add(steam(1.4), t0 + bar(11) + 2 * B, 1.0, -0.4)
    for i in range(8): add_verb(S, t0 + bar(11) + 2 * B + i * B / 4, 0.45 + i * 0.06)
    # bars 12-15: the main riff again, harder, and a fill back to the top
    add(crash(2.5), t0 + bar(12), 0.7); drums(12, 3, 'drive'); riff(12, RIFF_A, 0.9); riff(14, RIFF_B, 0.9)
    drums(15, 1, 'half')
    for i, f in enumerate([200, 170, 140, 110]): add_verb(tom(f), t0 + bar(16) - 0.8 + i * 0.2, 0.8, -0.3 + i * 0.2)

# ---------- Boiler Room ----------
# a galloping riff in A (an eighth and two sixteenths), big open chords for the chorus, pistons and pressure
RIFF_C = [(5,1,1),(5,.5,1),(5,.5,1),(5,1,1),(5,.5,1),(5,.5,1),(8,2,0),(7,2,0),
          (5,1,1),(5,.5,1),(5,.5,1),(5,1,1),(5,.5,1),(5,.5,1),(10,1,0),(8,1,0),(7,1,0),(3,1,0)]
RIFF_D = [(5,4,0),(8,4,0),(3,4,0),(10,2,0),(12,2,0)]
def piston():
    n = int(0.25 * SR); t = np.arange(n) / SR; x = np.zeros(n)
    for ratio, amp, dec in ((1, 1, 22), (2.4, 0.5, 30), (4.1, 0.3, 40)):
        x += np.sin(2 * np.pi * 196 * ratio * t) * amp * np.exp(-t * dec)
    x += filt(rng.standard_normal(n), 'bandpass', [400, 2500]) * np.exp(-t * 45) * 0.8
    return np.tanh(x * 1.5) * 0.2
def gauge(t, dur, gain=1.0):
    """a pressure gauge climbing: a rising whine with a wobble"""
    n = int(dur * SR); tt = np.arange(n) / SR
    f = 300 * 2 ** (2.5 * tt / dur) * (1 + 0.01 * np.sin(2 * np.pi * 7 * tt))
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.3 * np.sin(4 * np.pi * np.cumsum(f) / SR)
    add(x * (tt / dur) ** 1.5 * 0.05 * gain, t, 1.0, 0.25)

def period_boiler(t0):
    """Boiler Room: one 16-bar pass, starting at t0. The noise restarts each pass, so every pass is identical."""
    global OFF, rng
    rng = np.random.default_rng(23)
    P = piston()
    def drums(b0, bars, style):
        global OFF
        keep = OFF; OFF = t0 + bar(b0); beat_drums(0, bars, style); OFF = keep
    def riff(b0, r, gain=1.0):
        global OFF
        keep = OFF; OFF = t0 + bar(b0); play_riff(r, 0, gain); OFF = keep
    # bars 0-3: the engine starts: pistons, kick and bass, a low whistle, the gallop creeping in muted
    whistle_low = whistle(1.8)[::1]
    add(whistle_low, t0, 0.8, -0.3); add(steam(1.2), t0 + 0.1, 0.9, 0.4)
    for i in range(4 * 8):
        tt = t0 + i * B / 2
        add(P, tt, 1.0 if i % 2 == 0 else 0.6, -0.4 if i % 2 else 0.4)
        if i % 2 == 0: add(K, tt, 0.9); add(bass_note(5, B * 0.9), tt, 0.7)
        if i >= 16: guitar(5, tt, B / 2 * 0.9, True, 0.3 + 0.03 * (i - 16))
    for i in range(4): add_verb(S, t0 + bar(3) + 2 * B + i * B / 2, 0.5 + i * 0.12)
    # bars 4-7: the gallop
    add(crash(2.5), t0 + bar(4), 0.7); drums(4, 4, 'drive'); riff(4, RIFF_C, 0.85); riff(6, RIFF_C, 0.85)
    for b in (5, 7): add(ANVIL, t0 + bar(b) + 3.5 * B, 0.8, -0.35)
    # bars 8-11: the chorus: big open chords, a drone underneath, pistons on the off-beats
    add(crash(3), t0 + bar(8), 0.8); drums(8, 4, 'full'); riff(8, RIFF_D, 0.95); riff(10, RIFF_D, 0.95)
    drone(5, t0 + bar(8), bar(4), 0.7)
    for i in range(4 * 4): add(P, t0 + bar(8) + i * B + B / 2, 0.7, 0.5 if i % 2 else -0.5)
    guitar(17, t0 + bar(8), bar(2) * 0.95, False, 0.35); guitar(15, t0 + bar(10), bar(2) * 0.95, False, 0.35)
    # bars 12-13: pressure builds: half time, clockwork, the gauge climbing, steam
    drums(12, 2, 'half')
    for i in range(2 * 4 * 4): add(TICK, t0 + bar(12) + i * B / 4, 0.9 if i % 4 == 0 else 0.4, 0.5 if i % 2 else -0.5)
    for i in range(2 * 8): guitar([5, 5, 8, 5, 3, 5, 6, 5][i % 8], t0 + bar(12) + i * B / 2, B / 2 * 0.9, True, 0.55)
    gauge(t0 + bar(12), bar(2), 1.0); add(steam(1.4), t0 + bar(13) + 2 * B, 1.0, -0.4)
    add(ANVIL, t0 + bar(12) + 3 * B, 1.0, 0.35); add(ANVIL, t0 + bar(13) + 3 * B, 1.0, -0.35)
    # bars 14-15: the gallop once more, and a fill back to the top
    add(crash(2.5), t0 + bar(14), 0.7); drums(14, 1, 'drive'); riff(14, RIFF_C, 0.9); drums(15, 1, 'half')
    for i, f in enumerate([220, 185, 150, 120]): add_verb(tom(f), t0 + bar(16) - 0.8 + i * 0.2, 0.8, -0.3 + i * 0.2)

PERIODS = {'iron': period_iron, 'boiler': period_boiler}
for k in range(3): PERIODS[SONG](k * LOOP)
L += fftconvolve(verbL, IR)[:N]; R += fftconvolve(verbR, IR)[:N]
mix = np.stack([L, R], 1)
mix = np.tanh(mix * 1.1)
a, b = int((LOOP - PAD) * SR), int((2 * LOOP + PAD) * SR)
out = mix[a:b]
out /= np.abs(mix[int(LOOP * SR):int(2 * LOOP * SR)]).max() / 0.89
here = os.path.dirname(os.path.abspath(__file__))
wav = os.path.join(here, f'menu-{SONG}.wav'); mp3 = os.path.join(here, '..', '..', 'public', 'audio', f'menu-{SONG}.mp3')
os.makedirs(os.path.dirname(mp3), exist_ok=True)
wavfile.write(wav, SR, (np.clip(out, -1, 1) * 32767).astype(np.int16))
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '128k', mp3], check=True)
os.remove(wav)
print(f'menu-{SONG}.mp3', round(len(out) / SR, 2), 's; loop', PAD, 'to', round(PAD + LOOP, 4))
