import {useAnimations} from "@react-three/drei";
import * as React from "react";
import {useEffect, useMemo, useRef, useState} from "react";
import { stabilizeSkinning } from "./stableSkinning";
import {useFrame} from "@react-three/fiber";
import * as THREE from "three";
import { applyStreetLampLight, updateStreetLampLight } from "../../components/weather/streetLampLight";
import { createAvatarLampShadows, updateAvatarLampShadows } from "../../components/weather/avatarLampShadow";
import {useGame1} from "../../hooks/useGame1";
import useGame from "../../hooks/useGame";
import { sceneHasTerrain } from "../terrain/terrainData";
import { emitFootstep } from "../../components/weather/soundStore";
import { avatarMotion, DEFAULT_JUMP_SPEED, isOnGround, JUMP_LAND_RATE, jumpSegments, type JumpSegments } from "./avatarMotion";

// Run = the walk cycle played this much faster (the model has no run clip).
// (1/3 of the earlier 2.6: legs at ~1.3x the clip; movement speed is set separately in Ecctrl.)
const RUN_ANIMATION_RATE = 2.6 / 3;

// Walk and run legs follow the avatar's real ground speed, so the feet plant instead of sliding.
// The walk clip at normal speed covers WALK_CLIP_SPEED m/s at full model size (measured: planted
// foot travel x step rate); scaled avatars take proportionally shorter steps. Above MAX_LEG_RATE
// the walk cycle stops looking like walking (there is no run clip), so faster runs glide a little.
const WALK_CLIP_SPEED = 2.5;
const MIN_LEG_RATE = 0.6;
const MAX_LEG_RATE = 3.2;
const LEG_RATE_RESPONSE = 8; // 1/s: how quickly the leg rate follows speed changes
// Held back while walking: below BLOCKED_SPEED m/s for BLOCKED_AFTER s, the legs blend to idle.
const BLOCKED_SPEED = 0.25;
const BLOCKED_AFTER = 0.2;
const BLOCKED_BLEND_RATE = 10; // 1/s

// Where the avatar model sits on the controller body (capsule centre): lowered by the offset and
// scaled about its feet. Remote avatars use the same (RemotePlayer.tsx), so they match in size.
const CHAR_Y_POS_OFFSET = 0.35;
// Scenes without a map whose assets are real size too (MY Office, 32_L0: desks 0.75 m, office
// chairs 1.07 m), where the avatar is drawn real size like on the map (the unscaled one is ~3.1 m).
const REAL_SIZE_AVATAR_PROJECTS = new Set(["32"]);

/** Real-size avatar (~1.75 m, feet on the capsule bottom): map scenes and REAL_SIZE_AVATAR_PROJECTS. */
export function realSizeAvatar(state: any) {
    const base = String(state?.projectID ?? "").trim().split("_")[0];
    return sceneHasTerrain(state, state?.projectID) || REAL_SIZE_AVATAR_PROJECTS.has(base);
}

export function avatarPlacement(onTerrain: boolean) {
    return {
        offsetY: (onTerrain ? -1.1 : -1.4) + CHAR_Y_POS_OFFSET,
        scale: onTerrain ? 0.57 : 1,
    };
}

export default function CharacterModel({charModel}: any) {
    const groupRef: any = useRef<THREE.Group>();
    const personColor = useGame((state: any) => state.personColor);
    const projectID = useGame((state: any) => state.projectID);
    const positionY = useRef(0)
    const [charYPosOffset, setcharYPosOffset] = useState(CHAR_Y_POS_OFFSET)
    const {animations, scene} = charModel
    // Precise far from the map (Live GPS in another country): see stableSkinning.ts.
    useMemo(() => stabilizeSkinning(scene), [scene]);

    // The avatar's material: made once per model / colour (it used to be rebuilt, and the old one
    // leaked, on every re-render, e.g. each idle / walk / run switch), with the street-lamp light
    // added (streetLampLight.js: the lamps light the avatar at night without real lights).
    const person: any = scene.children[0]?.children[0];
    const avatarLook = useMemo(() => {
        if (!person?.material) return null;
        const map = person.material.map;
        if (map) map.colorSpace = THREE.SRGBColorSpace;
        const material = new THREE.MeshPhongMaterial({ map, color: personColor });
        return { material, lampUniforms: applyStreetLampLight(material) };
    }, [person, personColor]);
    if (avatarLook && person.material !== avatarLook.material) person.material = avatarLook.material;
    useEffect(() => () => avatarLook?.material.dispose(), [avatarLook]);
    const avatarWorld = useMemo(() => new THREE.Vector3(), []);
    const avatarFeet = useMemo(() => new THREE.Vector3(), []);
    // Street-lamp shadows of the avatar at night (avatarLampShadow.js: projected, no shadow maps).
    const lampShadowsRef = useRef<any>(null);
    useEffect(() => {
        if (!person?.isSkinnedMesh || !person.parent) return undefined;
        const handle = createAvatarLampShadows(person);
        lampShadowsRef.current = handle;
        return () => {
            handle.dispose();
            if (lampShadowsRef.current === handle) lampShadowsRef.current = null;
        };
    }, [person]);

    /**
     * Character animations setup
     */

    const resetAnimation = useGame1((state) => state.reset);
    const initializeAnimationSet = useGame1((state) => state.initializeAnimationSet);
    const curAnimation = useGame1((state) => state.curAnimation);
    const playerSpeed = useGame((state: any) => state.playerSpeed)
    const setPlayerSpeed = useGame((state: any) => state.setPlayerSpeed)
    const floorValue = useGame((state: any) => state.floorValue) ;
    // The -1.4 model offset assumes the capsule floats 0.3 m above the ground, but the controller
    // runs without the float spring, so the feet end up 0.3 m below the ground. Older levels make
    // up for that in their floors (153_L1: +0.4); terrain scenes stand on the real ground, so
    // there the model is lifted to put the feet on the capsule bottom.
    const onTerrain = useGame((state: any) => realSizeAvatar(state));
    const modelOffsetY = avatarPlacement(onTerrain).offsetY - CHAR_Y_POS_OFFSET;
    // On the real-world map the avatar is real size, about 1.75 m (unscaled it stood ~3.1 m), to
    // match people and cars in Street View.
    const avatarScale = avatarPlacement(onTerrain).scale;

    const animationSet = {
        idle: "Idle",
        walk: "Walk",
        jump: "Jump",
        // Nathan_man.glb has no run clip (Idle, Jump, Walking): "Run" plays the walk clip faster.
        run: "Run",
        fail: "Fail",
        recover: "Recover",
        climb: "Climb"
    };

    useEffect(() => {

        initializeAnimationSet(animationSet);
    }, [scene,projectID]);

    useEffect(() => {
  
        resetAnimation()

    }, [projectID]);

    const {actions} = useAnimations(animations, groupRef);
    const legActionRef = useRef<any>(null);
    const currentActionRef = useRef<any>(null); // the action now playing (faded out by the next one)
    // Unmount (model replaced): fade out whatever plays.
    useEffect(() => () => { currentActionRef.current?.fadeOut(0.2); currentActionRef.current = null; }, [scene]);
    const legRateRef = useRef(1);
    const blockedForRef = useRef(0); // s the avatar has been held back while walking / running
    const blockedBlendRef = useRef(0); // 0 legs walking .. 1 idle pose (held back)
    const borrowedIdleRef = useRef(false); // idle is mixed in by the held-back blend
    // The jump now playing, driven by the body's vertical speed (see jumpSegments in avatarMotion.ts).
    const jumpRef = useRef<{ action: any; seg: JumpSegments; v0: number; airborne: boolean; landed: boolean } | null>(null);

    // Footstep sounds in step with the animation: each foot bone's height is tracked, and a step is
    // emitted when a foot stops going down near the lowest point it reached in the last second.
    const feet = useMemo(() => {
        const found: any[] = [];
        scene.traverse((o: any) => {
            if (o.isBone && /foot/i.test(o.name) && !/toe|end|top/i.test(o.name)) found.push(o);
        });
        return found.slice(0, 2).map((bone) => ({ bone, prevY: null as number | null, falling: false, lastStep: 0, lows: [] as { t: number; y: number }[] }));
    }, [scene]);
    const footWorld = useMemo(() => new THREE.Vector3(), []);
    const modelWorld = useMemo(() => new THREE.Vector3(), []);
    const lastStepRef = useRef(0);

    useFrame(({ camera }, delta) => {
        // Street-lamp light on the avatar from the lamps around it (zero when they are off).
        if (avatarLook && groupRef.current) {
            groupRef.current.getWorldPosition(avatarWorld);
            avatarWorld.y += 1; // about chest height
            updateStreetLampLight(avatarLook.lampUniforms, avatarWorld, camera);
        }
        if (lampShadowsRef.current) {
            scene.getWorldPosition(avatarFeet); // the model stands on its origin
            updateAvatarLampShadows(lampShadowsRef.current, avatarFeet);
        }
        // Jump: the leap follows the body (rising: push-off -> apex, falling: apex -> touch-down), held
        // at touch-down while still in the air; once down, the landing recovery plays out (then idle,
        // via "finished"), unless the controller has gone on to walk / run.
        const jump = jumpRef.current;
        if (jump && jump.action === currentActionRef.current) {
            let vy = 0;
            let grounded = false;
            try {
                const body: any = (useGame.getState() as any).characterRef;
                vy = body?.linvel?.().y ?? 0;
                // Feet down: the real ground clearance (canJump already holds ~1 m up), not rising.
                grounded = isOnGround() && vy < 0.5;
            } catch {
                // body being replaced
            }
            const { seg, action: jumpAction } = jump;
            if (jump.landed && !grounded && vy > 1) {
                // Jumped again while landing (the state stays "Jump", so no new start from the effect).
                Object.assign(jump, { v0: 0, airborne: false, landed: false });
                jumpAction.paused = true;
                jumpAction.time = seg.start;
            }
            if (!jump.landed) {
                if (!grounded) jump.airborne = true;
                jump.v0 = Math.max(jump.v0, vy);
                const v0 = jump.v0 > 1 ? jump.v0 : DEFAULT_JUMP_SPEED;
                const p = THREE.MathUtils.clamp((v0 - vy) / (2 * v0), 0, 1);
                const t = p < 0.5
                    ? THREE.MathUtils.lerp(seg.start, seg.apex, p * 2)
                    : THREE.MathUtils.lerp(seg.apex, seg.contact, (p - 0.5) * 2);
                jumpAction.time = Math.max(jumpAction.time, t); // never backwards (a bump on the way up)
                if (grounded && jump.airborne) {
                    jump.landed = true;
                    jumpAction.time = seg.contact;
                    jumpAction.paused = false;
                    jumpAction.setEffectiveTimeScale(JUMP_LAND_RATE);
                }
            }
        }

        const action = legActionRef.current;
        if (!action) return;
        let speed = 0;
        try {
            const velocity = useGame.getState().characterRef?.linvel?.();
            if (velocity) speed = Math.hypot(velocity.x, velocity.z);
        } catch {
            return; // body being replaced
        }
        const target = THREE.MathUtils.clamp(speed / (WALK_CLIP_SPEED * avatarScale), MIN_LEG_RATE, MAX_LEG_RATE);
        legRateRef.current += (target - legRateRef.current) * (1 - Math.exp(-LEG_RATE_RESPONSE * Math.min(delta, 0.1)));
        // Stepping backwards: the walk cycle played in reverse (the feet move the way it goes).
        action.timeScale = avatarMotion.backpedal ? -legRateRef.current : legRateRef.current;

        // Held back (against a wall, a fence, another body) while walking / running: the legs
        // settle into the idle pose instead of walking on the spot, and step again as soon as the
        // avatar moves. Not during a cross-fade (its own weights run then).
        const idle: any = actions[animationSet.idle];
        if (idle && idle !== action && !action._weightInterpolant && /walk|run/i.test(curAnimation || "")) {
            const dt = Math.min(delta, 0.1);
            blockedForRef.current = speed < BLOCKED_SPEED ? blockedForRef.current + dt : 0;
            const target = blockedForRef.current > BLOCKED_AFTER ? 1 : 0;
            blockedBlendRef.current += (target - blockedBlendRef.current) * (1 - Math.exp(-BLOCKED_BLEND_RATE * dt));
            const b = blockedBlendRef.current < 0.01 ? 0 : blockedBlendRef.current;
            if (b > 0) {
                if (!idle.isRunning()) idle.reset().play();
                idle.setEffectiveWeight(b);
                action.setEffectiveWeight(1 - b);
                borrowedIdleRef.current = true;
            } else if (borrowedIdleRef.current) {
                // Done: legs back to full, idle stopped with its weight restored (a base weight of
                // 0 left behind made every later fade-in of idle stay at 0: a T-pose).
                action.setEffectiveWeight(1);
                idle.stop();
                idle.setEffectiveWeight(1);
                borrowedIdleRef.current = false;
            }
        } else {
            // Left walk / run (jump, idle...) while held back: the borrowed idle pose fades out,
            // unless idle is now the animation playing.
            if (borrowedIdleRef.current && idle && curAnimation !== animationSet.idle) idle.fadeOut(0.2);
            borrowedIdleRef.current = false;
            blockedForRef.current = 0;
            blockedBlendRef.current = 0;
        }

        // Foot touch-downs -> footstep sounds (only while actually moving).
        if (speed < 0.3 || !feet.length) return;
        const now = performance.now() / 1000;
        scene.getWorldPosition(modelWorld);
        for (const foot of feet) {
            foot.bone.getWorldPosition(footWorld);
            const y = footWorld.y - modelWorld.y;
            foot.lows = foot.lows.filter((l) => now - l.t < 1.2);
            const low = foot.lows.reduce((m, l) => Math.min(m, l.y), y);
            if (foot.prevY !== null) {
                const falling = y < foot.prevY - 1e-4;
                // One step per touch-down: the foot wobbles at the bottom, so each foot waits 0.25 s
                // and the two feet 0.1 s between steps.
                if (foot.falling && !falling && y - low < 0.04 * avatarScale && now - foot.lastStep > 0.25 && now - lastStepRef.current > 0.1) {
                    foot.lastStep = now;
                    lastStepRef.current = now;
                    emitFootstep({ running: curAnimation === animationSet.run });
                }
                foot.falling = falling;
            }
            foot.lows.push({ t: now, y });
            foot.prevY = y;
        }
    });

    useEffect(() => {
        const speed = 1 + (playerSpeed / 100) *5
       
        const isRun = curAnimation === animationSet.run;
        const clipName = isRun && !actions[animationSet.run] ? animationSet.walk : (curAnimation || animationSet.idle);
        const action: any = actions[clipName];

       if(action==undefined)
           return
        const previous: any = currentActionRef.current;
        let crossFaded = false;
        jumpRef.current = null;
        if (curAnimation === animationSet.jump && projectID != 144) {
            // Jump: from the push-off pose, held there and moved along by the body's flight in the
            // useFrame above (the clip's own crouches would run while the body is already in the air).
            const seg = jumpSegments(action.getClip());
            action
                .reset()
                .setEffectiveWeight(1)
                .setEffectiveTimeScale(1)
                .setLoop(THREE.LoopOnce, undefined as unknown as number)
                .fadeIn(0.08)
                .play();
            action.clampWhenFinished = true;
            action.time = seg.start;
            action.paused = true;
            jumpRef.current = { action, seg, v0: 0, airborne: false, landed: false };
        } else if (curAnimation === animationSet.jump) {
            // Project 144: its own looping jump clip, as before.
            action
                .reset()
                .setEffectiveWeight(1)
                .fadeIn(0.05)
                 .setLoop(projectID==144 ? THREE.LoopRepeat : THREE.LoopOnce, undefined as unknown as number)
                .setDuration(action.getClip().duration / speed)
                .play();
            action.clampWhenFinished = true;
        } else if(curAnimation === animationSet.idle) {
            if (action.isRunning() && action.getEffectiveWeight() > 0.05) {
                // Already showing (the legs settled into idle against a wall): carry on from its
                // pose; restarting with a fade-in from 0 sagged the body towards the rest pose.
                action.stopFading().setEffectiveWeight(1);
            } else {
                // Base weight back to 1 first: reset() keeps it, and fadeIn() scales it.
                action
                    .reset()
                    .setEffectiveWeight(1)
                    .fadeIn(0.2)
                    .setDuration(action.getClip().duration)
                    .play();
            }
        }
        else if(curAnimation === animationSet.fail || curAnimation === animationSet.recover){
            action
                .reset()
                .setEffectiveWeight(1)
                .fadeIn(0.2)
                .setLoop( THREE.LoopOnce, undefined as unknown as number)
                .setDuration(action.getClip().duration )
                .play();
            action.clampWhenFinished = true;
        }
        else if (legActionRef.current === action && previous === action && action.isRunning()) {
            // Walk <-> run on the same clip (the model has no run clip): the cycle simply goes on,
            // no restart and no fade (that blended the legs towards the rest pose: a visible pop).
            // The stride follows the avatar's speed as it builds up / dies down (useFrame above).
        }
        else {
            const rate = isRun ? speed * RUN_ANIMATION_RATE : speed;
            action
                .reset()
                .setEffectiveTimeScale(rate)
                .setEffectiveWeight(1)
                .play();
            // From another clip (idle, jump): cross-fade.
            if (previous && previous !== action) { action.crossFadeFrom(previous, 0.25, false); crossFaded = true; }
            else action.fadeIn(0.2);
            legActionRef.current = action;
            legRateRef.current = rate;
        }
        // The fade-out of this action is done by the next one (cross-fade), not here: when it is the
        // same action (walk <-> run) it keeps playing.
        if (previous && previous !== action && !crossFaded) previous.fadeOut(0.2);
        currentActionRef.current = action;
        // When any action is clamp and finished reset animation
        action._mixer.addEventListener("finished", () => resetAnimation());

        return () => {
            if (legActionRef.current === action && !/walk|run/i.test(useGame1.getState().curAnimation || "")) legActionRef.current = null;
            action._mixer.removeEventListener("finished", () =>
                resetAnimation()
            );
            action._mixer._listeners = [];
            scene.remove()
        };

    }, [curAnimation, scene, projectID,playerSpeed]);
    useEffect(() => {
     //scene.scale.set(0.6,0.6,0.6)
    }, [projectID]);

    return (
        <>
            <group ref={groupRef} key={projectID} >
                <group name="Scene"  position={[0, modelOffsetY, 0]} >
                    <group key={"char"} name="KayKit_Animated_Character">
                        {/* Scaled about the feet (the model origin), so they stay on the ground. */}
                        <group position-y={charYPosOffset} scale={avatarScale}>
                            <primitive object={scene} />
                        </group>
                    </group>
                </group>
            </group>
        </>
    );
}




