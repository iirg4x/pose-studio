import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runnerImport } from 'vite';

const help = `Pose Studio · agent commands
node scripts/pose-agent.mjs [job.json | -] [--in project.pose] [--clip id] [--out new.pose]
Use - for JSON on stdin. With only --in, validate the whole active clip.
For position-based rigs, use --in model.poserig and optionally --out adjusted.poserig.
New projects use {"create":{"end":24},"operations":[{"op":"validate"}]}.
Operations: describe, rules, read, sample, keys, key, reach, path, spine, look, glance, gesture, press, door, stairs, planWalk, walk, gait, refineWalk, jump, react, balance, copyPose, mode, retime, moveKey, deleteKey, validate, audit, stabilize, fix.
Try docs/agent/door.json for a lever and walk-through, or docs/agent/stairs.json for multi-level contacts.
Try docs/agent/launch.json for an impulse jump, stride.json for steps, gust.json for a wind response, spine.json for torso rotation or glance.json for a timed turn during a change of pace.\nUse greeting.json for a glance and a free-hand wave while carrying a case, arrival.json for a walk from rest and a staggered stop, foot-roll.json for heel contact and toe release, stance.json for coordinated stance and arm timing, wrist-path.json for a fitted arm swing, foot-loading.json for a guided weight transfer, rhythm.json for a planned multi-stride loop, corner.json for a start-to-stop curved walk or carry.json for a one-hand load.
Use --audit with --in for a full-body mechanics check. --trace includes the measured timeline.
See docs/MECHANICS.md for world paths, contact plans, loads, physics, repairs and visual review.
Use scripts/pose-preview.mjs for drafts, scripts/pose-film.mjs for a studio MP4 and scripts/pose-export.mjs for verified GLB/FBX animation.
Use balance with gait "run" and support keys for running. Optional soles describe rigid contact hulls. See docs/AGENT.md.
Outputs are never overwritten. Validation failures are reported and may be exported.
Exit 0 for success, 1 for unresolved checks, 2 for job or I/O errors.
See docs/AGENT.md for the JSON contract and examples.`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      in: { type: 'string' },
      out: { type: 'string' },
      clip: { type: 'string' },
      audit: { type: 'boolean' },
      trace: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || (!positionals.length && !values.in && !values.audit && !values.trace)) {
    console.log(help);
    return;
  }
  if (positionals.length > 1) throw Error('Provide one JSON job or - for stdin.');
  const [file] = positionals;
  if (values.trace && !values.audit) throw Error('Use --trace with --audit.');
  if (values.audit && (file || !values.in))
    throw Error('Use --audit with one input and no job file.');
  let job = {
    operations: [values.audit ? { op: 'audit', trace: !!values.trace } : { op: 'validate' }],
  };
  if (file) {
    let text = '';
    if (file === '-') {
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) text += chunk;
    } else text = await readFile(file, 'utf8');
    job = JSON.parse(text.replace(/^\uFEFF/, ''));
  }
  const root = fileURLToPath(new URL('../', import.meta.url));
  const input = values.in ? await readFile(values.in) : undefined;
  const rig = input?.toString('ascii', 0, 7) === 'POSERIG';
  if (rig && values.clip !== undefined)
    throw Error('A .poserig file has one timeline. Omit --clip.');
  const { module } = await runnerImport(rig ? './src/agent/rigJob.ts' : './src/agent/headless.ts', {
    root,
    configFile: false,
    envFile: false,
    logLevel: 'silent',
  });
  let result;
  if (rig) result = await module.runRigJob(job, input, !!values.out);
  else {
    const bytes = await readFile(new URL('../public/assets/manny.glb', import.meta.url));
    const sampler = await module.loadAgentRig(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
    result = await module.runJob(sampler, job, input, values.clip, !!values.out);
  }
  const { report, output } = result;
  if (output) await writeFile(values.out, output, { flag: 'wx' });
  console.log(JSON.stringify({ ...report, saved: values.out }));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.log(JSON.stringify({ version: 1, ok: false, error: error.message }));
  process.exitCode = 2;
});
