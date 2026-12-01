/**
 * How the local avatar is moving this frame, for the parts that draw it (CharacterModel: the walk
 * cycle runs in reverse while stepping backwards). Written by the character controller (Ecctrl).
 */
export const avatarMotion = {
    /** Stepping backwards (S / down arrow, stick pulled back): facing forward, walking backwards. */
    backpedal: false,
};

/** Backwards pace, as a share of the walking speed. */
export const BACKPEDAL_SPEED = 0.55;
