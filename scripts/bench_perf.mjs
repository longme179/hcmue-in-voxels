import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const remotionRendererPath = '/home/kimhoanglong/video-factory/node_modules/@remotion/renderer/dist/esm/index.mjs';
const { openBrowser } = await import(remotionRendererPath);

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
};

const label = getArg('--label', 'opt');
const RUNS = Math.max(1, Number(getArg('--runs', '5')));
const outPath = getArg('--out', path.join('/tmp', `bench_${label}.json`));
const compareDir = getArg('--compare-dir', '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function p95(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
}

function summarize(values) {
  const s = [...values].sort((a, b) => a - b);
  return {
    median: +median(s).toFixed(2),
    min: +s[0].toFixed(2),
    max: +s[s.length - 1].toFixed(2),
    runs: s.map((v) => +v.toFixed(2)),
  };
}

function startPreview(cwd, port) {
  const proc = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`vite preview timeout on ${port}`)), 15000);
    proc.stdout.on('data', (d) => {
      if (String(d).includes(String(port))) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`vite preview on ${port} exited with code ${code}`));
    });
  });
  return { proc, ready };
}

async function runSingleTrial(hb, url, runIndex, sideTag) {
  const ctx = hb.browserContexts()[0];
  const page = await hb.newPage({ context: ctx });
  const errors = [];
  page.on('console', (msg) => {
    const t = msg.text();
    if (msg.type() === 'error' && !/favicon/.test(t)) errors.push(t);
  });
  page.on('pageerror', (err) => errors.push(err.message));

  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

  const navStart = performance.now();
  await page.goto({ url, timeout: 60000 });
  for (let i = 0; i < 400; i++) {
    const ready = await page.evaluate(() =>
      Boolean(document.getElementById('loading-overlay')?.classList.contains('hidden'))
    );
    if (ready) break;
    await sleep(15);
  }
  const coldLoadMs = performance.now() - navStart;
  await sleep(250);

  const renderMetrics = await page.evaluate(async () => {
    const app = window.__SANDBOX__;
    const renderer = app.renderer;
    const cam = app.cameraRig.camera;
    cam.position.set(320, 125, 345);
    app.cameraRig.controls.target.set(6, -10, 12);
    app.cameraRig.controls.update();

    if (app.rafId) {
      cancelAnimationFrame(app.rafId);
      app.rafId = 0;
    }

    const gpuSync = async () => {
      const gl = renderer.backend?.gl;
      if (gl && typeof gl.finish === 'function') {
        gl.finish();
        return;
      }
      const dev = renderer.backend?.device;
      if (dev?.queue?.onSubmittedWorkDone) {
        await dev.queue.onSubmittedWorkDone();
      }
    };
    const nextRaf = () => new Promise((res) => requestAnimationFrame(res));

    const measureQuality = async (q, forceShadowEveryFrame = false) => {
      app.setQuality(q);
      app.atmosphere.markShadowsDirty();
      for (let i = 0; i < 4; i++) {
        await nextRaf();
        app.atmosphere.render(cam);
        await gpuSync();
      }

      await nextRaf();
      if (forceShadowEveryFrame) app.atmosphere.markShadowsDirty();
      app.atmosphere.render(cam);
      await gpuSync();
      const callsPerFrame = renderer.info?.render?.drawCalls ?? renderer.info?.render?.calls ?? 0;
      const trianglesPerFrame = renderer.info?.render?.triangles ?? 0;

      const N = 12;
      const samples = [];
      for (let i = 0; i < N; i++) {
        await nextRaf();
        if (forceShadowEveryFrame) app.atmosphere.markShadowsDirty();
        const t0 = performance.now();
        app.atmosphere.render(cam);
        await gpuSync();
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      return {
        frameMs: samples[Math.floor(N / 2)],
        callsPerFrame,
        trianglesPerFrame,
      };
    };

    const low = await measureQuality('low', false);
    const medium = await measureQuality('medium', false);
    const mediumWithShadows = await measureQuality('medium', true);
    const high = await measureQuality('high', false);
    const highWithShadows = await measureQuality('high', true);
    app.setQuality('medium');

    return {
      isWebGPU: app.isWebGPU(),
      low,
      medium,
      mediumWithShadows,
      high,
      highWithShadows,
    };
  });

  const workloadMetrics = await page.evaluate(async () => {
    const app = window.__SANDBOX__;
    const vw = app.voxelWorld;
    const cam = app.cameraRig.camera;

    app.resetIsland();
    cam.position.set(-78, 38, 152);
    app.cameraRig.controls.target.set(32, 14, 52);
    app.cameraRig.controls.update();

    let purpleCarvedTotal = 0;
    const purpleStepTimes = [];
    const tPurpleStart = performance.now();
    for (let step = 0; step < 90; step++) {
      const t0 = performance.now();
      if (step < 28 && step % 2 === 0) {
        const frac = step / 28;
        const px = -12 + frac * 98;
        const py = 12 + Math.sin(frac * Math.PI) * 6;
        const pz = 104 - frac * 78;
        const pt = cam.position.clone().set(px, py, pz);
        const dir = cam.position.clone().set(0.78, 0, -0.62).normalize();
        purpleCarvedTotal += vw.erodeHollowPurple(pt, 9.8, dir);
      }
      vw.step(1 / 60);
      purpleStepTimes.push(performance.now() - t0);
    }
    const purpleTotalMs = performance.now() - tPurpleStart;
    const purpleDynBodies = vw.dynamicBodies?.size ?? 0;

    app.resetIsland();
    cam.position.set(140, 68, 148);
    app.cameraRig.controls.target.set(20, 10, 46);
    app.cameraRig.controls.update();
    app.tools.triggerMeteorShower();
    const meteorStepTimes = [];
    const tMeteorStart = performance.now();
    for (let i = 0; i < 160; i++) {
      const t0 = performance.now();
      app.tools.update(1 / 45, 1 / 45);
      vw.step(1 / 45);
      meteorStepTimes.push(performance.now() - t0);
    }
    const meteorTotalMs = performance.now() - tMeteorStart;
    const meteorDynBodies = vw.dynamicBodies?.size ?? 0;

    app.resetIsland();
    cam.position.set(420, 150, 440);
    app.cameraRig.controls.target.set(0, 140, 10);
    app.cameraRig.controls.update();

    const tTrig0 = performance.now();
    app.tools.triggerIncursionAtCenter();
    const incursionTriggerMs = performance.now() - tTrig0;

    const collisionStepTimes = [];
    for (let i = 0; i < 420; i++) {
      const t0 = performance.now();
      app.tools.update(0.14, 0.033);
      vw.step(0.033);
      collisionStepTimes.push(performance.now() - t0);
    }
    const remainingIntact = vw.getRemainingIntactStaticCount();

    const tReset0 = performance.now();
    app.resetIsland();
    const resetAfterShatterMs = performance.now() - tReset0;

    return {
      purple: {
        carvedVoxels: purpleCarvedTotal,
        dynBodies: purpleDynBodies,
        totalMs: purpleTotalMs,
        stepTimes: purpleStepTimes,
      },
      meteor: {
        dynBodies: meteorDynBodies,
        totalMs: meteorTotalMs,
        stepTimes: meteorStepTimes,
      },
      incursion: {
        triggerMs: incursionTriggerMs,
        collisionStepTimes,
        remainingIntact,
      },
      resetAfterShatterMs,
    };
  });

  await page.close();

  const row = {
    run: runIndex,
    errors,
    coldLoadMs,
    isWebGPU: renderMetrics.isWebGPU,
    lowCalls: renderMetrics.low.callsPerFrame,
    lowFrameMs: renderMetrics.low.frameMs,
    mediumCalls: renderMetrics.medium.callsPerFrame,
    mediumTris: renderMetrics.medium.trianglesPerFrame,
    mediumFrameMs: renderMetrics.medium.frameMs,
    mediumShadowCalls: renderMetrics.mediumWithShadows.callsPerFrame,
    mediumShadowFrameMs: renderMetrics.mediumWithShadows.frameMs,
    highCalls: renderMetrics.high.callsPerFrame,
    highFrameMs: renderMetrics.high.frameMs,
    highShadowCalls: renderMetrics.highWithShadows.callsPerFrame,
    highShadowFrameMs: renderMetrics.highWithShadows.frameMs,
    purpleCarvedVoxels: workloadMetrics.purple.carvedVoxels,
    purpleDynBodies: workloadMetrics.purple.dynBodies,
    purpleTotalMs: workloadMetrics.purple.totalMs,
    purpleStepP95Ms: p95(workloadMetrics.purple.stepTimes),
    purpleStepMaxMs: Math.max(...workloadMetrics.purple.stepTimes),
    meteorDynBodies: workloadMetrics.meteor.dynBodies,
    meteorTotalMs: workloadMetrics.meteor.totalMs,
    meteorStepP95Ms: p95(workloadMetrics.meteor.stepTimes),
    meteorStepMaxMs: Math.max(...workloadMetrics.meteor.stepTimes),
    incursionTriggerMs: workloadMetrics.incursion.triggerMs,
    incursionStepP95Ms: p95(workloadMetrics.incursion.collisionStepTimes),
    incursionStepMaxMs: Math.max(...workloadMetrics.incursion.collisionStepTimes),
    incursionRemainingIntact: workloadMetrics.incursion.remainingIntact,
    resetAfterShatterMs: workloadMetrics.resetAfterShatterMs,
  };

  console.log(
    `[${sideTag} ${runIndex}/${RUNS}] cold=${coldLoadMs.toFixed(0)}ms | low=${row.lowFrameMs.toFixed(2)}ms (${row.lowCalls}c) med=${row.mediumFrameMs.toFixed(2)}ms (${row.mediumCalls}c) medShad=${row.mediumShadowFrameMs.toFixed(2)}ms (${row.mediumShadowCalls}c) highShad=${row.highShadowFrameMs.toFixed(2)}ms (${row.highShadowCalls}c) | purple=${row.purpleTotalMs.toFixed(0)}ms (p95=${row.purpleStepP95Ms.toFixed(1)} max=${row.purpleStepMaxMs.toFixed(1)} carved=${row.purpleCarvedVoxels}) | meteor=${row.meteorTotalMs.toFixed(0)}ms (max=${row.meteorStepMaxMs.toFixed(1)}) | incTrig=${row.incursionTriggerMs.toFixed(1)}ms incP95=${row.incursionStepP95Ms.toFixed(1)} incMax=${row.incursionStepMaxMs.toFixed(1)} (rem=${row.incursionRemainingIntact}) | reset=${row.resetAfterShatterMs.toFixed(1)}ms | errs=${errors.length}`
  );
  return row;
}

function summarizeSide(sideLabel, trials) {
  const keys = [
    'coldLoadMs',
    'lowCalls',
    'lowFrameMs',
    'mediumCalls',
    'mediumTris',
    'mediumFrameMs',
    'mediumShadowCalls',
    'mediumShadowFrameMs',
    'highCalls',
    'highFrameMs',
    'highShadowCalls',
    'highShadowFrameMs',
    'purpleCarvedVoxels',
    'purpleTotalMs',
    'purpleStepP95Ms',
    'purpleStepMaxMs',
    'meteorTotalMs',
    'meteorStepP95Ms',
    'meteorStepMaxMs',
    'incursionTriggerMs',
    'incursionStepP95Ms',
    'incursionStepMaxMs',
    'incursionRemainingIntact',
    'resetAfterShatterMs',
  ];
  const metrics = {};
  for (const k of keys) {
    metrics[k] = summarize(trials.map((r) => r[k]));
  }
  return {
    label: sideLabel,
    runs: trials.length,
    totalErrors: trials.reduce((a, r) => a + r.errors.length, 0),
    isWebGPU: trials[0]?.isWebGPU,
    metrics,
    trials,
  };
}

const optSrv = startPreview(repoRoot, 4179);
const baseSrv = compareDir ? startPreview(compareDir, 4178) : null;
await Promise.all([optSrv.ready, baseSrv ? baseSrv.ready : Promise.resolve()]);

const hb = await openBrowser('chrome', {
  chromiumOptions: { gl: 'angle-egl' },
});

try {
  const warmPage = async (u) => {
    const p = await hb.newPage({ context: hb.browserContexts()[0] });
    await p.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await p.goto({ url: u, timeout: 60000 });
    for (let i = 0; i < 400; i++) {
      if (await p.evaluate(() => Boolean(document.getElementById('loading-overlay')?.classList.contains('hidden')))) break;
      await sleep(20);
    }
    await p.close();
  };

  if (baseSrv) {
    await warmPage('http://127.0.0.1:4178/');
    await warmPage('http://127.0.0.1:4179/');
    const baseTrials = [];
    const optTrials = [];
    for (let r = 1; r <= RUNS; r++) {
      if (r % 2 === 1) {
        baseTrials.push(await runSingleTrial(hb, 'http://127.0.0.1:4178/', r, 'BASE'));
        optTrials.push(await runSingleTrial(hb, 'http://127.0.0.1:4179/', r, 'OPT '));
      } else {
        optTrials.push(await runSingleTrial(hb, 'http://127.0.0.1:4179/', r, 'OPT '));
        baseTrials.push(await runSingleTrial(hb, 'http://127.0.0.1:4178/', r, 'BASE'));
      }
    }
    const baseSum = summarizeSide('baseline_39fd5a6', baseTrials);
    const optSum = summarizeSide(label, optTrials);
    const speedups = {};
    for (const k of Object.keys(baseSum.metrics)) {
      const b = baseSum.metrics[k].median;
      const o = optSum.metrics[k].median;
      speedups[k] = o > 0 ? +(b / o).toFixed(2) : null;
    }
    const report = { runs: RUNS, baseline: baseSum, optimized: optSum, speedups };
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`\nSaved interleaved A/B report -> ${outPath}`);
    console.log('\n=== MEDIAN COMPARISON (BASE vs OPT, 5 interleaved trials) ===');
    for (const k of Object.keys(speedups)) {
      const bm = baseSum.metrics[k];
      const om = optSum.metrics[k];
      console.log(
        `${k.padEnd(25)} BASE=${String(bm.median).padStart(9)} [${bm.min}..${bm.max}]  ->  OPT=${String(om.median).padStart(9)} [${om.min}..${om.max}]  (${speedups[k] ?? '-'}x)`
      );
    }
  } else {
    await warmPage('http://127.0.0.1:4179/');
    const optTrials = [];
    for (let r = 1; r <= RUNS; r++) {
      optTrials.push(await runSingleTrial(hb, 'http://127.0.0.1:4179/', r, label));
    }
    const optSum = summarizeSide(label, optTrials);
    fs.writeFileSync(outPath, JSON.stringify(optSum, null, 2));
    console.log(`\nSaved benchmark summary -> ${outPath}`);
    console.log(JSON.stringify(optSum.metrics, null, 2));
  }
} finally {
  await hb.close({ silent: true });
  optSrv.proc.kill('SIGTERM');
  baseSrv?.proc.kill('SIGTERM');
}
