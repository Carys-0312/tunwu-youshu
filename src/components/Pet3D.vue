<script setup lang="ts">
/**
 * 库存页上的 3D 宠物。
 *
 * 模型是 Blender 导出的 glb（没有骨骼和动画），所以：
 * - 体重驱动整体缩放，另外在躯干上烘焙了一个「肚子」morph target：
 *   加载时把肚皮区域的顶点往外撑开，运行时只改 influence，由 GPU 混合；
 * - 待机动作由代码做：慢速侧身 + 轻微上下浮动 + 呼吸缩放。
 *
 * 头部和眼镜是独立节点（GEO-Head / GEO-Glasses），这里把它们挂到一个下巴附近的
 * 轴心上，单独做转头、低头、歪头；再叠一层随机的小动作（瞥一眼、歪头、小跳），
 * 避免一直做正弦波那种机械感。眼睛跟着鼠标/页面指定的方向看。
 *
 * WebGL 不可用、模型加载失败、容器尺寸为 0 时都退回原来那个占位圆，
 * 库存页本身不会因为 3D 挂掉而白屏。
 */
import { onMounted, onUnmounted, ref, watch } from 'vue';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { loadPetModelBuffer } from '@/services/pet-model';
import type { PetMood } from '@/types/pet';
import { WEIGHT_CAP } from '@/utils/weight';

const props = defineProps<{
  weight: number;
  active?: boolean;
  mood?: PetMood;
  /** 页面指定的注视方向（-1..1）；不传就跟着鼠标走 */
  gaze?: { x: number; y: number } | null;
}>();

const emit = defineEmits<{ (e: 'tap'): void }>();

const host = ref<any>(null);
const ready = ref(false);
/** 3D 失败时把原因显示出来，方便在别人的手机上定位问题 */
const loadError = ref('');

const hostId = `pet3d-${Math.random().toString(36).slice(2, 9)}`;

function ratioFor(weight: number): number {
  return Math.max(0, Math.min(weight / WEIGHT_CAP, 1));
}

/** 3D 里的整体缩放比 0.56~1，比占位圆的 0.28 下限高，太小的熊看不清 */
function scaleFor(weight: number): number {
  return 0.56 + 0.44 * ratioFor(weight);
}

/**
 * 「长胖」的两个方向：横向变宽、纵向略矮。
 * 只放大整体看起来是「离镜头近了」，横向多涨一截才像长了肉。
 */
function fatFor(weight: number): { width: number; height: number } {
  const ratio = ratioFor(weight);
  // 肚子由下面的 morph target 负责，整体缩放只留一点点，免得头也跟着变宽
  return { width: 1 + 0.14 * ratio, height: 1 - 0.03 * ratio };
}

/* ---------- 肚子 morph ----------
 * 没有骨骼，就自己造一个「胖版」顶点集：把肚脐附近一圈顶点的 x 往外撑、
 * 正面再往前推一点，烘焙成 morph target。运行时只改 influence[0]（0~1），
 * 顶点插值在 GPU 上完成，移动端也不会多出每帧的顶点计算。
 */

/** 腰围最大加宽比例（在肚脐高度那一圈） */
const BELLY_GIRTH = 0.22;
/** 肚子正面最多前凸多少，按模型身高（归一化后约 1）算 */
const BELLY_PUSH = 0.055;
/** 影响范围：以肚脐为中心、上下各覆盖多少身高 */
const BELLY_RANGE = 0.17;

let bellyMeshes: THREE.Mesh[] = [];
let currentBelly = 0;
let targetBelly = 0;

/** 体重换算成肚子膨胀程度，轻库存时也能看出变化，用 0.75 次方压一下曲线 */
function bellyInfluence(weight: number): number {
  return Math.pow(ratioFor(weight), 0.75);
}

let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let pet: THREE.Group | null = null;
let canvas: HTMLCanvasElement | null = null;
let hostEl: HTMLElement | null = null;
let resizeObserver: ResizeObserver | null = null;
let disposed = false;

let targetScale = scaleFor(props.weight);
let currentScale = targetScale;
let targetFat = fatFor(props.weight);
let currentWidth = targetFat.width;
let currentHeight = targetFat.height;

/** 体重增加时抖一下（duang），只做一次，用来提示「刚长胖了」 */
let lastWeight = props.weight;
let grewAt = -1;
let elapsed = 0;
const clock = new THREE.Clock();

/** 当前身体姿态，每帧朝目标值靠拢，切状态时不会跳一下 */
let poseX = 0;
let poseY = 0.16;
let poseZ = 0;
let poseScale = 1;

/** 头部轴心：GEO-Head + GEO-Glasses 挂在这个节点下单独转 */
let headPivot: THREE.Object3D | null = null;
let headYaw = 0;
let headYawV = 0;
let headPitch = 0;
let headPitchV = 0;
let headRoll = 0;
let headRollV = 0;

/** 尾巴和右前爪也各挂一个轴心，用来摇尾巴、抬手打招呼 */
let tailPivot: THREE.Object3D | null = null;
let wavePivot: THREE.Object3D | null = null;
/** 眼睛（眯眼笑）和嘴巴（微笑）按需缩放；节点自带烘焙缩放，不能直接写 1 */
let squintNodes: { node: THREE.Object3D; scaleY: number }[] = [];
let smileNode: THREE.Object3D | null = null;
let smileScaleX = 1;

/** 眨眼：每隔 2.6~6 秒自动眨一次，和随机小动作互不干扰 */
const BLINK_DUR = 0.24;
let nextBlinkAt = 2.6 + Math.random() * 3.4;
let blinkStart = -1;

/** 起跳高度也走弹簧，落地才有重量感，不像被线性插值拽上去 */
let lift = 0;
let liftV = 0;

/** 鼠标在容器里的相对位置，-1..1 */
let pointerX = 0;
let pointerY = 0;

/** 手动拖动产生的额外旋转；松手后两秒半慢慢回到正面 */
let userYaw = 0;
let userPitch = 0;
let userYawTarget = 0;
let userPitchTarget = 0;
let dragging = false;
let dragPointerId: number | null = null;
let dragStartX = 0;
let dragStartY = 0;
let dragMoved = 0;
let returnToFrontAt = -1;

/** 渲染循环心跳：安卓 WebView 切后台后 rAF 可能不恢复，靠看门狗把它拉起来 */
let lastTickAt = 0;
let watchdog: ReturnType<typeof setInterval> | null = null;

/**
 * 空闲小动作。每种动作按进度 p（0..1）算姿态，tick 里统一叠加到身体和头上。
 * 除了原来的瞥一眼、歪头、抬头低头、小跳，还加了招手、摸头、摇尾巴、微笑、摇头。
 */
type ActionKind =
  | 'glance_l'
  | 'glance_r'
  | 'tilt'
  | 'look_up'
  | 'look_down'
  | 'hop'
  | 'wave'
  | 'pat'
  | 'tail_wag'
  | 'smile'
  | 'shake';

const ACTION_DUR: Record<ActionKind, number> = {
  glance_l: 1.6,
  glance_r: 1.6,
  tilt: 1.4,
  look_up: 1.2,
  look_down: 1.3,
  hop: 0.75,
  wave: 2.2,
  pat: 1.8,
  tail_wag: 2.0,
  smile: 1.8,
  shake: 1.5,
};

const ACTION_KINDS = Object.keys(ACTION_DUR) as ActionKind[];

interface Action {
  kind: ActionKind;
  start: number;
  dur: number;
}

let action: Action | null = null;
let nextActionAt = 2;

function startAction(kind?: ActionKind): void {
  const picked = kind ?? ACTION_KINDS[Math.floor(Math.random() * ACTION_KINDS.length)];
  action = { kind: picked, start: elapsed, dur: ACTION_DUR[picked] };
  nextActionAt = elapsed + ACTION_DUR[picked] + 2.2 + Math.random() * 3.8;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 临界阻尼弹簧：目标突变时会自己“刹车”，比直接 lerp 自然 */
function spring(
  value: number,
  velocity: number,
  target: number,
  dt: number,
  stiffness: number,
  damping: number,
): [number, number] {
  const accel = (target - value) * stiffness - velocity * damping;
  const nextVelocity = velocity + accel * dt;
  return [value + nextVelocity * dt, nextVelocity];
}

/** 记下手指/鼠标在容器里的相对位置，用来控制眼神 */
function updateGaze(event: PointerEvent): void {
  if (!hostEl) return;
  const rect = hostEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  pointerX = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
  pointerY = clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
}

function onPointerDown(event: PointerEvent): void {
  if (!hostEl) return;
  dragging = true;
  dragPointerId = event.pointerId;
  dragStartX = event.clientX;
  dragStartY = event.clientY;
  dragMoved = 0;
  returnToFrontAt = -1;
  try {
    hostEl.setPointerCapture?.(event.pointerId);
  } catch {
    // 个别 WebView 不支持捕获，后面的 move 事件照样走 window
  }
  // 手指按下去时顺便确认渲染循环还活着（切后台回来时 rAF 可能被暂停）
  syncLoop();
  updateGaze(event);
}

function onPointerMove(event: PointerEvent): void {
  if (dragging && dragPointerId === event.pointerId) {
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    dragMoved += Math.abs(dx) + Math.abs(dy);
    userYawTarget = clamp(userYawTarget + dx * 0.014, -1.3, 1.3);
    userPitchTarget = clamp(userPitchTarget + dy * 0.007, -0.3, 0.4);
    dragStartX = event.clientX;
    dragStartY = event.clientY;
  }
  updateGaze(event);
}

function endDrag(event: PointerEvent, cancelled = false): void {
  if (!dragging) return;
  dragging = false;
  dragPointerId = null;
  try {
    hostEl?.releasePointerCapture?.(event.pointerId);
  } catch {
    // ignore
  }
  if (!cancelled && dragMoved < 8) {
    // 几乎没有移动 → 当作点击：跳一下，页面可以监听 tap 再说句话
    startAction('hop');
    emit('tap');
  } else {
    // 松手后停 2.5 秒再慢慢转回正面，让用户看清刚转到的角度
    returnToFrontAt = elapsed + 2.5;
  }
}

function onPointerUp(event: PointerEvent): void {
  endDrag(event);
}

function onPointerCancel(event: PointerEvent): void {
  endDrag(event, true);
}

watch(
  () => props.weight,
  (next) => {
    targetScale = scaleFor(next);
    targetFat = fatFor(next);
    targetBelly = bellyInfluence(next);
    // 变胖才抖，用掉/过期回落时安静一点
    if (next > lastWeight + 0.01) grewAt = elapsed;
    lastWeight = next;
  },
);

watch(
  () => props.active,
  () => syncLoop(),
);

/** uni-app 的 <view> 在不同端拿到的东西不一样，挨个试 */
function resolveHost(): HTMLElement | null {
  const raw: any = host.value;
  const el = raw?.$el ?? (raw instanceof HTMLElement ? raw : null);
  if (el) return el as HTMLElement;
  return typeof document === 'undefined' ? null : document.getElementById(hostId);
}

function resize() {
  if (!renderer || !camera || !hostEl) return;
  const width = hostEl.clientWidth;
  const height = hostEl.clientHeight;
  if (!width || !height) return;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

let frames = 0;
let sampled = 0;
let adapted = false;

function tick() {
  if (!renderer || !scene || !camera) return;
  // 切后台回来时 delta 可能是几十秒，夹一下防止角色瞬移
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;
  lastTickAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  if (pet) {
    const t = elapsed;
    const mood = props.mood ?? 'idle';

    // 空闲时每 3~8 秒做一个小动作，动作进行中不打断
    if (mood !== 'idle') action = null;
    else if (!action && t >= nextActionAt) startAction();

    const act = action && t - action.start < action.dur ? action : (action = null);
    const p = act ? (t - act.start) / act.dur : 0;
    // 两端平滑起落的振幅，动作不会突然开始/结束
    const amp = act ? Math.sin(Math.PI * Math.min(p, 1)) : 0;

    // ---- 身体 ----
    let rotX = 0;
    let rotY = 0.16 + Math.sin(t * 0.46) * 0.26;
    let rotZ = Math.sin(t * 0.41 + 1.1) * 0.014;
    let scaleMul = 1;
    let liftTarget = 0;

    if (mood === 'thinking') {
      rotY = 0.12 + Math.sin(t * 0.25) * 0.1;
      rotZ = Math.sin(t * 0.7 + 0.4) * 0.01;
    } else if (mood === 'speaking') {
      rotY = 0.16 + Math.sin(t * 2.1) * 0.05;
      rotZ = Math.sin(t * 3.1) * 0.01;
      liftTarget = Math.abs(Math.sin(t * 3.4)) * 0.012;
      scaleMul = 1 + Math.sin(t * 3.4) * 0.005;
    } else if (mood === 'error') {
      rotY = 0.16;
      rotZ = Math.sin(t * 22) * 0.02;
      scaleMul = 0.965;
    }

    // 小动作叠加：一部分作用在身体上，一部分留给头、尾巴和表情
    let headYawAdd = 0;
    let headPitchAdd = 0;
    let headRollAdd = 0;
    let tailAngle = 0;
    let waveAngle = 0;
    let squint = 1;
    let smileScale = 1;
    let squash = 0;

    if (act && amp > 0) {
      switch (act.kind) {
        case 'glance_l':
          headYawAdd = 0.42 * amp;
          headPitchAdd = -0.06 * amp;
          headRollAdd = 0.05 * amp;
          break;
        case 'glance_r':
          headYawAdd = -0.42 * amp;
          headPitchAdd = -0.06 * amp;
          headRollAdd = -0.05 * amp;
          break;
        case 'tilt':
          headRollAdd = 0.24 * amp;
          headPitchAdd = 0.03 * amp;
          break;
        case 'look_up':
          headPitchAdd = -0.3 * amp;
          liftTarget += 0.01 * amp;
          break;
        case 'look_down':
          headPitchAdd = 0.2 * amp;
          headRollAdd = 0.08 * amp;
          break;
        case 'hop':
          liftTarget += 0.08 * amp;
          break;
        case 'wave': {
          // 右前爪抬起来左右摆，像在打招呼
          const swing = Math.sin(p * Math.PI * 8);
          waveAngle = (1.1 + swing * 0.55) * amp;
          headRollAdd = -0.12 * amp;
          headYawAdd = -0.08 * amp;
          liftTarget += 0.012 * Math.abs(Math.sin(p * Math.PI * 4)) * amp;
          break;
        }
        case 'pat': {
          // 被摸头：脑袋往下压两次，身体跟着轻轻一缩
          const pat = Math.abs(Math.sin(p * Math.PI * 2));
          headPitchAdd = 0.3 * pat * amp;
          headRollAdd = 0.05 * Math.sin(p * Math.PI * 2) * amp;
          squash = 0.038 * pat * amp;
          liftTarget -= 0.008 * pat * amp;
          break;
        }
        case 'tail_wag':
          // 尾巴先抬起来再上下甩，避免摆到身后被身体挡住
          tailAngle = (-0.38 + Math.sin(p * Math.PI * 6) * 0.38) * amp;
          headRollAdd = 0.09 * amp;
          rotZ += Math.sin(p * Math.PI * 3) * 0.035 * amp;
          break;
        case 'smile':
          // 眯眼 + 嘴角放大一点，看起来在笑
          squint = 1 - 0.58 * amp;
          smileScale = 1 + 0.28 * amp;
          headRollAdd = 0.1 * amp;
          liftTarget += 0.012 * Math.abs(Math.sin(p * Math.PI * 2)) * amp;
          break;
        case 'shake':
          // 左右摇头
          headYawAdd = Math.sin(p * Math.PI * 6) * 0.46 * amp;
          break;
      }
    }

    const k = Math.min(1, dt * 10);
    poseX += (rotX - poseX) * k;
    poseY += (rotY - poseY) * k;
    poseZ += (rotZ - poseZ) * k;
    poseScale += (scaleMul - poseScale) * k;
    [lift, liftV] = spring(lift, liftV, liftTarget, dt, 150, 22);

    // 手指拖动产生的旋转；松手 2.5 秒后慢慢转回正面
    if (!dragging && returnToFrontAt > 0 && t > returnToFrontAt) {
      userYawTarget = 0;
      userPitchTarget = 0;
      if (Math.abs(userYaw) < 0.01 && Math.abs(userPitch) < 0.01) returnToFrontAt = -1;
    }
    const dragEase = Math.min(1, dt * 9);
    userYaw += (userYawTarget - userYaw) * dragEase;
    userPitch += (userPitchTarget - userPitch) * dragEase;

    pet.rotation.x = poseX + userPitch;
    pet.rotation.y = poseY + userYaw;
    pet.rotation.z = poseZ;
    // 呼吸时上下浮一点，加上起跳的高度
    pet.position.y = lift + Math.sin(t * 1.35) * 0.006;
    const ease = Math.min(1, dt * 4);
    currentScale += (targetScale - currentScale) * ease;
    currentWidth += (targetFat.width - currentWidth) * ease;
    currentHeight += (targetFat.height - currentHeight) * ease;
    // 肚子不是瞬间鼓起来，跟着体重一起慢慢过渡
    currentBelly += (targetBelly - currentBelly) * ease;
    for (const mesh of bellyMeshes) {
      const influences = mesh.morphTargetInfluences;
      if (influences) influences[0] = currentBelly;
    }
    // 长胖瞬间的抖动：指数衰减的正弦，1.2 秒内自己停
    let jiggle = 0;
    if (grewAt >= 0) {
      const age = t - grewAt;
      if (age < 1.2) jiggle = Math.exp(-age * 5) * Math.sin(age * 22);
      else grewAt = -1;
    }
    const breathe = 1 + Math.sin(t * 1.9) * 0.01;
    const bodyScale = currentScale * breathe * poseScale * (1 + jiggle * 0.05);
    pet.scale.set(
      bodyScale * currentWidth,
      bodyScale * currentHeight * (1 - squash) * (1 - jiggle * 0.03),
      bodyScale * currentWidth,
    );

    // ---- 头 ----
    if (headPivot) {
      let hYaw = 0;
      let hPitch = 0;
      let hRoll = 0;

      if (mood === 'thinking') {
        // 低头、偶尔往两侧瞟，像在翻库存
        hPitch = 0.2 + Math.sin(t * 0.8) * 0.02;
        hYaw = Math.sin(t * 0.55) * 0.1;
        hRoll = 0.05;
      } else if (mood === 'speaking') {
        // 说话时点头，不带动整个身体
        hPitch = Math.sin(t * 6.8) * 0.09;
        hYaw = Math.sin(t * 2.2) * 0.07;
      } else if (mood === 'error') {
        hPitch = 0.16;
        hRoll = Math.sin(t * 20) * 0.045;
      } else {
        // 待机：眼睛跟着鼠标（或页面指定的输入框）看
        const gaze = props.gaze ?? { x: pointerX, y: pointerY };
        hYaw = clamp(gaze.x, -1, 1) * 0.34 + Math.sin(t * 0.27) * 0.09;
        hPitch = clamp(gaze.y, -1, 1) * 0.16 + Math.sin(t * 0.21 + 1.2) * 0.035;
        hRoll = Math.sin(t * 0.33 + 0.6) * 0.03;
      }

      if (act && amp > 0) {
        hYaw += headYawAdd;
        hPitch += headPitchAdd;
        hRoll += headRollAdd;
      }

      [headYaw, headYawV] = spring(headYaw, headYawV, clamp(hYaw, -0.58, 0.58), dt, 130, 20);
      [headPitch, headPitchV] = spring(headPitch, headPitchV, clamp(hPitch, -0.35, 0.4), dt, 130, 20);
      [headRoll, headRollV] = spring(headRoll, headRollV, clamp(hRoll, -0.26, 0.26), dt, 130, 20);
      headPivot.rotation.set(headPitch, headYaw, headRoll);
    }

    // ---- 眨眼 ----
    if (t >= nextBlinkAt) {
      blinkStart = t;
      nextBlinkAt = t + 2.6 + Math.random() * 3.4;
    }
    let blink = 1;
    const blinkP = (t - blinkStart) / BLINK_DUR;
    if (blinkP >= 0 && blinkP < 1) blink = 1 - 0.95 * Math.sin(Math.PI * blinkP);

    // ---- 尾巴 / 前爪 / 表情 ----
    if (tailPivot) tailPivot.rotation.z = tailAngle;
    if (wavePivot) wavePivot.rotation.z = waveAngle;
    for (const item of squintNodes) item.node.scale.y = item.scaleY * squint * blink;
    if (smileNode) smileNode.scale.x = smileScaleX * smileScale;
  }

  renderer.render(scene, camera);

  // 掉帧就降采样，别让低端机烫手
  if (!adapted && renderer) {
    frames += 1;
    sampled += dt;
    if (sampled > 2.5) {
      if (frames / sampled < 40) {
        renderer.setPixelRatio(1);
        resize();
      }
      adapted = true;
    }
  }
}

/**
 * 找出所有头部零件。
 *
 * 旧模型导出时头和眼镜是同级节点（GEO-Head / GEO-Glasses）；
 * 新模型是扁平导出，头、耳朵、眼睛、口鼻、胡须卡片全是同级根节点，
 * 只转 Head 会把五官留在原地，所以按名字把整组收进来。
 */
const HEAD_PART_RE =
  /^(?:Head$|DenseFur_Head$|LoftFur_Head$|Ear_|DenseFur_Ear_|LoftFur_Ear_|EarInner_|DenseFur_EarInner_|LoftFur_EarInner_|CheekFluff_|DenseFur_CheekFluff_|LoftFur_CheekFluff_|EyeMask_|DenseFur_EyeMask_|LoftFur_EyeMask_|Eye_|Iris_|Pupil_|EyeReflection_|Chin$|DenseFur_Chin$|LoftFur_Chin$|Muzzle_|DenseFur_Muzzle_|LoftFur_Muzzle_|Nose$|Smile$|HeadTop_|Cheek_FurCards_|Ear_FurCards_|EarInner_FurCards_|Brow_)/;

function collectHeadParts(root: THREE.Object3D): THREE.Object3D[] {
  const oldHead = root.getObjectByName('GEO-Head');
  if (oldHead) {
    const glasses = root.getObjectByName('GEO-Glasses');
    return glasses ? [oldHead, glasses] : [oldHead];
  }
  return root.children.filter((node) => HEAD_PART_RE.test(node.name));
}

/**
 * 把头（连同耳朵、眼睛、口鼻）挂到下巴附近的轴心上，转头才不是绕着头心转。
 * 各零件是同级节点，直接转其中任何一个都会各转各的。
 */
function attachHead(root: THREE.Object3D): THREE.Object3D | null {
  const parts = collectHeadParts(root);
  if (!parts.length) return null;

  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  for (const part of parts) box.expandByObject(part);
  const center = box.getCenter(new THREE.Vector3());
  const jaw = new THREE.Vector3(
    center.x,
    box.min.y + (box.max.y - box.min.y) * 0.28,
    center.z,
  );

  const pivot = new THREE.Object3D();
  root.add(pivot);
  pivot.position.copy(root.worldToLocal(jaw.clone()));
  root.updateMatrixWorld(true);

  // attach 会保留世界变换，头和五官不会因为换父节点而错位
  for (const part of parts) pivot.attach(part);
  return pivot;
}

/** 把一组同级节点挂到世界坐标里的一个轴心上 */
function pivotAt(
  root: THREE.Object3D,
  parts: THREE.Object3D[],
  anchor: THREE.Vector3,
): THREE.Object3D {
  const pivot = new THREE.Object3D();
  root.add(pivot);
  pivot.position.copy(root.worldToLocal(anchor.clone()));
  root.updateMatrixWorld(true);
  for (const part of parts) pivot.attach(part);
  return pivot;
}

/** 尾巴：Tail_Base / Tail_Fluff_* / TailTip_* 都是同级根节点，挂在尾根上左右摆 */
function attachTail(root: THREE.Object3D): THREE.Object3D | null {
  const parts = root.children.filter((node) => /^Tail/.test(node.name));
  if (!parts.length) return null;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  for (const part of parts) box.expandByObject(part);
  const anchor = new THREE.Vector3(
    (box.min.x + box.max.x) / 2,
    box.min.y,
    (box.min.z + box.max.z) / 2,
  );
  return pivotAt(root, parts, anchor);
}

/** 右前爪和它的手指：挂在腕部，抬手时整只手一起抬起来 */
function attachWavePaw(root: THREE.Object3D): THREE.Object3D | null {
  const parts = root.children.filter((node) => /^(?:PawFR|Finger_R[0-2])$/.test(node.name));
  if (!parts.length) return null;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  for (const part of parts) box.expandByObject(part);
  const anchor = new THREE.Vector3(
    (box.min.x + box.max.x) / 2,
    box.max.y,
    (box.min.z + box.max.z) / 2,
  );
  return pivotAt(root, parts, anchor);
}

/**
 * 给躯干（Body）和肚皮贴片（BellyPatch）各烘焙一个「胖版」morph target。
 * 肚脐位置直接取 BellyPatch 的包围盒中心，不依赖建模坐标系。
 */
function buildBellyMorph(root: THREE.Object3D): THREE.Mesh[] {
  const body = root.getObjectByName('Body');
  const patch = root.getObjectByName('BellyPatch');
  const anchor = patch ?? body;
  if (!anchor) return [];
  const groups = [body, patch].filter((node): node is THREE.Object3D => !!node);

  root.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const belly = new THREE.Box3()
    .setFromObject(anchor)
    .getCenter(new THREE.Vector3())
    .applyMatrix4(rootInv);

  const meshes: THREE.Mesh[] = [];
  const seen = new Set<THREE.Mesh>();
  for (const group of groups) {
    group.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && !seen.has(mesh)) {
        seen.add(mesh);
        meshes.push(mesh);
      }
    });
  }

  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const d = new THREE.Vector3();
  const toRoot = new THREE.Matrix4();
  const toLocal = new THREE.Matrix4();
  const linear = new THREE.Matrix3();

  for (const mesh of meshes) {
    const geo = mesh.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute('position');
    const nor = geo.getAttribute('normal');
    if (!pos || !nor) continue;

    // 顶点换到「归一化后的角色坐标」里算，身高约等于 1
    toRoot.copy(rootInv).multiply(mesh.matrixWorld);
    toLocal.copy(mesh.matrixWorld).invert().multiply(root.matrixWorld);
    linear.setFromMatrix4(toLocal);

    const delta = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 1) {
      p.fromBufferAttribute(pos, i).applyMatrix4(toRoot);
      const dy = (p.y - belly.y) / BELLY_RANGE;
      if (Math.abs(dy) >= 1) continue;
      const falloff = Math.pow(1 - dy * dy, 1.5);

      // 腰围：离中线越远撑得越多，轮廓在正面看会明显变宽
      const girth = (p.x - belly.x) * BELLY_GIRTH * falloff;
      // 正面：只推朝镜头的一侧，后背不动，避免整个人像气球
      n.fromBufferAttribute(nor, i).transformDirection(toRoot);
      const push = n.z > 0 ? n.z * BELLY_PUSH * falloff : 0;

      d.set(girth, 0, push).applyMatrix3(linear);
      if (!d.lengthSq()) continue;
      delta[i * 3] = d.x;
      delta[i * 3 + 1] = d.y;
      delta[i * 3 + 2] = d.z;
    }

    geo.morphAttributes.position = [new THREE.BufferAttribute(delta, 3)];
    geo.morphTargetsRelative = true;
    mesh.morphTargetInfluences = [0];
    mesh.morphTargetDictionary = { belly: 0 };
  }

  return meshes;
}

function disposeObject(root: THREE.Object3D) {
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (material) material.dispose();
    }
  });
}

/**
 * 低端安卓机不一定能按「高性能 + 抗锯齿」建出 WebGL 上下文，
 * 失败时依次降级重试；仍然失败就把错误抛给上层，显示静态小囤 + 原因。
 */
function webglSupport(): string {
  const check = (name: 'webgl2' | 'webgl'): boolean => {
    try {
      const probe = document.createElement('canvas');
      const ctx: any = probe.getContext(name);
      if (!ctx) return false;
      ctx.getExtension?.('WEBGL_lose_context')?.loseContext();
      return true;
    } catch {
      return false;
    }
  };
  return `WebGL2=${check('webgl2') ? '有' : '无'} / WebGL1=${check('webgl') ? '有' : '无'}`;
}

function createRenderer(target: HTMLCanvasElement): THREE.WebGLRenderer {
  const attempts: any[] = [
    { canvas: target, alpha: true, antialias: true, powerPreference: 'high-performance' },
    { canvas: target, alpha: true, antialias: false, powerPreference: 'default' },
    { canvas: target, alpha: true, antialias: false },
  ];
  let lastError: unknown = null;
  for (const options of attempts) {
    try {
      return new THREE.WebGLRenderer(options);
    } catch (err) {
      lastError = err;
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError ?? '');
  throw new Error(`WebGL 初始化失败（${webglSupport()}）${detail ? `：${detail}` : ''}`);
}

/** 把异常压成一行短文案，显示在静态小囤下面，方便在别人的手机上定位问题 */
function formatError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const short = raw.replace(/\s+/g, ' ').trim().slice(0, 80);
  return `3D 不可用：${short || '未知错误'}`;
}

/** App 端读模型偶尔会卡住不回调，超时就退回静态图，别让页面一直等 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function init() {
  hostEl = resolveHost();
  if (!hostEl || !hostEl.clientWidth || !hostEl.clientHeight) {
    // 布局还没算出来就等一帧，直接放弃会让 3D 永远不出现
    await new Promise((r) => setTimeout(r, 60));
    hostEl = resolveHost();
  }
  if (!hostEl) throw new Error('找不到 3D 容器');

  canvas = document.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  hostEl.appendChild(canvas);
  // GPU 重置/显存不足时上下文会丢，页面退回静态图并说明原因
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    loadError.value = '3D 上下文丢失（手机 GPU 重置），已退回静态图';
    ready.value = false;
    renderer?.setAnimationLoop(null);
  });

  renderer = createRenderer(canvas);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  // environmentIntensity 是 three r163 才有的，@types/three 目前钉在 0.160
  (scene as any).environmentIntensity = 0.9;
  (room as any).dispose?.();
  pmrem.dispose();

  camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
  camera.position.set(0, 0.56, 2.05);
  camera.lookAt(0, 0.52, 0);

  const key = new THREE.DirectionalLight(0xfff1dc, 2.1);
  key.position.set(2.4, 3, 2.6);
  const rim = new THREE.DirectionalLight(0xffcf8a, 1.1);
  rim.position.set(-2.4, 1.2, -1.8);
  scene.add(key, rim);

  const buffer = await withTimeout(loadPetModelBuffer(), 15000, '模型读取超时（15 秒）');
  const gltf = await new Promise<any>((resolve, reject) => {
    // 模型用 meshopt 压缩过（262MB → 8.5MB），解码器由 three 自带，不需要额外的 wasm 文件
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(buffer, '', resolve, reject);
  });
  if (disposed) return;

  const root: THREE.Object3D = gltf.scene;
  // 导出时带进来的摄影棚地面 / 背景板，在这个卡片里用不上，留着会把角色挤到角落
  for (const name of ['Floor', 'StudioGround']) {
    const ground = root.getObjectByName(name);
    ground?.parent?.remove(ground);
  }

  // 导出时瞳孔的材质（Mat_EyeGlass）丢了颜色，glTF 里只剩默认的白色金属，
  // 远看就像没有眼珠、只留一圈琥珀虹膜。这里按节点名把瞳孔换成深棕色。
  const pupilMaterial = new THREE.MeshStandardMaterial({
    color: 0x23130b,
    roughness: 0.35,
    metalness: 0.05,
  });
  root.traverse((node) => {
    if (!(node as THREE.Mesh).isMesh) return;
    if (/^Pupil_[LR]$/.test(node.name)) (node as THREE.Mesh).material = pupilMaterial;
  });

  // 归一化成「脚在 y=0、身高 1」，之后相机取景就不依赖建模单位
  let box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const height = size.y || 1;
  root.scale.setScalar(1 / height);
  box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y -= box.min.y;

  headPivot = attachHead(root);

  tailPivot = attachTail(root);
  wavePivot = attachWavePaw(root);

  bellyMeshes = buildBellyMorph(root);
  targetBelly = bellyInfluence(props.weight);
  currentBelly = targetBelly;

  // 眯眼笑要缩放整个眼睛（虹膜是一组网格），嘴巴单独放大一点
  squintNodes = [];
  root.traverse((node) => {
    if (/^(?:Eye_[LR]|Iris_[LR]|Pupil_[LR]|EyeReflection_)/.test(node.name)) {
      squintNodes.push({ node, scaleY: node.scale.y });
    }
  });
  smileNode = root.getObjectByName('Smile') ?? null;
  smileScaleX = smileNode ? smileNode.scale.x : 1;

  pet = new THREE.Group();
  pet.add(root);
  pet.scale.setScalar(currentScale);
  scene.add(pet);

  resizeObserver =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => resize());
  resizeObserver?.observe(hostEl);
  window.addEventListener('resize', resize);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('focus', syncLoop);
  window.addEventListener('pageshow', syncLoop);
  hostEl?.addEventListener('pointerdown', onPointerDown);
  resize();

  document.addEventListener('visibilitychange', syncLoop);
  ready.value = true;
  startWatchdog();
  syncLoop();
}

/** 切 tab 或切后台时停掉渲染循环，回来再续上 */
function syncLoop() {
  if (!renderer || disposed) return;
  // 只按页面是否可见决定要不要渲染，不再看 document.hidden：
  // 安卓 App 的 WebView 里它有时在页面明明可见时仍为 true，循环会再也起不来。
  renderer.setAnimationLoop(props.active === false ? null : tick);
  if (props.active !== false) {
    lastTickAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }
}

/** 部分安卓 WebView 切后台后不会自动恢复 rAF，定时器发现心跳停了就重新拉起循环 */
function startWatchdog(): void {
  stopWatchdog();
  watchdog = setInterval(() => {
    if (disposed || !renderer || props.active === false) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastTickAt > 1500) {
      renderer.setAnimationLoop(tick);
      lastTickAt = now;
    }
  }, 1000);
}

function stopWatchdog(): void {
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = null;
  }
}

function cleanup() {
  disposed = true;
  stopWatchdog();
  document.removeEventListener('visibilitychange', syncLoop);
  window.removeEventListener('resize', resize);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerCancel);
  window.removeEventListener('focus', syncLoop);
  window.removeEventListener('pageshow', syncLoop);
  hostEl?.removeEventListener('pointerdown', onPointerDown);
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (renderer) {
    renderer.setAnimationLoop(null);
    if (scene) disposeObject(scene);
    renderer.dispose();
    renderer.forceContextLoss();
    renderer = null;
  }
  canvas?.remove();
  canvas = null;
  scene = null;
  camera = null;
  pet = null;
}

onMounted(() => {
  clock.start();
  init().catch((err) => {
    console.warn('[pet3d] 3D 角色没起来，用静态图顶上', err);
    loadError.value = formatError(err);
    cleanup();
  });
});

onUnmounted(cleanup);

defineExpose({ ready });
</script>

<template>
  <view class="pet3d">
    <view class="pet3d__glow"></view>
    <view :id="hostId" ref="host" class="pet3d__host"></view>
    <view v-if="!ready" class="pet3d__fallback">
      <image class="pet3d__fallback-img" src="/static/pet/fallback.png" mode="aspectFit" />
      <view v-if="loadError" class="pet3d__fallback-err">{{ loadError }}</view>
    </view>
  </view>
</template>

<style scoped>
.pet3d {
  position: relative;
  width: 100%;
  height: 100%;
}

/* 角色脚下的接触阴影，纯 CSS，比开真实阴影便宜 */
.pet3d__glow {
  position: absolute;
  left: 50%;
  bottom: 4%;
  width: 72%;
  height: 16%;
  transform: translateX(-50%);
  border-radius: 50%;
  background: radial-gradient(closest-side, rgba(154, 101, 20, 0.34), rgba(154, 101, 20, 0));
  pointer-events: none;
}

.pet3d__host {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  /* 横向拖动转角色，纵向仍然让页面滚动 */
  touch-action: pan-y;
  cursor: grab;
  user-select: none;
}

.pet3d__fallback {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.pet3d__fallback-img {
  width: 86%;
  height: 86%;
}

.pet3d__fallback-err {
  position: absolute;
  left: 12rpx;
  right: 12rpx;
  bottom: 4rpx;
  display: block;
  max-height: 2.7em;
  overflow: hidden;
  padding: 6rpx 12rpx;
  border-radius: 10rpx;
  background: rgba(255, 248, 230, 0.88);
  font-size: 18rpx;
  line-height: 1.35;
  color: rgba(120, 78, 20, 0.82);
  text-align: center;
  word-break: break-all;
}
</style>
