/**
 * Phase 10 — First-Class Blender Adapter.
 *
 * Capabilities:
 *  - Version & render-device capability inspection (never assumes CUDA!)
 *  - GUI launch or headless `--background --python` execution
 *  - Safe Python script builders for scene inspection, object/collection/camera/material ops, animation
 *  - Render invocation builder with CPU / auto fallback when CUDA/OptiX is absent
 *  - Strict LTON / production-file overwrite guard requiring explicit confirmation
 */

import type { BlenderCapabilities, LocalToolAdapter, LocalToolInvocation } from '../types.js';

const LTON_PROTECTED_RE = /(^|[^a-z0-9])(lton|production|master|approved|final[_-]?lock)([^a-z0-9]|$).*\.blend1?$/i;

export function isProtectedBlendFile(filePath: string | undefined): boolean {
  if (!filePath) return false;
  const normalized = filePath.replace(/\\/g, '/');
  if (!/\.blend1?$/i.test(normalized)) return false;
  return LTON_PROTECTED_RE.test(normalized) || /\/(lton|approved|production|master)\//i.test(normalized);
}

export function resolveSafeRenderEngine(
  preferred: 'CYCLES' | 'BLENDER_EEVEE_NEXT' | 'BLENDER_EEVEE' | 'AUTO' = 'AUTO',
  capabilities?: Partial<BlenderCapabilities>
): { engine: string; device: 'CPU' | 'GPU'; reason: string } {
  const hasGpu = Boolean(capabilities?.cudaDetected || capabilities?.optixDetected);
  if (preferred === 'CYCLES') {
    return hasGpu
      ? { engine: 'CYCLES', device: 'GPU', reason: 'CUDA/OptiX detected; Cycles GPU enabled.' }
      : { engine: 'CYCLES', device: 'CPU', reason: 'No CUDA/OptiX detected; safely using Cycles CPU.' };
  }
  if (preferred === 'BLENDER_EEVEE_NEXT' || preferred === 'BLENDER_EEVEE') {
    return { engine: preferred, device: 'CPU', reason: `Using requested ${preferred} engine.` };
  }
  return {
    engine: 'CYCLES',
    device: hasGpu ? 'GPU' : 'CPU',
    reason: hasGpu ? 'Auto-selected Cycles GPU based on verified probe.' : 'Auto-selected Cycles CPU fallback (no CUDA assumed).',
  };
}

export function buildBlenderInspectSceneScript(): string {
  return [
    'import bpy, json',
    'scene = bpy.context.scene',
    'info = {',
    '  "scene": scene.name,',
    '  "frameStart": scene.frame_start,',
    '  "frameEnd": scene.frame_end,',
    '  "fps": scene.render.fps,',
    '  "engine": scene.render.engine,',
    '  "resolution": [scene.render.resolution_x, scene.render.resolution_y],',
    '  "objects": [{"name": o.name, "type": o.type} for o in list(scene.objects)[:200]],',
    '  "collections": [c.name for c in bpy.data.collections],',
    '  "cameras": [o.name for o in scene.objects if o.type == "CAMERA"],',
    '  "materials": [m.name for m in bpy.data.materials],',
    '}',
    'print("TRICODE_SCENE:" + json.dumps(info))',
  ].join('\n');
}

export function buildBlenderSceneOpScript(params: {
  action: 'add_cube' | 'add_camera' | 'set_material_color' | 'set_frame_range';
  name?: string;
  location?: [number, number, number];
  colorRgba?: [number, number, number, number];
  frameStart?: number;
  frameEnd?: number;
  saveToPath?: string;
}): string {
  const lines = ['import bpy'];
  const safeName = JSON.stringify(params.name || 'TriCodeObject');
  if (params.action === 'add_cube') {
    const loc = params.location || [0, 0, 0];
    lines.push(`bpy.ops.mesh.primitive_cube_add(location=(${loc[0]}, ${loc[1]}, ${loc[2]}))`);
    lines.push(`bpy.context.active_object.name = ${safeName}`);
  } else if (params.action === 'add_camera') {
    const loc = params.location || [7, -7, 5];
    lines.push(`bpy.ops.object.camera_add(location=(${loc[0]}, ${loc[1]}, ${loc[2]}))`);
    lines.push(`bpy.context.active_object.name = ${safeName}`);
    lines.push('bpy.context.scene.camera = bpy.context.active_object');
  } else if (params.action === 'set_material_color') {
    const rgba = params.colorRgba || [0.2, 0.7, 0.5, 1.0];
    lines.push(`mat = bpy.data.materials.new(name=${safeName})`);
    lines.push('mat.use_nodes = True');
    lines.push('bsdf = mat.node_tree.nodes.get("Principled BSDF")');
    lines.push(`if bsdf: bsdf.inputs["Base Color"].default_value = (${rgba[0]}, ${rgba[1]}, ${rgba[2]}, ${rgba[3]})`);
  } else if (params.action === 'set_frame_range') {
    if (typeof params.frameStart === 'number') lines.push(`bpy.context.scene.frame_start = ${Math.round(params.frameStart)}`);
    if (typeof params.frameEnd === 'number') lines.push(`bpy.context.scene.frame_end = ${Math.round(params.frameEnd)}`);
  }
  if (params.saveToPath) {
    lines.push(`bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(params.saveToPath)})`);
  }
  return lines.join('\n');
}

export function buildBlenderLaunchGuiInvocation(params: {
  blendFile?: string;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  const args: string[] = [];
  if (params.blendFile) args.push(params.blendFile);
  return {
    toolId: 'blender',
    action: 'launch_gui',
    args,
    cwd: params.cwd,
    root: params.root,
    isMutating: false,
  };
}

export function buildBlenderInspectInvocation(params: {
  blendFile: string;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  return {
    toolId: 'blender',
    action: 'inspect',
    args: ['--background', params.blendFile, '--python-expr', buildBlenderInspectSceneScript()],
    cwd: params.cwd,
    root: params.root,
    isMutating: false,
    timeoutMs: 30000,
  };
}

export function buildBlenderScriptInvocation(params: {
  blendFile?: string;
  scriptPath: string;
  outputBlendPath?: string;
  cwd?: string;
  root?: string;
  extraArgs?: string[];
  explicitlyConfirmed?: boolean;
  timeoutMs?: number;
}): LocalToolInvocation {
  const protectedFile = isProtectedBlendFile(params.outputBlendPath || params.blendFile);
  const args = ['--background'];
  if (params.blendFile) args.push(params.blendFile);
  args.push('--python', params.scriptPath);
  if (params.extraArgs?.length) {
    args.push('--', ...params.extraArgs);
  }
  return {
    toolId: 'blender',
    action: 'run_script',
    args,
    cwd: params.cwd,
    root: params.root,
    outputPath: params.outputBlendPath,
    verifyOutput: Boolean(params.outputBlendPath),
    isMutating: true,
    isProductionProtectedPath: protectedFile,
    explicitlyConfirmed: params.explicitlyConfirmed,
    timeoutMs: params.timeoutMs || 120000,
  };
}

export function buildBlenderRenderInvocation(params: {
  blendFile: string;
  outputPattern: string;
  frame?: number;
  frameStart?: number;
  frameEnd?: number;
  engine?: 'CYCLES' | 'BLENDER_EEVEE_NEXT' | 'BLENDER_EEVEE' | 'AUTO';
  capabilities?: Partial<BlenderCapabilities>;
  cwd?: string;
  root?: string;
  explicitlyConfirmed?: boolean;
  timeoutMs?: number;
}): LocalToolInvocation {
  const resolved = resolveSafeRenderEngine(params.engine || 'AUTO', params.capabilities);
  const args = [
    '--background',
    params.blendFile,
    '--engine',
    resolved.engine,
    '--render-output',
    params.outputPattern,
  ];
  if (resolved.engine === 'CYCLES') {
    args.push('--', '--cycles-device', resolved.device);
  }
  if (typeof params.frame === 'number') {
    args.splice(args.indexOf('--') >= 0 ? args.indexOf('--') : args.length, 0, '--render-frame', String(Math.round(params.frame)));
  } else if (typeof params.frameStart === 'number' && typeof params.frameEnd === 'number') {
    const insertAt = args.indexOf('--') >= 0 ? args.indexOf('--') : args.length;
    args.splice(insertAt, 0, '--frame-start', String(Math.round(params.frameStart)), '--frame-end', String(Math.round(params.frameEnd)), '--render-anim');
  } else {
    const insertAt = args.indexOf('--') >= 0 ? args.indexOf('--') : args.length;
    args.splice(insertAt, 0, '--render-frame', '1');
  }
  return {
    toolId: 'blender',
    action: 'render',
    args,
    cwd: params.cwd,
    root: params.root,
    outputPath: params.outputPattern,
    verifyOutput: !params.outputPattern.includes('#'),
    isMutating: true,
    isProductionProtectedPath: isProtectedBlendFile(params.outputPattern),
    explicitlyConfirmed: params.explicitlyConfirmed,
    stream: true,
    timeoutMs: params.timeoutMs || 300000,
  };
}

// ---------- Phase 12 — Anime Production Asset, Link/Append, Backup & Animation Helpers ----------

export function buildBlenderAssetAuditScript(): string {
  return [
    'import bpy, json',
    'info = {',
    '  "collections": [c.name for c in bpy.data.collections],',
    '  "armatures": [a.name for a in bpy.data.armatures],',
    '  "actions": [a.name for a in bpy.data.actions],',
    '  "cameras": [o.name for o in bpy.data.objects if o.type == "CAMERA"],',
    '  "lights": [o.name for o in bpy.data.objects if o.type == "LIGHT"],',
    '  "materials": [m.name for m in bpy.data.materials],',
    '  "libraries": [l.filepath for l in bpy.data.libraries],',
    '}',
    'print("TRICODE_ASSET_AUDIT:" + json.dumps(info))',
  ].join('\n');
}

export function buildBlenderLinkOrAppendScript(params: {
  sourceBlendPath: string;
  datablockType: 'Collection' | 'Object' | 'Material' | 'Action' | 'Camera';
  datablockName: string;
  linkMode: 'link' | 'append';
  saveToPath?: string;
}): string {
  const isLink = params.linkMode === 'link';
  const lines = [
    'import bpy',
    `src = ${JSON.stringify(params.sourceBlendPath)}`,
    `with bpy.data.libraries.load(src, link=${isLink ? 'True' : 'False'}) as (data_from, data_to):`,
    `    bucket = ${JSON.stringify(
      params.datablockType === 'Collection'
        ? 'collections'
        : params.datablockType === 'Object'
        ? 'objects'
        : params.datablockType === 'Material'
        ? 'materials'
        : params.datablockType === 'Action'
        ? 'actions'
        : 'cameras'
    )}`,
    '    src_list = getattr(data_from, bucket)',
    `    target_name = ${JSON.stringify(params.datablockName)}`,
    '    if target_name in src_list:',
    '        setattr(data_to, bucket, [target_name])',
    '    else:',
    '        raise ValueError(f"Datablock {target_name} not found in {src}")',
  ];
  if (params.datablockType === 'Collection') {
    lines.push('for col in data_to.collections:');
    lines.push('    if col and col.name not in bpy.context.scene.collection.children:');
    lines.push('        bpy.context.scene.collection.children.link(col)');
  }
  if (params.saveToPath) {
    lines.push(`bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(params.saveToPath)})`);
  }
  return lines.join('\n');
}

export function buildBlenderBackupScript(backupPath: string): string {
  return [
    'import bpy',
    `bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(backupPath)}, copy=True)`,
    `print("TRICODE_BACKUP_SAVED:" + ${JSON.stringify(backupPath)})`,
  ].join('\n');
}

export function buildBlenderAnimationAuditScript(params: {
  requiredRigNames: string[];
  requiredActionNames: string[];
}): string {
  return [
    'import bpy, json',
    `req_rigs = ${JSON.stringify(params.requiredRigNames)}`,
    `req_actions = ${JSON.stringify(params.requiredActionNames)}`,
    'rigs = [o.name for o in bpy.data.objects if o.type == "ARMATURE"]',
    'actions = [a.name for a in bpy.data.actions]',
    'cameras = [o.name for o in bpy.data.objects if o.type == "CAMERA"]',
    'missing_rigs = [r for r in req_rigs if r not in rigs]',
    'missing_actions = [a for a in req_actions if a not in actions]',
    'print("TRICODE_ANIM_AUDIT:" + json.dumps({"rigs": rigs, "actions": actions, "cameras": cameras, "missingRigs": missing_rigs, "missingActions": missing_actions}))',
  ].join('\n');
}

export const blenderAdapter: LocalToolAdapter = {
  spec: {
    id: 'blender',
    name: 'Blender',
    category: 'creative',
    description: '3D scene creation, background Python automation, and rendering.',
    minVersion: '3.0.0',
    defaultBinaryNames: ['blender'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  buildQuickTestArgs: () => ['--version'],
  parseVersionOutput: (raw) => {
    const m = raw.match(/Blender\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i);
    return m ? m[1] : raw.split(/\r?\n/)[0]?.trim().slice(0, 48) || '';
  },
};
