/**
 * Universal SMPL-22 -> Open-Source Blender / Mixamo / glTF Humanoid Retargeter
 *
 * Uses world-space bind-pose conjugation with automatic facing (+Z) detection
 * and per-limb rest-direction alignment (handles T-pose, A-pose, and -Z/Z-up rigs).
 */

import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

export const SMPL_PARENTS = [
  -1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19,
];

// Matches src/utils/motionhub_preview.py SMPL_BODY_REST_OFFSETS exactly
export const SMPL_REST_OFFSETS = [
  [0.0, 0.0, 0.0],
  [0.09, -0.08, 0.0],
  [-0.09, -0.08, 0.0],
  [0.0, 0.11, 0.0],
  [0.0, -0.4, 0.0],
  [0.0, -0.4, 0.0],
  [0.0, 0.13, 0.0],
  [0.0, -0.41, 0.0],
  [0.0, -0.41, 0.0],
  [0.0, 0.14, 0.0],
  [0.0, -0.05, 0.13],
  [0.0, -0.05, 0.13],
  [0.0, 0.16, 0.0],
  [0.08, 0.08, 0.0],
  [-0.08, 0.08, 0.0],
  [0.0, 0.18, 0.01],
  [0.15, 0.0, 0.0],
  [-0.15, 0.0, 0.0],
  [0.28, 0.0, 0.0],
  [-0.28, 0.0, 0.0],
  [0.25, 0.0, 0.0],
  [-0.25, 0.0, 0.0],
];

// Compute SMPL rest joint positions
export const SMPL_REST_POS = (() => {
  const pos = [];
  for (let j = 0; j < 22; j++) {
    const o = SMPL_REST_OFFSETS[j];
    if (j === 0) {
      pos.push(new THREE.Vector3(o[0], o[1], o[2]));
    } else {
      const p = pos[SMPL_PARENTS[j]];
      pos.push(new THREE.Vector3(p.x + o[0], p.y + o[1], p.z + o[2]));
    }
  }
  return pos;
})();

// Primary child index for bind-direction alignment (null for hips & leaf bones;
// ankles 7/8 use horizontal XZ yaw alignment only to avoid artificial +12 deg toe-up pitch)
const PRIMARY_CHILD = {
  1: 4, 4: 7,
  2: 5, 5: 8,
  3: 6, 6: 9, 9: 12,
  12: 15,
  13: 16, 16: 18, 18: 20,
  14: 17, 17: 19, 19: 21,
};

const SMPL_NEUTRAL_ROOT_Y = -SMPL_REST_POS[10].y; // 0.94m nominal neutral height for rootPos[1]
const REAL_BODY135_LEG_LEN = 0.99; // True UnifiedBody135 human hip->ankle leg length in meters (mean root_y ~1.045m)

function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/^mixamorig\d*[:_]?/, '')
    .replace(/^bip\d*[:_\s]?/, '')
    .replace(/^skeleton[_]?/, '')
    .replace(/[^a-z0-9]/g, '');
}

// Normalized aliases per SMPL-22 joint (covers Mixamo, Blender Rigify, Auto-Rig, CesiumMan)
const BONE_ALIASES = {
  0: ['hips', 'pelvis', 'root', 'torsojoint1', 'hipsjoint'],
  1: ['leftupleg', 'thighl', 'upperlegl', 'lefthip', 'legjointl1', 'lthigh'],
  2: ['rightupleg', 'thighr', 'upperlegr', 'righthip', 'legjointr1', 'rthigh'],
  3: ['spine', 'spine001', 'spine1', 'abdomen', 'torsojoint2', 'waist'],
  4: ['leftleg', 'shinl', 'calfl', 'lowerlegl', 'leftknee', 'legjointl2', 'lcalf'],
  5: ['rightleg', 'shinr', 'calfr', 'lowerlegr', 'rightknee', 'legjointr2', 'rcalf'],
  6: ['spine1', 'spine002', 'spine2', 'chest', 'abdomenupper'],
  7: ['leftfoot', 'footl', 'leftankle', 'legjointl3', 'lfoot'],
  8: ['rightfoot', 'footr', 'rightankle', 'legjointr3', 'rfoot'],
  9: ['spine2', 'spine003', 'spine3', 'upperchest', 'torsojoint3', 'chestupper'],
  10: ['lefttoebase', 'toel', 'lefttoe', 'toesl', 'legjointl5', 'ltoe'],
  11: ['righttoebase', 'toer', 'righttoe', 'toesr', 'legjointr5', 'rtoe'],
  12: ['neck', 'neck001', 'neckjoint1'],
  13: ['leftshoulder', 'shoulderl', 'claviclel', 'leftcollar', 'lclavicle'],
  14: ['rightshoulder', 'shoulderr', 'clavicler', 'rightcollar', 'rclavicle'],
  15: ['head', 'neckjoint2'],
  16: ['leftarm', 'upperarml', 'leftupperarm', 'armjointl4', 'luarm'],
  17: ['rightarm', 'upperarmr', 'rightupperarm', 'armjointr', 'ruarm'],
  18: ['leftforearm', 'forearml', 'lowerarml', 'leftelbow', 'armjointl3', 'llarm'],
  19: ['rightforearm', 'forearmr', 'lowerarmr', 'rightelbow', 'armjointr2', 'rlarm'],
  20: ['lefthand', 'handl', 'leftwrist', 'armjointl2', 'lhand'],
  21: ['righthand', 'handr', 'rightwrist', 'armjointr3', 'rhand'],
};

function findBoneMap(root) {
  const byNorm = new Map();
  const byExact = new Map();
  root.traverse((obj) => {
    if (obj.isBone) {
      const ex = obj.name.toLowerCase();
      if (!byExact.has(ex)) byExact.set(ex, obj);
      const nn = normName(obj.name);
      if (nn && !byNorm.has(nn)) byNorm.set(nn, obj);
    }
  });

  // Explicit check for Mixamo spine naming so spine/spine1/spine2 map strictly 3/6/9
  const hasMixamoSpine =
    (byNorm.has('spine') && byNorm.has('spine1') && byNorm.has('spine2')) ||
    (byExact.has('mixamorig:spine') && byExact.has('mixamorig:spine1') && byExact.has('mixamorig:spine2'));
  const hasCesium = byNorm.has('torsojoint1') && byNorm.has('torsojoint3');

  const used = new Set();
  const map = new Array(22).fill(null);

  if (hasCesium) {
    const exactCesium = {
      0: 'skeleton_torso_joint_1',
      1: 'leg_joint_l_1',
      2: 'leg_joint_r_1',
      3: 'skeleton_torso_joint_2',
      4: 'leg_joint_l_2',
      5: 'leg_joint_r_2',
      7: 'leg_joint_l_3',
      8: 'leg_joint_r_3',
      9: 'torso_joint_3',
      10: 'leg_joint_l_5',
      11: 'leg_joint_r_5',
      12: 'skeleton_neck_joint_1',
      15: 'skeleton_neck_joint_2',
      16: 'skeleton_arm_joint_l__4_',
      17: 'skeleton_arm_joint_r',
      18: 'skeleton_arm_joint_l__3_',
      19: 'skeleton_arm_joint_r__2_',
      20: 'skeleton_arm_joint_l__2_',
      21: 'skeleton_arm_joint_r__3_',
    };
    for (const [j, bn] of Object.entries(exactCesium)) {
      const b = byExact.get(bn);
      if (b) map[Number(j)] = b;
    }
    return map;
  }

  for (let j = 0; j < 22; j++) {
    let aliases = BONE_ALIASES[j] || [];
    if (hasMixamoSpine) {
      if (j === 3) aliases = ['spine'];
      if (j === 6) aliases = ['spine1'];
      if (j === 9) aliases = ['spine2'];
    }
    for (const a of aliases) {
      const cand = byNorm.get(a);
      if (cand && !used.has(cand)) {
        map[j] = cand;
        used.add(cand);
        break;
      }
    }
  }
  return map;
}

export function applyWhiteClayMaterial(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const nm = (obj.name || '').toLowerCase();
    const isJointAccent = nm.includes('joint') || nm.includes('mesh1') || nm.includes('mesh.001');
    // In Xbot.glb: Alpha_Surface (Mesh) = outer shell, Alpha_Joints (Mesh.001) = inner joints
    const matName = (obj.material?.name || '').toLowerCase();
    const isJoint = isJointAccent || matName.includes('joint');
    obj.material = new THREE.MeshStandardMaterial({
      color: isJoint ? 0xd2cec6 : 0xf2f0eb,
      roughness: isJoint ? 0.45 : 0.62,
      metalness: isJoint ? 0.14 : 0.04,
      envMapIntensity: 0.4,
    });
  });
}

export function applyClayVariant(root, bodyHex, jointHex) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const nm = (obj.name || '').toLowerCase();
    const matName = (obj.material?.name || '').toLowerCase();
    const isJoint = nm.includes('joint') || nm.includes('mesh.001') || matName.includes('joint');
    obj.material = new THREE.MeshStandardMaterial({
      color: isJoint ? jointHex : bodyHex,
      roughness: isJoint ? 0.35 : 0.50,
      metalness: isJoint ? 0.35 : 0.12,
    });
  });
}

export class SmplRetargeter {
  constructor(gltfScene, options = {}) {
    this.wrapper = new THREE.Group();
    this.modelRoot = SkeletonUtils.clone(gltfScene);
    this.wrapper.add(this.modelRoot);

    if (options.style === 'white_clay') {
      applyWhiteClayMaterial(this.modelRoot);
    } else if (options.style === 'bronze_clay') {
      applyClayVariant(this.modelRoot, 0xb89c72, 0x62513d);
    } else if (options.style === 'slate_clay') {
      applyClayVariant(this.modelRoot, 0x7c8a9c, 0x3b4452);
    } else {
      this.modelRoot.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
    }

    // Keep GLTFLoader's clean bind pose intact (do NOT call skeleton.pose() before matrixWorld is updated,
    // which double-applies Armature 0.01 scale in Mixamo GLBs like Xbot/Michelle).
    this.modelRoot.traverse((obj) => {
      if (obj.isSkinnedMesh && obj.skeleton) {
        obj.frustumCulled = false;
      }
    });
    this.wrapper.updateMatrixWorld(true);

    this.bones = findBoneMap(this.modelRoot);
    this.mappedCount = this.bones.filter(Boolean).length;
    if (!this.bones[0]) {
      throw new Error('Character GLB missing root Hips/Pelvis bone.');
    }

    // Step A: Auto-align character facing to +Z and upright +Y BEFORE recording bind pose
    const pL = this.bones[1] ? new THREE.Vector3().setFromMatrixPosition(this.bones[1].matrixWorld) : null;
    const pR = this.bones[2] ? new THREE.Vector3().setFromMatrixPosition(this.bones[2].matrixWorld) : null;
    const pHips = new THREE.Vector3().setFromMatrixPosition(this.bones[0].matrixWorld);
    const pHead = (this.bones[15] || this.bones[12] || this.bones[9]);
    const vUp = pHead
      ? new THREE.Vector3().setFromMatrixPosition(pHead.matrixWorld).sub(pHips).normalize()
      : new THREE.Vector3(0, 1, 0);

    // Fix Z-up if accidentally tilted sideways
    if (vUp.y < 0.7) {
      const qUp = new THREE.Quaternion().setFromUnitVectors(vUp, new THREE.Vector3(0, 1, 0));
      this.modelRoot.quaternion.premultiply(qUp);
      this.wrapper.updateMatrixWorld(true);
    }

    // Check facing direction using LeftHip -> RightHip cross Up (equals +Z for SMPL)
    let yawFix = 0;
    if (pL && pR) {
      const lNow = new THREE.Vector3().setFromMatrixPosition(this.bones[1].matrixWorld);
      const rNow = new THREE.Vector3().setFromMatrixPosition(this.bones[2].matrixWorld);
      const leftVec = lNow.sub(rNow).setY(0);
      if (leftVec.lengthSq() > 1e-6) {
        leftVec.normalize();
        const fwd = new THREE.Vector3().crossVectors(leftVec, new THREE.Vector3(0, 1, 0)).normalize();
        // Rotate so fwd -> (0, 0, +1)
        const angle = Math.atan2(fwd.x, fwd.z);
        if (Math.abs(angle) > 0.15) {
          yawFix = -angle;
          this.modelRoot.rotation.y += yawFix;
          this.wrapper.updateMatrixWorld(true);
        }
      }
    }

    // Step B: Capture bind-pose world positions & world quaternions (post-alignment)
    const bindPos = new Array(22).fill(null);
    const bindQuat = new Array(22).fill(null);
    for (let j = 0; j < 22; j++) {
      const b = this.bones[j];
      if (!b) continue;
      bindPos[j] = new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
      bindQuat[j] = new THREE.Quaternion();
      b.getWorldQuaternion(bindQuat[j]);
    }

    // Step C: Compute per-bone rest-direction alignment (A-pose/bind-tilt -> SMPL T-pose)
    this.qRestWorld = new Array(22).fill(null);
    for (let j = 0; j < 22; j++) {
      if (!this.bones[j]) continue;
      let qAlign = new THREE.Quaternion(); // identity
      if (j === 7 || j === 8) {
        // Horizontal XZ yaw alignment only so bind-pose flat shoe soles stay parallel to the floor
        const cIdx = j === 7 ? 10 : 11;
        if (this.bones[cIdx]) {
          const uBind = bindPos[cIdx].clone().sub(bindPos[j]).setY(0);
          const uSmpl = SMPL_REST_POS[cIdx].clone().sub(SMPL_REST_POS[j]).setY(0);
          if (uBind.length() > 1e-4 && uSmpl.length() > 1e-4) {
            uBind.normalize();
            uSmpl.normalize();
            if (uBind.dot(uSmpl) < 0.9999 && uBind.dot(uSmpl) > -0.9999) {
              qAlign.setFromUnitVectors(uBind, uSmpl);
            }
          }
        }
      } else {
        const cIdx = PRIMARY_CHILD[j];
        if (cIdx !== undefined && this.bones[cIdx]) {
          const uBind = bindPos[cIdx].clone().sub(bindPos[j]);
          const uSmpl = SMPL_REST_POS[cIdx].clone().sub(SMPL_REST_POS[j]);
          if (uBind.length() > 1e-4 && uSmpl.length() > 1e-4) {
            uBind.normalize();
            uSmpl.normalize();
            if (uBind.dot(uSmpl) < 0.9999 && uBind.dot(uSmpl) > -0.9999) {
              qAlign.setFromUnitVectors(uBind, uSmpl);
            }
          }
        } else if (options.leafUseParentAlign && SMPL_PARENTS[j] >= 0) {
          qAlign = new THREE.Quaternion();
        }
      }
      this.qRestWorld[j] = qAlign.multiply(bindQuat[j].clone());
    }

    // Reusable scratch objects (zero GC per frame; initialized before neutral-pose calibration)
    this._qTarget = new THREE.Quaternion();
    this._qParent = new THREE.Quaternion();
    this._qSmpl = new THREE.Quaternion();
    this._vRoot = new THREE.Vector3();
    this._vTmp = new THREE.Vector3();
    this._vHead = new THREE.Vector3();

    // Step D: Exact skinned-mesh neutral T-pose sole calibration + C1 smooth floor barrier
    const hipsY = bindPos[0].y;
    const ankleYs = [];
    if (bindPos[7]) ankleYs.push(bindPos[7].y);
    if (bindPos[8]) ankleYs.push(bindPos[8].y);
    const avgAnkleY = ankleYs.length ? ankleYs.reduce((a, b) => a + b, 0) / ankleYs.length : 0.08;
    this.scaleFactor = Math.max(0.2, hipsY - avgAnkleY) / REAL_BODY135_LEG_LEN;
    this.neutralHipY = SMPL_NEUTRAL_ROOT_Y * this.scaleFactor;
    this.groundOffsetY = 0.0;
    this.soleOffsetY = 0.0;
    this.ankleSoleClearY = 0.0;
    this.toeSoleClearY = 0.0;
    this._enableFloorClamp = false;

    const idQuats = Array.from({ length: 22 }, () => [0, 0, 0, 1]);
    this.applyFrame([0, SMPL_NEUTRAL_ROOT_Y, 0], idQuats);
    this.wrapper.updateMatrixWorld(true);

    // Refine scaleFactor from posed neutral upright T-pose (handles slightly bent bind poses)
    const pHipPos = new THREE.Vector3();
    this.bones[0].getWorldPosition(pHipPos);
    const posedAnkleYs = [];
    for (const aj of [7, 8]) {
      if (this.bones[aj]) {
        this.bones[aj].getWorldPosition(this._vTmp);
        posedAnkleYs.push(this._vTmp.y);
      }
    }
    const avgAnklePosedY = posedAnkleYs.length
      ? posedAnkleYs.reduce((a, b) => a + b, 0) / posedAnkleYs.length
      : avgAnkleY;
    this.scaleFactor = Math.max(0.2, pHipPos.y - avgAnklePosedY) / REAL_BODY135_LEG_LEN;
    this.neutralHipY = SMPL_NEUTRAL_ROOT_Y * this.scaleFactor;
    this.applyFrame([0, SMPL_NEUTRAL_ROOT_Y, 0], idQuats);
    this.wrapper.updateMatrixWorld(true);
    this.modelRoot.traverse((o) => {
      if (o.isSkinnedMesh && o.skeleton) o.skeleton.update();
    });

    // Compute EXACT skinned world bounding box (precise=true invokes SkinnedMesh.applyBoneTransform)
    let boxMinY = 0.0;
    try {
      const box = new THREE.Box3().setFromObject(this.modelRoot, true);
      if (Number.isFinite(box.min.y)) boxMinY = box.min.y;
    } catch (_) {
      boxMinY = 0.0;
    }
    this.neutralHipY -= boxMinY;
    this.groundOffsetY = this.neutralHipY - SMPL_NEUTRAL_ROOT_Y * this.scaleFactor;
    this.soleOffsetY = this.groundOffsetY;
    this.applyFrame([0, SMPL_NEUTRAL_ROOT_Y, 0], idQuats);
    this.wrapper.updateMatrixWorld(true);

    // Record exact sole clearances below ankle and toe joints in the y=0 calibrated neutral pose
    const calAnkleYs = [];
    for (const aj of [7, 8]) {
      if (this.bones[aj]) {
        this.bones[aj].getWorldPosition(this._vTmp);
        calAnkleYs.push(this._vTmp.y);
      }
    }
    this.ankleSoleClearY = calAnkleYs.length
      ? calAnkleYs.reduce((a, b) => a + b, 0) / calAnkleYs.length
      : 0.08;

    const calToeYs = [];
    for (const tj of [10, 11]) {
      if (this.bones[tj]) {
        this.bones[tj].getWorldPosition(this._vTmp);
        calToeYs.push(this._vTmp.y);
      }
    }
    this.toeSoleClearY = calToeYs.length
      ? calToeYs.reduce((a, b) => a + b, 0) / calToeYs.length
      : 0.025;
    this._enableFloorClamp = true;

    this.debugInfo = {
      mappedCount: this.mappedCount,
      scaleFactor: Number(this.scaleFactor.toFixed(3)),
      neutralHipY: Number(this.neutralHipY.toFixed(4)),
      groundOffsetY: Number(this.groundOffsetY.toFixed(4)),
      ankleSoleClearY: Number(this.ankleSoleClearY.toFixed(4)),
      toeSoleClearY: Number(this.toeSoleClearY.toFixed(4)),
      yawFixDeg: Number(THREE.MathUtils.radToDeg(yawFix).toFixed(1)),
      hipsY: Number(pHipPos.y.toFixed(3)),
    };
  }

  applyFrame(rootPos, worldQuats) {
    // Topological order 0..21 guarantees parent world matrix is updated before children
    const hipBone = this.bones[0];
    if (hipBone && hipBone.parent) {
      this._vRoot.set(
        rootPos[0] * this.scaleFactor,
        (rootPos[1] - SMPL_NEUTRAL_ROOT_Y) * this.scaleFactor + this.neutralHipY,
        rootPos[2] * this.scaleFactor
      );
      hipBone.parent.worldToLocal(this._vRoot);
      hipBone.position.copy(this._vRoot);
    }

    for (let j = 0; j < 22; j++) {
      const bone = this.bones[j];
      if (!bone || !this.qRestWorld[j]) continue;
      const qArr = worldQuats[j];
      this._qSmpl.set(qArr[0], qArr[1], qArr[2], qArr[3]);
      this._qTarget.copy(this._qSmpl).multiply(this.qRestWorld[j]);
      if (bone.parent) {
        bone.parent.getWorldQuaternion(this._qParent);
        bone.quaternion.copy(this._qParent).invert().multiply(this._qTarget);
      } else {
        bone.quaternion.copy(this._qTarget);
      }
      bone.updateMatrixWorld(true);
    }

    // C1 smooth floor barrier: prevents sole penetration below y=0 without abrupt vertical pops
    if (this._enableFloorClamp && hipBone && hipBone.parent) {
      let minSoleY = Infinity;
      for (const aj of [7, 8]) {
        if (this.bones[aj]) {
          this.bones[aj].getWorldPosition(this._vTmp);
          const sy = this._vTmp.y - this.ankleSoleClearY;
          if (sy < minSoleY) minSoleY = sy;
        }
      }
      for (const tj of [10, 11]) {
        if (this.bones[tj]) {
          this.bones[tj].getWorldPosition(this._vTmp);
          const sy = this._vTmp.y - this.toeSoleClearY;
          if (sy < minSoleY) minSoleY = sy;
        }
      }
      if (minSoleY < 0.012) {
        const eps = 0.006;
        const lift = 0.5 * (Math.sqrt(minSoleY * minSoleY + eps * eps) - minSoleY) - 0.5 * (Math.sqrt(0.012 * 0.012 + eps * eps) - 0.012);
        if (lift > 0.0001) {
          hipBone.getWorldPosition(this._vTmp);
          this._vTmp.y += lift;
          hipBone.parent.worldToLocal(this._vTmp);
          hipBone.position.copy(this._vTmp);
          hipBone.updateMatrixWorld(true);
        }
      }
    }
  }

  getRootWorldPosition(target) {
    const out = target || new THREE.Vector3();
    if (this.bones[0]) {
      this.bones[0].getWorldPosition(out);
    }
    return out;
  }
}
