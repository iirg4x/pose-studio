import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runnerImport } from 'vite';

const usage = `node scripts/pose-export.mjs --in clip.pose --out take.glb [--clip ID] [--substeps 2] [--require-forces]
Use --character male|female to fit a rolling walk to a bundled example and check its boots on playback.
Use --inspect with --character instead of --out for a read-only GLB round trip.
Reopen and audit a full-body Manny clip before baking its solved animation.
GLB includes the skinned authoring mesh and visible generated doors, stairs, switches, beams and cases. FBX contains animation on the Manny skeleton.
Use --require-forces to withhold export when any force sample remains unresolved.
Root motion stays in the clip. External props, camera, audio and preview skins are omitted.
All baked samples are read back and compared before a new output can be written.`;

async function main() {
  const { values: v } = parseArgs({
    options: {
      in: { type: 'string' },
      out: { type: 'string' },
      clip: { type: 'string' },
      substeps: { type: 'string' },
      character: { type: 'string' },
      inspect: { type: 'boolean' },
      'require-forces': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || process.argv.length === 2) return console.log(usage);
  if (v.inspect && (v.out !== undefined || !v.character))
    throw Error('Use --inspect with --character and no output path.');
  if (!v.in || (!v.out && !v.inspect)) throw Error('Supply --in and --out.');
  const output = v.inspect ? undefined : resolve(v.out),
    format = output ? extname(output).toLowerCase().slice(1) : 'glb';
  if (!['glb', 'fbx'].includes(format)) throw Error('Choose .glb or .fbx for --out.');
  if (output && existsSync(output)) throw Error('Will not overwrite ' + output);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { module } = await runnerImport('./src/agent/exportMotion.ts', {
    root,
    configFile: false,
    envFile: false,
    logLevel: 'silent',
  });
  const result = await module.exportMotion(
    await readFile(v.in),
    new Uint8Array(await readFile(new URL('../public/assets/manny.glb', import.meta.url))),
    format,
    v.clip,
    v.substeps === undefined ? undefined : Number(v.substeps),
    !!v['require-forces'],
    undefined,
    await module.characterInput(v.character, (name) =>
      readFile(new URL('../public/assets/' + name, import.meta.url)),
    ),
  );
  if (!result.report.ok) {
    process.exitCode = 1;
    return console.log(JSON.stringify(result.report));
  }
  if (output) await writeFile(output, result.output, { flag: 'wx' });
  console.log(JSON.stringify({ ...result.report, saved: output }));
}
main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: err.message }));
  process.exitCode = 2;
});
