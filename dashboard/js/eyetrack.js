/* ─────────────────────────────────────────────────────────────
   Eye-tracking model for the DriverMonitor prototype.

   Three pieces, all dependency-free except the optional MediaPipe
   face-landmark network that is fetched from a CDN at runtime:

   • EyeModel      — the "simple eye tracking model". Takes 478 face
                     landmarks per frame and derives:
                       - eye aspect ratio (EAR) per eye → eyelid openness
                       - iris position inside the eye → eye-in-head gaze
                       - nose offset from the eye line → head yaw / pitch
                       - combined gaze angle → gaze zone (road / mirrors /
                         down at phone) → eyesClosed + gazeOff booleans
                       - PERCLOS (% eyelid closure over 60 s) + blink rate
                     Self-calibrates on the first ~1.5 s of "look at the
                     road" frames, so thresholds are relative to the driver.

   • WebcamTracker — runs MediaPipe FaceLandmarker on a <video> element
                     and pushes landmarks through EyeModel.

   • SyntheticEyes — produces the same output shape without a camera,
                     animated from the manual hazard toggles (with natural
                     blinking), so the demo runs anywhere.

   • EyeViz        — draws the landmark overlay (live) or a stylised pair
                     of eyes (synthetic) onto a canvas.

   Signs follow the DRIVER's frame: yaw > 0 = looking to their right,
   pitch > 0 = looking down. The video is shown mirrored, so a driver
   glancing right sees the gaze dot move right too.
   ───────────────────────────────────────────────────────────── */
(function (global) {
  'use strict';

  const MP_VERSION = '0.10.14';
  const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
  const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

  // MediaPipe Face Mesh indices (478-point topology, irises included).
  // EYE_A is the eye on the image's left (the driver's right eye); EYE_B the other.
  const EYE_A = { outer: 33, inner: 133, top: [159, 160, 158], bottom: [145, 144, 153], iris: 468,
    contour: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246] };
  const EYE_B = { outer: 263, inner: 362, top: [386, 387, 385], bottom: [374, 373, 380], iris: 473,
    contour: [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466] };
  const NOSE_TIP = 1;

  const DEFAULTS = {
    closedRatio: 0.6,       // EAR below 60 % of calibrated open EAR → eyelid closed
    roadYaw: 22,            // ° either side of straight ahead that still counts as "road"
    roadPitchUp: -18,       // ° (negative = up). A rear-view-mirror glance sits about here.
    roadPitchDown: 15,      // ° down. Phone / infotainment is well below this.
    irisYawGain: 120,       // ° of gaze per eye-width of iris travel
    irisPitchGain: 90,
    headYawGain: 90,        // ° per inter-ocular unit of nose-tip offset
    headPitchGain: 70,
    smoothing: 0.35,        // EMA factor per frame (1 = no smoothing)
    calibrationFrames: 45,  // ~1.5 s at 30 fps
    windowMs: 60000,        // PERCLOS / blink-rate window
  };

  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const median = arr => { const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  function zoneFor(yaw, pitch, o) {
    if (Math.abs(yaw) <= o.roadYaw && pitch >= o.roadPitchUp && pitch <= o.roadPitchDown) return 'road';
    if (pitch > o.roadPitchDown) return 'down';
    if (pitch < o.roadPitchUp) return 'up';
    return yaw < 0 ? 'left' : 'right';
  }
  const ZONE_LABEL = { road: 'Road ahead', left: 'Left mirror / window', right: 'Right mirror / passenger', down: 'Down — phone / infotainment', up: 'Up — rear-view mirror', none: 'No face' };

  /** Rolling PERCLOS + blink-rate bookkeeping shared by live and synthetic models. */
  class AttentionStats {
    constructor(windowMs) { this.windowMs = windowMs; this.hist = []; this.blinks = []; this.wasClosed = false; }
    push(t, closed) {
      this.hist.push({ t, closed });
      if (closed && !this.wasClosed) this.blinks.push(t);
      this.wasClosed = closed;
      const cut = t - this.windowMs;
      while (this.hist.length && this.hist[0].t < cut) this.hist.shift();
      while (this.blinks.length && this.blinks[0] < cut) this.blinks.shift();
      const closedN = this.hist.reduce((s, h) => s + (h.closed ? 1 : 0), 0);
      const span = Math.max(1000, t - (this.hist[0] ? this.hist[0].t : t));
      return {
        perclos: this.hist.length ? closedN / this.hist.length : 0,
        blinkRate: this.blinks.length * 60000 / Math.min(this.windowMs, span),
      };
    }
    reset() { this.hist = []; this.blinks = []; this.wasClosed = false; }
  }

  function emptyOutput() {
    return {
      faceFound: false, calibrated: false, calibProgress: 0,
      ear: { a: 0, b: 0, avg: 0 }, openness: { a: 0, b: 0 },
      eyesClosed: false, gazeOff: false,
      iris: { gx: 0, gy: 0 }, head: { yaw: 0, pitch: 0 },
      gaze: { yaw: 0, pitch: 0, zone: 'none', zoneLabel: ZONE_LABEL.none },
      perclos: 0, blinkRate: 0, fps: 0,
      geometry: null, source: 'none',
    };
  }

  /* ── EyeModel ─────────────────────────────────────────────── */
  class EyeModel {
    constructor(opts) { this.o = Object.assign({}, DEFAULTS, opts); this.stats = new AttentionStats(this.o.windowMs); this.reset(); }

    reset() {
      this.calib = null; this.samples = [];
      this.sm = null;                 // smoothed raw features
      this.stats.reset();
      this.out = emptyOutput();
      this._lastT = null; this._fps = 0;
    }
    recalibrate() { this.calib = null; this.samples = []; }

    /**
     * @param lm  array of 478 normalised landmarks ({x,y,z}) or null if no face
     * @param w,h frame size in px (to undo aspect distortion)
     * @param t   timestamp (ms)
     */
    update(lm, w, h, t) {
      const o = this.o, out = this.out;
      out.source = 'webcam';
      if (this._lastT != null) { const inst = 1000 / Math.max(1, t - this._lastT); this._fps += (inst - this._fps) * 0.1; }
      this._lastT = t; out.fps = this._fps;

      if (!lm) {
        out.faceFound = false; out.eyesClosed = false; out.gazeOff = false;
        out.gaze.zone = 'none'; out.gaze.zoneLabel = ZONE_LABEL.none; out.geometry = null;
        Object.assign(out, this.stats.push(t, false));
        return out;
      }
      out.faceFound = true;

      const P = i => ({ x: lm[i].x * w, y: lm[i].y * h });
      const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
      const mean = pts => pts.reduce((a, p) => ({ x: a.x + p.x / pts.length, y: a.y + p.y / pts.length }), { x: 0, y: 0 });

      const eye = E => {
        const outer = P(E.outer), inner = P(E.inner);
        const width = dist(outer, inner) || 1;
        let v = 0; for (let i = 0; i < 3; i++) v += dist(P(E.top[i]), P(E.bottom[i]));
        const ear = v / (3 * width);
        const iris = P(E.iris);
        const irisR = (dist(P(E.iris + 1), P(E.iris + 3)) + dist(P(E.iris + 2), P(E.iris + 4))) / 4;
        const left = outer.x < inner.x ? outer : inner, right = outer.x < inner.x ? inner : outer;
        const hx = (iris.x - left.x) / ((right.x - left.x) || 1);           // 0 = image-left corner, 1 = image-right
        const topMid = mean(E.top.map(P)), botMid = mean(E.bottom.map(P));
        const vy = (iris.y - topMid.y) / ((botMid.y - topMid.y) || 1);      // 0 = at upper lid, 1 = at lower lid
        return { ear, iris, irisR, hx, vy, width, contour: E.contour.map(P), center: mean([outer, inner]) };
      };
      const A = eye(EYE_A), B = eye(EYE_B);

      // head pose proxies from the nose tip relative to the eye line (inter-ocular units)
      const eyeMid = mean([P(EYE_A.outer), P(EYE_B.outer)]);
      const inter = dist(P(EYE_A.outer), P(EYE_B.outer)) || 1;
      const nose = P(NOSE_TIP);
      const raw = {
        ear: (A.ear + B.ear) / 2, earA: A.ear, earB: B.ear,
        hx: (A.hx + B.hx) / 2, vy: (A.vy + B.vy) / 2,
        noseX: (nose.x - eyeMid.x) / inter, noseY: (nose.y - eyeMid.y) / inter,
      };

      // exponential smoothing
      if (!this.sm) this.sm = { ...raw };
      else for (const k in raw) this.sm[k] += (raw[k] - this.sm[k]) * o.smoothing;
      const s = this.sm;

      // calibration: median of the first N frames (driver assumed to be looking at the road)
      if (!this.calib) {
        this.samples.push({ ...raw });
        out.calibProgress = this.samples.length / o.calibrationFrames;
        if (this.samples.length >= o.calibrationFrames) {
          const c = {}; for (const k in raw) c[k] = median(this.samples.map(x => x[k]));
          this.calib = c; this.samples = [];
        }
      }
      const c = this.calib;
      out.calibrated = !!c;

      // geometry for the overlay (image coordinates)
      const xs = lm.map(p => p.x * w), ys = lm.map(p => p.y * h);
      out.geometry = {
        eyes: [A, B], nose,
        box: { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) },
      };

      if (!c) {
        out.eyesClosed = false; out.gazeOff = false;
        out.gaze.zone = 'road'; out.gaze.zoneLabel = 'Calibrating…';
        out.ear = { a: s.earA, b: s.earB, avg: s.ear }; out.openness = { a: 1, b: 1 };
        Object.assign(out, this.stats.push(t, false));
        return out;
      }

      // eyelids
      out.ear = { a: s.earA, b: s.earB, avg: s.ear };
      out.openness = { a: clamp(s.earA / c.ear, 0, 1.25), b: clamp(s.earB / c.ear, 0, 1.25) };
      out.eyesClosed = s.ear < o.closedRatio * c.ear;

      // gaze — image-left is the driver's right, hence the sign flips
      out.iris = { gx: -(s.hx - c.hx), gy: s.vy - c.vy };
      out.head = { yaw: -(s.noseX - c.noseX) * o.headYawGain, pitch: (s.noseY - c.noseY) * o.headPitchGain };
      const yaw = out.head.yaw + out.iris.gx * o.irisYawGain;
      const pitch = out.head.pitch + out.iris.gy * o.irisPitchGain;
      const zone = out.eyesClosed ? (out.gaze.zone === 'none' ? 'road' : out.gaze.zone) : zoneFor(yaw, pitch, o);
      out.gaze = { yaw, pitch, zone, zoneLabel: ZONE_LABEL[zone] };
      out.gazeOff = !out.eyesClosed && zone !== 'road';

      Object.assign(out, this.stats.push(t, out.eyesClosed));
      return out;
    }
  }

  /* ── WebcamTracker ────────────────────────────────────────── */
  class WebcamTracker {
    constructor(video, model) { this.video = video; this.model = model; this.state = 'off'; this.error = null; this.lastTime = -1; this.delegate = null; this.onProgress = null; }

    async start() {
      this.state = 'loading'; this.error = null;
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This browser has no camera API (needs https:// or http://localhost — not 127.0.0.1 or a LAN address).');

        // Ask for the camera FIRST, while the click's user activation is still fresh.
        // Safari refuses getUserMedia (no prompt, NotAllowedError) once a gesture has
        // expired, and the model download below can take several seconds.
        this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
        this.video.srcObject = this.stream;
        await this.video.play();
        if (this.onProgress) this.onProgress('Camera on — loading face-landmark model…');

        const vision = await import(`${MP_BASE}/vision_bundle.mjs`);
        const { FaceLandmarker, FilesetResolver } = vision;
        const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
        const make = delegate => FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: false, outputFacialTransformationMatrixes: false,
        });
        try { this.landmarker = await make('GPU'); this.delegate = 'GPU'; }
        catch (_) { this.landmarker = await make('CPU'); this.delegate = 'CPU'; }
        this.model.reset();
        this.state = 'live';
      } catch (err) {
        this.error = err && err.message ? err.message : String(err);
        this.stop();
        this.state = 'error';
        throw err;
      }
    }

    /** Call once per animation frame. Returns the latest model output (or null when not live). */
    process(t) {
      if (this.state !== 'live' || !this.landmarker || this.video.readyState < 2) return null;
      if (this.video.currentTime === this.lastTime) return this.model.out;      // no new camera frame yet
      this.lastTime = this.video.currentTime;
      let lm = null;
      try {
        const res = this.landmarker.detectForVideo(this.video, performance.now());
        lm = res.faceLandmarks && res.faceLandmarks[0] || null;
      } catch (_) { /* skip frame */ }
      return this.model.update(lm, this.video.videoWidth || 640, this.video.videoHeight || 480, t);
    }

    stop() {
      if (this.stream) { this.stream.getTracks().forEach(tr => tr.stop()); this.stream = null; }
      if (this.video) { this.video.pause(); this.video.srcObject = null; }
      if (this.landmarker) { try { this.landmarker.close(); } catch (_) {} this.landmarker = null; }
      this.lastTime = -1;
      if (this.state !== 'error') this.state = 'off';
    }
  }

  /* ── SyntheticEyes ────────────────────────────────────────── */
  class SyntheticEyes {
    constructor(opts) {
      this.o = Object.assign({}, DEFAULTS, opts);
      this.stats = new AttentionStats(this.o.windowMs);
      this.open = 1; this.yaw = 0; this.pitch = 0;
      this.nextBlink = 2500; this.blinkLeft = 0;
      this.wander = { yaw: 0, pitch: 0, t: 0 };
      this.out = emptyOutput();
    }
    reset() { this.stats.reset(); this.open = 1; this.yaw = 0; this.pitch = 0; }

    /** @param dt ms since last call, @param t clock ms, @param hazards manual toggles */
    update(dt, t, hazards) {
      const o = this.o, out = this.out;
      out.source = 'synthetic'; out.faceFound = true; out.calibrated = true; out.calibProgress = 1;

      // natural blinking when the eyes are "open"
      this.nextBlink -= dt;
      if (this.nextBlink <= 0 && !hazards.eyesClosed) { this.blinkLeft = 150; this.nextBlink = 2500 + Math.random() * 3000; }
      this.blinkLeft = Math.max(0, this.blinkLeft - dt);

      // small saccadic wander while looking at the road
      this.wander.t -= dt;
      if (this.wander.t <= 0) { this.wander = { yaw: (Math.random() - .5) * 10, pitch: (Math.random() - .5) * 6, t: 600 + Math.random() * 1200 }; }

      const targetOpen = hazards.eyesClosed || this.blinkLeft > 0 ? 0 : 1;
      let targetYaw = this.wander.yaw, targetPitch = this.wander.pitch;
      if (hazards.gazeOff) { targetYaw = 34; targetPitch = 8; }
      if (hazards.phoneInHand) { targetYaw = 12; targetPitch = 30; }
      if (hazards.slouched) { targetPitch += 20; }

      const kLid = 1 - Math.exp(-dt / (targetOpen ? 90 : 60));
      const kGaze = 1 - Math.exp(-dt / 140);
      this.open += (targetOpen - this.open) * kLid;
      this.yaw += (targetYaw - this.yaw) * kGaze;
      this.pitch += (targetPitch - this.pitch) * kGaze;

      const baseEar = 0.30, ear = baseEar * this.open;
      out.ear = { a: ear, b: ear * 0.98, avg: ear };
      out.openness = { a: this.open, b: this.open * 0.98 };
      out.eyesClosed = this.open < 0.4;
      out.head = { yaw: this.yaw * 0.6, pitch: this.pitch * 0.7 };
      out.iris = { gx: (this.yaw * 0.4) / o.irisYawGain, gy: (this.pitch * 0.3) / o.irisPitchGain };
      const zone = out.eyesClosed ? out.gaze.zone === 'none' ? 'road' : out.gaze.zone : zoneFor(this.yaw, this.pitch, o);
      out.gaze = { yaw: this.yaw, pitch: this.pitch, zone, zoneLabel: ZONE_LABEL[zone] };
      out.gazeOff = !out.eyesClosed && zone !== 'road';
      out.fps = dt > 0 ? 1000 / dt : 60;
      out.geometry = null;
      Object.assign(out, this.stats.push(t, out.eyesClosed));
      return out;
    }
  }

  /* ── EyeViz ───────────────────────────────────────────────── */
  class EyeViz {
    constructor(canvas) { this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.t = 0; }

    size(w, h) { if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; } }

    /** Live overlay in IMAGE coordinates (the canvas is mirrored by CSS alongside the video). */
    drawLive(out, w, h) {
      this.size(w, h);
      const ctx = this.ctx; ctx.clearRect(0, 0, w, h);
      const g = out.geometry;
      if (!g) return;
      const col = out.eyesClosed ? '#ff5c5c' : out.gazeOff ? '#e3b341' : '#58c4ff';

      // face box corners
      const { x, y, w: bw, h: bh } = g.box; const L = Math.min(bw, bh) * 0.18;
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(88,196,255,.55)';
      for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + bw, y, -1, 1], [x, y + bh, 1, -1], [x + bw, y + bh, -1, -1]]) {
        ctx.beginPath(); ctx.moveTo(cx, cy + sy * L); ctx.lineTo(cx, cy); ctx.lineTo(cx + sx * L, cy); ctx.stroke();
      }

      ctx.save(); ctx.shadowBlur = 12; ctx.shadowColor = col;
      for (const e of g.eyes) {
        // eyelid contour
        ctx.beginPath(); e.contour.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
        ctx.strokeStyle = col; ctx.lineWidth = 1.8; ctx.stroke();
        ctx.fillStyle = out.eyesClosed ? 'rgba(255,92,92,.18)' : 'rgba(88,196,255,.08)'; ctx.fill();
        // iris ring + pupil
        ctx.beginPath(); ctx.arc(e.iris.x, e.iris.y, Math.max(2, e.irisR), 0, Math.PI * 2);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.beginPath(); ctx.arc(e.iris.x, e.iris.y, 2, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
        // gaze ray (driver-right = image-left, so flip yaw)
        if (out.calibrated && !out.eyesClosed) {
          const k = e.width * 0.05;
          const dx = -out.gaze.yaw * k, dy = out.gaze.pitch * k;
          ctx.beginPath(); ctx.moveTo(e.iris.x, e.iris.y); ctx.lineTo(e.iris.x + dx, e.iris.y + dy);
          ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();
          ctx.beginPath(); ctx.arc(e.iris.x + dx, e.iris.y + dy, 3.5, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        }
      }
      ctx.restore();

      // nose anchor
      ctx.beginPath(); ctx.arc(g.nose.x, g.nose.y, 3, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,.5)'; ctx.fill();
    }

    /** Stylised eyes for the synthetic model. */
    drawSynthetic(out, dt) {
      const W = 640, H = 360; this.size(W, H); this.t += dt;
      const ctx = this.ctx;
      ctx.clearRect(0, 0, W, H);

      // backdrop grid
      ctx.strokeStyle = 'rgba(88,196,255,.06)'; ctx.lineWidth = 1;
      for (let gx = 0; gx <= W; gx += 40) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
      for (let gy = 0; gy <= H; gy += 40) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }

      const col = out.eyesClosed ? '#ff5c5c' : out.gazeOff ? '#e3b341' : '#58c4ff';
      const gazeX = clamp(out.gaze.yaw / 45, -1, 1) * 34;
      const gazeY = clamp(out.gaze.pitch / 40, -1, 1) * 22;
      const headX = clamp(out.head.yaw / 45, -1, 1) * 40;
      const headY = clamp(out.head.pitch / 40, -1, 1) * 22;

      // faint face outline that moves with head pose
      ctx.save(); ctx.translate(W / 2 + headX, H / 2 + 18 + headY);
      ctx.beginPath(); ctx.ellipse(0, 0, 150, 185, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(159,176,195,.14)'; ctx.lineWidth = 2; ctx.setLineDash([6, 8]); ctx.stroke(); ctx.setLineDash([]);
      ctx.restore();

      const drawEye = (cx, cy, open, mirror) => {
        const w = 150, hMax = 52, hh = Math.max(2, hMax * open);
        ctx.save(); ctx.translate(cx + headX * 0.6, cy + headY * 0.6);
        // almond
        const path = () => { ctx.beginPath(); ctx.moveTo(-w / 2, 0); ctx.quadraticCurveTo(0, -hh * 1.9, w / 2, 0); ctx.quadraticCurveTo(0, hh * 1.9, -w / 2, 0); ctx.closePath(); };
        path();
        const sclera = ctx.createRadialGradient(0, 0, 10, 0, 0, w / 2);
        sclera.addColorStop(0, '#f3f7fb'); sclera.addColorStop(1, '#b9c7d6');
        ctx.fillStyle = sclera; ctx.fill();
        ctx.save(); path(); ctx.clip();
        // iris
        const ix = gazeX * (mirror ? 1 : 1), iy = gazeY;
        const irisGrad = ctx.createRadialGradient(ix, iy, 4, ix, iy, 30);
        irisGrad.addColorStop(0, '#0a1a28'); irisGrad.addColorStop(0.35, col); irisGrad.addColorStop(1, '#0b2f44');
        ctx.beginPath(); ctx.arc(ix, iy, 30, 0, Math.PI * 2); ctx.fillStyle = irisGrad; ctx.fill();
        ctx.beginPath(); ctx.arc(ix, iy, 12, 0, Math.PI * 2); ctx.fillStyle = '#03070b'; ctx.fill();
        ctx.beginPath(); ctx.arc(ix - 9, iy - 9, 5, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fill();
        // lid shadow
        const sh = ctx.createLinearGradient(0, -hh * 1.4, 0, 0); sh.addColorStop(0, 'rgba(0,0,0,.55)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = sh; ctx.fillRect(-w / 2, -hh * 2, w, hh * 2);
        ctx.restore();
        // lid line with glow
        ctx.shadowBlur = 16; ctx.shadowColor = col; ctx.strokeStyle = col; ctx.lineWidth = 2.5; path(); ctx.stroke();
        ctx.restore();
      };
      drawEye(W / 2 - 120, H / 2 - 10, out.openness.a, false);
      drawEye(W / 2 + 120, H / 2 - 10, out.openness.b, true);

      // gaze vector from between the eyes
      if (!out.eyesClosed) {
        ctx.save(); ctx.translate(W / 2 + headX * 0.6, H / 2 - 10 + headY * 0.6);
        ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash([4, 6]);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(gazeX * 3, gazeY * 3); ctx.stroke(); ctx.setLineDash([]);
        ctx.beginPath(); ctx.arc(gazeX * 3, gazeY * 3, 5, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        ctx.restore();
      }

      // scanning line
      const sy = (this.t / 18) % H;
      const grad = ctx.createLinearGradient(0, sy - 30, 0, sy + 2);
      grad.addColorStop(0, 'rgba(88,196,255,0)'); grad.addColorStop(1, 'rgba(88,196,255,.12)');
      ctx.fillStyle = grad; ctx.fillRect(0, sy - 30, W, 32);

      ctx.font = '600 13px ui-monospace, Menlo, monospace'; ctx.fillStyle = 'rgba(159,176,195,.8)'; ctx.textAlign = 'left';
      ctx.fillText('SYNTHETIC EYE MODEL · no camera', 14, H - 14);
      ctx.textAlign = 'right'; ctx.fillStyle = col;
      ctx.fillText(out.eyesClosed ? 'EYES CLOSED' : out.gazeOff ? 'GAZE OFF ROAD' : 'EYES ON ROAD', W - 14, H - 14);
    }
  }

  global.DM = global.DM || {};
  Object.assign(global.DM, { EyeModel, WebcamTracker, SyntheticEyes, EyeViz, EYE_DEFAULTS: DEFAULTS, ZONE_LABEL });
})(window);
