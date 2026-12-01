import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";

// The name over another player's avatar (who is who, walking around in the same project): one sprite
// with its own small canvas texture, always facing the camera, fading out with distance.
const TAG_HEIGHT = 0.28; // metres, at the avatar
const SHOW_UP_TO = 70; // metres from the camera: beyond, hidden
const FADE_FROM = 45;
const CANVAS_HEIGHT = 64;

function drawTag(name: string, color: string, live: boolean) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const font = "600 34px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
    ctx.font = font;
    const text = name.length > 22 ? `${name.slice(0, 21)}…` : name;
    const dot = 18;
    const pad = 20;
    const liveW = live ? 64 : 0;
    const width = Math.ceil(pad + dot + 12 + ctx.measureText(text).width + (live ? 12 + liveW : 0) + pad);
    canvas.width = width;
    canvas.height = CANVAS_HEIGHT;
    const r = CANVAS_HEIGHT / 2;
    ctx.fillStyle = "rgba(15, 23, 32, 0.78)";
    ctx.beginPath();
    ctx.roundRect(0, 0, width, CANVAS_HEIGHT, r);
    ctx.fill();
    // The player's colour.
    ctx.fillStyle = color || "#ffffff";
    ctx.beginPath();
    ctx.arc(pad + dot / 2, r, dot / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = font;
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(text, pad + dot + 12, r + 2);
    if (live) {
        // Streaming their real position (live GPS).
        const x = width - pad - liveW;
        ctx.fillStyle = "#22c55e";
        ctx.beginPath();
        ctx.roundRect(x, r - 17, liveW, 34, 17);
        ctx.fill();
        ctx.font = "700 22px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
        ctx.fillStyle = "#06240f";
        ctx.fillText("GPS", x + 12, r + 1);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return { texture, aspect: width / CANVAS_HEIGHT };
}

export default function RemoteNameTag({ name, color, live, height }: { name: string; color?: string; live?: boolean; height: number }) {
    const spriteRef = useRef<THREE.Sprite>(null);
    const world = useMemo(() => new THREE.Vector3(), []);
    const label = String(name || "").trim() && name !== "Unknown" ? String(name).trim() : "Player";
    const tag = useMemo(() => drawTag(label, color || "#ffffff", Boolean(live)), [label, color, live]);
    const material = useMemo(() => new THREE.SpriteMaterial({ map: tag.texture, transparent: true, depthWrite: false, toneMapped: false }), [tag]);
    useEffect(() => () => {
        tag.texture.dispose();
        material.dispose();
    }, [tag, material]);

    useFrame(({ camera }) => {
        const sprite = spriteRef.current;
        if (!sprite) return;
        sprite.getWorldPosition(world);
        const distance = world.distanceTo(camera.position);
        const visible = distance < SHOW_UP_TO;
        sprite.visible = visible;
        if (!visible) return;
        material.opacity = distance > FADE_FROM ? 1 - (distance - FADE_FROM) / (SHOW_UP_TO - FADE_FROM) : 1;
        // A little larger further away, so it stays readable (but smaller on screen all the same).
        const grow = 1 + Math.min(distance, SHOW_UP_TO) / 40;
        sprite.scale.set(TAG_HEIGHT * tag.aspect * grow, TAG_HEIGHT * grow, 1);
    });

    return <sprite ref={spriteRef} material={material} position={[0, height, 0]} renderOrder={10} />;
}
