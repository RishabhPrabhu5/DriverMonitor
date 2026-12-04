<div align="center">

# DriverMonitor

**An interactive prototype of a camera-and-sensor driver-monitoring system for supervised vehicle automation, built to test the ethics of requiring one in every car.**

[![Runs in any browser](https://img.shields.io/badge/runs%20in-any%20browser-58c4ff?style=flat-square)](#quick-start)
[![No build step](https://img.shields.io/badge/build-none%20required-3fb950?style=flat-square)](#quick-start)
[![Vanilla JS](https://img.shields.io/badge/stack-HTML%20%2B%20CSS%20%2B%20JS-e3b341?style=flat-square)](#repository-layout)
[![Eye tracking](https://img.shields.io/badge/eye%20tracking-MediaPipe%20on--device-f0883e?style=flat-square)](#live-eye-tracking)

<img src="docs/screenshots/dashboard-full.png" alt="DriverMonitor dashboard during a safe pull-over" width="900">

</div>

---

## The question this prototype answers

> **Should federal regulators require camera-based driver monitoring on every new vehicle sold with a driving-automation feature that relies on a human to supervise or take over?**

Partial automation (SAE Level 2) still needs an attentive human. DriverMonitor is a working simulation of what a monitoring system might look like from the driver's seat, so the trade-offs can be *measured* rather than argued in the abstract. The prototype ships three sensor **iterations**, from a touch sensor alone to a full-cabin camera, and evaluates each on the three axes of our normative analysis:

| Axis | How the prototype measures it |
|---|---|
| **Perceived privacy** | A survey comfort score (1 to 5) attached to each iteration, alongside an explicit list of the data it collects and how long it is kept. |
| **Accuracy / safety** | A built-in test suite of 11 scripted driving scenarios. Each iteration is scored on detections, misses, false alarms and time to alert. |
| **Cost** | A per-vehicle bill of materials for each iteration, summed automatically. |

Press one button and the dashboard produces the **privacy vs. accuracy vs. cost** comparison table that anchors the written report.

## What it does

- **Realistic instrument cluster.** SVG speedometer and fuel gauge with smoothed needles, an attention-score ring, and telltale lamps for automation, hands, eyes, camera, seat, hazards and low fuel.
- **Full escalation ladder.** When the driver stops paying attention the system responds in stages, exactly as the project scope describes: dashboard **symbol** → audible **beep** → **seat vibration** → **safe pull-over** onto the shoulder → **emergency call** if the driver is still unresponsive once stopped.
- **Live eye tracking.** With a webcam, MediaPipe face landmarks run entirely in the browser to measure eyelid closure, gaze direction, head pose, PERCLOS and blink rate. No video ever leaves the device. Without a webcam, a synthetic eye model animates the same signals so the demo works anywhere.
- **Three swappable sensor iterations.** Hands-only, eye-focused infrared camera, and full-cabin camera. Switching iteration instantly changes what the monitor can and cannot see.
- **Scripted 70-second demo.** A narrated story from merging onto the highway through a microsleep, pull-over and recovery. Runs at ×1, ×2 or ×4 speed.
- **Reproducible accuracy tests.** Every scenario is a deterministic timeline fed to a fresh monitor at 100 ms steps, so results are identical on every machine.
- **Zero setup.** Plain HTML, CSS and JavaScript. No install, no build, no accounts.

## Quick start

**Option 1: just open it.** Clone or download the repository and double-click `dashboard/index.html`. Everything works except the webcam (browsers only expose cameras on `localhost` or `https`).

**Option 2: with webcam eye tracking.** You need Python 3, which ships with macOS and most Linux distributions and is a one-click install on Windows.

```bash
git clone https://github.com/RishabhPrabhu5/DriverMonitor.git
```

```bash
cd DriverMonitor && ./run.sh
```

Then open **http://localhost:8765** and press **📷 Start webcam**. On Windows, run `python -m http.server 8765 --directory dashboard` instead of `./run.sh`. Use `localhost`, not `127.0.0.1`: Safari treats only the former as a secure origin for the camera.

**Option 3: Claude Code.** The repository includes a `.claude/launch.json`, so the `run` command in Claude Code starts the same server.

## A two-minute tour

1. Press **▶ Play demo** in the top bar. Set **Sim speed** to ×4 if you are short on time. A caption narrates each stage while the gauges, telltales, eye panel and event log react.
2. Open the **Iteration** menu and switch to *A, Hands-only*. Replay the demo: the microsleep is now invisible to the system, because there is no eye sensor. This is the safety cost of the most private option.
3. Scroll to **Accuracy test suite** and press **Compare all iterations**. The comparison table and per-scenario results appear instantly.
4. Drive it yourself: drag the **Speed** slider, press the **Driver behaviour** buttons (hands off, eyes closed, gaze off road, phone in hand, slumped posture) and watch the ladder climb. **Driver responds** clears it, the way a real driver would by gripping the wheel and looking up.
5. If you have a webcam, press **Start webcam**, look straight ahead for a second to calibrate, then close your eyes or look down at your phone. The monitor reacts to your real eyes.

<div align="center">
<img src="docs/screenshots/cluster-alert.png" alt="Cluster during a safe pull-over: hazards on, speed falling, seat and eye telltales lit" width="900">
<br><sub>Escalation level 4: the driver has been unresponsive through symbol, beep and seat vibration, so the vehicle pulls over with hazards on.</sub>
</div>

## The three iterations

| | **A: Hands-only** | **B: Eye-focused IR camera** | **C: Full-cabin camera** |
|---|:---:|:---:|:---:|
| Steering-wheel touch sensor | ✔ | ✔ | ✔ |
| Eye camera (closure, gaze) | – | ✔ | ✔ |
| Cabin camera (hands, phone, posture) | – | – | ✔ |
| Data collected | Wheel contact only | + eyelid aperture, gaze zone | + hand position, objects, body pose, passengers |
| Perceived privacy (1–5) | 4.6 | 3.4 | 2.1 |
| Accuracy on the test suite | 64 % | 91 % | 100 % |
| Inattentive cases caught | 43 % | 86 % | 100 % |
| Mean time to alert | 12.8 s | 6.9 s | 4.0 s |
| Added cost per vehicle | $73 | $188 | $303 |

The pattern is the heart of the ethics discussion: every step up in detection buys safety with privacy and money. Privacy scores and component prices are currently **placeholder estimates** that live in one file, `dashboard/js/iterations.js`, so the team's survey results and empirical cost data drop in without touching any other code.

<div align="center">
<img src="docs/screenshots/test-comparison.png" alt="Privacy vs accuracy vs cost comparison table produced by the test suite" width="900">
</div>

## How the monitor decides

The detection and escalation logic is a pure state machine in `dashboard/js/monitor.js` with no knowledge of the screen, so the same code drives the live cluster and the test suite.

- Each sensed signal has a per-iteration **threshold** plus a **sensor latency**. A signal that persists past both becomes a violation. Short blinks and mirror checks stay below threshold; microsleeps and long glances cross it.
- Any violation starts the ladder at level 1. Without a response it escalates at +2.5 s (beep), +5 s (seat vibration) and +9 s (pull-over).
- Pull-over is only possible when the automation feature is engaged, because a car without it cannot steer itself to the shoulder. The log records when this blocks escalation.
- During a pull-over the vehicle slows at 4 mph/s. Eight seconds after stopping with no response, it places the emergency call and shares its location.
- When the driver re-engages, levels 1 to 3 clear immediately. A pull-over is latched until the car is at rest and the driver responds.

## Live eye tracking

<div align="center">
<img src="docs/screenshots/eye-tracking.png" alt="Eye tracking panel showing closed eyelids, PERCLOS, blink rate, head pose and the windshield gaze map" width="600">
</div>

The eye panel runs a small, explainable pipeline on top of MediaPipe FaceLandmarker (478 facial points including irises), chosen so every number on screen can be defended in the report:

| Stage | Method |
|---|---|
| Eyelids | Eye aspect ratio per eye. Closed when it falls below 60 % of the driver's calibrated open value. |
| Gaze | Iris position between the eye corners and lids, combined with head yaw and pitch from the nose-tip offset. |
| Gaze zone | *Road* within ±22° yaw and −18° to +15° pitch; otherwise left or right mirror, rear mirror, or phone / infotainment. |
| Calibration | Median of the first 1.5 s of frames, assuming the driver is looking ahead. Recalibrate at any time. |
| Fatigue | PERCLOS (share of the last 60 s with lids closed) and blinks per minute. |

Frames are processed on-device and discarded. Only the derived signals (eyes closed, gaze off road) reach the monitor, which is itself a design choice with privacy consequences that the iterations make explicit.

## Accuracy test suite

Eleven scenarios, seven inattentive and four normal, cover the cases a regulator would care about:

| Inattentive (must alert) | Normal (must stay quiet) |
|---|---|
| Microsleep, eyes closed 4 s | Normal blinking |
| Long glance at infotainment, 6 s | Mirror and shoulder checks |
| Hands off the wheel for 15 s | Hand-over-hand steering |
| Texting: phone in hand, eyes down | Reaching for a cup |
| Phone call: phone to ear, eyes on road | |
| Medical event: driver slumps, hands slide off | |
| Driver asleep and unresponsive for 60 s (must pull over and call) | |

Scenarios are plain data in `dashboard/js/tests.js`. Add a timeline, mark it `inattentive: true` or `false`, and it appears in the next run.

## Repository layout

```
DriverMonitor/
├── README.md                 ← you are here
├── run.sh                    one-command local server for webcam mode
├── docs/screenshots/         images used in this README
├── .claude/launch.json       lets Claude Code start the server
└── dashboard/                the application (open index.html)
    ├── README.md             developer notes: internals and extension points
    ├── index.html            page structure
    ├── css/styles.css        instrument-cluster styling, responsive
    └── js/
        ├── iterations.js     sensor configs, thresholds, privacy + cost data
        ├── monitor.js        detection + escalation state machine
        ├── eyetrack.js       MediaPipe eye model and synthetic fallback
        ├── gauges.js         SVG analog gauges
        ├── tests.js          scenarios and the accuracy test runner
        └── app.js            wiring: simulation loop, audio, haptics, panels
```

## Extending the prototype

- **New iteration:** append an object to `ITERATIONS` in `dashboard/js/iterations.js` with its sensors, thresholds, latencies, privacy data and parts list. It appears in the menu automatically.
- **New test scenario:** append to `SCENARIOS` in `dashboard/js/tests.js`.
- **Real survey and cost data:** replace the `privacy.comfort` and `parts` values in `iterations.js`.
- **Different escalation timing:** edit the `LADDER` table at the top of `dashboard/js/monitor.js`.

## Troubleshooting

- **"Permission denied" when starting the webcam.** The page must be served from `localhost` or `https`, and the browser must allow the camera for that site. In Safari: Settings → Websites → Camera. The page falls back to the synthetic eye model automatically.
- **"localhost refused to connect".** The server is not running. Start `./run.sh` in a terminal on the same computer as the browser and leave that window open.
- **No sound.** Browsers block audio until the first click on the page. Click anywhere, then replay. The speaker button in the top bar mutes it.

## Team

Built by [@RishabhPrabhu5](https://github.com/RishabhPrabhu5), [@anu-kap](https://github.com/anu-kap), [@yushkumar524](https://github.com/yushkumar524) and [@lakrage](https://github.com/lakrage) for an engineering ethics course project on driver monitoring in supervised autonomous vehicles.
