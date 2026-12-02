/**
 * How the local avatar is moving this frame, for the parts that draw it (CharacterModel: the walk
 * cycle runs in reverse while stepping backwards). Written by the character controller (Ecctrl).
 */
export const avatarMotion = {
    /** Stepping backwards (S / down arrow, stick pulled back): facing forward, walking backwards. */
    backpedal: false,
    /** Ground ray hit distance this frame (Infinity: nothing below in reach). */
    groundGap: Infinity,
    /** The ground ray distance while standing (the body floats on a spring above the ground). */
    restGap: 0.6,
};

/** Within this much of the standing distance the feet are on the ground (canJump reaches ~1 m up). */
export const GROUND_TOLERANCE = 0.12;
export const isOnGround = () => avatarMotion.groundGap < avatarMotion.restGap + GROUND_TOLERANCE;

/** Backwards pace, as a share of the walking speed. */
export const BACKPEDAL_SPEED = 0.55;

/**
 * Where a jump clip leaves and meets the ground, read from its hip height. A Mixamo-style jump
 * (Nathan_man.glb: 2.2 s) crouches twice before the ~0.3 s leap, while the physics body leaves the
 * ground the moment jump is pressed; so the clip is played from the push-off, the leap follows the
 * body's vertical speed, and the landing recovery runs once the feet are down.
 *  - start: push-off pose (between the deepest crouch before the apex and the rise past standing height)
 *  - apex: hips highest
 *  - contact: hips back down at standing height (feet on the ground)
 */
export type JumpSegments = { start: number; apex: number; contact: number; duration: number };
const jumpSegmentsCache = new WeakMap<object, JumpSegments>();

export function jumpSegments(clip: any): JumpSegments {
    const cached = jumpSegmentsCache.get(clip);
    if (cached) return cached;
    const duration = clip.duration;
    // Fallback (no hip track, or no clear leap): the whole clip, apex in the middle.
    let result: JumpSegments = { start: 0, apex: duration * 0.5, contact: duration, duration };
    const track = clip.tracks.find((t: any) => /hips\.position$/i.test(t.name));
    if (track && track.times.length > 4) {
        const times = track.times as Float32Array;
        const y = (i: number) => track.values[i * 3 + 1];
        const rest = y(0);
        let apexI = 0;
        for (let i = 1; i < times.length; i++) if (y(i) > y(apexI)) apexI = i;
        let lowI = 0;
        for (let i = 1; i < apexI; i++) if (y(i) < y(lowI)) lowI = i;
        // Last rise through standing height before the apex, first fall through it after.
        let upT = times[lowI];
        for (let i = lowI; i < apexI; i++) if (y(i) <= rest && y(i + 1) > rest) upT = times[i] + (times[i + 1] - times[i]) * (rest - y(i)) / (y(i + 1) - y(i));
        let contactT = duration;
        for (let i = apexI; i < times.length - 1; i++) {
            if (y(i) > rest && y(i + 1) <= rest) { contactT = times[i] + (times[i + 1] - times[i]) * (y(i) - rest) / (y(i) - y(i + 1)); break; }
        }
        const apexT = times[apexI];
        if (y(apexI) > rest && apexT > upT && contactT > apexT) {
            result = { start: (times[lowI] + upT) / 2, apex: apexT, contact: contactT, duration };
        }
    }
    jumpSegmentsCache.set(clip, result);
    return result;
}

/** The jump's take-off speed when the controller's could not be read (jumpVel 6 x 0.7, m/s). */
export const DEFAULT_JUMP_SPEED = 4.2;
/** Landing recovery (contact .. end of the clip), a little faster than authored. */
export const JUMP_LAND_RATE = 1.3;
